// API-server-only persona endpoints. A signed request from the Pages proxy is
// the only way in (app.ts verifies the proof first), and only the two public
// hosts of this product get an answer.
import { PERSONA_HOSTS } from '../functions/_lib/routes.js';
import type { ApiRequest, ApiResponse } from './handlers';
import { createPersonaLimiter, type PersonaStore } from './personaKeys';

const MAX_BODY_BYTES = 1024;
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

const json = (status: number, payload: Record<string, unknown>, headers: Record<string, string> = {}): ApiResponse => ({
  status,
  headers: { ...JSON_HEADERS, ...headers },
  body: JSON.stringify(payload),
});

function fieldsOf(body: Buffer): Record<string, unknown> | null {
  if (body.length > MAX_BODY_BYTES) return null;
  try {
    const parsed = JSON.parse(body.toString('utf8') || '{}');
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

const onlyKeys = (value: Record<string, unknown>, keys: string[]): boolean => {
  const present = Object.keys(value);
  return present.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
};

export function createPersonaEndpoints(store: PersonaStore, options: { now?: () => number } = {}) {
  const limiter = createPersonaLimiter({ now: options.now });

  const hostAllowed = (request: ApiRequest): boolean => PERSONA_HOSTS.includes(request.clientHost);
  const clientKey = (request: ApiRequest): string => `${(request.headers['x-nf-client-connection-ip'] || 'unknown').slice(0, 64)}|${request.clientHost}`;

  const hostGuard = (request: ApiRequest): ApiResponse | null => {
    if (!hostAllowed(request)) return json(503, { error: '시험 회원 키 기능을 사용할 수 없습니다.', code: 'persona_unavailable' });
    return null;
  };

  const login = async (request: ApiRequest): Promise<ApiResponse> => {
    const hostBlocked = hostGuard(request);
    if (hostBlocked) return hostBlocked;
    // Only wrong-key login attempts are counted. A live session's check must
    // keep working from the same address while someone is guessing keys there.
    const wait = limiter.blocked(clientKey(request));
    if (wait > 0) {
      return json(429, { error: '시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.', code: 'persona_rate_limited' }, { 'retry-after': String(wait) });
    }
    const fields = fieldsOf(request.body);
    if (!fields || !onlyKeys(fields, ['key']) || typeof fields.key !== 'string') {
      limiter.fail(clientKey(request));
      return json(401, { error: '개인 키를 확인할 수 없습니다.', code: 'persona_key_invalid' });
    }
    const found = store.login(fields.key);
    if (!found) {
      limiter.fail(clientKey(request));
      return json(401, { error: '개인 키를 확인할 수 없습니다.', code: 'persona_key_invalid' });
    }
    return json(200, { keyId: found.keyId, subject: found.subject, name: found.name });
  };

  const check = async (request: ApiRequest): Promise<ApiResponse> => {
    const hostBlocked = hostGuard(request);
    if (hostBlocked) return hostBlocked;
    // The check never reads or feeds the login failure limiter.
    const fields = fieldsOf(request.body);
    if (!fields || !onlyKeys(fields, ['keyId', 'subject'])
      || typeof fields.keyId !== 'string' || typeof fields.subject !== 'string') {
      return json(400, { error: '요청 형식이 올바르지 않습니다.', code: 'persona_request_invalid' });
    }
    return json(200, { active: store.check(fields.keyId, fields.subject) });
  };

  return { login, check };
}
