// The API server keeps idle connections longer than the 5s default, so a pause
// in front of it does not break a reused connection. Shutdown must stay prompt.
import { spawnSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const PORT = 20000 + Math.floor(Math.random() * 20000);

let dir = '';
let bundle = '';
let child: ReturnType<typeof spawn> | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const request = (agent: any) => new Promise<{ status: number; localPort: number | undefined }>((resolve, reject) => {
  const req = get({ host: '127.0.0.1', port: PORT, path: '/healthz', agent }, (res) => {
    const localPort = (req.socket as any)?.localPort;
    res.resume();
    res.on('end', () => resolve({ status: res.statusCode ?? 0, localPort }));
  });
  req.on('error', reject);
});

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'keepalive-'));
  bundle = path.join(dir, 'server.mjs');
  const build = spawnSync(process.execPath, ['scripts/build-server.mjs', bundle], { cwd: ROOT, encoding: 'utf8' });
  if (build.status !== 0) throw new Error('bundle build failed: ' + build.stderr);

  child = spawn(process.execPath, [bundle], {
    cwd: dir,
    env: {
      ...process.env,
      GC_PROXY_SECRET: 'k'.repeat(40),
      GC_TRIAL_DB: path.join(dir, 'trial.sqlite'),
      GEMINI_API_KEY: 'gemini-test-key',
      GC_API_PORT: String(PORT),
      GC_FEEDBACK_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  const ready = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 30000);
    child!.stdout!.on('data', (chunk) => {
      out += String(chunk);
      if (out.includes('GC_API=LISTENING')) { clearTimeout(timer); resolve(true); }
    });
    child!.on('exit', () => { clearTimeout(timer); resolve(false); });
  });
  if (!ready) throw new Error('server did not start: ' + out);
}, 60000);

afterAll(() => {
  if (child && !child.killed) child.kill('SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

describe('API server keep-alive', () => {
  test('a connection idle for 6 seconds is reused for the next request', async () => {
    const { Agent } = await import('node:http');
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const first = await request(agent);
      expect(first.status).toBe(200);
      await sleep(6000);
      const second = await request(agent);
      expect(second.status).toBe(200);
      expect(second.localPort).toBe(first.localPort);
    } finally {
      // Left open on purpose: the shutdown test below must not wait for it.
      (globalThis as any).__keepAliveAgent = agent;
    }
  }, 30000);

  test('the server stops within 5 seconds while an idle connection is still open', async () => {
    // Keep one idle keep-alive socket alive across the shutdown.
    const agent = new (await import('node:http')).Agent({ keepAlive: true, maxSockets: 1 });
    const warm = await request(agent);
    expect(warm.status).toBe(200);

    const started = Date.now();
    const exited = new Promise<number | null>((resolve) => child!.once('exit', (code) => resolve(code)));
    child!.kill('SIGTERM');
    const result = await Promise.race([exited, sleep(5000).then(() => 'timeout' as const)]);
    const elapsed = Date.now() - started;
    expect(result, 'server did not exit within 5s').not.toBe('timeout');
    expect(elapsed).toBeLessThan(5000);
    agent.destroy();
    (globalThis as any).__keepAliveAgent?.destroy?.();
  }, 30000);
});

// Windows turns SIGTERM into an immediate kill, so this scenario only means
// something on the Linux CI runner.
const describePosix = process.platform === 'win32' ? describe.skip : describe;
const CRLF = String.fromCharCode(13, 10);
const CRLFCRLF = CRLF + CRLF;

describePosix('shutdown while a request body is still arriving', () => {
  test('the in-flight request still answers 200 and the server exits within 2s', async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const other = mkdtempSync(path.join(tmpdir(), 'keepalive2-'));
    const proc = spawn(process.execPath, [bundle], {
      cwd: other,
      env: {
        ...process.env,
        GC_PROXY_SECRET: 'k'.repeat(40),
        GC_TRIAL_DB: path.join(other, 'trial.sqlite'),
        GEMINI_API_KEY: 'gemini-test-key',
        GC_API_PORT: String(port),
        GC_FEEDBACK_SECRET: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      let out = '';
      const ready = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 30000);
        proc.stdout!.on('data', (chunk) => {
          out += String(chunk);
          if (out.includes('GC_API=LISTENING')) { clearTimeout(timer); resolve(true); }
        });
        proc.on('exit', () => { clearTimeout(timer); resolve(false); });
      });
      expect(ready, 'server did not start').toBe(true);

      const { signProof } = await import('../../functions/_lib/proof.js');
      const proof = await signProof('k'.repeat(40), {
        method: 'POST', path: '/api/_internal/persona-check',
        clientIp: '203.0.113.5', clientHost: 'classroom.padiem.net',
      });
      const body = JSON.stringify({
        keyId: 'pk_0123456789abcdef',
        subject: 'sub_persona_0123456789abcdef01234567',
      });

      const socket = connect(port, '127.0.0.1');
      await once(socket, 'connect');
      const head = [
        `POST /api/_internal/persona-check HTTP/1.1`,
        `Host: classroom.padiem.net`,
        'Content-Type: application/json',
        `Content-Length: ${Buffer.byteLength(body)}`,
        'Connection: keep-alive',
        ...Object.entries(proof).map(([name, value]) => `${name}: ${value}`),
        '', '',
      ].join(String.fromCharCode(13, 10));
      socket.write(head + body.slice(0, 10));
      await sleep(300);

      const exitPromise = new Promise<number | null>((resolve) => proc.once('exit', (code) => resolve(code)));
      proc.kill('SIGTERM');
      await sleep(1000);
      socket.write(body.slice(10));

      let received = '';
      socket.on('data', (chunk) => { received += chunk.toString('utf8'); });
      const deadline = Date.now() + 5000;
      while (!received.includes(CRLFCRLF) || !received.includes('0' + CRLF + CRLF)) {
        if (Date.now() > deadline) break;
        await sleep(50);
      }
      expect(received.startsWith('HTTP/1.1 200'), received.slice(0, 80)).toBe(true);
      expect(received).toContain('"active":false');

      const endedAt = Date.now();
      const result = await Promise.race([exitPromise, sleep(2000).then(() => 'timeout' as const)]);
      expect(result, 'server did not exit within 2s after the answer').not.toBe('timeout');
      expect(Date.now() - endedAt).toBeLessThan(2000);
      socket.destroy();
    } finally {
      proc.kill('SIGKILL');
      rmSync(other, { recursive: true, force: true });
    }
  }, 60000);
});
