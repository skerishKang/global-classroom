import type { IncomingMessage, ServerResponse } from 'node:http';
import { INTERNAL_ROUTES, MAX_REQUEST_BYTES, ROUTES } from '../functions/_lib/routes.js';
import { verifyProof } from '../functions/_lib/proof.js';
import { createWindowLimiter } from './windowLimit';
import type { Endpoint } from './handlers';
import type { TierGate } from './tierGate';

export interface AppOptions {
  secret: string;
  endpoints: ReadonlyMap<string, Endpoint>;
  ready: () => boolean;
  now?: () => number;
  /** Member tier gate; absent or disabled means every request behaves as before. */
  tierGate?: TierGate;
}

// Only these reach the function code. Client IP headers sent by anyone else are dropped.
const PASSED_HEADERS = ['content-type', 'accept', 'x-user-api-key', 'x-user-groq-key', 'x-device-id', 'x-trial-session'];
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

class BodyTooLarge extends Error {}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string): void {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, { 'cache-control': 'no-store', ...headers, 'content-length': String(Buffer.byteLength(body)) });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, code: string, error: string, headers: Record<string, string> = {}): void {
  // The request body may still be unread, so the connection is not reused.
  send(res, status, { 'content-type': 'application/json; charset=utf-8', connection: 'close', ...headers },
    JSON.stringify({ error, code }));
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  if (Number(req.headers['content-length']) > MAX_REQUEST_BYTES) throw new BodyTooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) throw new BodyTooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

/**
 * Reads the rest of an upload without keeping it. Closing the connection while the caller
 * is still sending resets it, and the caller then loses the answer (a 429 arrived as a 502).
 */
function discardBody(req: IncomingMessage): Promise<void> {
  // The caller may already be gone (for example while the tier lookup ran):
  // 'close' will not fire again, so do not wait for it.
  if (req.destroyed || req.readableEnded) return Promise.resolve();
  return new Promise((resolve) => {
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) resolve();
    });
    req.once('end', resolve);
    req.once('close', resolve);
  });
}

/** Local monitoring only: requests that came through the tunnel carry forwarding headers. */
function isDirectLocal(req: IncomingMessage): boolean {
  return LOOPBACK.has(req.socket.remoteAddress ?? '')
    && !Object.keys(req.headers).some((name) => /^(cf-|x-forwarded-|x-real-ip$|x-gc-)/.test(name));
}

// Requests that carry their own key get no shared allowance benefit, so they are
// counted in a second window that never stores or names the key itself.
const USER_KEY_LIMIT_PREFIX = 'userkey|';

export function createApp({ secret, endpoints, ready, now = Date.now, tierGate }: AppOptions) {
  const limiters = new Map([...endpoints]
    .filter(([, endpoint]) => endpoint.rateLimit)
    .map(([path, endpoint]) => [path, createWindowLimiter(endpoint.rateLimit!, now)]));
  const userKeyLimiters = new Map([...endpoints]
    .filter(([, endpoint]) => endpoint.userKeyRateLimit)
    .map(([path, endpoint]) => [path, createWindowLimiter(endpoint.userKeyRateLimit!, now)]));

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '').split('?')[0];
    const method = req.method ?? '';
    try {
      if (path === '/healthz' && method === 'GET' && isDirectLocal(req)) {
        const ok = ready();
        return send(res, ok ? 200 : 503, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify({ ok }));
      }

      const getHeader = (name: string) => {
        const value = req.headers[name];
        return Array.isArray(value) ? value[0] : value;
      };
      const client = await verifyProof(secret, { method, path, getHeader, now: now() });
      if (!client) return sendError(res, 403, 'proxy_proof_required', '허용되지 않은 접근입니다.');

      const endpoint = endpoints.get(path);
      // Internal routes never go through the Pages proxy; they are only reached
      // by a request the proxy signed itself.
      const route = (ROUTES.get(path) ?? INTERNAL_ROUTES.get(path)) as
        | { method: string; login?: boolean }
        | undefined;
      if (!endpoint || !route) return sendError(res, 404, 'not_found', '존재하지 않는 API 경로입니다.');
      if (method !== route.method) {
        return sendError(res, 405, 'method_not_allowed', '허용되지 않은 메서드입니다.', { allow: route.method });
      }
      if (route.login === true && !client.subject) {
        return sendError(res, 401, 'login_required', '로그인이 필요합니다.');
      }

      // The tier gate runs before any AI work and before the per-minute windows.
      // A refused request still has its body read and thrown away.
      if (tierGate && tierGate.applies(path)) {
        const carriesOwnKey = typeof getHeader('x-user-api-key') === 'string'
          && getHeader('x-user-api-key')!.trim() !== '';
        const refusal = await tierGate.refuse({
          clientIp: client.clientIp ?? '',
          clientHost: client.clientHost,
          ...(client.subject ? { subject: client.subject } : {}),
          ...(client.role ? { role: client.role } : {}),
        }, carriesOwnKey);
        if (refusal) {
          await discardBody(req);
          return sendError(res, refusal.status, refusal.code, refusal.error, refusal.headers ?? {});
        }
      }

      // Same aggregation as the declared platform limit: client IP and domain.
      const bucket = `${client.clientIp || 'unknown'}|${client.clientHost}`;
      const userKeyLimiter = userKeyLimiters.get(path);
      const carriesUserKey = typeof getHeader('x-user-api-key') === 'string'
        && getHeader('x-user-api-key')!.trim() !== '';
      const waitSeconds = userKeyLimiter && carriesUserKey
        ? userKeyLimiter(`${USER_KEY_LIMIT_PREFIX}${bucket}`)
        : limiters.get(path)?.(bucket) ?? 0;
      if (waitSeconds > 0) {
        await discardBody(req);
        return sendError(res, 429, 'rate_limited', '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',
          { 'retry-after': String(waitSeconds) });
      }

      const body = await readBody(req);
      const headers: Record<string, string> = {};
      for (const name of PASSED_HEADERS) {
        const value = getHeader(name);
        if (value) headers[name] = value;
      }
      if (method !== 'GET') headers['content-length'] = String(body.length);
      // The usage gate reads this header first; it now holds the verified address.
      if (client.clientIp) headers['x-nf-client-connection-ip'] = client.clientIp;

      const result = await endpoint.run({
        method,
        path,
        headers,
        body,
        clientHost: client.clientHost,
        ...(client.subject ? { subject: client.subject } : {}),
        ...(client.role ? { role: client.role } : {}),
      });
      send(res, result.status, result.headers, result.body);
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        return sendError(res, 413, 'request_too_large', '요청 본문이 너무 큽니다.');
      }
      if (req.destroyed && !req.complete) return; // The caller went away mid-upload.
      console.error(`api: ${path} failed:`, error instanceof Error ? error.name : 'unknown');
      sendError(res, 500, 'internal_error', '서버 오류가 발생했습니다.');
    }
  };
}
