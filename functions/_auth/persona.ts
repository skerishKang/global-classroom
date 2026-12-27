// Persona (test member) keys: the one place the Pages side asks the API server.
//
// The request is signed with the shared proxy secret (signProof) for the
// internal path, the caller's IP and the public host. Keys and response bodies
// are never logged, and the upstream answer is never shown to the browser.
import { signProof, usableSecret } from '../_lib/proof.js';
import { cleanSecret } from './session';

const TIMEOUT_MS = 5_000;
const LOGIN_PATH = '/api/_internal/persona-login';
const CHECK_PATH = '/api/_internal/persona-check';

type Env = Record<string, unknown>;

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

function apiOrigin(value: unknown): string | null {
  let url: URL;
  try {
    url = new URL(typeof value === 'string' ? value.trim() : '');
  } catch {
    return null;
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  if (url.protocol === 'https:') return url.origin;
  // Plain HTTP is accepted for local verification only.
  return url.protocol === 'http:' && LOOPBACK.has(url.hostname) ? url.origin : null;
}

export type PersonaLoginResult =
  | { kind: 'ok'; keyId: string; subject: string; name: string }
  | { kind: 'invalid' }
  | { kind: 'rate_limited'; retryAfter: string }
  | { kind: 'unavailable' };

export type PersonaCheckResult = 'active' | 'inactive' | 'unavailable';

async function ask(
  env: Env,
  path: string,
  payload: Record<string, string>,
  clientIp: string,
  clientHost: string,
): Promise<{ status: number; body: any; retryAfter: string | null } | null> {
  const origin = apiOrigin(env?.GC_API_ORIGIN);
  const secret = usableSecret(cleanSecret(env?.GC_PROXY_SECRET));
  if (!origin || !secret) return null;
  try {
    const proof = await signProof(secret, {
      method: 'POST', path, clientIp: clientIp.slice(0, 64), clientHost,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(`${origin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...proof },
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: controller.signal,
      });
      const type = (response.headers.get('content-type') ?? '').toLowerCase();
      if (!/^application\/json\s*(;|$)/.test(type)) return null;
      let body: any = null;
      try { body = await response.json(); } catch { return null; }
      return { status: response.status, body, retryAfter: response.headers.get('retry-after') };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export async function personaLogin(
  env: Env,
  input: { key: string; clientIp: string; clientHost: string },
): Promise<PersonaLoginResult> {
  const answer = await ask(env, LOGIN_PATH, { key: input.key }, input.clientIp, input.clientHost);
  if (!answer) return { kind: 'unavailable' };
  if (answer.status === 200) {
    const keyId = answer.body?.keyId;
    const subject = answer.body?.subject;
    const name = answer.body?.name;
    if (typeof keyId !== 'string' || typeof subject !== 'string' || typeof name !== 'string') {
      return { kind: 'unavailable' };
    }
    return { kind: 'ok', keyId, subject, name };
  }
  if (answer.status === 401) return { kind: 'invalid' };
  if (answer.status === 429) {
    const retryAfter = answer.retryAfter && /^\d+$/.test(answer.retryAfter) ? answer.retryAfter : '600';
    return { kind: 'rate_limited', retryAfter };
  }
  return { kind: 'unavailable' };
}

export async function personaCheck(
  env: Env,
  input: { keyId: string; subject: string; clientIp: string; clientHost: string },
): Promise<PersonaCheckResult> {
  const answer = await ask(env, CHECK_PATH, { keyId: input.keyId, subject: input.subject }, input.clientIp, input.clientHost);
  if (!answer || answer.status !== 200 || typeof answer.body?.active !== 'boolean') return 'unavailable';
  return answer.body.active ? 'active' : 'inactive';
}

/** The caller's public IP, as the edge sets it. Empty when unknown. */
export const clientIpOf = (request: Request): string =>
  (request.headers.get('cf-connecting-ip') ?? '').trim();
