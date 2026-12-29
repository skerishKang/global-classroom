// Pages Functions proxy: forwards the fixed API surface to one upstream.
//
// - Only routes.js entries are forwarded; other /api/* requests end as JSON here
//   and never fall through to the static site.
// - The upstream comes from env.GC_API_ORIGIN alone. Nothing in the request can
//   change it.
// - The request body is passed on as a stream without being read, so large audio
//   costs no edge CPU time.
// - HTML, redirects and other non-JSON upstream answers become a JSON 502, and a
//   missed deadline becomes a JSON 504.
import { MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES, ROUTES, SIGNED_ACCOUNT_ROUTES } from './routes.js';
import { signProof, usableSecret } from './proof.js';

const REQUEST_HEADERS = ['content-type', 'accept', 'x-user-api-key', 'x-user-groq-key', 'x-device-id', 'x-trial-session'];
const RESPONSE_HEADERS = ['content-type', 'cache-control', 'retry-after', 'x-trial-remaining', 'x-trial-store'];
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

/** @param {number} status @param {string} code @param {string} error @param {Record<string, string>} [headers] */
function jsonError(status, code, error, headers = {}) {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });
}

/** @param {unknown} value */
export function upstreamOrigin(value) {
  let url;
  try { url = new URL(typeof value === 'string' ? value.trim() : ''); } catch { return null; }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  if (url.protocol === 'https:') return url.origin;
  // Plain HTTP is accepted for local verification only.
  return url.protocol === 'http:' && LOOPBACK.has(url.hostname) ? url.origin : null;
}

/**
 * @param {{
 *   fetcher?: typeof fetch,
 *   timeoutMs?: number,
 *   sessionSubject?: (request: Request, env: Record<string, unknown>) => Promise<string | null>,
 *   sessionIdentity?: (request: Request, env: Record<string, unknown>) => Promise<{ subject: string, role?: string } | null>,
 * }} [options] timeoutMs overrides every route deadline (tests).
 */
export function createProxy({ fetcher = (input, init) => fetch(input, init), timeoutMs, sessionSubject, sessionIdentity } = {}) {
  /** @param {{ request: Request, env: Record<string, unknown> }} context */
  return async function onRequest({ request, env }) {
    const incoming = new URL(request.url);
    const route = ROUTES.get(incoming.pathname);
    if (!route) return jsonError(404, 'not_found', '존재하지 않는 API 경로입니다.');
    if (request.method !== route.method) {
      return jsonError(405, 'method_not_allowed', '허용되지 않은 메서드입니다.', { allow: route.method });
    }

    const origin = upstreamOrigin(env?.GC_API_ORIGIN);
    const secret = usableSecret(env?.GC_PROXY_SECRET);
    if (!origin || !secret) return jsonError(503, 'api_not_configured', 'API 서버 연결이 설정되지 않았습니다.');

    let subject = null;
    if (route.login === true) {
      const requestOrigin = request.headers.get('origin');
      if (!requestOrigin || requestOrigin !== incoming.origin) {
        return jsonError(403, 'invalid_origin', '허용되지 않은 요청 출처입니다.');
      }
      if (typeof sessionSubject !== 'function') {
        return jsonError(503, 'auth_unavailable', '로그인 정보를 확인할 수 없습니다.');
      }
      try {
        subject = await sessionSubject(request, env);
      } catch {
        return jsonError(503, 'auth_unavailable', '로그인 정보를 확인할 수 없습니다.');
      }
      if (!subject) return jsonError(401, 'login_required', '로그인이 필요합니다.');
    }

    // The AI routes and /api/membership carry the account in the signature when
    // the caller came from this very site with a readable session cookie.
    // Anything else is signed without an account: the server does the blocking.
    let signedSubject = null;
    let signedRole = null;
    if (SIGNED_ACCOUNT_ROUTES.has(incoming.pathname) && typeof sessionIdentity === 'function') {
      const requestOrigin = request.headers.get('origin');
      if (requestOrigin && requestOrigin === incoming.origin) {
        try {
          const identity = await sessionIdentity(request, env);
          if (identity && typeof identity.subject === 'string') {
            signedSubject = identity.subject;
            signedRole = typeof identity.role === 'string' ? identity.role : null;
          }
        } catch {
          signedSubject = null;
          signedRole = null;
        }
      }
    }

    if (Number(request.headers.get('content-length')) > MAX_REQUEST_BYTES) {
      return jsonError(413, 'request_too_large', '요청 본문이 너무 큽니다.');
    }

    const headers = new Headers();
    for (const name of REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    // cf-connecting-ip is set by the edge and cannot be supplied by the browser.
    const proof = await signProof(secret, {
      method: route.method,
      path: incoming.pathname,
      clientIp: (request.headers.get('cf-connecting-ip') ?? '').trim().slice(0, 64),
      clientHost: incoming.host,
      ...(subject ? { subject } : {}),
      ...(!subject && signedSubject ? { subject: signedSubject } : {}),
      ...(!subject && signedSubject && signedRole ? { role: signedRole } : {}),
    });
    for (const [name, value] of Object.entries(proof)) headers.set(name, value);

    // One deadline covers the upload, the upstream work and the full response body.
    const controller = new AbortController();
    let expired = false;
    const timer = setTimeout(() => { expired = true; controller.abort(); }, timeoutMs ?? route.timeoutMs);
    try {
      const upstream = await fetcher(`${origin}${incoming.pathname}`, /** @type {RequestInit} */ ({
        method: route.method,
        headers,
        ...(route.method === 'POST' ? { body: request.body, duplex: 'half' } : {}),
        redirect: 'manual',
        signal: controller.signal,
      }));

      const type = (upstream.headers.get('content-type') ?? '').toLowerCase();
      const redirected = upstream.status >= 300 && upstream.status < 400;
      const tooLarge = Number(upstream.headers.get('content-length')) > MAX_RESPONSE_BYTES;
      if (redirected || tooLarge || !/^application\/json\s*(;|$)/.test(type)) {
        await upstream.body?.cancel().catch(() => {});
        return jsonError(502, 'upstream_invalid_response', 'API 서버가 올바르지 않은 응답을 보냈습니다.');
      }

      const body = await upstream.arrayBuffer();
      const out = new Headers({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      for (const name of RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value) out.set(name, value);
      }
      return new Response(body, { status: upstream.status, headers: out });
    } catch {
      return expired
        ? jsonError(504, 'upstream_timeout', 'API 서버 응답이 제시간에 오지 않았습니다.')
        : jsonError(502, 'upstream_unreachable', 'API 서버에 연결하지 못했습니다.');
    } finally {
      clearTimeout(timer);
    }
  };
}
