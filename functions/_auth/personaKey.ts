// POST /api/auth/persona-key: exchange a persona (test member) key for the
// usual sealed gc_session cookie. The key itself is only ever sent upstream.
import {
  COOKIE_REFRESH,
  COOKIE_SESSION,
  COOKIE_STATE,
  PERSONA_SESSION_MAX_AGE_SECONDS,
  SESSION_PURPOSE,
  AuthFlowError,
  clearCookie,
  cleanSecret,
  randomToken,
  seal,
  setCookie,
  type EnvReader,
  type SessionData,
} from './session';
import { ENV, callbackForOrigin } from './padiem';
import { clientIpOf, personaLogin } from './persona';

const MAX_BODY_BYTES = 1024;
const BASE_HEADERS = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

function respond(status: number, body: unknown, cookies: string[] = [], extra: Record<string, string> = {}): Response {
  const headers = new Headers({ ...BASE_HEADERS, 'content-type': 'application/json; charset=utf-8', ...extra });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

export function createPersonaKeyHandler(overrides: { env: EnvReader; now?: () => number }) {
  const env = overrides.env;
  const now = overrides.now ?? (() => Math.floor(Date.now() / 1000));

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method.toUpperCase() !== 'POST') {
      return respond(405, { error: '허용되지 않은 메서드입니다.' }, [], { allow: 'POST' });
    }
    if (!callbackForOrigin(url.origin)) return respond(400, { error: 'origin_not_registered' });

    const type = (request.headers.get('content-type') ?? '').toLowerCase();
    if (!/^application\/json\s*(;|$)/.test(type)) {
      return respond(415, { error: '지원하지 않는 형식입니다.' });
    }
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== url.origin) return respond(403, { error: 'invalid_origin' });

    let text = '';
    try { text = await request.text(); } catch { text = ''; }
    if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
      return respond(413, { error: '요청 본문이 너무 큽니다.' });
    }

    let key = '';
    try {
      const parsed = JSON.parse(text || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        && Object.keys(parsed).length === 1 && typeof parsed.key === 'string') {
        key = parsed.key;
      }
    } catch { /* falls through to invalid */ }
    if (!key || key.length > 200) {
      return respond(401, { error: '개인 키를 확인할 수 없습니다.', code: 'persona_key_invalid' });
    }

    const result = await personaLogin(
      { GC_API_ORIGIN: env('GC_API_ORIGIN'), GC_PROXY_SECRET: env('GC_PROXY_SECRET') },
      { key, clientIp: clientIpOf(request), clientHost: url.host },
    );
    if (result.kind === 'invalid') {
      return respond(401, { error: '개인 키를 확인할 수 없습니다.', code: 'persona_key_invalid' });
    }
    if (result.kind === 'rate_limited') {
      return respond(429, { error: '시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.', code: 'persona_rate_limited' },
        [], { 'retry-after': result.retryAfter });
    }
    if (result.kind !== 'ok') {
      return respond(503, { error: '로그인 정보를 확인할 수 없습니다.', code: 'auth_unavailable' });
    }

    try {
      const issuedAt = now();
      const session: SessionData = {
        v: 1,
        sub: result.subject,
        sid: randomToken(16),
        iat: issuedAt,
        exp: issuedAt + PERSONA_SESSION_MAX_AGE_SECONDS,
        name: result.name,
        picture: '',
        email: '',
        emailVerified: false,
        persona: { kid: result.keyId },
      };
      const sealed = await seal(cleanSecret(env(ENV.sessionKey)), SESSION_PURPOSE, session);
      return respond(200, { ok: true }, [
        setCookie(COOKIE_SESSION, sealed, '/', PERSONA_SESSION_MAX_AGE_SECONDS),
        clearCookie(COOKIE_REFRESH, '/auth'),
        clearCookie(COOKIE_STATE, '/auth'),
      ]);
    } catch (error) {
      console.warn('[gc-auth] persona-key', error instanceof AuthFlowError ? error.code : 'unexpected');
      return respond(503, { error: '로그인 정보를 확인할 수 없습니다.', code: 'auth_unavailable' });
    }
  };
}
