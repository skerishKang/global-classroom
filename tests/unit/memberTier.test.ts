// Member tier gate: proof v3, proxy signing, tier reading and the gate order.
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PROOF_HEADERS, signProof, verifyProof } from '../../functions/_lib/proof.js';
import { ROUTES, TIER_ROUTES } from '../../functions/_lib/routes.js';
import { createProxy } from '../../functions/_lib/proxy.js';
import { sessionIdentity } from '../../functions/_auth/subject.ts';
import { SESSION_PURPOSE, b64url, seal } from '../../functions/_auth/session';
import { createApp } from '../../server/app';
import { createMemberTier, TIER_HOSTS } from '../../server/memberTier';
import { createMembershipEndpoint, createTierGate, type SignedClient, type TierGate } from '../../server/tierGate';
import type { ApiRequest } from '../../server/handlers';

const SECRET = 'p'.repeat(40);
const SESSION_KEY = b64url(new Uint8Array(32).fill(3));
const KEY = 'r'.repeat(40);
const PROD = 'https://classroom.padiem.net';
const NOW = 1_800_000_000_000;

const hmac = (text: string) => createHmac('sha256', SECRET).update(text).digest('hex');
const sessionCookie = async (options: { sub?: string; persona?: string; expOffset?: number } = {}) => {
  const now = Math.floor(Date.now() / 1000);
  const payload: any = {
    v: 1,
    sub: options.sub ?? 'sub_member1',
    sid: 'sid-1',
    iat: now,
    exp: now + (options.expOffset ?? 600),
    name: 'Member', picture: '', email: '', emailVerified: false,
  };
  if (options.persona) payload.persona = { kid: options.persona };
  return `gc_session=${await seal(SESSION_KEY, SESSION_PURPOSE, payload)}`;
};

// ---------------------------------------------------------------------------
// A. proof v3
// ---------------------------------------------------------------------------

describe('proof v3 roles', () => {
  const base = { method: 'POST', path: '/api/translate', clientIp: '203.0.113.1', clientHost: 'classroom.padiem.net', now: NOW };

  test('v1 and v2 signatures are byte-for-byte what they were', async () => {
    const v1 = await signProof(SECRET, base);
    expect(v1[PROOF_HEADERS.signature]).toBe(hmac(`gc-proxy-v1\n${NOW}\nPOST\n/api/translate\n203.0.113.1\nclassroom.padiem.net`));
    expect(v1[PROOF_HEADERS.role]).toBeUndefined();

    const v2 = await signProof(SECRET, { ...base, subject: 'sub_member1' });
    expect(v2[PROOF_HEADERS.signature]).toBe(hmac(`gc-proxy-v2\n${NOW}\nPOST\n/api/translate\n203.0.113.1\nclassroom.padiem.net\nsub_member1`));

    const v3 = await signProof(SECRET, { ...base, subject: 'sub_member1', role: 'admin' });
    expect(v3[PROOF_HEADERS.signature]).toBe(hmac(`gc-proxy-v3\n${NOW}\nPOST\n/api/translate\n203.0.113.1\nclassroom.padiem.net\nsub_member1\nadmin`));
  });

  const verify = (headers: Record<string, string>) => verifyProof(SECRET, {
    method: base.method, path: base.path, now: NOW,
    getHeader: (name: string) => headers[name],
  });

  test('v1, v2 and v3 verify', async () => {
    expect(await verify(await signProof(SECRET, base))).toEqual({ clientIp: base.clientIp, clientHost: base.clientHost });
    expect(await verify(await signProof(SECRET, { ...base, subject: 'sub_member1' })))
      .toMatchObject({ subject: 'sub_member1' });
    expect(await verify(await signProof(SECRET, { ...base, subject: 'sub_member1', role: 'admin' })))
      .toMatchObject({ subject: 'sub_member1', role: 'admin' });
  });

  test('a forged role, a swapped role, or a role glued onto a v2 proof is rejected', async () => {
    const persona = await signProof(SECRET, { ...base, subject: 'sub_persona_0123456789abcdef01234567', role: 'persona:pk_0123456789abcdef' });
    // Swapping the role after signing changes the canonical text.
    expect(await verify({ ...persona, [PROOF_HEADERS.role]: 'admin' })).toBeNull();
    // A role attached to a signed v2 proof does not verify.
    const v2 = await signProof(SECRET, { ...base, subject: 'sub_member1' });
    expect(await verify({ ...v2, [PROOF_HEADERS.role]: 'admin' })).toBeNull();
    // A role without any subject is rejected.
    const v1 = await signProof(SECRET, base);
    expect(await verify({ ...v1, [PROOF_HEADERS.role]: 'admin' })).toBeNull();
    // A malformed role value is rejected.
    expect(await verify({ ...v2, [PROOF_HEADERS.role]: 'superuser' })).toBeNull();
  });

  test('roles only pair with their own account kind', async () => {
    await expect(signProof(SECRET, { ...base, subject: 'sub_member1', role: 'persona:pk_0123456789abcdef' })).rejects.toThrow();
    await expect(signProof(SECRET, { ...base, subject: 'sub_persona_0123456789abcdef01234567', role: 'admin' })).rejects.toThrow();
    await expect(signProof(SECRET, { ...base, role: 'admin' })).rejects.toThrow();

    // And the same pairing is enforced when verifying.
    const v3 = await signProof(SECRET, { ...base, subject: 'sub_member1', role: 'admin' });
    expect(await verify({ ...v3, [PROOF_HEADERS.subject]: 'sub_persona_0123456789abcdef01234567' })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// B. proxy signing
// ---------------------------------------------------------------------------

describe('proxy signs the signed-account routes', () => {
  const env = {
    GC_API_ORIGIN: 'https://api.test',
    GC_PROXY_SECRET: SECRET,
    GC_SESSION_KEY: SESSION_KEY,
    GC_ADMIN_SUBS: 'sub_admin1',
  };

  function capture() {
    const calls: any[] = [];
    const fetcher = vi.fn(async (_url: any, init: any) => {
      calls.push(init.headers);
      return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
    });
    const proxy = createProxy({ fetcher: fetcher as unknown as typeof fetch, sessionIdentity });
    const send = (url: string, headers: Record<string, string> = {}) => proxy({
      request: new Request(`${PROD}${url}`, {
        method: 'POST',
        headers: { origin: PROD, 'content-type': 'application/json', ...headers },
        body: '{}',
      }),
      env,
    });
    const last = () => calls[calls.length - 1] as Headers;
    return { send, last, calls };
  }

  test('a normal member is signed v2, an admin and a persona are signed v3', async () => {
    const { send, last } = capture();

    await send('/api/translate', { cookie: await sessionCookie() });
    expect(last().get(PROOF_HEADERS.subject)).toBe('sub_member1');
    expect(last().get(PROOF_HEADERS.role)).toBeNull();
    // v2 canonical: no role in the signature.
    expect(await verifyProof(SECRET, {
      method: 'POST', path: '/api/translate', now: Date.now(),
      getHeader: (name) => last().get(name) ?? undefined,
    })).toMatchObject({ subject: 'sub_member1' });

    await send('/api/translate', { cookie: await sessionCookie({ sub: 'sub_admin1' }) });
    expect(last().get(PROOF_HEADERS.role)).toBe('admin');

    await send('/api/translate', { cookie: await sessionCookie({ sub: 'sub_persona_0123456789abcdef01234567', persona: 'pk_0123456789abcdef' }) });
    expect(last().get(PROOF_HEADERS.role)).toBe('persona:pk_0123456789abcdef');

    // /api/membership is signed the same way.
    await send('/api/membership', { cookie: await sessionCookie() });
    expect(last().get(PROOF_HEADERS.subject)).toBe('sub_member1');
  });

  test('no origin, another origin, no cookie or an expired cookie signs v1', async () => {
    const calls: any[] = [];
    const fetcher = vi.fn(async (_url: any, init: any) => {
      calls.push(init.headers);
      return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
    });
    const proxy = createProxy({ fetcher: fetcher as unknown as typeof fetch, sessionIdentity });
    const cookie = await sessionCookie();
    const expired = await sessionCookie({ expOffset: -10 });
    const variants: Array<Record<string, string>> = [
      { cookie },
      { cookie, origin: 'https://evil.test' },
      {},
      { cookie: expired, origin: PROD },
    ];
    for (const headers of variants) {
      await proxy({
        request: new Request(`${PROD}/api/translate`, { method: 'POST', headers, body: '{}' }),
        env,
      });
      const sent = calls[calls.length - 1] as Headers;
      expect(sent.get(PROOF_HEADERS.subject), JSON.stringify(headers)).toBeNull();
      expect(sent.get(PROOF_HEADERS.role), JSON.stringify(headers)).toBeNull();
    }
  });

  test('browser-supplied x-gc-* headers are dropped', async () => {
    const { send, last } = capture();
    await send('/api/translate', {
      cookie: await sessionCookie({ sub: 'sub_admin1' }),
      [PROOF_HEADERS.role]: 'persona:pk_0123456789abcdef',
      [PROOF_HEADERS.subject]: 'sub_persona_0123456789abcdef01234567',
      [PROOF_HEADERS.signature]: 'f'.repeat(64),
    });
    expect(last().get(PROOF_HEADERS.subject)).toBe('sub_admin1');
    expect(last().get(PROOF_HEADERS.role)).toBe('admin');
  });

  test('feedback keeps its own login path (v2 without a role, persona included)', async () => {
    const calls: any[] = [];
    const fetcher = vi.fn(async (_url: any, init: any) => {
      calls.push(init.headers);
      return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
    });
    const proxy = createProxy({ fetcher: fetcher as unknown as typeof fetch, sessionSubject: async (request: Request) => {
      const token = /gc_session=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1];
      return token ? 'sub_persona_0123456789abcdef01234567' : null;
    } });
    const send = (url: string, headers: Record<string, string> = {}) => proxy({
      request: new Request(`${PROD}${url}`, { method: 'POST', headers: { origin: PROD, ...headers }, body: '{}' }),
      env,
    });
    const last = () => calls[calls.length - 1] as Headers;
    await send('/api/feedback', { cookie: await sessionCookie({ sub: 'sub_persona_0123456789abcdef01234567', persona: 'pk_0123456789abcdef' }) });
    expect(last().get(PROOF_HEADERS.subject)).toBe('sub_persona_0123456789abcdef01234567');
    expect(last().get(PROOF_HEADERS.role)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// C. tier reading
// ---------------------------------------------------------------------------

describe('member tier reading', () => {
  const okTier = (tier: string) => new Response(JSON.stringify({ ok: true, tier }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });

  test('the request shape is fixed, and only the two hosts ask', async () => {
    const fetcher = vi.fn(async () => okTier('plus'));
    const tier = createMemberTier({ fetcher: fetcher as unknown as typeof fetch, now: () => NOW, key: KEY });
    expect(await tier.lookup('sub_member1', 'classroom.padiem.net')).toBe('plus');
    const [, init] = fetcher.mock.calls[0] as any[];
    expect((init as any).body).toBe(JSON.stringify({ account_id: 'sub_member1' }));
    expect((init as any).redirect).toBe('manual');
    const headers = (init as any).headers;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['X-Padiem-Tier-Read-Key']).toBe(KEY);
    expect(Object.keys(headers).sort()).toEqual(['Content-Type', 'X-Padiem-Tier-Read-Key']);

    expect(await tier.lookup('sub_member2', 'evil.test')).toBe('free');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(TIER_HOSTS).toContain('global-classroom-8ff.pages.dev');
  });

  test('no key or a short key never asks and cannot confirm', async () => {
    const fetcher = vi.fn(async () => okTier('plus'));
    for (const key of ['', 'short']) {
      const tier = createMemberTier({ fetcher: fetcher as unknown as typeof fetch, now: () => NOW, key });
      expect(await tier.lookup('sub_member1', 'classroom.padiem.net')).toBeNull();
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('the answer is remembered for 60 seconds, then refreshed', async () => {
    let current = NOW;
    let answer = 'plus';
    const fetcher = vi.fn(async () => okTier(answer));
    const tier = createMemberTier({ fetcher: fetcher as unknown as typeof fetch, now: () => current, key: KEY });

    expect(await tier.lookup('sub_member1', 'classroom.padiem.net')).toBe('plus');
    current += 59_000;
    expect(await tier.lookup('sub_member1', 'classroom.padiem.net')).toBe('plus');
    expect(fetcher).toHaveBeenCalledTimes(1);

    current += 2_000;
    answer = 'free';
    expect(await tier.lookup('sub_member1', 'classroom.padiem.net')).toBe('free');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test('concurrent lookups for one account ask once', async () => {
    let release: (value: Response) => void = () => {};
    const fetcher = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; }));
    const tier = createMemberTier({ fetcher: fetcher as unknown as typeof fetch, now: () => NOW, key: KEY });
    const pending = [tier.lookup('sub_member1', 'classroom.padiem.net'), tier.lookup('sub_member1', 'classroom.padiem.net')];
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledTimes(1);
    release(okTier('pro'));
    expect(await Promise.all(pending)).toEqual(['pro', 'pro']);
  });

  test('a failure reuses the last known tier and skips a retry for 5 seconds', async () => {
    let current = NOW;
    let fail = false;
    const fetcher = vi.fn(async () => (fail ? new Response('{}', { status: 500 }) : okTier('plus')));
    const tier = createMemberTier({ fetcher: fetcher as unknown as typeof fetch, now: () => current, key: KEY });

    expect(await tier.lookup('sub_member1', 'classroom.padiem.net')).toBe('plus');
    fail = true;
    current += 60_000;
    expect(await tier.lookup('sub_member1', 'classroom.padiem.net')).toBe('plus');
    expect(fetcher).toHaveBeenCalledTimes(2);
    // Inside the 5s skip: no new call, still the stale value.
    current += 1_000;
    expect(await tier.lookup('sub_member1', 'classroom.padiem.net')).toBe('plus');
    expect(fetcher).toHaveBeenCalledTimes(2);

    // A fresh failure with no earlier value cannot confirm.
    expect(await tier.lookup('sub_other', 'classroom.padiem.net')).toBeNull();
  });

  test('odd answers and non-200 responses cannot confirm', async () => {
    for (const reply of [
      new Response(JSON.stringify({ ok: true, tier: 'gold' }), { status: 200 }),
      new Response(JSON.stringify({ ok: false, tier: 'plus' }), { status: 200 }),
      new Response('not json', { status: 200 }),
      new Response(JSON.stringify({ ok: true, tier: 'plus' }), { status: 302 }),
      new Response(JSON.stringify({ ok: true, tier: 'plus', pad: 'x'.repeat(5000) }), { status: 200 }),
    ]) {
      const tier = createMemberTier({ fetcher: (async () => reply.clone()) as unknown as typeof fetch, now: () => NOW, key: KEY });
      expect(await tier.lookup('sub_member1', 'classroom.padiem.net')).toBeNull();
    }
  });

  test('a lookup that takes longer than 3 seconds is abandoned', async () => {
    const fetcher = vi.fn((_url: any, init: any) => new Promise<Response>((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    const tier = createMemberTier({ fetcher: fetcher as unknown as typeof fetch, now: () => NOW, key: KEY });
    const started = Date.now();
    expect(await tier.lookup('sub_member1', 'classroom.padiem.net')).toBeNull();
    expect(Date.now() - started).toBeGreaterThanOrEqual(2900);
    expect(Date.now() - started).toBeLessThan(5000);
  }, 10000);

  test('logs carry only a failure kind and at most one line a minute', async () => {
    let current = NOW;
    const lines: string[] = [];
    const fetcher = vi.fn(async () => new Response('{}', { status: 500 }));
    const tier = createMemberTier({
      fetcher: fetcher as unknown as typeof fetch, now: () => current, key: KEY, log: (line) => lines.push(line),
    });
    await tier.lookup('sub_member_secret_123', 'classroom.padiem.net');
    current += 1_000;
    await tier.lookup('sub_member_secret_456', 'classroom.padiem.net');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('status_500');
    expect(lines[0]).not.toContain('sub_member');
    expect(lines[0]).not.toContain(KEY);
  });
});

// ---------------------------------------------------------------------------
// D. the gate itself
// ---------------------------------------------------------------------------

describe('the tier gate order', () => {
  const personaKid = 'pk_0123456789abcdef';
  const personaSub = 'sub_persona_0123456789abcdef01234567';
  let activePersona = true;
  const tierOf = vi.fn(async (account: string) => (account === 'sub_free1' ? 'free' : account === 'sub_plus1' ? 'plus' : account === 'sub_pro1' ? 'pro' : account === 'sub_max1' ? 'max' : null));
  const gate = (): TierGate => createTierGate({
    enabled: true,
    tierOf: (account) => tierOf(account),
    personaActive: (kid, sub) => activePersona && kid === personaKid && sub === personaSub,
  });

  beforeEach(() => { activePersona = true; tierOf.mockClear(); });

  test.each([
    ['guest', { clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net' }, false, 401, 'login_required'],
    ['free member', { clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net', subject: 'sub_free1' }, false, 403, 'own_key_required'],
    ['plus member', { clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net', subject: 'sub_plus1' }, false, null, null],
    ['pro member', { clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net', subject: 'sub_pro1' }, false, null, null],
    ['max member', { clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net', subject: 'sub_max1' }, false, null, null],
    ['admin', { clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net', subject: 'sub_admin1', role: 'admin' }, false, null, null],
    ['persona', { clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net', subject: personaSub, role: `persona:${personaKid}` }, false, null, null],
    ['own key without a session', { clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net' }, true, 401, 'login_required'],
    ['own key on a free account', { clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net', subject: 'sub_free1' }, true, null, null],
    ['unknown tier', { clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net', subject: 'sub_other' }, false, 503, 'member_check_failed'],
  ] as const)('%s → %s', async (_name, client, hasKey, status, code) => {
    const refusal = await gate().refuse(client as SignedClient, hasKey);
    if (status === null) expect(refusal).toBeNull();
    else expect(refusal).toMatchObject({ status, code });
  });

  test('own key skips the tier lookup entirely', async () => {
    await gate().refuse({ clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net', subject: 'sub_free1' }, true);
    expect(tierOf).not.toHaveBeenCalled();
  });

  test('a revoked persona is refused with login_required', async () => {
    activePersona = false;
    expect(await gate().refuse({ clientIp: '1.1.1.1', clientHost: 'classroom.padiem.net', subject: personaSub, role: `persona:${personaKid}` }, false))
      .toMatchObject({ status: 401, code: 'login_required' });
  });

  test('membership answers from the tier only (a personal key changes nothing)', async () => {
    const off = createTierGate({ enabled: false, tierOf, personaActive: () => true });
    expect(await off.membership({ clientIp: '', clientHost: 'classroom.padiem.net' })).toEqual({ gate: false });

    const on = gate();
    const base = { clientIp: '', clientHost: 'classroom.padiem.net' };
    expect(await on.membership(base)).toEqual({ gate: true, signedIn: false, access: 'unknown', tier: null });
    expect(await on.membership({ ...base, subject: 'sub_free1' }))
      .toEqual({ gate: true, signedIn: true, access: 'own_key', tier: 'free' });
    expect(await on.membership({ ...base, subject: 'sub_plus1' }))
      .toEqual({ gate: true, signedIn: true, access: 'shared', tier: 'plus' });
    expect(await on.membership({ ...base, subject: 'sub_max1' }))
      .toEqual({ gate: true, signedIn: true, access: 'shared', tier: 'max' });
    expect(await on.membership({ ...base, subject: 'sub_admin1', role: 'admin' }))
      .toEqual({ gate: true, signedIn: true, access: 'shared', tier: 'admin' });
    expect(await on.membership({ ...base, subject: personaSub, role: `persona:${personaKid}` }))
      .toEqual({ gate: true, signedIn: true, access: 'shared', tier: 'max' });
    // Unknown tier.
    expect(await on.membership({ ...base, subject: 'sub_other' }))
      .toEqual({ gate: true, signedIn: true, access: 'unknown', tier: null });
  });

  test('a revoked persona and a persona account without a role are answered as signed out', async () => {
    const on = gate();
    const base = { clientIp: '', clientHost: 'classroom.padiem.net' };
    activePersona = false;
    expect(await on.membership({ ...base, subject: personaSub, role: `persona:${personaKid}` }))
      .toEqual({ gate: true, signedIn: false, access: 'unknown', tier: null });
    activePersona = true;

    tierOf.mockClear();
    expect(await on.membership({ ...base, subject: personaSub }))
      .toEqual({ gate: true, signedIn: false, access: 'unknown', tier: null });
    expect(tierOf).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The connected path: Pages proxy → API server
// ---------------------------------------------------------------------------

describe('Pages proxy to API server with the gate on', () => {
  let server: Server;
  let origin = '';
  const personaKid = 'pk_0123456789abcdef';
  const personaSub = 'sub_persona_0123456789abcdef01234567';
  let activePersona = true;
  const called: string[] = [];

  async function start(gateOn: boolean) {
    const tierOf = async (account: string) => (account === 'sub_free1' ? 'free' : account === 'sub_plus1' ? 'plus' : null);
    const tierGate = createTierGate({
      enabled: gateOn,
      tierOf,
      personaActive: (kid, sub) => activePersona && kid === personaKid && sub === personaSub,
    });
    const endpoints: any = new Map<string, any>();
    for (const path of TIER_ROUTES as readonly string[]) {
      endpoints.set(path, {
        run: async (request: ApiRequest) => {
          called.push(path);
          return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ok: true, subject: request.subject ?? null }) };
        },
      });
    }
    endpoints.set('/api/membership', createMembershipEndpoint(tierGate));
    server = createServer(createApp({ secret: SECRET, endpoints, ready: () => true, tierGate }));
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async function stop() {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
  }

  const proxy = createProxy({ sessionIdentity: undefined as any, fetcher: (input, init) => fetch(input, init) });
  const liveProxy = createProxy({ sessionIdentity, fetcher: (input, init) => fetch(input, init) });
  let env: Record<string, string>;
  const currentEnv = (): Record<string, string> => ({
    GC_API_ORIGIN: origin,
    GC_PROXY_SECRET: SECRET,
      GC_SESSION_KEY: SESSION_KEY,
    GC_ADMIN_SUBS: 'sub_admin1',
  });
  const send = async (url: string, headers: Record<string, string> = {}) => liveProxy({
    request: new Request(`${PROD}${url}`, {
      method: 'POST',
      headers: { origin: PROD, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ text: 'hello' }),
    }),
    env: currentEnv(),
  });

  beforeEach(() => {
    called.length = 0;
    activePersona = true;
  });
  afterEach(async () => { await stop(); });

  test('every gated route follows the same rules when the gate is on', async () => {
    await start(true);
    for (const path of TIER_ROUTES) {
      called.length = 0;
      // guest
      expect((await send(path)).status, `${path} guest`).toBe(401);
      // free member
      expect((await send(path, { cookie: await sessionCookie({ sub: 'sub_free1' }) })).status, `${path} free`).toBe(403);
      // plus member
      expect((await send(path, { cookie: await sessionCookie({ sub: 'sub_plus1' }) })).status, `${path} plus`).toBe(200);
      // admin
      expect((await send(path, { cookie: await sessionCookie({ sub: 'sub_admin1' }) })).status, `${path} admin`).toBe(200);
      // persona
      expect((await send(path, { cookie: await sessionCookie({ sub: personaSub, persona: personaKid }) })).status, `${path} persona`).toBe(200);
      // persona revoked
      activePersona = false;
      expect((await send(path, { cookie: await sessionCookie({ sub: personaSub, persona: personaKid }) })).status, `${path} revoked`).toBe(401);
      activePersona = true;
      // own key on a free account: step 3 passes without asking the tier
      expect((await send(path, { cookie: await sessionCookie({ sub: 'sub_free1' }), 'x-user-api-key': 'fake-user-key' })).status, `${path} own key`).toBe(200);
      // own key without any session is still rule 1
      expect((await send(path, { 'x-user-api-key': 'fake-user-key' })).status, `${path} guest key`).toBe(401);
    }
  });

  test('a blocked request never reaches the AI endpoint', async () => {
    await start(true);
    const route = TIER_ROUTES.find((p: string) => p === '/api/translate')!;
    called.length = 0;
    expect((await send(route)).status).toBe(401);
    expect((await send(route, { cookie: await sessionCookie({ sub: 'sub_free1' }) })).status).toBe(403);
    expect(called).toEqual([]);
  });

  test('with the gate off every AI route behaves as before, guest and member alike', async () => {
    await start(false);
    for (const path of TIER_ROUTES) {
      expect((await send(path)).status, `${path} guest`).toBe(200);
      expect((await send(path, { cookie: await sessionCookie({ sub: 'sub_free1' }) })).status, `${path} member`).toBe(200);
    }
    const membership = await (await send('/api/membership')).json();
    expect(membership).toEqual({ gate: false });
  });

  test('an expired cookie is signed v1 and refused as a guest', async () => {
    await start(true);
    expect((await send('/api/translate', { cookie: await sessionCookie({ sub: 'sub_plus1', expOffset: -5 }) })).status).toBe(401);
  });

  test('membership reports the caller state on the connected path', async () => {
    await start(true);
    expect(await (await send('/api/membership', { cookie: await sessionCookie({ sub: 'sub_free1' }) })).json())
      .toEqual({ gate: true, signedIn: true, tier: 'free', access: 'own_key' });
    // A personal key on a free account does not change the answer.
    expect(await (await send('/api/membership', { cookie: await sessionCookie({ sub: 'sub_free1' }), 'x-user-api-key': '«FREEPI_SECRET:SECRET_836»' })).json())
      .toEqual({ gate: true, signedIn: true, tier: 'free', access: 'own_key' });
    expect(await (await send('/api/membership', { cookie: await sessionCookie({ sub: 'sub_plus1' }) })).json())
      .toEqual({ gate: true, signedIn: true, tier: 'plus', access: 'shared' });
    expect(await (await send('/api/membership', { cookie: await sessionCookie({ sub: personaSub, persona: personaKid }) })).json())
      .toEqual({ gate: true, signedIn: true, tier: 'max', access: 'shared' });
    // Revoked persona looks exactly like a guest.
    activePersona = false;
    expect(await (await send('/api/membership', { cookie: await sessionCookie({ sub: personaSub, persona: personaKid }) })).json())
      .toEqual({ gate: true, signedIn: false, tier: null, access: 'unknown' });
    activePersona = true;
    // A guest with a key still has no tier: signed out.
    expect(await (await send('/api/membership', { 'x-user-api-key': '«FREEPI_SECRET:SECRET_836»' })).json())
      .toEqual({ gate: true, signedIn: false, tier: null, access: 'unknown' });
  });

  test('the gate runs before the per-minute window: refused calls do not use it up', async () => {
    activePersona = true;
    const tierGate = createTierGate({ enabled: true, tierOf: async () => 'free', personaActive: () => true });
    const runs: string[] = [];
    const endpoints: any = new Map([['/api/transcribe-file', {
      rateLimit: { windowSize: 60, windowLimit: 2 },
      run: async () => { runs.push('x'); return { status: 200, headers: { 'content-type': 'application/json' }, body: '{}' }; },
    }]]);
    server = createServer(createApp({ secret: SECRET, endpoints, ready: () => true, tierGate }));
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    for (let i = 0; i < 4; i += 1) {
      expect((await send('/api/transcribe-file', { cookie: await sessionCookie({ sub: 'sub_free1' }) })).status).toBe(403);
    }
    expect(runs).toEqual([]);
    // The two allowed requests still get their shared window.
    const withKey = { cookie: await sessionCookie({ sub: 'sub_free1' }), 'x-user-api-key': 'test-key-1' };
    expect((await send('/api/transcribe-file', withKey)).status).toBe(200);
    expect((await send('/api/transcribe-file', { ...withKey, 'x-user-api-key': 'test-key-2' })).status).toBe(200);
    expect(runs).toHaveLength(2);
  });
});

describe('routes table', () => {
  test('/api/membership is a route, and the tier list excludes the non-AI paths', () => {
    expect(ROUTES.has('/api/membership')).toBe(true);
    expect(TIER_ROUTES).not.toContain('/api/feedback');
    expect(TIER_ROUTES).not.toContain('/api/transcribe-accounts');
    expect(TIER_ROUTES).not.toContain('/api/membership');
    expect(TIER_ROUTES).toContain('/api/translate');
  });
});
