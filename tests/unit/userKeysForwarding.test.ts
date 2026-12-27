import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, test, vi } from 'vitest';
import { createProxy } from '../../functions/_lib/proxy.js';
import { createApp } from '../../server/app';
import type { ApiRequest } from '../../server/handlers';

const SECRET = 'forwarding-test-secret'.padEnd(40, 'x');
const GROQ_KEY = 'gsk_fake_groq_header_123456';
const GEMINI_KEY = 'AIzaFakeGeminiHeader000001';

describe('x-user-groq-key forwarding', () => {
  test('the Pages proxy forwards the header and drops unlisted ones', async () => {
    const fetcher = vi.fn(async (_url: any, _init: any) => new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    const proxy = createProxy({ fetcher: fetcher as unknown as typeof fetch });
    const response = await proxy({
      env: { GC_API_ORIGIN: 'https://api.test', GC_PROXY_SECRET: SECRET },
      request: new Request('https://app.test/api/translate', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-user-api-key': GEMINI_KEY,
          'x-user-groq-key': GROQ_KEY,
          'x-unlisted-header': 'drop-me',
          'cf-connecting-ip': '203.0.113.9',
        },
        body: '{}',
      }),
    });
    expect(response.status).toBe(200);
    const headers = fetcher.mock.calls[0][1].headers as Headers;
    expect(headers.get('x-user-api-key')).toBe(GEMINI_KEY);
    expect(headers.get('x-user-groq-key')).toBe(GROQ_KEY);
    expect(headers.get('x-unlisted-header')).toBeNull();
    expect(headers.get('cookie')).toBeNull();
  });

  test('the API server passes the header to the endpoint and drops client-injected ones', async () => {
    const received: ApiRequest[] = [];
    let server: ReturnType<typeof createServer> | null = null;
    try {
      const endpoint = {
        async run(request: ApiRequest) {
          received.push(request);
          return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ok: true }) };
        },
      };
      const app = createApp({
        secret: SECRET,
        endpoints: new Map([['/api/translate', endpoint]]),
        ready: () => true,
      });
      server = createServer(app);
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const proxy = createProxy();
      const response = await proxy({
        env: { GC_API_ORIGIN: origin, GC_PROXY_SECRET: SECRET },
        request: new Request('https://app.test/api/translate', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            'x-user-api-key': GEMINI_KEY,
            'x-user-groq-key': GROQ_KEY,
            'x-forwarded-for': '198.51.100.1',
            'x-nf-client-connection-ip': '198.51.100.2',
          },
          body: '{}',
        }),
      });
      expect(response.status).toBe(200);
      expect(received).toHaveLength(1);
      expect(received[0].headers['x-user-api-key']).toBe(GEMINI_KEY);
      expect(received[0].headers['x-user-groq-key']).toBe(GROQ_KEY);
      expect(received[0].headers['x-forwarded-for']).toBeUndefined();
      expect(received[0].headers['x-nf-client-connection-ip']).toBeUndefined();
    } finally {
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()));
        server.closeAllConnections();
      }
    }
  });
});
