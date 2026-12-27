import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { PROOF_HEADERS, signProof, verifyProof } from '../../functions/_lib/proof.js';
import { createProxy } from '../../functions/_lib/proxy.js';
import { ROUTES } from '../../functions/_lib/routes.js';
import { SESSION_PURPOSE, b64url, seal } from '../../functions/_auth/session.ts';
import { sessionSubject } from '../../functions/_auth/subject.ts';
import { createApp } from '../../server/app';
import type { ApiRequest, Endpoint } from '../../server/handlers';

const SECRET = 'p'.repeat(32);
const SESSION_KEY = b64url(new Uint8Array(32).fill(11));
const ENV = {
  GC_API_ORIGIN: 'https://api.test',
  GC_PROXY_SECRET: SECRET,
  GC_SESSION_KEY: SESSION_KEY,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const hmac = (text: string) => createHmac('sha256', SECRET).update(text).digest('hex');

async function sealedCookie(options: {
  sub?: string;
  expOffset?: number;
  key?: string;
  purpose?: string;
} = {}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    v: 1,
    sub: options.sub ?? 'sub_testaccount1',
    sid: 'sid-1',
    iat: now,
    exp: now + (options.expOffset ?? 600),
    name: 'Test',
    picture: '',
    email: '',
    emailVerified: false,
  };
  return `gc_session=${await seal(options.key ?? SESSION_KEY, options.purpose ?? SESSION_PURPOSE, payload)}`;
}

function proxySetup(options: {
  reply?: (url: string, init: any) => Promise<Response> | Response;
  session?: (request: Request, env: Record<string, unknown>) => Promise<string | null>;
} = {}) {
  const fetcher = vi.fn(async (url: any, init: any) => (options.reply ?? (() => json({ ok: true })))(String(url), init));
  const proxy = createProxy({
    fetcher: fetcher as unknown as typeof fetch,
    ...(options.session ? { sessionSubject: options.session } : {}),
  });
  const send = (
    url = '/api/feedback',
    init: RequestInit = {
      method: 'POST',
      headers: { origin: 'https://app.test', 'content-type': 'application/json' },
      body: '{"category":"bug","body":"hello"}',
    },
    env: Record<string, unknown> = ENV,
  ) => proxy({ request: new Request(`https://app.test${url}`, init), env });
  return { fetcher, send };
}

describe('feedback proxy proof', () => {
  const base = { method: 'POST', path: '/api/translate', clientIp: '203.0.113.1', clientHost: 'app.test', now: 1_000_000 };

  test('without an account the signature is byte-for-byte the old v1 proof', async () => {
    const headers = await signProof(SECRET, base);
    const expected = hmac('gc-proxy-v1\n1000000\nPOST\n/api/translate\n203.0.113.1\napp.test');
    expect(headers[PROOF_HEADERS.signature]).toBe(expected);
    expect(headers[PROOF_HEADERS.subject]).toBeUndefined();
    expect(Object.keys(headers).sort()).toEqual([
      PROOF_HEADERS.clientHost, PROOF_HEADERS.clientIp, PROOF_HEADERS.signature, PROOF_HEADERS.timestamp,
    ].sort());
    expect(await verifyProof(SECRET, {
      method: base.method, path: base.path, now: base.now,
      getHeader: (name) => headers[name],
    })).toEqual({ clientIp: '203.0.113.1', clientHost: 'app.test' });
  });

  test('an account makes a v2 signature whose first line is gc-proxy-v2 and last line is the account', async () => {
    const subject = 'sub_abc-123_X';
    const headers = await signProof(SECRET, { ...base, path: '/api/feedback', subject });
    const expected = hmac('gc-proxy-v2\n1000000\nPOST\n/api/feedback\n203.0.113.1\napp.test\nsub_abc-123_X');
    expect(headers[PROOF_HEADERS.signature]).toBe(expected);
    expect(headers[PROOF_HEADERS.subject]).toBe(subject);
    expect(await verifyProof(SECRET, {
      method: base.method, path: '/api/feedback', now: base.now,
      getHeader: (name) => headers[name],
    })).toEqual({ clientIp: '203.0.113.1', clientHost: 'app.test', subject });
  });

  test('changing or removing the account rejects the proof', async () => {
    const subject = 'sub_abc-123';
    const headers = await signProof(SECRET, { ...base, subject });
    const verify = (changed: Record<string, string | undefined>) => verifyProof(SECRET, {
      method: base.method, path: base.path, now: base.now,
      getHeader: (name) => (name in changed ? changed[name] : headers[name]),
    });
    expect(await verify({ [PROOF_HEADERS.subject]: 'sub_other' })).toBeNull();
    expect(await verify({ [PROOF_HEADERS.subject]: undefined })).toBeNull();
    expect(await verify({})).not.toBeNull();
  });

  test('only sub_ account shapes are accepted', async () => {
    for (const bad of ['', 'sub_', 'user_1', 'sub_a b', 'sub_' + 'a'.repeat(121), 'sub_<script>']) {
      await expect(signProof(SECRET, { ...base, subject: bad })).rejects.toThrow();
    }
    const headers = await signProof(SECRET, { ...base, subject: 'sub_ok1' });
    expect(await verifyProof(SECRET, {
      method: base.method, path: base.path, now: base.now,
      getHeader: (name) => (name === PROOF_HEADERS.subject ? 'sub_bad!' : headers[name]),
    })).toBeNull();
  });
});

describe('gc_session subject reader', () => {
  const requestWith = (cookie?: string) => new Request('https://app.test/api/feedback', {
    method: 'POST',
    headers: cookie ? { cookie } : {},
  });

  test('returns only the subject for a valid gc_session cookie', async () => {
    const request = requestWith(await sealedCookie({ sub: 'sub_abc_123' }));
    expect(await sessionSubject(request, { GC_SESSION_KEY: SESSION_KEY })).toBe('sub_abc_123');
  });

  test('missing, malformed, expired or wrong-purpose cookies return null', async () => {
    expect(await sessionSubject(requestWith(), { GC_SESSION_KEY: SESSION_KEY })).toBeNull();
    expect(await sessionSubject(requestWith('gc_session=not.a.token'), { GC_SESSION_KEY: SESSION_KEY })).toBeNull();
    expect(await sessionSubject(requestWith(await sealedCookie({ expOffset: -10 })), { GC_SESSION_KEY: SESSION_KEY })).toBeNull();
    expect(await sessionSubject(
      requestWith(await sealedCookie({ purpose: 'gc-refresh' })),
      { GC_SESSION_KEY: SESSION_KEY },
    )).toBeNull();
  });

  test('a broken session key throws instead of looking signed out', async () => {
    const request = requestWith(await sealedCookie());
    await expect(sessionSubject(request, { GC_SESSION_KEY: 'bad' })).rejects.toThrow();
    await expect(sessionSubject(request, {})).rejects.toThrow();
  });
});

describe('/api/feedback proxy gate', () => {
  const withSession = (sub: string | null) => proxySetup({ session: async () => sub });

  test('route is a login POST route with the default timeout', () => {
    expect(ROUTES.get('/api/feedback')).toMatchObject({ method: 'POST', login: true });
  });

  test('missing or different Origin is 403 invalid_origin without an upstream call', async () => {
    for (const origin of [undefined, 'https://evil.test', 'null']) {
      const { fetcher, send } = withSession('sub_abc');
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (origin !== undefined) headers.origin = origin;
      const response = await send('/api/feedback', { method: 'POST', headers, body: '{}' });
      expect(response.status, String(origin)).toBe(403);
      expect((await response.json()).code).toBe('invalid_origin');
      expect(fetcher).not.toHaveBeenCalled();
    }
  });

  test('no account is 401 login_required and a broken session reader is 503 auth_unavailable', async () => {
    const signedOut = withSession(null);
    const res401 = await signedOut.send();
    expect(res401.status).toBe(401);
    expect((await res401.json()).code).toBe('login_required');
    expect(signedOut.fetcher).not.toHaveBeenCalled();

    const broken = proxySetup({ session: async () => { throw new Error('seal_key_unavailable'); } });
    const res503 = await broken.send();
    expect(res503.status).toBe(503);
    expect((await res503.json()).code).toBe('auth_unavailable');
    expect(broken.fetcher).not.toHaveBeenCalled();

    const unconnected = proxySetup();
    const resNoFn = await unconnected.send();
    expect(resNoFn.status).toBe(503);
    expect((await resNoFn.json()).code).toBe('auth_unavailable');
    expect(unconnected.fetcher).not.toHaveBeenCalled();
  });

  test('real session reader maps a bad GC_SESSION_KEY to 503', async () => {
    const cookie = await sealedCookie();
    const { fetcher, send } = proxySetup({ session: sessionSubject });
    const response = await send('/api/feedback', {
      method: 'POST',
      headers: { origin: 'https://app.test', 'content-type': 'application/json', cookie },
      body: '{}',
    }, { ...ENV, GC_SESSION_KEY: 'not-a-key' });
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe('auth_unavailable');
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('a verified account is signed as v2 and browser x-gc-subject is ignored', async () => {
    const cookie = await sealedCookie({ sub: 'sub_from_cookie' });
    const { fetcher, send } = proxySetup({ session: sessionSubject });
    const response = await send('/api/feedback', {
      method: 'POST',
      headers: {
        origin: 'https://app.test',
        'content-type': 'application/json',
        cookie,
        [PROOF_HEADERS.subject]: 'sub_from_browser',
        'cf-connecting-ip': '203.0.113.7',
      },
      body: '{}',
    });
    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://api.test/api/feedback');
    const headers = init.headers as Headers;
    expect(headers.get(PROOF_HEADERS.subject)).toBe('sub_from_cookie');
    expect(headers.get('cookie')).toBeNull();
    const verified = await verifyProof(SECRET, {
      method: 'POST', path: '/api/feedback', now: Number(headers.get(PROOF_HEADERS.timestamp)),
      getHeader: (name) => headers.get(name) ?? undefined,
    });
    expect(verified).toEqual({ clientIp: '203.0.113.7', clientHost: 'app.test', subject: 'sub_from_cookie' });
  });

  test('other routes keep v1 and still ignore a browser x-gc-subject header', async () => {
    const session = vi.fn(async () => 'sub_should_not_be_used');
    const { fetcher, send } = proxySetup({ session });
    const response = await send('/api/translate', {
      method: 'POST',
      headers: {
        origin: 'https://app.test',
        'content-type': 'application/json',
        [PROOF_HEADERS.subject]: 'sub_from_browser',
      },
      body: '{}',
    });
    expect(response.status).toBe(200);
    expect(session).not.toHaveBeenCalled();
    const headers = fetcher.mock.calls[0][1].headers as Headers;
    expect(headers.get(PROOF_HEADERS.subject)).toBeNull();
    const verified = await verifyProof(SECRET, {
      method: 'POST', path: '/api/translate', now: Number(headers.get(PROOF_HEADERS.timestamp)),
      getHeader: (name) => headers.get(name) ?? undefined,
    });
    expect(verified).toEqual({ clientIp: '', clientHost: 'app.test' });
  });
});

describe('server app login route and identity passing', () => {
  let server: Server | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  async function startApp() {
    const received: ApiRequest[] = [];
    const endpoint: Endpoint = {
      async run(request) {
        received.push(request);
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ subject: request.subject ?? null, clientHost: request.clientHost }),
        };
      },
    };
    const app = createApp({
      secret: SECRET,
      endpoints: new Map([['/api/feedback', endpoint]]),
      ready: () => true,
    });
    server = createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { origin, received };
  }

  test('a login route without a verified account is 401 before the endpoint runs', async () => {
    const { origin, received } = await startApp();
    const headers = await signProof(SECRET, {
      method: 'POST', path: '/api/feedback', clientIp: '203.0.113.1', clientHost: 'app.test',
      now: Date.now(),
    });
    const response = await fetch(`${origin}/api/feedback`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe('login_required');
    expect(received).toHaveLength(0);
  });

  test('verified subject and clientHost reach the endpoint through the proxy', async () => {
    const { origin, received } = await startApp();
    const proxy = createProxy({
      sessionSubject: async () => 'sub_proxy_1',
      fetcher: (input, init) => fetch(input, init),
    });
    const response = await proxy({
      env: { GC_API_ORIGIN: origin, GC_PROXY_SECRET: SECRET, GC_SESSION_KEY: SESSION_KEY },
      request: new Request('https://classroom.padiem.net/api/feedback', {
        method: 'POST',
        headers: { origin: 'https://classroom.padiem.net', 'content-type': 'application/json' },
        body: '{}',
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ subject: 'sub_proxy_1', clientHost: 'classroom.padiem.net' });
    expect(received).toHaveLength(1);
    expect(received[0].subject).toBe('sub_proxy_1');
    expect(received[0].clientHost).toBe('classroom.padiem.net');
    expect(received[0].headers[PROOF_HEADERS.subject]).toBeUndefined();
  });
});
