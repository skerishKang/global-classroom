// The API server keeps idle connections longer than the 5s default, so a pause
// in front of it does not break a reused connection. Shutdown must stay prompt.
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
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
