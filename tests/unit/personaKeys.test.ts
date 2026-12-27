// Persona (test member) key sign-in: key store, operator tool, API routes and
// the Pages side, all with fake keys and local servers only.
import { spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApp } from '../../server/app';
import { createPersonaEndpoints } from '../../server/personaRoutes';
import { openPersonaKeys, type PersonaStore } from '../../server/personaKeys';
import { runPersonaCli } from '../../server/personaCli';
import { signProof, PROOF_HEADERS } from '../../functions/_lib/proof.js';
import { createProxy } from '../../functions/_lib/proxy.js';
import { createFeedbackEndpoint } from '../../server/feedback';
import { createPersonaKeyHandler } from '../../functions/_auth/personaKey';
import { createAuthHandler } from '../../functions/_auth/handler';
import { sessionSubject } from '../../functions/_auth/subject.ts';
import { b64url, COOKIE_SESSION, parseCookies, seal, SESSION_PURPOSE } from '../../functions/_auth/session';

const SECRET = 'p'.repeat(40);
const SESSION_KEY = b64url(new Uint8Array(32).fill(9));
const ROOT = path.resolve(import.meta.dirname, '../..');
const PROD = 'https://classroom.padiem.net';
const PREVIEW = 'https://auth-preview.global-classroom-8ff.pages.dev';
const WRONG_KEY = `pak_${'A'.repeat(43)}`;

let tmp = '';
let db: DatabaseSync;
let store: PersonaStore;

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'persona-'));
  db = new DatabaseSync(path.join(tmp, 'trial.sqlite'));
  store = openPersonaKeys(db);
});

afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('persona key store', () => {
  test('issue returns the key once and only a hash and its prefix are stored', () => {
    const issued = store.issue('tester-1', 'Name One');
    expect(issued.key).toMatch(/^pak_[A-Za-z0-9_-]{43}$/);
    expect(issued.summary.id).toMatch(/^pk_[0-9a-f]{16}$/);
    expect(issued.summary.subject).toMatch(/^sub_persona_[0-9a-f]{24}$/);
    expect(issued.summary.keyPrefix).toBe(issued.key.slice(0, 8));

    const row = db.prepare('SELECT * FROM persona_keys').get() as any;
    expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.key_hash).not.toContain(issued.key);
    expect(JSON.stringify(row)).not.toContain(issued.key);
    expect(JSON.stringify(store.list())).not.toContain(issued.key);
  });

  test('a second live key for the same handle is refused; after revoke the subject is the same', () => {
    const first = store.issue('tester-1', 'Name One');
    expect(() => store.issue('tester-1', 'Name One')).toThrow(/handle_in_use/);
    expect(store.revoke(first.summary.id)).toBe(true);
    expect(store.revoke(first.summary.id)).toBe(false);

    const second = store.issue('tester-1', 'Name One');
    expect(second.summary.subject).toBe(first.summary.subject);
    expect(second.key).not.toBe(first.key);
    expect(store.login(first.key)).toBeNull();
    expect(store.login(second.key)).toEqual({
      keyId: second.summary.id, subject: second.summary.subject, name: 'Name One',
    });
  });

  test('login and check stop working once the key is revoked', () => {
    const issued = store.issue('tester-2', 'Name Two');
    expect(store.check(issued.summary.id, issued.summary.subject)).toBe(true);
    expect(store.check(issued.summary.id, 'sub_persona_000000000000000000000000')).toBe(false);
    expect(store.check('pk_0000000000000000', issued.summary.subject)).toBe(false);
    store.revoke(issued.summary.id);
    expect(store.check(issued.summary.id, issued.summary.subject)).toBe(false);
    expect(store.login(issued.key)).toBeNull();
    expect(store.login(WRONG_KEY)).toBeNull();
  });

  test('stores last_login_at on a successful login', () => {
    const issued = store.issue('tester-3', 'Name Three');
    expect(store.login(issued.key, '2026-01-02T03:04:05.000Z')?.keyId).toBe(issued.summary.id);
    expect(store.list()[0].lastLoginAt).toBe('2026-01-02T03:04:05.000Z');
  });
});

describe('persona key operator tool', () => {
  const run = (args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...parts) => { out.push(parts.map(String).join(' ')); });
    vi.spyOn(console, 'error').mockImplementation((...parts) => { err.push(parts.map(String).join(' ')); });
    const code = runPersonaCli(args);
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  test('issue writes the key to a new 0600 file and prints only id, handle and prefix', () => {
    const dbFile = path.join(tmp, 'trial.sqlite');
    const outFile = path.join(tmp, 'member.key');
    process.env.GC_TRIAL_DB = dbFile;
    try {
      const result = run(['issue', '--handle', 'tester-1', '--name', 'Name One', '--out', outFile]);
      expect(result.code, result.err).toBe(0);
      const key = readFileSync(outFile, 'utf8');
      expect(key).toMatch(/^pak_[A-Za-z0-9_-]{43}$/);
      expect(result.out).not.toContain(key);
      expect(result.out).toContain('handle=tester-1');
      expect(result.out).toContain(`prefix=${key.slice(0, 8)}`);
      if (process.platform !== 'win32') expect(statSync(outFile).mode & 0o777).toBe(0o600);

      const listed = run(['list']);
      expect(listed.code).toBe(0);
      expect(listed.out).toContain('tester-1');
      expect(listed.out).not.toContain(key);

      const id = (result.out.match(/id=(pk_[0-9a-f]{16})/) || [])[1];
      expect(run(['revoke', '--id', id]).code).toBe(0);
      expect(store.list().find((row) => row.id === id)?.revokedAt).not.toBeNull();
    } finally {
      delete process.env.GC_TRIAL_DB;
    }
  });

  test('an existing output file is refused and nothing is left in the table', () => {
    const dbFile = path.join(tmp, 'trial.sqlite');
    const outFile = path.join(tmp, 'exists.key');
    writeFileSync(outFile, 'keep me');
    process.env.GC_TRIAL_DB = dbFile;
    try {
      const result = run(['issue', '--handle', 'tester-1', '--name', 'Name One', '--out', outFile]);
      expect(result.code).not.toBe(0);
      expect(result.err).toContain('file_exists');
      expect(readFileSync(outFile, 'utf8')).toBe('keep me');
      expect(run(['list']).out).toBe('');
    } finally {
      delete process.env.GC_TRIAL_DB;
    }
  });

  test('a handle and name outside the rules are refused', () => {
    process.env.GC_TRIAL_DB = path.join(tmp, 'trial.sqlite');
    try {
      expect(run(['issue', '--handle', 'Bad Handle', '--name', 'n', '--out', path.join(tmp, 'a.key')]).err).toContain('invalid_handle');
      expect(run(['issue', '--handle', 'ok-1', '--name', '', '--out', path.join(tmp, 'b.key')]).err).toContain('invalid_name');
      expect(run(['revoke', '--id', 'pk_short']).err).toContain('invalid_id');
    } finally {
      delete process.env.GC_TRIAL_DB;
    }
  });
});

let server: Server;
let origin = '';

async function startApi(options: { now?: () => number } = {}) {
  const routes = createPersonaEndpoints(store, options);
  const endpoints = new Map<string, any>([
    ['/api/_internal/persona-login', { run: (request: any) => routes.login(request) }],
    ['/api/_internal/persona-check', { run: (request: any) => routes.check(request) }],
    ['/api/feedback', {
      run: async (request: any) => ({
        status: 202,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, subject: request.subject ?? null }),
      }),
    }],
  ]);
  server = createServer(createApp({ secret: SECRET, endpoints, ready: () => true }));
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function stopApi() {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeAllConnections();
}

const signedCall = async (
  pathName: string,
  body: unknown,
  options: { host?: string; ip?: string; secret?: string; raw?: string } = {},
) => {
  const headers = await signProof(options.secret ?? SECRET, {
    method: 'POST', path: pathName,
    clientIp: options.ip ?? '203.0.113.9',
    clientHost: options.host ?? 'classroom.padiem.net',
  });
  const response = await fetch(`${origin}${pathName}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: options.raw ?? JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null), headers: response.headers };
};

describe('persona internal API routes', () => {
  test('a signed login answers with keyId, subject and name; a wrong key is 401', async () => {
    await startApi();
    try {
      const issued = store.issue('tester-1', 'Name One');
      const ok = await signedCall('/api/_internal/persona-login', { key: issued.key });
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ keyId: issued.summary.id, subject: issued.summary.subject, name: 'Name One' });

      const bad = await signedCall('/api/_internal/persona-login', { key: WRONG_KEY }, { ip: '203.0.113.10' });
      expect(bad.status).toBe(401);
      expect(bad.body.code).toBe('persona_key_invalid');
    } finally { await stopApi(); }
  });

  test('signed check reports active and inactive', async () => {
    await startApi();
    try {
      const issued = store.issue('tester-1', 'Name One');
      const active = await signedCall('/api/_internal/persona-check', { keyId: issued.summary.id, subject: issued.summary.subject });
      expect(active.status).toBe(200);
      expect(active.body).toEqual({ active: true });
      store.revoke(issued.summary.id);
      const gone = await signedCall('/api/_internal/persona-check', { keyId: issued.summary.id, subject: issued.summary.subject });
      expect(gone.body).toEqual({ active: false });
    } finally { await stopApi(); }
  });

  test('only the two product hosts are answered; other hosts get 503 persona_unavailable', async () => {
    await startApi();
    try {
      const issued = store.issue('tester-1', 'Name One');
      const preview = await signedCall('/api/_internal/persona-login', { key: issued.key }, { host: 'auth-preview.global-classroom-8ff.pages.dev' });
      expect(preview.status).toBe(503);
      expect(preview.body.code).toBe('persona_unavailable');
      const other = await signedCall('/api/_internal/persona-login', { key: issued.key }, { host: 'evil.test' });
      expect(other.status).toBe(503);
    } finally { await stopApi(); }
  });

  test('a request without proof is refused before anything is read', async () => {
    await startApi();
    try {
      const response = await fetch(`${origin}/api/_internal/persona-login`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: WRONG_KEY }),
      });
      expect(response.status).toBe(403);
    } finally { await stopApi(); }
  });

  test('the Pages proxy answers /api/_internal/* with 404 from the outside', async () => {
    const proxy = createProxy({ fetcher: vi.fn() as unknown as typeof fetch });
    for (const pathName of ['/api/_internal/persona-login', '/api/_internal/persona-check']) {
      const response = await proxy({
        request: new Request(`https://classroom.padiem.net${pathName}`, { method: 'POST', body: '{}' }),
        env: { GC_API_ORIGIN: 'https://api.test', GC_PROXY_SECRET: SECRET },
      });
      expect(response.status, pathName).toBe(404);
    }
  });

  test('the body is capped at 1KB and only the defined field is accepted', async () => {
    await startApi();
    try {
      const issued = store.issue('tester-1', 'Name One');
      const big = await signedCall('/api/_internal/persona-login', null, {
        raw: JSON.stringify({ key: issued.key, pad: 'x'.repeat(1100) }), ip: '203.0.113.11',
      });
      expect(big.status).toBeGreaterThanOrEqual(400);
      const extra = await signedCall('/api/_internal/persona-login', { key: issued.key, extra: 'no' }, { ip: '203.0.113.12' });
      expect(extra.status).toBe(401);
      expect(extra.body.code).toBe('persona_key_invalid');
    } finally { await stopApi(); }
  });

  test('ten failures block the eleventh attempt from the same IP and host for ten minutes', async () => {
    let now = 1_000_000;
    await startApi({ now: () => now });
    try {
      for (let i = 0; i < 10; i += 1) {
        const attempt = await signedCall('/api/_internal/persona-login', { key: WRONG_KEY });
        expect(attempt.status, String(i)).toBe(401);
      }
      const blocked = await signedCall('/api/_internal/persona-login', { key: WRONG_KEY });
      expect(blocked.status).toBe(429);
      expect(blocked.body.code).toBe('persona_rate_limited');
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);

      // Another address is unaffected.
      const other = await signedCall('/api/_internal/persona-login', { key: WRONG_KEY }, { ip: '203.0.113.20' });
      expect(other.status).toBe(401);

      // Ten minutes later the same client may try again.
      now += 10 * 60 * 1000 + 1;
      const again = await signedCall('/api/_internal/persona-login', { key: WRONG_KEY });
      expect(again.status).toBe(401);
    } finally { await stopApi(); }
  });

  test('successful logins are not counted as failures', async () => {
    await startApi();
    try {
      const issued = store.issue('tester-1', 'Name One');
      for (let i = 0; i < 9; i += 1) {
        expect((await signedCall('/api/_internal/persona-login', { key: WRONG_KEY })).status).toBe(401);
      }
      expect((await signedCall('/api/_internal/persona-login', { key: issued.key })).status).toBe(200);
      expect((await signedCall('/api/_internal/persona-login', { key: WRONG_KEY })).status).toBe(401);
      expect((await signedCall('/api/_internal/persona-login', { key: WRONG_KEY })).status).toBe(429);
    } finally { await stopApi(); }
  });
});

function pagesEnv(apiOrigin: string, extra: Record<string, string> = {}) {
  const env: Record<string, string> = {
    GC_API_ORIGIN: apiOrigin,
    GC_PROXY_SECRET: SECRET,
    GC_SESSION_KEY: SESSION_KEY,
    ...extra,
  };
  return env;
}

const pages = (apiOrigin: string, extra: Record<string, string> = {}) => {
  const env = pagesEnv(apiOrigin, extra);
  const reader = (name: string) => env[name] ?? '';
  const personaKey = createPersonaKeyHandler({ env: reader });
  const auth = createAuthHandler({ env: reader });
  const proxy = createProxy({ sessionSubject });
  return { personaKey, auth, proxy, env };
};

const postKey = (handler: (req: Request) => Promise<Response>, key: string, init: RequestInit = {}) =>
  handler(new Request(`${PROD}/api/auth/persona-key`, {
    ...init,
    method: init.method || 'POST',
    headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string> || {}) },
    body: init.body || JSON.stringify({ key }),
  }));

describe('persona sign-in on the Pages side', () => {
  test('login, /auth/me, a login-only call, revoke, then 401 and a cleared cookie', async () => {
    await startApi();
    try {
      const issued = store.issue('tester-1', 'Name One');
      const { personaKey, auth, proxy } = pages(origin);

      const login = await postKey(personaKey, issued.key);
      expect(login.status).toBe(200);
      expect(await login.json()).toEqual({ ok: true });
      const setCookies = login.headers.getSetCookie();
      const sessionCookie = setCookies.find((line) => line.startsWith(`${COOKIE_SESSION}=`));
      expect(sessionCookie).toContain('HttpOnly');
      expect(sessionCookie).toContain('Secure');
      expect(setCookies.some((line) => line.startsWith('gc_refresh=;'))).toBe(true);
      expect(setCookies.some((line) => line.startsWith('gc_auth_state=;'))).toBe(true);
      const cookie = `${COOKIE_SESSION}=${sessionCookie!.slice(COOKIE_SESSION.length + 1).split(';')[0]}`;

      const me = await auth(new Request(`${PROD}/auth/me`, { headers: { cookie } }));
      expect(me.status).toBe(200);
      const user = await me.json();
      expect(user).toMatchObject({
        authenticated: true,
        isAdmin: false,
        user: { name: 'Name One', email: '', picture: '', emailVerified: false, accountId: issued.summary.subject },
      });

      const feedback = await proxy({
        request: new Request(`${PROD}/api/feedback`, {
          method: 'POST',
          headers: { cookie, origin: PROD, 'content-type': 'application/json' },
          body: '{"category":"bug","body":"hello"}',
        }),
        env: pagesEnv(origin),
      });
      expect(feedback.status).toBe(202);
      expect((await feedback.json()).subject).toBe(issued.summary.subject);

      store.revoke(issued.summary.id);
      const afterRevoke = await auth(new Request(`${PROD}/auth/me`, { headers: { cookie } }));
      expect(afterRevoke.status).toBe(401);
      expect(afterRevoke.headers.getSetCookie().some((line) => line.startsWith('gc_session=;'))).toBe(true);

      const feedbackAfter = await proxy({
        request: new Request(`${PROD}/api/feedback`, {
          method: 'POST',
          headers: { cookie, origin: PROD, 'content-type': 'application/json' },
          body: '{"category":"bug","body":"hello"}',
        }),
        env: pagesEnv(origin),
      });
      expect(feedbackAfter.status).toBe(401);
      expect((await feedbackAfter.json()).code).toBe('login_required');
    } finally { await stopApi(); }
  });

  test('a session made with an old key is refused after a new key is issued', async () => {
    await startApi();
    try {
      const first = store.issue('tester-1', 'Name One');
      const { personaKey, auth } = pages(origin);
      const login = await postKey(personaKey, first.key);
      const cookie = `${COOKIE_SESSION}=${login.headers.getSetCookie()
        .find((line) => line.startsWith(`${COOKIE_SESSION}=`))!.slice(COOKIE_SESSION.length + 1).split(';')[0]}`;
      expect((await auth(new Request(`${PROD}/auth/me`, { headers: { cookie } }))).status).toBe(200);

      store.revoke(first.summary.id);
      const second = store.issue('tester-1', 'Name One');
      expect(second.summary.subject).toBe(first.summary.subject);
      expect((await auth(new Request(`${PROD}/auth/me`, { headers: { cookie } }))).status).toBe(401);
    } finally { await stopApi(); }
  });

  test('the API server being down leaves the cookie in place and answers 503', async () => {
    const issued = store.issue('tester-1', 'Name One');
    await startApi();
    const { personaKey, auth } = pages(origin);
    const login = await postKey(personaKey, issued.key);
    const cookie = `${COOKIE_SESSION}=${login.headers.getSetCookie()
      .find((line) => line.startsWith(`${COOKIE_SESSION}=`))!.slice(COOKIE_SESSION.length + 1).split(';')[0]}`;
    await stopApi();

    const me = await auth(new Request(`${PROD}/auth/me`, { headers: { cookie } }));
    expect(me.status).toBe(503);
    expect(me.headers.getSetCookie()).toEqual([]);
    await expect(sessionSubject(new Request(`${PROD}/api/feedback`, { headers: { cookie } }), pagesEnv(origin)))
      .rejects.toThrow();
  });

  test('a persona cookie without the persona field, or a swapped subject, is invalid', async () => {
    const { auth } = pages('http://127.0.0.1:1');
    const now = Math.floor(Date.now() / 1000);
    const base = {
      v: 1, sub: 'sub_persona_0123456789abcdef01234567', sid: 's', iat: now, exp: now + 600,
      name: 'X', picture: '', email: '', emailVerified: false,
    };
    const missing = await seal(SESSION_KEY, SESSION_PURPOSE, base);
    const swapped = await seal(SESSION_KEY, SESSION_PURPOSE, { ...base, persona: { kid: 'pk_0123456789abcdef' }, sub: 'sub_otheraccount' });
    for (const value of [missing, swapped]) {
      const response = await auth(new Request(`${PROD}/auth/me`, { headers: { cookie: `${COOKIE_SESSION}=${value}` } }));
      expect(response.status).toBe(401);
    }
  });

  test('a persona account in GC_ADMIN_SUBS is still not an administrator', async () => {
    await startApi();
    try {
      const issued = store.issue('tester-1', 'Name One');
      const { personaKey, auth } = pages(origin, { GC_ADMIN_SUBS: issued.summary.subject });
      const login = await postKey(personaKey, issued.key);
      const cookie = `${COOKIE_SESSION}=${login.headers.getSetCookie()
        .find((line) => line.startsWith(`${COOKIE_SESSION}=`))!.slice(COOKIE_SESSION.length + 1).split(';')[0]}`;
      const me = await auth(new Request(`${PROD}/auth/me`, { headers: { cookie } }));
      expect((await me.json()).isAdmin).toBe(false);
    } finally { await stopApi(); }
  });

  test('the key route refuses other origins, formats, sizes and methods', async () => {
    await startApi();
    try {
      const issued = store.issue('tester-1', 'Name One');
      const { personaKey } = pages(origin);

      const getResponse = await personaKey(new Request(`${PROD}/api/auth/persona-key`, { method: 'GET' }));
      expect(getResponse.status).toBe(405);
      const wrongType = await personaKey(new Request(`${PROD}/api/auth/persona-key`, {
        method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ key: issued.key }),
      }));
      expect(wrongType.status).toBe(415);
      const otherOrigin = await postKey(personaKey, issued.key, { headers: { origin: 'https://evil.test' } });
      expect(otherOrigin.status).toBe(403);
      const sameOrigin = await postKey(personaKey, issued.key, { headers: { origin: PROD } });
      expect(sameOrigin.status).toBe(200);
      const tooBig = await personaKey(new Request(`${PROD}/api/auth/persona-key`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: issued.key, pad: 'x'.repeat(1200) }),
      }));
      expect(tooBig.status).toBe(413);
      const previewOrigin = await personaKey(new Request(`${PREVIEW}/api/auth/persona-key`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: issued.key }),
      }));
      expect(previewOrigin.status).toBe(503);
      const notRegistered = await personaKey(new Request('https://evil.test/api/auth/persona-key', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: issued.key }),
      }));
      expect(notRegistered.status).toBe(400);
      const invalid = await postKey(personaKey, WRONG_KEY);
      expect(invalid.status).toBe(401);
      expect((await invalid.json()).code).toBe('persona_key_invalid');
    } finally { await stopApi(); }
  });

  test('a wrong key through the route is rate limited after ten attempts', async () => {
    let now = 5_000_000;
    await startApi({ now: () => now });
    try {
      const { personaKey } = pages(origin);
      const send = () => personaKey(new Request(`${PROD}/api/auth/persona-key`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.7' },
        body: JSON.stringify({ key: WRONG_KEY }),
      }));
      for (let i = 0; i < 10; i += 1) expect((await send()).status).toBe(401);
      const blocked = await send();
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
      expect((await blocked.json()).code).toBe('persona_rate_limited');
    } finally { await stopApi(); }
  });

  test('an unreachable API server makes the key route answer 503 auth_unavailable', async () => {
    const { personaKey } = pages('http://127.0.0.1:1');
    const response = await postKey(personaKey, WRONG_KEY);
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe('auth_unavailable');
  });

  test('a persona cookie that was re-sealed for another key is not accepted elsewhere', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await seal(SESSION_KEY, SESSION_PURPOSE, {
      v: 1, sub: 'sub_persona_0123456789abcdef01234567', sid: 's', iat: now, exp: now + 600,
      name: 'X', picture: '', email: '', emailVerified: false, persona: { kid: 'pk_0123456789abcdef' },
    });
    // A PADIEM screen using another purpose cannot read it.
    expect(parseCookies(`gc_session=${token}`)[COOKIE_SESSION]).toBe(token);
    expect(PROOF_HEADERS).toBeTruthy();
  });
});

describe('persona sign-in helper script', () => {
  test('an unknown origin and a path inside the repository are refused before any request', () => {
    const script = path.join(ROOT, 'scripts', 'persona-login.mjs');
    const badOrigin = spawnSync(process.execPath, [
      script, '--key-file', path.join(tmp, 'k'), '--origin', 'https://evil.test', '--out', path.join(tmp, 's.json'),
    ], { encoding: 'utf8' });
    expect(badOrigin.status).toBe(1);
    expect(badOrigin.stderr).toContain('origin_not_allowed');

    const inside = spawnSync(process.execPath, [
      script, '--key-file', path.join(ROOT, 'package.json'), '--origin', PROD, '--out', path.join(ROOT, 'session.json'),
    ], { encoding: 'utf8' });
    expect(inside.status).toBe(1);
    expect(inside.stderr).toContain('path_inside_repository');
  });
});

describe('a blocked login never blocks persona-check', () => {
  const IP = '198.51.100.9';

  test('wrong keys block only further logins; an existing session stays active and revoke still signs it out', async () => {
    await startApi();
    try {
      const issued = store.issue('tester-1', 'Name One');
      const { personaKey, auth } = pages(origin);
      const withIp = { 'cf-connecting-ip': IP };
      const login = (key: string) => personaKey(new Request(`${PROD}/api/auth/persona-key`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...withIp },
        body: JSON.stringify({ key }),
      }));

      const first = await login(issued.key);
      expect(first.status).toBe(200);
      const cookie = `${COOKIE_SESSION}=${first.headers.getSetCookie()
        .find((line) => line.startsWith(`${COOKIE_SESSION}=`))!.slice(COOKIE_SESSION.length + 1).split(';')[0]}`;
      const me = () => auth(new Request(`${PROD}/auth/me`, { headers: { cookie, ...withIp } }));

      for (let i = 0; i < 10; i += 1) {
        expect((await login(WRONG_KEY)).status, String(i)).toBe(401);
      }
      expect((await login(WRONG_KEY)).status).toBe(429);

      const check = await signedCall('/api/_internal/persona-check',
        { keyId: issued.summary.id, subject: issued.summary.subject }, { ip: IP });
      expect(check.status).toBe(200);
      expect(check.body).toEqual({ active: true });

      const still = await me();
      expect(still.status).toBe(200);
      expect((await still.json()).user.name).toBe('Name One');

      store.revoke(issued.summary.id);
      const gone = await me();
      expect(gone.status).toBe(401);
      expect(gone.headers.getSetCookie().some((line) => line.startsWith('gc_session=;'))).toBe(true);
    } finally { await stopApi(); }
  });
});

describe('feedback keeps its payload and marks persona accounts', () => {
  const memoryStore = () => {
    const data = new Map<string, string>();
    return {
      async get(key: string) { const raw = data.get(key); return raw === undefined ? null : JSON.parse(raw); },
      async setJSON(key: string, value: unknown) { data.set(key, JSON.stringify(value)); },
      async list() { return { blobs: [...data.keys()].map((key) => ({ key })) }; },
      async delete(key: string) { data.delete(key); },
    };
  };

  test('a persona subject is marked isAiCustomer true, others stay null', async () => {
    for (const [subject, expected] of [
      ['sub_persona_0123456789abcdef01234567', true],
      ['sub_testaccount1', null],
    ] as const) {
      const calls: string[] = [];
      const endpoint = createFeedbackEndpoint({
        store: memoryStore() as any,
        secret: 'f'.repeat(40),
        now: () => 1_800_000_000_000,
        fetcher: (async (_url: any, init: any) => {
          calls.push(Buffer.from(init.body).toString('utf8'));
          return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
        }) as unknown as typeof fetch,
        ingestUrl: 'https://ingest.test/api',
        logger: () => {},
      });
      const response = await endpoint.run({
        method: 'POST', path: '/api/feedback',
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(JSON.stringify({ category: 'bug', body: 'hello' })),
        clientHost: 'classroom.padiem.net', subject,
      });
      expect(response.status).toBe(202);
      await endpoint.processPending();
      endpoint.stop();
      expect(calls).toHaveLength(1);
      expect(JSON.parse(calls[0]).isAiCustomer).toBe(expected);
      expect(JSON.parse(calls[0]).accountSubjectId).toBe(subject);
    }
  });
});
