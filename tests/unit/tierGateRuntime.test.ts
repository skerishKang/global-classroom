// Tier gate runtime behaviour: the missing-key failure line, and a client that
// leaves while the tier lookup is still running.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { signProof } from '../../functions/_lib/proof.js';
import { createApp } from '../../server/app';
import { createTierGate } from '../../server/tierGate';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SECRET = 'p'.repeat(40);
const CRLF = String.fromCharCode(13, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the missing tier key is reported', () => {
  test('a signed member request gets 503 and the log says member-tier: no_key without the account', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tier-'));
    const bundle = path.join(dir, 'server.mjs');
    const build = spawnSync(process.execPath, ['scripts/build-server.mjs', bundle], { cwd: ROOT, encoding: 'utf8' });
    expect(build.status, build.stderr).toBe(0);

    const port = 20000 + Math.floor(Math.random() * 20000);
    const child = spawn(process.execPath, [bundle], {
      cwd: dir,
      env: {
        ...process.env,
        GC_PROXY_SECRET: SECRET,
        GC_TRIAL_DB: path.join(dir, 'trial.sqlite'),
        GEMINI_API_KEY: 'gemini-test-key',
        GC_API_PORT: String(port),
        GC_TIER_GATE: '1',
        PADIEM_TIER_READ_KEY: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout!.on('data', (chunk) => { output += String(chunk); });
    child.stderr!.on('data', (chunk) => { output += String(chunk); });

    try {
      const ready = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 30000);
        const check = () => {
          if (output.includes('GC_API=LISTENING')) { clearTimeout(timer); resolve(true); }
        };
        child.stdout!.on('data', check);
        child.on('exit', () => { clearTimeout(timer); resolve(false); });
      });
      expect(ready, 'server did not start').toBe(true);
      for (let i = 0; i < 40 && !output.includes('GC_TIER_GATE='); i += 1) await sleep(25);
      expect(output).toContain('GC_TIER_GATE=ON_NO_KEY');

      const account = 'sub_member_secret_909';
      const proof = await signProof(SECRET, {
        method: 'POST', path: '/api/translate', clientIp: '203.0.113.7',
        clientHost: 'classroom.padiem.net', subject: account,
      });
      const response = await fetch(`http://127.0.0.1:${port}/api/translate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...proof },
        body: JSON.stringify({ text: 'hello', from: 'English', to: 'Français' }),
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'member_check_failed' });
      expect(response.headers.get('retry-after')).toBe('5');

      await sleep(300);
      expect(output).toContain('member-tier: no_key');
      expect(output).not.toContain(account);
    } finally {
      child.kill('SIGKILL');
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        setTimeout(resolve, 2000);
      });
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 60000);
});

describe('a caller that leaves while the tier lookup runs', () => {
  let server: any = null;
  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      server = null;
    }
  });

  test('the request handler finishes even though the socket is already gone', async () => {
    const tierGate = createTierGate({
      enabled: true,
      tierOf: async () => {
        await sleep(200);
        return null;
      },
      personaActive: () => false,
    });
    const endpoints: any = new Map([['/api/translate', {
      run: async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{}' }),
    }]]);
    const app = createApp({ secret: SECRET, endpoints, ready: () => true, tierGate });
    let finished = false;
    server = createServer((req: any, res: any) => { void app(req, res).finally(() => { finished = true; }); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;

    const proof = await signProof(SECRET, {
      method: 'POST', path: '/api/translate', clientIp: '203.0.113.8',
      clientHost: 'classroom.padiem.net', subject: 'sub_free1',
    });
    const body = JSON.stringify({ text: 'hello' });
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');
    socket.write([
      'POST /api/translate HTTP/1.1',
      'Host: classroom.padiem.net',
      'Content-Type: application/json',
      `Content-Length: ${Buffer.byteLength(body)}`,
      ...Object.entries(proof).map(([name, value]) => `${name}: ${value}`),
      '', '',
    ].join(CRLF) + body);
    await sleep(30);
    socket.destroy();

    const deadline = Date.now() + 2000;
    while (!finished && Date.now() < deadline) await sleep(25);
    expect(finished).toBe(true);
  }, 20000);
});
