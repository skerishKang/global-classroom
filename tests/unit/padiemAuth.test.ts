import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequest } from '../../functions/auth/[[path]].js';
import { createAuthHandler } from '../../functions/_auth/handler';
import { b64url, fromB64url, parseCookies, safeEqual, seal, subjectRef, unseal } from '../../functions/_auth/session';
import { CALLBACK_URIS, PADIEM_ISSUER, extractProfile, isAdminSub, parseAdminSubs, pkceChallenge, validNext } from '../../functions/_auth/padiem';

const PROD = 'https://global-classroom-8ff.pages.dev';
const DOMAIN = 'https://classroom.padiem.net';
const PREVIEW = 'https://auth-preview.global-classroom-8ff.pages.dev';
const ACCOUNT = 'sub_testaccount1';
const enc = new TextEncoder();

const json64 = (value: unknown) => b64url(enc.encode(JSON.stringify(value)));
const pair = () => crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;

async function sign(privateKey: CryptoKey, header: object, payload: object) {
  const input = `${json64(header)}.${json64(payload)}`;
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, enc.encode(input));
  return `${input}.${b64url(signature)}`;
}

/** A fake padiem-auth: real ES256 keys on both sides, real PKCE and client-assertion checks. */
async function makeWorld() {
  const client = await pair();
  const issuer = await pair();
  const rogue = await pair();
  const clientPrivateJwk = await crypto.subtle.exportKey('jwk', client.privateKey);
  const issuerPublicJwk = { ...(await crypto.subtle.exportKey('jwk', issuer.publicKey)), kid: 'issuer-1', alg: 'ES256', use: 'sig' };
  const stateKey = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const sessionKey = b64url(crypto.getRandomValues(new Uint8Array(32)));

  const world: any = {
    now: 1_800_000_000,
    env: {
      GC_AUTH_CLIENT_PRIVATE_JWK: JSON.stringify(clientPrivateJwk),
      GC_AUTH_CLIENT_KID: 'gc-client-1',
      GC_AUTH_STATE_KEY: stateKey,
      GC_SESSION_KEY: sessionKey,
    } as Record<string, string>,
    clientPrivateD: (clientPrivateJwk as any).d as string,
    stateKey,
    sessionKey,
    account: ACCOUNT,
    profile: { name: 'Test User', picture: 'https://img.example/p.png', email: 'tester@example.test', email_verified: true } as any,
    tokenCalls: [] as any[],
    logoutCalls: [] as any[],
    jtis: new Set<string>(),
    code: 'code-1',
    codeUsed: false,
    challenge: '',
    redirect: '',
    validRefresh: new Set<string>(),
    refreshCounter: 0,
    issuedAccess: [] as string[],
    accessClaims: {} as Record<string, unknown>,
    accessHeader: {} as Record<string, unknown>,
    signWith: issuer.privateKey,
    rogueKey: rogue.privateKey,
    logoutFails: false,
    tokenDown: false,
    omitRefresh: false,
    omitProfile: false,
    refreshSubject: null as string | null,
  };

  async function accessToken(account = world.account) {
    const iat = world.now;
    const claims = { iss: PADIEM_ISSUER, aud: 'global-classroom', sub: 'opaque-subject', account_id: account, sid: 'sid-1', token_use: 'access', iat, exp: iat + 900, ...world.accessClaims };
    const token = await sign(world.signWith, { alg: 'ES256', typ: 'JWT', kid: 'issuer-1', ...world.accessHeader }, claims);
    world.issuedAccess.push(token);
    return token;
  }

  async function checkAssertion(form: URLSearchParams) {
    expect(form.get('client_id')).toBe('global-classroom');
    expect(form.get('client_assertion_type')).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    expect(form.has('client_secret')).toBe(false);
    const [h, p, s] = String(form.get('client_assertion')).split('.');
    const head = JSON.parse(new TextDecoder().decode(fromB64url(h)));
    const claims = JSON.parse(new TextDecoder().decode(fromB64url(p)));
    expect(head).toEqual({ alg: 'ES256', kid: 'gc-client-1' });
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, client.publicKey, fromB64url(s) as BufferSource, enc.encode(`${h}.${p}`))).toBe(true);
    expect(claims.iss).toBe('global-classroom');
    expect(claims.sub).toBe('global-classroom');
    expect(claims.aud).toBe(`${PADIEM_ISSUER}/token`);
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(120);
    expect(claims.iat).toBe(world.now);
    expect(world.jtis.has(claims.jti)).toBe(false);
    world.jtis.add(claims.jti);
  }

  const fetcher = vi.fn(async (input: any, init: any = {}) => {
    const url = String(input);
    if (url === `${PADIEM_ISSUER}/.well-known/jwks.json`) return Response.json({ keys: [issuerPublicJwk] });
    if (init.redirect !== 'manual') throw new Error('every upstream call must use redirect: manual');
    if (url === `${PADIEM_ISSUER}/logout`) {
      const form = new URLSearchParams(init.body);
      await checkAssertion(form);
      world.logoutCalls.push({ refresh: form.get('refresh_token') });
      return world.logoutFails ? new Response('nope', { status: 500 }) : new Response(null, { status: 200 });
    }
    if (url !== `${PADIEM_ISSUER}/token`) throw new Error(`unexpected upstream url ${url}`);
    if (world.tokenDown) throw new TypeError('network down');
    const form = new URLSearchParams(init.body);
    await checkAssertion(form);
    world.tokenCalls.push(Object.fromEntries(form.entries()));
    if (form.get('grant_type') === 'authorization_code') {
      const ok = !world.codeUsed && form.get('code') === world.code && form.get('redirect_uri') === world.redirect &&
        (await pkceChallenge(String(form.get('code_verifier')))) === world.challenge;
      world.codeUsed = true;
      if (!ok) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    } else if (form.get('grant_type') === 'refresh_token') {
      const presented = String(form.get('refresh_token'));
      if (!world.validRefresh.delete(presented)) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    } else {
      return Response.json({ error: 'unsupported_grant_type' }, { status: 400 });
    }
    const account = form.get('grant_type') === 'refresh_token' && world.refreshSubject ? world.refreshSubject : world.account;
    const body: any = { access_token: await accessToken(account) };
    if (!world.omitRefresh) {
      world.refreshCounter += 1;
      body.refresh_token = `rt-secret-${world.refreshCounter}`;
      world.validRefresh.add(body.refresh_token);
    }
    if (!world.omitProfile) body.profile = world.profile;
    return Response.json(body);
  });

  world.fetcher = fetcher;
  world.handler = createAuthHandler({ env: (name: string) => world.env[name] ?? '', fetcher: fetcher as any, now: () => world.now });
  return world;
}

type Jar = Record<string, string>;
const setCookies = (r: Response) => r.headers.getSetCookie();
function jarFrom(r: Response, prev: Jar = {}): Jar {
  const jar = { ...prev };
  for (const line of setCookies(r)) {
    const [kv, ...attrs] = line.split('; ');
    const i = kv.indexOf('=');
    if (attrs.includes('Max-Age=0')) delete jar[kv.slice(0, i)];
    else jar[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return jar;
}
const header = (jar: Jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
const get = (world: any, url: string, jar: Jar = {}) => world.handler(new Request(url, { headers: jar && Object.keys(jar).length ? { cookie: header(jar) } : {} }));

async function startFlow(world: any, origin = PROD, next?: string) {
  const query = next === undefined ? '' : `?next=${encodeURIComponent(next)}`;
  const start: Response = await get(world, `${origin}/auth/login${query}`);
  const target = new URL(start.headers.get('location')!);
  world.challenge = target.searchParams.get('code_challenge');
  world.redirect = target.searchParams.get('redirect_uri');
  return { start, target, jar: jarFrom(start), state: target.searchParams.get('state')!, origin };
}
const finish = (world: any, flow: any, extra = '') =>
  get(world, `${flow.origin}/auth/callback?code=${world.code}&state=${flow.state}${extra}`, flow.jar);

async function signedIn(world: any) {
  const flow = await startFlow(world);
  const done: Response = await finish(world, flow);
  return { jar: jarFrom(done, flow.jar), done };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

describe('sign-in start (/auth/login)', () => {
  it('redirects to PADIEM with state + PKCE S256 and the exact registered callback', async () => {
    const world = await makeWorld();
    const { start, target, state } = await startFlow(world);
    expect(start.status).toBe(302);
    expect(target.origin + target.pathname).toBe(`${PADIEM_ISSUER}/login`);
    expect(target.searchParams.get('client_id')).toBe('global-classroom');
    expect(target.searchParams.get('redirect_uri')).toBe(`${PROD}/auth/callback`);
    expect(target.searchParams.get('code_challenge_method')).toBe('S256');
    expect(target.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(start.headers.get('cache-control')).toBe('no-store');
  });

  it('keeps state and verifier in a sealed HttpOnly cookie, never in the clear', async () => {
    const world = await makeWorld();
    const { start, state } = await startFlow(world);
    const [line] = setCookies(start);
    expect(line).toMatch(/^gc_auth_state=/);
    expect(line).toContain('HttpOnly');
    expect(line).toContain('Secure');
    expect(line).toContain('SameSite=Lax');
    expect(line).toContain('Path=/auth');
    expect(line).toContain('Max-Age=600');
    expect(line).not.toContain(state);
  });

  it('allows exactly the three registered callbacks, each on its own origin', async () => {
    expect(CALLBACK_URIS).toEqual([PROD, DOMAIN, PREVIEW].map((origin) => `${origin}/auth/callback`));
    for (const origin of [PROD, DOMAIN, PREVIEW]) {
      const world = await makeWorld();
      const flow = await startFlow(world, origin);
      expect(flow.target.searchParams.get('redirect_uri')).toBe(`${origin}/auth/callback`);
      expect((await finish(world, flow) as Response).headers.get('location')).toBe(`${origin}/`);
    }
  });

  it('cannot be pointed at another callback by the request', async () => {
    const world = await makeWorld();
    const response: Response = await world.handler(new Request(`${PROD}/auth/login?redirect_uri=https://evil.example/auth/callback`, {
      headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example', origin: 'https://evil.example', referer: 'https://evil.example/' },
    }));
    expect(new URL(response.headers.get('location')!).searchParams.getAll('redirect_uri')).toEqual([`${PROD}/auth/callback`]);
  });

  it.each([
    'http://localhost:5180',
    'http://127.0.0.1:8888',
    'https://global-classroom.pages.dev',
    'https://cf-pages.global-classroom-8ff.pages.dev',
    'https://0a1b2c3d.global-classroom-8ff.pages.dev',
    'https://global-classroom-8ff.pages.dev.evil.example',
    'https://evil-global-classroom-8ff.pages.dev',
    'https://classroom.padiem.net:8443',
    'http://classroom.padiem.net',
    'https://7-global-classroom.netlify.app',
  ])('answers 400 on an unregistered origin (%s) without contacting PADIEM or setting cookies', async (origin) => {
    const world = await makeWorld();
    const flow = await startFlow(world);
    for (const path of ['/auth/login', `/auth/callback?code=${world.code}&state=${flow.state}`]) {
      const response: Response = await get(world, `${origin}${path}`, flow.jar);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'origin_not_registered' });
      expect(response.headers.get('location')).toBeNull();
      expect(setCookies(response)).toEqual([]);
    }
    expect(world.fetcher).not.toHaveBeenCalled();
  });

  it('only accepts known return targets (no open redirect)', async () => {
    expect(validNext('/interview')).toBe('/interview');
    for (const bad of ['//evil.example', 'https://evil.example', '/\\evil.example', '/anything', '/interview/../x', 'javascript:alert(1)', '', undefined, null, 5]) {
      expect(validNext(bad)).toBe('/');
    }
    const world = await makeWorld();
    const flow = await startFlow(world, PROD, '/interview');
    const done: Response = await finish(world, flow);
    expect(done.headers.get('location')).toBe(`${PROD}/interview`);
    const world2 = await makeWorld();
    const flow2 = await startFlow(world2, PROD, '//evil.example');
    expect((await finish(world2, flow2) as Response).headers.get('location')).toBe(`${PROD}/`);
  });

  it('fails closed (redirect, no throw) when the server is not configured', async () => {
    const world = await makeWorld();
    world.env.GC_AUTH_STATE_KEY = '';
    const response: Response = await get(world, `${PROD}/auth/login`);
    expect(response.headers.get('location')).toBe(`${PROD}/?login_error=unavailable`);
    expect(setCookies(response)).toEqual([]);
  });
});

describe('callback (/auth/callback)', () => {
  it('exchanges the one-time code on the server with PKCE + private_key_jwt and issues gc_session', async () => {
    const world = await makeWorld();
    const flow = await startFlow(world);
    const done: Response = await finish(world, flow);
    expect(done.status).toBe(302);
    expect(done.headers.get('location')).toBe(`${PROD}/`);
    expect(world.tokenCalls).toHaveLength(1);
    expect(world.tokenCalls[0]).toMatchObject({ grant_type: 'authorization_code', code: 'code-1', redirect_uri: `${PROD}/auth/callback` });
    expect(world.tokenCalls[0].code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const lines = setCookies(done);
    const session = lines.find((l) => l.startsWith('gc_session='))!;
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/;', 'Max-Age=900']) expect(session).toContain(attr);
    const refresh = lines.find((l) => l.startsWith('gc_refresh='))!;
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/auth']) expect(refresh).toContain(attr);
    expect(lines.find((l) => l.startsWith('gc_auth_state='))).toContain('Max-Age=0');
    // The session is sealed: no token, subject or profile is readable from the cookie.
    for (const line of lines) {
      for (const secret of ['rt-secret-1', ACCOUNT, 'tester@example.test', world.issuedAccess[0]]) expect(line).not.toContain(secret);
    }
  });

  it('never hands a token to the browser', async () => {
    const world = await makeWorld();
    const { jar, done } = await signedIn(world);
    const me: Response = await get(world, `${PROD}/auth/me`, jar);
    const everything = [done.headers.get('location'), await me.text(), ...setCookies(done)].join('\n');
    expect(everything).not.toContain(world.issuedAccess[0]);
    expect(everything).not.toContain('rt-secret-1');
  });

  it.each([
    ['missing state cookie', (flow: any) => ({ ...flow, jar: {} })],
    ['wrong state value', (flow: any) => ({ ...flow, state: 'x'.repeat(43) })],
    ['tampered state cookie', (flow: any) => {
      const cookie: string = flow.jar.gc_auth_state;
      const middle = Math.floor(cookie.length / 2);
      const replacement = cookie[middle] === 'A' ? 'B' : 'A';
      return { ...flow, jar: { gc_auth_state: cookie.slice(0, middle) + replacement + cookie.slice(middle + 1) } };
    }],
  ])('rejects %s without any token exchange', async (_name, mutate) => {
    const world = await makeWorld();
    const flow = mutate(await startFlow(world));
    const response: Response = await finish(world, flow);
    expect(response.headers.get('location')).toBe(`${PROD}/?login_error=invalid_state`);
    expect(setCookies(response).some((l) => l.startsWith('gc_session='))).toBe(false);
    expect(world.tokenCalls).toHaveLength(0);
  });

  it('rejects an expired state', async () => {
    const world = await makeWorld();
    const flow = await startFlow(world);
    world.now += 601;
    const response: Response = await finish(world, flow);
    expect(response.headers.get('location')).toBe(`${PROD}/?login_error=invalid_state`);
    expect(world.tokenCalls).toHaveLength(0);
  });

  it('rejects a state that was created for a different registered origin', async () => {
    const world = await makeWorld();
    const flow = await startFlow(world, PREVIEW);
    const response: Response = await get(world, `${PROD}/auth/callback?code=code-1&state=${flow.state}`, flow.jar);
    expect(response.headers.get('location')).toBe(`${PROD}/?login_error=invalid_state`);
    expect(world.tokenCalls).toHaveLength(0);
  });

  it('treats a PADIEM error answer as denied (after validating state)', async () => {
    const world = await makeWorld();
    const flow = await startFlow(world);
    const response: Response = await get(world, `${PROD}/auth/callback?error=access_denied&state=${flow.state}`, flow.jar);
    expect(response.headers.get('location')).toBe(`${PROD}/?login_error=denied`);
    expect(world.tokenCalls).toHaveLength(0);
  });

  it('does not sign in when the code is replayed', async () => {
    const world = await makeWorld();
    const flow = await startFlow(world);
    await finish(world, flow);
    const replay: Response = await finish(world, flow);
    expect(replay.headers.get('location')).toBe(`${PROD}/?login_error=unavailable`);
    expect(setCookies(replay).some((l) => l.startsWith('gc_session=') && !l.includes('Max-Age=0'))).toBe(false);
  });

  it.each([
    ['wrong audience', { accessClaims: { aud: 'lovetree-4-0' } }],
    ['wrong issuer', { accessClaims: { iss: 'https://evil.example' } }],
    ['expired access token', { accessClaims: { exp: 1_800_000_000 - 1 } }],
    ['lifetime above 15 minutes', { accessClaims: { exp: 1_800_000_000 + 901 } }],
    ['not an access token', { accessClaims: { token_use: 'id' } }],
    ['missing account_id', { accessClaims: { account_id: undefined } }],
    ['account_id of the wrong shape', { accessClaims: { account_id: 'user-42' } }],
    ['alg none', { accessHeader: { alg: 'none' } }],
    ['alg HS256', { accessHeader: { alg: 'HS256' } }],
    ['unknown kid', { accessHeader: { kid: 'unknown' } }],
    ['embedded jwk header', { accessHeader: { jwk: { kty: 'EC' } } }],
  ])('does not sign in with a bad access token: %s', async (_name, override) => {
    const world = await makeWorld();
    Object.assign(world, override);
    const flow = await startFlow(world);
    const response: Response = await finish(world, flow);
    expect(response.headers.get('location')).toBe(`${PROD}/?login_error=unavailable`);
    expect(setCookies(response).some((l) => l.startsWith('gc_session=') && !l.includes('Max-Age=0'))).toBe(false);
  });

  it('does not sign in when the token is signed by a key PADIEM does not publish', async () => {
    const world = await makeWorld();
    world.signWith = world.rogueKey;
    const flow = await startFlow(world);
    const response: Response = await finish(world, flow);
    expect(response.headers.get('location')).toBe(`${PROD}/?login_error=unavailable`);
  });

  it('still signs the member in when no profile is returned (member = signed in)', async () => {
    const world = await makeWorld();
    world.omitProfile = true;
    const { jar } = await signedIn(world);
    const me = await (await get(world, `${PROD}/auth/me`, jar) as Response).json();
    expect(me.authenticated).toBe(true);
    expect(me.user).toMatchObject({ name: '', picture: '', email: '', emailVerified: false });
  });

  it('works without a refresh token (15-minute session, nothing to revoke)', async () => {
    const world = await makeWorld();
    world.omitRefresh = true;
    const { jar, done } = await signedIn(world);
    expect(setCookies(done).find((l) => l.startsWith('gc_refresh='))).toContain('Max-Age=0');
    expect((await get(world, `${PROD}/auth/me`, jar) as Response).status).toBe(200);
  });
});

describe('account identity', () => {
  it('identifies the account by the PADIEM subject only, never by email', async () => {
    const a = await makeWorld();
    const b = await makeWorld();
    b.account = 'sub_testaccount2';
    b.profile = { ...b.profile, email: a.profile.email, name: a.profile.name }; // same email and name, different subject
    const meA = await (await get(a, `${PROD}/auth/me`, (await signedIn(a)).jar) as Response).json();
    const meB = await (await get(b, `${PROD}/auth/me`, (await signedIn(b)).jar) as Response).json();
    expect(meA.user.email).toBe(meB.user.email);
    expect(meA.user.ref).not.toBe(meB.user.ref);
    expect(meA.user.ref).toBe(await subjectRef(ACCOUNT));
    expect(meA.user.ref).toMatch(/^[0-9a-f]{12}$/);
  });

  it('gives the account number only to its own signed-in member, and never logs it', async () => {
    const world = await makeWorld();
    const { jar, done } = await signedIn(world);
    const text = await (await get(world, `${PROD}/auth/me`, jar) as Response).text();
    expect(JSON.parse(text).user.accountId).toBe(ACCOUNT);
    expect(text).not.toContain('opaque-subject'); // the token's own sub claim is not the account number
    expect(setCookies(done).join('\n')).not.toContain(ACCOUNT);
    expect(done.headers.get('location')).not.toContain(ACCOUNT);

    const other = await makeWorld();
    other.account = 'sub_testaccount2';
    const second = await (await get(other, `${PROD}/auth/me`, (await signedIn(other)).jar) as Response).text();
    expect(second).not.toContain(ACCOUNT);
    expect(await (await get(world, `${PROD}/auth/me`) as Response).json()).toEqual({ authenticated: false });
    world.now += 901;
    world.tokenDown = true;
    await get(world, `${PROD}/auth/me`, { gc_refresh: jar.gc_refresh });
    expect(warn.mock.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(ACCOUNT);
  });

  it.each([[false], ['true'], [1], [undefined]])('neither stores nor shows an e-mail whose email_verified is %s', async (flag) => {
    const world = await makeWorld();
    world.profile = { ...world.profile, email_verified: flag };
    const { jar } = await signedIn(world);
    const me = await (await get(world, `${PROD}/auth/me`, jar) as Response).json();
    expect(me.user).toMatchObject({ name: 'Test User', email: '', emailVerified: false, accountId: ACCOUNT });
    for (const [name, purpose] of [['gc_session', 'gc-session'], ['gc_refresh', 'gc-refresh']] as const) {
      expect(JSON.stringify(await unseal(world.sessionKey, purpose, jar[name]))).not.toContain('tester@example.test');
    }
  });

  it('reports a missing account number with its own code', async () => {
    const world = await makeWorld();
    world.accessClaims = { account_id: undefined, sub: ACCOUNT };
    await finish(world, await startFlow(world));
    expect(warn.mock.calls.at(-1)).toEqual(['[gc-auth]', '/auth/callback', 'account_id_missing']);
  });

  it('sanitises display data and ignores a profile that names another subject', () => {
    const profile = extractProfile({ name: '  Kim\u0000 \u0007Min  ', picture: 'http://insecure.example/p.png', email: 'a@b.test', email_verified: 'yes' }, ACCOUNT);
    expect(profile).toEqual({ name: 'Kim Min', picture: '', email: '', emailVerified: false });
    expect(extractProfile({ sub: 'sub_someoneelse', name: 'X', email: 'x@y.test' }, ACCOUNT)).toEqual({ name: '', picture: '', email: '', emailVerified: false });
    expect(extractProfile({ sub: ACCOUNT, name: 'Ok' }, ACCOUNT).name).toBe('Ok');
    expect(extractProfile(null, ACCOUNT).name).toBe('');
    expect(extractProfile({ name: 'a'.repeat(500) }, ACCOUNT).name).toHaveLength(80);
  });
});

describe('session (/auth/me)', () => {
  it('is 401 without cookies and sets nothing', async () => {
    const world = await makeWorld();
    const response: Response = await get(world, `${PROD}/auth/me`);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ authenticated: false });
    expect(setCookies(response)).toEqual([]);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('returns the signed-in member', async () => {
    const world = await makeWorld();
    const { jar } = await signedIn(world);
    const response: Response = await get(world, `${PROD}/auth/me`, jar);
    expect(response.status).toBe(200);
    expect((await response.json()).user).toMatchObject({ name: 'Test User', email: 'tester@example.test', emailVerified: true, picture: 'https://img.example/p.png' });
    expect(world.tokenCalls).toHaveLength(1); // the session needed no extra PADIEM call
  });

  it('rejects a forged, tampered or wrong-purpose cookie', async () => {
    const world = await makeWorld();
    const { jar } = await signedIn(world);
    const forged: Jar = { gc_session: jar.gc_session.slice(0, -2) + 'AA' };
    expect((await get(world, `${PROD}/auth/me`, forged) as Response).status).toBe(401);
    const swapped: Jar = { gc_session: jar.gc_refresh }; // refresh blob presented as a session
    expect((await get(world, `${PROD}/auth/me`, swapped) as Response).status).toBe(401);
    const own = await seal(world.sessionKey, 'gc-session', { v: 1, sub: ACCOUNT, sid: 's', iat: world.now, exp: world.now + 900, name: '', picture: '', email: '', emailVerified: false });
    const wrongKey = await seal(b64url(crypto.getRandomValues(new Uint8Array(32))), 'gc-session', { v: 1, sub: ACCOUNT, sid: 's', iat: world.now, exp: world.now + 900, name: '', picture: '', email: '', emailVerified: false });
    expect((await get(world, `${PROD}/auth/me`, { gc_session: own }) as Response).status).toBe(200);
    expect((await get(world, `${PROD}/auth/me`, { gc_session: wrongKey }) as Response).status).toBe(401);
  });

  it('refreshes an expired session, rotating the refresh token and keeping the same account', async () => {
    const world = await makeWorld();
    const first = await signedIn(world);
    const refCookie = first.jar.gc_refresh;
    world.now += 901; // gc_session has expired (the browser would have dropped it)
    const stale: Jar = { gc_refresh: refCookie };
    const response: Response = await get(world, `${PROD}/auth/me`, stale);
    expect(response.status).toBe(200);
    expect(world.tokenCalls[1]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'rt-secret-1' });
    const jar = jarFrom(response, stale);
    expect(jar.gc_session).toBeTruthy();
    expect(jar.gc_refresh).not.toBe(refCookie);
    expect((await response.json()).user.ref).toBe(await subjectRef(ACCOUNT));
    // the old refresh token is spent, the new cookie keeps working
    world.now += 901;
    expect((await get(world, `${PROD}/auth/me`, { gc_refresh: jar.gc_refresh }) as Response).status).toBe(200);
    expect(world.tokenCalls[2].refresh_token).toBe('rt-secret-2');
  });

  it('keeps the profile across a refresh that carries none', async () => {
    const world = await makeWorld();
    const first = await signedIn(world);
    world.now += 901;
    world.omitProfile = true;
    const body = await (await get(world, `${PROD}/auth/me`, { gc_refresh: first.jar.gc_refresh }) as Response).json();
    expect(body.user.name).toBe('Test User');
  });

  it('asks the client to retry once when the refresh token was just rotated elsewhere, and keeps the cookies', async () => {
    const world = await makeWorld();
    const first = await signedIn(world);
    world.now += 901;
    world.validRefresh.clear(); // spent by another tab
    const response: Response = await get(world, `${PROD}/auth/me`, { gc_refresh: first.jar.gc_refresh });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ authenticated: false, retry: true });
    expect(setCookies(response)).toEqual([]);
  });

  it('does not log the member out when PADIEM is temporarily unreachable', async () => {
    const world = await makeWorld();
    const first = await signedIn(world);
    world.now += 901;
    world.tokenDown = true;
    const response: Response = await get(world, `${PROD}/auth/me`, { gc_refresh: first.jar.gc_refresh });
    expect(response.status).toBe(503);
    expect(setCookies(response)).toEqual([]);
  });

  it('ends the session if a refresh would switch to another subject', async () => {
    const world = await makeWorld();
    const first = await signedIn(world);
    world.now += 901;
    world.refreshSubject = 'sub_someoneelse';
    const response: Response = await get(world, `${PROD}/auth/me`, { gc_refresh: first.jar.gc_refresh });
    expect(response.status).toBe(401);
    expect(setCookies(response).every((l) => l.includes('Max-Age=0'))).toBe(true);
  });

  it('ends the session once the refresh cookie itself has expired', async () => {
    const world = await makeWorld();
    const first = await signedIn(world);
    world.now += 31 * 24 * 3600;
    const response: Response = await get(world, `${PROD}/auth/me`, { gc_refresh: first.jar.gc_refresh });
    expect(response.status).toBe(401);
    expect(world.tokenCalls).toHaveLength(1);
  });
});

describe('sign-out (/auth/logout)', () => {
  const post = (world: any, jar: Jar, origin: string | null = PROD, url = `${PROD}/auth/logout`) =>
    world.handler(new Request(url, { method: 'POST', headers: { ...(origin ? { origin } : {}), cookie: header(jar) } }));

  it('revokes at PADIEM and clears every cookie', async () => {
    const world = await makeWorld();
    const { jar } = await signedIn(world);
    const response: Response = await post(world, jar);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, revoked: true });
    expect(world.logoutCalls).toEqual([{ refresh: 'rt-secret-1' }]);
    const cleared = setCookies(response);
    for (const name of ['gc_session', 'gc_refresh', 'gc_auth_state']) {
      expect(cleared.find((l) => l.startsWith(`${name}=;`))).toContain('Max-Age=0');
    }
    expect(Object.keys(jarFrom(response, jar))).toEqual([]);
  });

  it('signs out locally even when PADIEM cannot be reached', async () => {
    const world = await makeWorld();
    const { jar } = await signedIn(world);
    world.logoutFails = true;
    const response: Response = await post(world, jar);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, revoked: false });
    expect(Object.keys(jarFrom(response, jar))).toEqual([]);
  });

  it.each([[null], ['null'], ['https://evil.example'], ['http://global-classroom-8ff.pages.dev'], [DOMAIN]])('rejects a request with origin %s', async (origin) => {
    const world = await makeWorld();
    const { jar } = await signedIn(world);
    const response: Response = await post(world, jar, origin);
    expect(response.status).toBe(403);
    expect(world.logoutCalls).toHaveLength(0);
    expect(setCookies(response)).toEqual([]);
  });

  it('only answers the right method on each route', async () => {
    const world = await makeWorld();
    expect((await get(world, `${PROD}/auth/logout`) as Response).status).toBe(405);
    expect((await world.handler(new Request(`${PROD}/auth/me`, { method: 'POST' })) as Response).status).toBe(405);
    expect((await get(world, `${PROD}/auth/nope`) as Response).status).toBe(404);
  });
});

describe('secrets never leave the server', () => {
  it('keeps keys, tokens and codes out of responses and logs, even when configuration is broken', async () => {
    const world = await makeWorld();
    const outputs: string[] = [];
    const record = async (response: Response) => {
      outputs.push([response.status, response.headers.get('location') ?? '', await response.clone().text()].join('|'));
      return response;
    };
    // happy path, then a refresh, then sign-out
    const flow = await startFlow(world);
    const done = await record(await finish(world, flow));
    const jar = jarFrom(done, flow.jar);
    await record(await get(world, `${PROD}/auth/me`, jar));
    world.now += 901;
    await record(await get(world, `${PROD}/auth/me`, { gc_refresh: jar.gc_refresh }));
    // broken configuration variants
    const badKeys = ['{ "kty": "EC", "crv": "P-256", "d": "' + world.clientPrivateD + '"', 'not json ' + world.clientPrivateD];
    for (const bad of badKeys) {
      const broken = await makeWorld();
      broken.env.GC_AUTH_CLIENT_PRIVATE_JWK = bad;
      const f = await startFlow(broken);
      outputs.push((await record(await finish(broken, f))).headers.get('location') ?? '');
      expect(broken.tokenCalls).toHaveLength(0);
      outputs.push(...warn.mock.calls.map((c) => c.join(' ')));
    }
    const noKid = await makeWorld();
    noKid.env.GC_AUTH_CLIENT_KID = '';
    await record(await finish(noKid, await startFlow(noKid)));
    outputs.push(...warn.mock.calls.map((c) => c.join(' ')));

    const haystack = outputs.join('\n') + setCookies(done).join('\n').replace(/gc_(session|refresh|auth_state)=[^;]+/g, '');
    const forbidden = [world.clientPrivateD, world.stateKey, world.sessionKey, 'rt-secret-1', 'rt-secret-2', ...world.issuedAccess, world.env.GC_AUTH_CLIENT_PRIVATE_JWK];
    for (const secret of forbidden) expect(haystack).not.toContain(secret);
    for (const call of world.tokenCalls) expect(haystack).not.toContain(call.client_assertion);
    // logs carry short error codes only
    expect(warn.mock.calls.every((call) => call.length === 3 && typeof call[2] === 'string' && /^[a-z_]+$/.test(call[2]))).toBe(true);
  });
});

describe('administrators (decided on the server only)', () => {
  const me = async (world: any, jar: Jar) => (await get(world, `${PROD}/auth/me`, jar) as Response).json();

  it('is administrator only when the canonical subject is listed in GC_ADMIN_SUBS', async () => {
    const world = await makeWorld();
    const { jar } = await signedIn(world);
    expect((await me(world, jar)).isAdmin).toBe(false); // list not set: nobody is an administrator
    world.env.GC_ADMIN_SUBS = 'sub_someoneelse';
    expect((await me(world, jar)).isAdmin).toBe(false);
    world.env.GC_ADMIN_SUBS = `sub_someoneelse, ${ACCOUNT}`;
    expect((await me(world, jar)).isAdmin).toBe(true);
  });

  it('follows the environment on the very next answer, with no new sign-in', async () => {
    const world = await makeWorld();
    const { jar } = await signedIn(world);
    world.env.GC_ADMIN_SUBS = ACCOUNT;
    expect((await me(world, jar)).isAdmin).toBe(true);
    world.env.GC_ADMIN_SUBS = '';
    expect((await me(world, jar)).isAdmin).toBe(false);
  });

  it('never stores a role in the cookies', async () => {
    const world = await makeWorld();
    world.env.GC_ADMIN_SUBS = ACCOUNT;
    const { jar } = await signedIn(world);
    expect((await me(world, jar)).isAdmin).toBe(true);
    for (const [name, purpose] of [['gc_session', 'gc-session'], ['gc_refresh', 'gc-refresh']] as const) {
      const payload: any = await unseal(world.sessionKey, purpose, jar[name]);
      expect(Object.keys(payload).some((key) => /admin|role/i.test(key)), name).toBe(false);
    }
  });

  it('is never granted by an email address, even the same one', async () => {
    const world = await makeWorld();
    world.env.GC_ADMIN_SUBS = 'tester@example.test, Test User, admin';
    const { jar } = await signedIn(world); // profile email is tester@example.test
    expect((await me(world, jar)).isAdmin).toBe(false);
    // an account with the same email but another subject is not an administrator either
    const other = await makeWorld();
    other.account = 'sub_testaccount2';
    other.env.GC_ADMIN_SUBS = ACCOUNT;
    const second = await signedIn(other);
    expect((await me(other, second.jar)).isAdmin).toBe(false);
  });

  it('cannot be asked for by the browser', async () => {
    const world = await makeWorld();
    const { jar } = await signedIn(world);
    const response: Response = await world.handler(new Request(`${PROD}/auth/me?isAdmin=1&admin=true&role=admin`, {
      headers: { cookie: header({ ...jar, isAdmin: 'true', admin: '1' }), 'x-admin': '1', 'x-gc-admin': 'true' },
    }));
    expect((await response.json()).isAdmin).toBe(false);
    // and a tampered session cookie yields no session at all
    const forged: Response = await get(world, `${PROD}/auth/me`, { gc_session: jar.gc_session.slice(0, -2) + 'AA' });
    expect(forged.status).toBe(401);
  });

  it('is reported after a refresh as well, from the current environment', async () => {
    const world = await makeWorld();
    const first = await signedIn(world);
    world.now += 901;
    world.env.GC_ADMIN_SUBS = ACCOUNT;
    const body = await me(world, { gc_refresh: first.jar.gc_refresh });
    expect(body.authenticated).toBe(true);
    expect(body.isAdmin).toBe(true);
  });

  it('parses the list defensively: only canonical subjects count', () => {
    expect([...parseAdminSubs('sub_a,sub_b;sub_c\nsub_d  sub_e')].sort()).toEqual(['sub_a', 'sub_b', 'sub_c', 'sub_d', 'sub_e']);
    expect([...parseAdminSubs('a@b.test, admin, SUB_x, sub_, sub_ok, "sub_quoted", sub_a/b')]).toEqual(['sub_ok']);
    expect(parseAdminSubs('').size).toBe(0);
    expect(parseAdminSubs(undefined as any).size).toBe(0);
    const env = (name: string) => (name === 'GC_ADMIN_SUBS' ? 'sub_ok' : '');
    expect(isAdminSub(env, 'sub_ok')).toBe(true);
    expect(isAdminSub(env, 'sub_OK')).toBe(false); // case sensitive
    expect(isAdminSub(env, 'sub_ok ')).toBe(false);
    expect(isAdminSub(env, '')).toBe(false);
  });
});

describe('sealed cookie primitives', () => {
  it('binds a sealed value to its purpose and key', async () => {
    const key = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const sealed = await seal(key, 'gc-session', { a: 1 });
    expect(await unseal(key, 'gc-session', sealed)).toEqual({ a: 1 });
    expect(await unseal(key, 'gc-refresh', sealed)).toBeNull();
    expect(await unseal(key, 'gc-session', undefined)).toBeNull();
    expect(await unseal(key, 'gc-session', 'garbage')).toBeNull();
    await expect(seal('short', 'gc-session', {})).rejects.toMatchObject({ code: 'seal_key_unavailable' });
  });

  it('parses cookies defensively and compares in constant time', () => {
    expect(parseCookies('a=1; b=2=3; =x; c')).toEqual({ a: '1', b: '2=3' });
    expect(parseCookies('gc_session=first; gc_session=second')).toEqual({ gc_session: 'first' });
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'ab')).toBe(false);
  });
});

describe('Pages route (functions/auth/[[path]].js)', () => {
  const send = (env: Record<string, unknown>, path: string, init?: RequestInit) => onRequest({ env, request: new Request(`${PROD}${path}`, init) });

  it('reads the secrets from the Pages environment and starts sign-in', async () => {
    const { env } = await makeWorld();
    const response = await send(env, '/auth/login');
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get('location')!).origin).toBe(PADIEM_ISSUER);
    // Values pasted with stray whitespace still work.
    expect((await send({ ...env, GC_AUTH_STATE_KEY: `\uFEFF${env.GC_AUTH_STATE_KEY}\n` }, '/auth/login')).headers.get('location')).toContain(PADIEM_ISSUER);
  });

  it('answers unknown /auth paths with a JSON 404', async () => {
    for (const path of ['/auth', '/auth/', '/auth/token', '/auth/login/extra', '/auth/../auth/admin']) {
      const response = await send({}, path);
      expect(response.status, path).toBe(404);
      expect(response.headers.get('content-type'), path).toContain('application/json');
    }
  });

  it('fails closed without configuration', async () => {
    expect((await send({}, '/auth/login')).headers.get('location')).toBe(`${PROD}/?login_error=unavailable`);
    expect((await send({}, '/auth/me', { headers: { cookie: 'gc_session=x.y' } })).status).toBe(503);
  });
});
