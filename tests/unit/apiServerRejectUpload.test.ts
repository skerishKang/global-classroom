// A rejected upload must still get its answer: the server may not close the connection
// while the caller is sending, because the reset discards the response.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createApp } from '../../server/app';
import { createProxy } from '../../functions/_lib/proxy.js';

const SECRET = 'reject-upload-test-secret'.padEnd(40, 'x');
const PATH = '/api/transcribe-file';
let server: Server;
let origin = '';
let runs = 0;

beforeEach(async () => {
  runs = 0;
  const run = async () => {
    runs += 1;
    return { status: 200, headers: { 'content-type': 'application/json' }, body: '{}' };
  };
  const endpoints = new Map([[PATH, { rateLimit: { windowLimit: 2, windowSize: 60 }, run }]]);
  server = createServer(createApp({ secret: SECRET, endpoints: endpoints as any, ready: () => true }));
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));

const send = (bytes: number) => createProxy()({
  env: { GC_API_ORIGIN: origin, GC_PROXY_SECRET: SECRET },
  request: new Request(`https://app.test${PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'cf-connecting-ip': '203.0.113.5' },
    body: new Uint8Array(bytes),
    duplex: 'half',
  } as RequestInit),
});

describe('uploads over the window limit', () => {
  test.each([1000, 4 * 1024 * 1024 - 1024])('%i bytes: the first two pass, every later one is a 429', async (bytes) => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const response = await send(bytes);
      statuses.push(response.status);
      if (response.status === 429) {
        expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
        expect((await response.json()).code).toBe('rate_limited');
      }
    }
    expect(statuses).toEqual([200, 200, ...Array(10).fill(429)]);
    expect(runs).toBe(2);
  });

  test('parallel large uploads are answered too', async () => {
    const statuses = await Promise.all(Array.from({ length: 8 }, () => send(4_000_000).then((r) => r.status)));
    expect(statuses.sort()).toEqual([200, 200, 429, 429, 429, 429, 429, 429]);
  });
});
