import {
  COOKIE_SESSION,
  SESSION_PURPOSE,
  asSessionData,
  cleanSecret,
  parseCookies,
  unseal,
  type SessionData,
} from './session';

/**
 * Reads gc_session from the request cookie and returns only the account subject (sub).
 * Missing, malformed, forged or expired cookies return null.
 * A broken GC_SESSION_KEY throws so the proxy can fail closed with 503 auth_unavailable.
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
  return session ? session.sub : null;
}
