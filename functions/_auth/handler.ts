// Global Classroom sign-in routes (PADIEM / padiem-auth).
//
//   GET  /auth/login     start: state + PKCE, redirect to PADIEM
//   GET  /auth/callback  return from PADIEM: server-side code exchange, issue gc_session
//   GET  /auth/me        who am I (refreshes the session when it has expired)
//   POST /auth/logout    revoke at PADIEM (best effort) and clear every cookie
//
// Served by functions/auth/[[path]].js on Cloudflare Pages. Sign-in never goes
// through the API server.

import {
  AuthFlowError,
  COOKIE_REFRESH,
  COOKIE_SESSION,
  COOKIE_STATE,
  REFRESH_MAX_AGE_SECONDS,
  SESSION_MAX_AGE_SECONDS,
  SESSION_PURPOSE,
  asRefreshData,
  asSessionData,
  clearCookie,
  parseCookies,
  safeEqual,
  seal,
  setCookie,
  subjectRef,
  unseal,
  type EnvReader,
  type Profile,
  type RefreshData,
  type SessionData,
} from './session';
import { clientIpOf, personaCheck } from './persona';
import {
  ENV,
  callbackForOrigin,
  createAccessVerifier,
  exchangeCode,
  exchangeRefresh,
  extractProfile,
  isAdminSub,
  revokeRefresh,
  startLogin,
  validNext,
  type AuthDeps,
  type VerifiedAccess,
} from './padiem';

const STATE_PURPOSE = 'gc-state';
const REFRESH_PURPOSE = 'gc-refresh';
const STATE_MAX_AGE_SECONDS = 600;

interface StateData {
  v: 1;
  state: string;
  verifier: string;
  callback: string;
  next: string;
  exp: number;
}

const BASE_HEADERS = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

function respond(status: number, body: unknown, cookies: string[] = [], extra: Record<string, string> = {}): Response {
  const headers = new Headers({ ...BASE_HEADERS, 'content-type': 'application/json; charset=utf-8', ...extra });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ ...BASE_HEADERS, location });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

/** Failed sign-in goes back to the first screen with a short code; the app shows one line. */
const failure = (origin: string, code: 'invalid_state' | 'denied' | 'unavailable', cookies: string[] = []) =>
  redirect(`${origin}/?login_error=${code}`, cookies);

/** Only the short code is ever logged: no tokens, codes, keys or provider messages. */
function logFailure(path: string, error: unknown) {
  const code = error instanceof AuthFlowError ? error.code : 'unexpected';
  console.warn('[gc-auth]', path, code);
}

export function createAuthHandler(overrides: Partial<AuthDeps> & { env: EnvReader }) {
  const deps: AuthDeps = {
    env: overrides.env,
    fetcher: overrides.fetcher ?? ((input, init) => fetch(input, init)),
    now: overrides.now ?? (() => Math.floor(Date.now() / 1000)),
  };
  const verify = createAccessVerifier(deps);

  const clearAll = () => [
    clearCookie(COOKIE_SESSION, '/'),
    clearCookie(COOKIE_REFRESH, '/auth'),
    clearCookie(COOKIE_STATE, '/auth'),
  ];

  async function issueCookies(access: VerifiedAccess, refreshToken: string | undefined, profile: Profile): Promise<string[]> {
    const now = deps.now();
    const exp = Math.min(access.exp, now + SESSION_MAX_AGE_SECONDS);
    const key = deps.env(ENV.sessionKey);
    const session: SessionData = { v: 1, sub: access.sub, sid: access.sid, iat: now, exp, ...profile };
    const cookies = [setCookie(COOKIE_SESSION, await seal(key, SESSION_PURPOSE, session), '/', Math.max(1, exp - now))];
    if (refreshToken) {
      const refresh: RefreshData = { v: 1, rt: refreshToken, sub: access.sub, exp: now + REFRESH_MAX_AGE_SECONDS, ...profile };
      cookies.push(setCookie(COOKIE_REFRESH, await seal(key, REFRESH_PURPOSE, refresh), '/auth', REFRESH_MAX_AGE_SECONDS));
    } else {
      cookies.push(clearCookie(COOKIE_REFRESH, '/auth'));
    }
    return cookies;
  }

  async function publicUser(data: Profile & { sub: string }) {
    return {
      authenticated: true,
      user: {
        ref: await subjectRef(data.sub),
        name: data.name,
        picture: data.picture,
        email: data.email,
        emailVerified: data.emailVerified,
        // Shown to the member in settings. Only ever returned for the caller's own session.
        accountId: data.sub,
      },
      // Decided on the server from GC_ADMIN_SUBS for this very response; the cookie carries no role.
      isAdmin: isAdminSub(deps.env, data.sub),
    };
  }

  /** Sign-in works only on the addresses registered with PADIEM. */
  function unregistered(url: URL): Response {
    logFailure(url.pathname, new AuthFlowError('origin_not_registered'));
    return respond(400, { error: 'origin_not_registered' });
  }

  async function login(url: URL): Promise<Response> {
    const callback = callbackForOrigin(url.origin);
    if (!callback) return unregistered(url);
    try {
      const next = validNext(url.searchParams.get('next'));
      const start = await startLogin(callback);
      const sealed = await seal(deps.env(ENV.stateKey), STATE_PURPOSE, {
        v: 1, state: start.state, verifier: start.verifier, callback, next, exp: deps.now() + STATE_MAX_AGE_SECONDS,
      } satisfies StateData);
      return redirect(start.location, [setCookie(COOKIE_STATE, sealed, '/auth', STATE_MAX_AGE_SECONDS)]);
    } catch (error) {
      logFailure(url.pathname, error);
      return failure(url.origin, 'unavailable');
    }
  }

  async function callback(request: Request, url: URL): Promise<Response> {
    if (!callbackForOrigin(url.origin)) return unregistered(url);
    const jar = parseCookies(request.headers.get('cookie'));
    try {
      const state = await unseal<StateData>(deps.env(ENV.stateKey), STATE_PURPOSE, jar[COOKIE_STATE]);
      const expectedCallback = callbackForOrigin(url.origin);
      const returnedState = url.searchParams.get('state') || '';
      if (
        !state || state.v !== 1 || !expectedCallback || state.callback !== expectedCallback ||
        !Number.isSafeInteger(state.exp) || state.exp <= deps.now() ||
        typeof state.state !== 'string' || !state.state || !safeEqual(state.state, returnedState)
      ) {
        logFailure(url.pathname, new AuthFlowError('invalid_state'));
        return failure(url.origin, 'invalid_state', [clearCookie(COOKIE_STATE, '/auth')]);
      }
      if (url.searchParams.has('error')) {
        logFailure(url.pathname, new AuthFlowError('denied'));
        return failure(url.origin, 'denied', [clearCookie(COOKIE_STATE, '/auth')]);
      }
      const code = url.searchParams.get('code') || '';
      if (!code || code.length > 512) {
        logFailure(url.pathname, new AuthFlowError('invalid_state'));
        return failure(url.origin, 'invalid_state', [clearCookie(COOKIE_STATE, '/auth')]);
      }

      const tokens = await exchangeCode(deps, code, expectedCallback, state.verifier);
      const access = await verify(tokens.access_token);
      const profile = extractProfile(tokens.profile, access.sub);
      const cookies = await issueCookies(access, tokens.refresh_token, profile);
      cookies.push(clearCookie(COOKIE_STATE, '/auth'));
      return redirect(`${url.origin}${validNext(state.next)}`, cookies);
    } catch (error) {
      logFailure(url.pathname, error);
      return failure(url.origin, 'unavailable', [clearCookie(COOKIE_STATE, '/auth')]);
    }
  }

  async function me(request: Request, url: URL): Promise<Response> {
    const jar = parseCookies(request.headers.get('cookie'));
    try {
      const now = deps.now();
      const key = deps.env(ENV.sessionKey);
      const session = asSessionData(await unseal(key, SESSION_PURPOSE, jar[COOKIE_SESSION]), now);
      if (session?.persona) {
        // A persona session is only good while its key is still live upstream.
        const state = await personaCheck(
          { GC_API_ORIGIN: deps.env('GC_API_ORIGIN'), GC_PROXY_SECRET: deps.env('GC_PROXY_SECRET') },
          { keyId: session.persona.kid, subject: session.sub, clientIp: clientIpOf(request), clientHost: url.host },
        );
        if (state === 'inactive') return respond(401, { authenticated: false }, clearAll());
        if (state !== 'active') return respond(503, { authenticated: false, error: 'auth_unavailable' });
        return respond(200, {
          authenticated: true,
          user: {
            ref: await subjectRef(session.sub),
            name: session.name,
            picture: '',
            email: '',
            emailVerified: false,
            accountId: session.sub,
          },
          isAdmin: false,
        });
      }
      if (session) return respond(200, await publicUser(session));

      const refresh = asRefreshData(await unseal(key, REFRESH_PURPOSE, jar[COOKIE_REFRESH]), now);
      if (!refresh) {
        const stale = [COOKIE_SESSION, COOKIE_REFRESH].some((name) => name in jar);
        return respond(401, { authenticated: false }, stale ? clearAll() : []);
      }

      try {
        const tokens = await exchangeRefresh(deps, refresh.rt);
        const access = await verify(tokens.access_token);
        if (access.sub !== refresh.sub) throw new AuthFlowError('token_invalid'); // the subject never changes mid-session
        const profile = tokens.profile
          ? extractProfile(tokens.profile, access.sub)
          : { name: refresh.name, picture: refresh.picture, email: refresh.email, emailVerified: refresh.emailVerified };
        const cookies = await issueCookies(access, tokens.refresh_token ?? refresh.rt, profile);
        return respond(200, await publicUser({ ...profile, sub: access.sub }), cookies);
      } catch (error) {
        logFailure(url.pathname, error);
        if (error instanceof AuthFlowError && (error.code === 'upstream_unavailable' || error.code === 'jwks_unavailable')) {
          return respond(503, { authenticated: false, error: 'auth_unavailable' });
        }
        if (error instanceof AuthFlowError && error.code === 'invalid_grant') {
          // Another tab may have just rotated the refresh token. Keep the cookies (that tab's rotated
          // value may already be in the jar) and let the client ask once more.
          return respond(401, { authenticated: false, retry: true });
        }
        return respond(401, { authenticated: false }, clearAll());
      }
    } catch (error) {
      logFailure(url.pathname, error);
      return respond(503, { authenticated: false, error: 'auth_unavailable' });
    }
  }

  async function logout(request: Request, url: URL): Promise<Response> {
    if (request.headers.get('origin') !== url.origin) return respond(403, { error: 'invalid_origin' });
    const jar = parseCookies(request.headers.get('cookie'));
    let revoked = false;
    try {
      const refresh = asRefreshData(await unseal(deps.env(ENV.sessionKey), REFRESH_PURPOSE, jar[COOKIE_REFRESH]), deps.now());
      if (refresh) revoked = await revokeRefresh(deps, refresh.rt);
    } catch (error) {
      logFailure(url.pathname, error);
    }
    // Local sign-out never depends on PADIEM being reachable.
    return respond(200, { ok: true, revoked }, clearAll());
  }

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();
    const only = (allowed: string) => respond(405, { error: 'method_not_allowed' }, [], { allow: allowed });

    switch (path) {
      case '/auth/login': return method === 'GET' ? login(url) : only('GET');
      case '/auth/callback': return method === 'GET' ? callback(request, url) : only('GET');
      case '/auth/me': return method === 'GET' ? me(request, url) : only('GET');
      case '/auth/logout': return method === 'POST' ? logout(request, url) : only('POST');
      default: return respond(404, { error: 'not_found' });
    }
  };
}
