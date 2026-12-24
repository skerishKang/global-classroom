// PADIEM sign-in (padiem-auth) client for Global Classroom. Server only.
//
// Flow: /auth/login -> PADIEM login -> /auth/callback (state + PKCE S256) ->
// one-time code exchange authenticated with private_key_jwt (ES256) ->
// access token verified against the PADIEM JWKS -> server-issued gc_session.
//
// Secrets are read from environment variables only and are never logged,
// returned or embedded in an error message.

import {
  AuthFlowError,
  EMPTY_PROFILE,
  b64url,
  cleanSecret,
  fromB64url,
  randomToken,
  type EnvReader,
  type Profile,
} from './session';

export const PADIEM_ISSUER = 'https://auth.padiem.net';
export const PADIEM_CLIENT_ID = 'global-classroom';

/**
 * The only redirect URIs registered with PADIEM. Matching is exact: no wildcards,
 * no localhost, and the origin is never derived from a request header.
 */
export const CALLBACK_URIS: readonly string[] = [
  'https://global-classroom-8ff.pages.dev/auth/callback',
  'https://classroom.padiem.net/auth/callback',
  'https://auth-preview.global-classroom-8ff.pages.dev/auth/callback',
];

/** Server environment variable names (values are set in the hosting dashboard, never in the repo). */
export const ENV = {
  clientPrivateJwk: 'GC_AUTH_CLIENT_PRIVATE_JWK',
  clientKid: 'GC_AUTH_CLIENT_KID',
  stateKey: 'GC_AUTH_STATE_KEY',
  sessionKey: 'GC_SESSION_KEY',
  /** Comma / space / newline separated list of canonical subjects (sub_…) that are administrators. */
  adminSubs: 'GC_ADMIN_SUBS',
} as const;

/** Where the user may land after sign-in. Exact values only (no open redirect). */
export const NEXT_ALLOWED: readonly string[] = ['/', '/interview', '/transcribe', '/?mode=interview'];
export const NEXT_DEFAULT = '/';

export const validNext = (value: unknown): string =>
  typeof value === 'string' && NEXT_ALLOWED.includes(value) ? value : NEXT_DEFAULT;

export interface AuthDeps {
  env: EnvReader;
  fetcher: typeof fetch;
  /** Unix time in seconds. */
  now: () => number;
}

/** Callback URI for the origin a request arrived on, or null when that origin is not registered. */
export function callbackForOrigin(origin: string): string | null {
  const candidate = `${origin}/auth/callback`;
  return CALLBACK_URIS.includes(candidate) ? candidate : null;
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
}

export interface LoginStart {
  location: string;
  state: string;
  verifier: string;
  callback: string;
}

export async function startLogin(callback: string): Promise<LoginStart> {
  const state = randomToken(32);
  const verifier = randomToken(32); // 43 chars, within the RFC 7636 range
  const target = new URL(`${PADIEM_ISSUER}/login`);
  target.searchParams.set('client_id', PADIEM_CLIENT_ID);
  target.searchParams.set('redirect_uri', callback);
  target.searchParams.set('state', state);
  target.searchParams.set('code_challenge', await pkceChallenge(verifier));
  target.searchParams.set('code_challenge_method', 'S256');
  return { location: target.href, state, verifier, callback };
}

// ---------------------------------------------------------------------------
// private_key_jwt client authentication
// ---------------------------------------------------------------------------

/** Never include the parsing error: V8 JSON errors can quote the start of the input. */
async function clientSigningKey(env: EnvReader): Promise<{ key: CryptoKey; kid: string }> {
  const kid = cleanSecret(env(ENV.clientKid));
  let jwk: any;
  try {
    jwk = JSON.parse(cleanSecret(env(ENV.clientPrivateJwk)));
  } catch {
    throw new AuthFlowError('client_key_unavailable');
  }
  if (!kid || !jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.d !== 'string' || !jwk.d) {
    throw new AuthFlowError('client_key_unavailable');
  }
  try {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    return { key, kid };
  } catch {
    throw new AuthFlowError('client_key_unavailable');
  }
}

const json64 = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));

export async function buildClientAssertion(env: EnvReader, nowSeconds: number): Promise<string> {
  const { key, kid } = await clientSigningKey(env);
  const input = `${json64({ alg: 'ES256', kid })}.${json64({
    iss: PADIEM_CLIENT_ID,
    sub: PADIEM_CLIENT_ID,
    aud: `${PADIEM_ISSUER}/token`,
    iat: nowSeconds,
    exp: nowSeconds + 120,
    jti: randomToken(16),
  })}`;
  // WebCrypto ECDSA returns the raw r||s form that JWS ES256 requires.
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(input));
  return `${input}.${b64url(signature)}`;
}

const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

async function authenticatedForm(deps: AuthDeps, params: Record<string, string>): Promise<URLSearchParams> {
  return new URLSearchParams({
    client_id: PADIEM_CLIENT_ID,
    client_assertion_type: ASSERTION_TYPE,
    client_assertion: await buildClientAssertion(deps.env, deps.now()),
    ...params,
  });
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  profile?: unknown;
}

async function postToken(deps: AuthDeps, params: Record<string, string>): Promise<TokenResponse> {
  const body = await authenticatedForm(deps, params);
  let response: Response;
  try {
    response = await deps.fetcher(`${PADIEM_ISSUER}/token`, {
      method: 'POST',
      body,
      redirect: 'manual',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new AuthFlowError('upstream_unavailable');
  }
  if (!response.ok) {
    const problem: any = await response.json().catch(() => null);
    if (response.status === 400 && problem?.error === 'invalid_grant') throw new AuthFlowError('invalid_grant');
    throw new AuthFlowError('token_exchange_failed');
  }
  const tokens: any = await response.json().catch(() => null);
  if (!tokens || typeof tokens.access_token !== 'string' || !tokens.access_token) throw new AuthFlowError('token_exchange_failed');
  return {
    access_token: tokens.access_token,
    refresh_token: typeof tokens.refresh_token === 'string' && tokens.refresh_token ? tokens.refresh_token : undefined,
    profile: tokens.profile,
  };
}

export const exchangeCode = (deps: AuthDeps, code: string, redirectUri: string, verifier: string) =>
  postToken(deps, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier });

export const exchangeRefresh = (deps: AuthDeps, refreshToken: string) =>
  postToken(deps, { grant_type: 'refresh_token', refresh_token: refreshToken });

/** Best-effort revoke at PADIEM. Local cookies are cleared by the caller whatever happens here. */
export async function revokeRefresh(deps: AuthDeps, refreshToken: string): Promise<boolean> {
  try {
    const body = await authenticatedForm(deps, { refresh_token: refreshToken });
    const response = await deps.fetcher(`${PADIEM_ISSUER}/logout`, {
      method: 'POST',
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Access token verification (JWKS, ES256)
// ---------------------------------------------------------------------------

export interface VerifiedAccess {
  /** PADIEM canonical subject (the access token's account_id). */
  sub: string;
  sid: string;
  /** Unix seconds. */
  exp: number;
}

const JWKS_URL = `${PADIEM_ISSUER}/.well-known/jwks.json`;
const ACCOUNT_ID = /^sub_[A-Za-z0-9_-]{1,120}$/;
const CLOCK_SKEW_SECONDS = 30;

const strictDecode = new TextDecoder('utf-8', { fatal: true });
const decodePart = (part: string) => JSON.parse(strictDecode.decode(fromB64url(part)));

export function createAccessVerifier(deps: Pick<AuthDeps, 'fetcher' | 'now'>, cacheMs = 300_000) {
  let cached: any[] | null = null;
  let cachedUntil = 0;
  const clock = () => Date.now();

  async function keys(force: boolean): Promise<any[]> {
    if (!force && cached && clock() < cachedUntil) return cached;
    let response: Response;
    try {
      response = await deps.fetcher(JWKS_URL, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    } catch {
      throw new AuthFlowError('jwks_unavailable');
    }
    if (!response.ok) throw new AuthFlowError('jwks_unavailable');
    const data: any = await response.json().catch(() => null);
    if (!Array.isArray(data?.keys)) throw new AuthFlowError('jwks_unavailable');
    cached = data.keys;
    cachedUntil = clock() + cacheMs;
    return data.keys;
  }

  async function find(kid: string): Promise<JsonWebKey> {
    const match = (list: any[]) =>
      list.filter((k) => k && k.kid === kid && k.kty === 'EC' && k.crv === 'P-256' && !k.d && (!k.alg || k.alg === 'ES256') && (!k.use || k.use === 'sig'));
    let candidates = match(await keys(false));
    if (!candidates.length) candidates = match(await keys(true));
    if (candidates.length !== 1) throw new AuthFlowError('token_invalid');
    return candidates[0];
  }

  return async function verify(token: string): Promise<VerifiedAccess> {
    try {
      if (typeof token !== 'string') throw new AuthFlowError('token_invalid');
      const parts = token.split('.');
      if (parts.length !== 3) throw new AuthFlowError('token_invalid');
      const head = decodePart(parts[0]);
      const body = decodePart(parts[1]);
      if (head.alg !== 'ES256' || head.typ !== 'JWT' || typeof head.kid !== 'string' || !head.kid || head.crit || head.jku || head.jwk || head.x5u) {
        throw new AuthFlowError('token_invalid');
      }
      const publicKey = await crypto.subtle.importKey('jwk', await find(head.kid), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      const valid = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        fromB64url(parts[2]) as BufferSource,
        new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
      );
      if (!valid) throw new AuthFlowError('token_invalid');
      const now = deps.now();
      if (
        body.iss !== PADIEM_ISSUER || body.aud !== PADIEM_CLIENT_ID || body.token_use !== 'access' ||
        !Number.isSafeInteger(body.iat) || body.iat > now + CLOCK_SKEW_SECONDS ||
        !Number.isSafeInteger(body.exp) || body.exp <= now || body.exp > body.iat + 900 ||
        typeof body.sub !== 'string' || !body.sub || typeof body.sid !== 'string' || !body.sid
      ) {
        throw new AuthFlowError('token_invalid');
      }
      // A valid token without a usable account number gets its own code: it means the
      // issuer's contract changed, not that somebody presented a bad token.
      if (typeof body.account_id !== 'string' || !ACCOUNT_ID.test(body.account_id)) {
        throw new AuthFlowError('account_id_missing');
      }
      return { sub: body.account_id, sid: body.sid, exp: body.exp };
    } catch (error) {
      if (error instanceof AuthFlowError) throw error;
      throw new AuthFlowError('token_invalid'); // never surface parser/crypto messages
    }
  };
}

// ---------------------------------------------------------------------------
// Administrators (server decision only)
// ---------------------------------------------------------------------------

const ADMIN_SUB = /^sub_[A-Za-z0-9_-]{1,120}$/;

/**
 * Parses GC_ADMIN_SUBS. Only canonical subjects count: anything else (an email address, a typo,
 * a pasted label) is ignored, so a malformed list can only ever grant less, never more.
 */
export function parseAdminSubs(raw: string): Set<string> {
  return new Set(String(raw || '').split(/[\s,;]+/).filter((entry) => ADMIN_SUB.test(entry)));
}

/** Administrator status is decided here, from the server environment, on every /auth/me. It is never stored in a cookie. */
export const isAdminSub = (env: EnvReader, sub: string): boolean => ADMIN_SUB.test(sub) && parseAdminSubs(env(ENV.adminSubs)).has(sub);

// ---------------------------------------------------------------------------
// Profile (display only)
// ---------------------------------------------------------------------------

const clip = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';

function safePicture(value: unknown): string {
  const text = clip(value, 300);
  if (!text) return '';
  try {
    return new URL(text).protocol === 'https:' ? text : '';
  } catch {
    return '';
  }
}

/**
 * Reads name / picture / email / email_verified from the token response's `profile` object.
 * These values are display data: they never identify or authorize anyone. If the profile
 * names a different subject than the verified token, it is ignored.
 */
export function extractProfile(tokenProfile: unknown, accountId: string): Profile {
  const source: any = tokenProfile && typeof tokenProfile === 'object' ? tokenProfile : null;
  if (!source) return { ...EMPTY_PROFILE };
  if (typeof source.sub === 'string' && source.sub !== accountId) return { ...EMPTY_PROFILE };
  // An unverified address may belong to somebody else, so it is neither stored nor shown.
  const emailVerified = source.email_verified === true;
  return {
    name: clip(source.name, 80),
    picture: safePicture(source.picture),
    email: emailVerified ? clip(source.email, 254) : '',
    emailVerified,
  };
}
