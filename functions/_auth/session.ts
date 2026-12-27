// Global Classroom sign-in: sealed cookies and small crypto helpers (server only).
//
// gc_session is issued by the server only. Its value is an AES-GCM sealed blob,
// so the browser can neither read nor forge it, and it is HttpOnly so page
// scripts never see it. The account key is the PADIEM canonical subject.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const COOKIE_SESSION = 'gc_session';
export const COOKIE_REFRESH = 'gc_refresh';
export const COOKIE_STATE = 'gc_auth_state';
export const SESSION_PURPOSE = 'gc-session';

/** gc_session lifetime: one PADIEM access token (15 minutes). */
export const SESSION_MAX_AGE_SECONDS = 900;
/** Persona (test member) sessions are sealed once and last a week. */
export const PERSONA_SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
export const PERSONA_SUB_PREFIX = 'sub_persona_';
/** gc_refresh upper bound. PADIEM decides the real validity of the refresh token. */
export const REFRESH_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
/** Browsers drop cookies above ~4096 bytes; fail closed well below that. */
const MAX_COOKIE_VALUE = 3600;

export type EnvReader = (name: string) => string;

/** Trim BOM / zero-width / whitespace that sneaks in when a value is pasted into a dashboard. */
export const cleanSecret = (value: unknown): string =>
  String(value ?? '').replace(/^[\s\u200B\uFEFF]+|[\s\u200B\uFEFF]+$/g, '');

/** Error carrying only a short code. The code is the only thing that is ever logged. */
export class AuthFlowError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'AuthFlowError';
    this.code = code;
  }
}

export function b64url(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(text: string): Uint8Array {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) throw new AuthFlowError('invalid_encoding');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export const randomToken = (bytes = 32): string => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

/** Length-checked constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function aesKey(secret: string): Promise<CryptoKey> {
  let raw: Uint8Array;
  try {
    raw = fromB64url(cleanSecret(secret));
  } catch {
    throw new AuthFlowError('seal_key_unavailable');
  }
  if (raw.length !== 32) throw new AuthFlowError('seal_key_unavailable');
  return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** AES-GCM seal. `purpose` is bound as AAD so a cookie cannot be replayed as another cookie type. */
export async function seal(secret: string, purpose: string, value: unknown): Promise<string> {
  const key = await aesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(purpose) },
    key,
    enc.encode(JSON.stringify(value)),
  );
  const sealed = `${b64url(iv)}.${b64url(cipher)}`;
  if (sealed.length > MAX_COOKIE_VALUE) throw new AuthFlowError('cookie_too_large');
  return sealed;
}

/** Returns null for anything that is missing, tampered with, or sealed for another purpose. */
export async function unseal<T = unknown>(secret: string, purpose: string, token: string | undefined): Promise<T | null> {
  if (!token) return null;
  const key = await aesKey(secret); // configuration problems still surface as errors
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const clear = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64url(parts[0]) as BufferSource, additionalData: enc.encode(purpose) },
      key,
      fromB64url(parts[1]) as BufferSource,
    );
    return JSON.parse(dec.decode(clear)) as T;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const jar: Record<string, string> = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    if (name && !(name in jar)) jar[name] = part.slice(index + 1).trim();
  }
  return jar;
}

const COOKIE_ATTRS = 'Secure; HttpOnly; SameSite=Lax';

export const setCookie = (name: string, value: string, path: string, maxAge: number): string =>
  `${name}=${value}; Path=${path}; Max-Age=${maxAge}; ${COOKIE_ATTRS}`;

export const clearCookie = (name: string, path: string): string => `${name}=; Path=${path}; Max-Age=0; ${COOKIE_ATTRS}`;

// ---------------------------------------------------------------------------
// Session payloads (sealed inside the cookies)
// ---------------------------------------------------------------------------

/** Display data only. It is never used to identify or authorize anyone. */
export interface Profile {
  name: string;
  picture: string;
  email: string;
  emailVerified: boolean;
}

export const EMPTY_PROFILE: Profile = { name: '', picture: '', email: '', emailVerified: false };

export interface SessionData extends Profile {
  v: 1;
  /** PADIEM canonical subject (account_id). The only account key. */
  sub: string;
  sid: string;
  iat: number;
  exp: number;
  /** Set only for persona (test member) sessions; PADIEM sessions never carry it. */
  persona?: { kid: string };
}

const PERSONA_KID_PATTERN = /^pk_[0-9a-f]{16}$/;

export interface RefreshData extends Profile {
  v: 1;
  /** PADIEM refresh token. Only ever sent back to PADIEM by the server. */
  rt: string;
  sub: string;
  exp: number;
}

const SUB_PATTERN = /^sub_[A-Za-z0-9_-]{1,120}$/;

function profileOf(value: any): Profile | null {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.name !== 'string' || typeof value.picture !== 'string' || typeof value.email !== 'string') return null;
  if (typeof value.emailVerified !== 'boolean') return null;
  return { name: value.name, picture: value.picture, email: value.email, emailVerified: value.emailVerified };
}

export function asSessionData(value: any, nowSeconds: number): SessionData | null {
  const profile = profileOf(value);
  if (!profile || value.v !== 1 || typeof value.sub !== 'string' || !SUB_PATTERN.test(value.sub)) return null;
  if (typeof value.sid !== 'string' || !value.sid) return null;
  if (!Number.isSafeInteger(value.iat) || !Number.isSafeInteger(value.exp) || value.exp <= nowSeconds) return null;
  const personaSub = value.sub.startsWith(PERSONA_SUB_PREFIX);
  if (personaSub) {
    // A persona subject is only valid with the key id it was issued for.
    const kid = value.persona && typeof value.persona === 'object' ? value.persona.kid : null;
    if (typeof kid !== 'string' || !PERSONA_KID_PATTERN.test(kid)) return null;
    return { v: 1, sub: value.sub, sid: value.sid, iat: value.iat, exp: value.exp, ...profile, persona: { kid } };
  }
  if (value.persona !== undefined) return null;
  return { v: 1, sub: value.sub, sid: value.sid, iat: value.iat, exp: value.exp, ...profile };
}

export function asRefreshData(value: any, nowSeconds: number): RefreshData | null {
  const profile = profileOf(value);
  if (!profile || value.v !== 1 || typeof value.sub !== 'string' || !SUB_PATTERN.test(value.sub)) return null;
  if (typeof value.rt !== 'string' || !value.rt || value.rt.length > 2048) return null;
  if (!Number.isSafeInteger(value.exp) || value.exp <= nowSeconds) return null;
  return { v: 1, rt: value.rt, sub: value.sub, exp: value.exp, ...profile };
}

/**
 * Short, non-reversible handle for a subject. The browser gets this instead of the
 * canonical subject: enough to tell accounts apart, useless as an account key.
 */
export async function subjectRef(sub: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`gc-ref:${sub}`));
  return Array.from(new Uint8Array(digest).slice(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
}
