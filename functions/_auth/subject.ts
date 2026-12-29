import {
  COOKIE_SESSION,
  type EnvReader,
  SESSION_PURPOSE,
  asSessionData,
  cleanSecret,
  parseCookies,
  unseal,
  type SessionData,
} from './session';
import { clientIpOf, personaCheck } from './persona';
import { isAdminSub } from './padiem';
import { liveDisplayName } from '../_lib/liveProof.js';

/**
 * Reads gc_session from the request cookie and returns only the account subject (sub).
 * Missing, malformed, forged or expired cookies return null.
 * A broken GC_SESSION_KEY throws so the proxy can fail closed with 503 auth_unavailable.
 *
 * A persona (test member) session is checked with the API server every time:
 * a revoked key returns null (the caller sees 401 login_required), and a check
 * that cannot be made throws (503 auth_unavailable).
 */
export async function sessionSubject(
  request: Request,
  env: Record<string, unknown>,
): Promise<string | null> {
  const token = parseCookies(request.headers.get('cookie'))[COOKIE_SESSION];
  if (!token) return null;
  const key = cleanSecret(env?.GC_SESSION_KEY);
  const data = await unseal<SessionData>(key, SESSION_PURPOSE, token);
  const session = asSessionData(data, Math.floor(Date.now() / 1000));
  if (!session) return null;
  if (!session.persona) return session.sub;

  const state = await personaCheck(
    { GC_API_ORIGIN: env?.GC_API_ORIGIN, GC_PROXY_SECRET: env?.GC_PROXY_SECRET },
    {
      keyId: session.persona.kid,
      subject: session.sub,
      clientIp: clientIpOf(request),
      clientHost: new URL(request.url).host,
    },
  );
  if (state === 'active') return session.sub;
  if (state === 'inactive') return null;
  throw new Error('auth_unavailable');
}

export interface SessionIdentity {
  subject: string;
  /** Only administrators and persona sessions carry a role. */
  role?: string;
  /** Opt-in display data only, never an authorization input. */
  name?: string;
}

/**
 * Identity for the proxy's signed-account routes (the AI routes and
 * /api/membership). Nothing is asked upstream: a revoked persona key is still
 * signed, and the API server decides with its own table.
 * Missing, malformed, expired or unreadable cookies return null (the proxy then
 * signs the request without an account and the server does the blocking).
 */
export async function sessionIdentity(
  request: Request,
  env: Record<string, unknown>,
  { includeName = false }: { includeName?: boolean } = {},
): Promise<SessionIdentity | null> {
  const token = parseCookies(request.headers.get('cookie'))[COOKIE_SESSION];
  if (!token) return null;
  const key = cleanSecret(env?.GC_SESSION_KEY);
  const data = await unseal<SessionData>(key, SESSION_PURPOSE, token);
  const session = asSessionData(data, Math.floor(Date.now() / 1000));
  if (!session) return null;
  const identity: SessionIdentity = { subject: session.sub };
  const readEnv: EnvReader = (name) => cleanSecret(env?.[name]);
  if (session.persona) identity.role = `persona:${session.persona.kid}`;
  else if (isAdminSub(readEnv, session.sub)) identity.role = 'admin';
  if (includeName) {
    const name = liveDisplayName(session.name);
    if (name) identity.name = name;
  }
  return identity;
}
