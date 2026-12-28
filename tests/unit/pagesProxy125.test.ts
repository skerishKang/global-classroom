import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { PROOF_HEADERS, signProof, verifyProof } from '../../functions/_lib/proof.js';
import { createProxy } from '../../functions/_lib/proxy.js';
import { MAX_REQUEST_BYTES, ROUTES } from '../../functions/_lib/routes.js';
import { createWindowLimiter } from '../../server/windowLimit';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SECRET = 's'.repeat(32);
const ENV = { GC_API_ORIGIN: 'https://api.test', GC_PROXY_SECRET: SECRET };
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, ...init });

function setup(reply: (url: string, init: any) => Promise<Response> | Response = () => json({ ok: true }), timeoutMs?: number) {
  const fetcher = vi.fn(async (url: any, init: any) => reply(String(url), init));
  const proxy = createProxy({ fetcher: fetcher as unknown as typeof fetch, timeoutMs });
  const send = (url = '/api/translate', init: RequestInit = { method: 'POST', body: '{}' }, env: Record<string, unknown> = ENV) =>
    proxy({ request: new Request(`https://app.test${url}`, init), env });
  return { fetcher, send };
}

describe('#125 proxy routing', () => {
  test('the route table matches the function files', () => {
    const files = readdirSync(path.join(ROOT, 'netlify/functions')).filter((name) => !name.startsWith('_'));
    const serverOnly = new Set(['/api/feedback', '/api/membership']);
    expect([...ROUTES.keys()].filter((path) => !serverOnly.has(path)).sort())
      .toEqual(files.map((name) => `/api/${name.replace(/\.m?ts$/, '')}`).sort());
  });

  test('unknown paths are a JSON 404 and wrong methods a JSON 405, without an upstream call', async () => {
    const { fetcher, send } = setup();
    for (const url of ['/api', '/api/', '/api/unknown', '/api/translate/', '/api/translate/x', '/api/_rateLimit']) {
      const response = await send(url);
      expect(response.status, url).toBe(404);
      expect(response.headers.get('content-type')).toContain('application/json');
    }
    expect((await send('/api/translate', { method: 'GET' })).status).toBe(405);
    expect((await send('/api/transcribe-accounts', { method: 'POST', body: '{}' })).status).toBe(405);
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('missing or unsafe configuration is a JSON 503', async () => {
    const { fetcher, send } = setup();
    for (const env of [
      {}, { ...ENV, GC_PROXY_SECRET: 'short' }, { ...ENV, GC_API_ORIGIN: 'http://api.test' },
      { ...ENV, GC_API_ORIGIN: 'https://api.test/path' }, { ...ENV, GC_API_ORIGIN: 'https://user:pw@api.test' },
    ]) expect((await send(undefined, undefined, env)).status).toBe(503);
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('the request cannot choose the upstream, and only listed headers pass', async () => {
    const { fetcher, send } = setup();
    await send('/api/translate?origin=https://evil.test', {
      method: 'POST', body: '{}',
      headers: {
        'x-forwarded-host': 'evil.test', cookie: 'a=b', 'x-forwarded-for': '1.1.1.1',
        'x-nf-client-connection-ip': '1.1.1.1', [PROOF_HEADERS.clientIp]: '1.1.1.1',
        'x-user-api-key': 'user-key', 'x-user-groq-key': 'groq-user-key', 'cf-connecting-ip': '203.0.113.9',
      },
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://api.test/api/translate');
    expect(init.redirect).toBe('manual');
    const headers = init.headers as Headers;
    expect(headers.get('x-user-api-key')).toBe('user-key');
    expect(headers.get('x-user-groq-key')).toBe('groq-user-key');
    expect(headers.get(PROOF_HEADERS.clientIp)).toBe('203.0.113.9');
    for (const name of ['cookie', 'x-forwarded-for', 'x-forwarded-host', 'x-nf-client-connection-ip']) {
      expect(headers.get(name), name).toBeNull();
    }
    expect([...headers.values()].join(' ')).not.toContain(SECRET);
  });

  test('the body is handed over as the same unread stream', async () => {
    const { fetcher } = setup();
    const request = new Request('https://app.test/api/transcribe', { method: 'POST', body: 'x'.repeat(1000) });
    await createProxy({ fetcher: fetcher as unknown as typeof fetch })({ request, env: ENV });
    expect(fetcher.mock.calls[0][1].body).toBe(request.body);
    expect(request.bodyUsed).toBe(false);
  });

  test('a declared oversize body is refused before forwarding', async () => {
    const { fetcher, send } = setup();
    const response = await send(undefined, { method: 'POST', body: '{}', headers: { 'content-length': String(MAX_REQUEST_BYTES + 1) } });
    expect(response.status).toBe(413);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('#125 proxy responses', () => {
  test('status and trial headers pass; other upstream headers do not', async () => {
    const { send } = setup(() => json({ error: 'x' }, {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '7', 'x-trial-remaining': '0', 'set-cookie': 'a=b', server: 'x' },
    }));
    const response = await send();
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('7');
    expect(response.headers.get('x-trial-remaining')).toBe('0');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  test.each([
    ['HTML', () => new Response('<html>', { headers: { 'content-type': 'text/html' } })],
    ['no type', () => new Response(new Uint8Array(1))],
    ['redirect', () => json({}, { status: 302, headers: { 'content-type': 'application/json', location: 'https://evil.test' } })],
    ['connection failure', () => { throw new TypeError('failed'); }],
  ])('%s from upstream is a JSON 502', async (_name, reply) => {
    const response = await setup(reply).send();
    expect(response.status).toBe(502);
    expect(response.headers.get('content-type')).toContain('application/json');
  });

  test('a missed deadline is a JSON 504, also when only the body stalls', async () => {
    const never = (_url: string, init: any) => new Promise<Response>((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason));
    });
    expect((await setup(never, 20).send()).status).toBe(504);
    const stalled = (_url: string, init: any) => new Response(new ReadableStream({
      start(controller) { init.signal.addEventListener('abort', () => controller.error(init.signal.reason)); },
    }), { headers: { 'content-type': 'application/json' } });
    expect((await setup(stalled, 20).send()).status).toBe(504);
  });
});

describe('#125 request proof', () => {
  const input = { method: 'POST', path: '/api/translate', clientIp: '203.0.113.1', clientHost: 'app.test', now: 1_000_000 };
  const verify = (headers: Record<string, string>, change = {}, secret = SECRET) =>
    verifyProof(secret, { method: input.method, path: input.path, now: input.now, getHeader: (name) => headers[name], ...change });

  test('accepts its own signature and returns the vouched identity', async () => {
    expect(await verify(await signProof(SECRET, input))).toEqual({ clientIp: '203.0.113.1', clientHost: 'app.test' });
  });

  test('rejects missing, expired, altered or foreign proofs', async () => {
    const signed = await signProof(SECRET, input);
    expect(await verify({})).toBeNull();
    expect(await verify(signed, { now: input.now + 300_001 })).toBeNull();
    expect(await verify(signed, { path: '/api/tts' })).toBeNull();
    expect(await verify(signed, { method: 'GET' })).toBeNull();
    expect(await verify({ ...signed, [PROOF_HEADERS.clientIp]: '203.0.113.2' })).toBeNull();
    expect(await verify({ ...signed, [PROOF_HEADERS.signature]: '0'.repeat(64) })).toBeNull();
    expect(await verify(signed, {}, 't'.repeat(32))).toBeNull();
  });
});

describe('#125 declared window limit', () => {
  test('two calls per 60 seconds and key, then the window reopens', () => {
    let now = 0;
    const hit = createWindowLimiter({ windowSize: 60, windowLimit: 2 }, () => now);
    expect([hit('a'), hit('a')]).toEqual([0, 0]);
    now = 10_000;
    expect(hit('a')).toBe(50);
    expect(hit('b')).toBe(0);
    now = 60_000;
    expect(hit('a')).toBe(0);
  });
});

describe('#125 Pages files', () => {
  test('Pages-only files stay out of public/, where they would also change Netlify', () => {
    for (const name of ['_headers', '_redirects', '_routes.json']) {
      expect(existsSync(path.join(ROOT, 'public', name)), name).toBe(false);
    }
  });

  test('the Pages OAuth client is set by build:pages only, not by the build Netlify runs', () => {
    const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(scripts['build:pages']).toBe('node scripts/build-pages.mjs');
    expect(readFileSync(path.join(ROOT, 'scripts/build-pages.mjs'), 'utf8')).toMatch(/VITE_GOOGLE_CLIENT_ID: GOOGLE_CLIENT_ID/);
    expect(readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8')).toMatch(/command = "npm run build"/);
    expect(scripts.build + scripts.postbuild).not.toContain('pages');
  });

  test('cache rules equal netlify.toml', () => {
    const headers = readFileSync(path.join(ROOT, 'deploy/cloudflare-pages/_headers'), 'utf8');
    const toml = readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8');
    const values = [...toml.matchAll(/^\s+Cache-Control = "(.+)"$/gm)].map((match) => match[1]);
    expect(values).toHaveLength(2);
    for (const value of values) expect(headers).toContain(`  Cache-Control: ${value}`);
  });
});
