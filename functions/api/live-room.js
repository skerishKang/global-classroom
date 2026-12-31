import { sessionIdentity } from '../_auth/subject.ts';
import { LIVE_PATH, signLiveProof } from '../_lib/liveProof.js';
import { usableSecret } from '../_lib/proof.js';
import { upstreamOrigin } from '../_lib/proxy.js';

function refuse(status, headers = {}) {
  return new Response(null, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

/** @param {{ request: Request, env: Record<string, unknown> }} context */
export async function onRequest({ request, env }) {
  const incoming = new URL(request.url);
  if (incoming.pathname !== LIVE_PATH) return refuse(404);
  if (request.method !== 'GET') return refuse(405, { allow: 'GET' });
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return refuse(426, { upgrade: 'websocket' });
  if (request.headers.get('origin') !== incoming.origin) return refuse(403);

  const origin = upstreamOrigin(env?.GC_API_ORIGIN);
  const secret = usableSecret(env?.GC_PROXY_SECRET);
  if (!origin || !secret) return refuse(503);

  // Start with no caller headers. The edge provides the client IP; only a
  // verified session can add an identity. No cookies or query string travel.
  let proof;
  try {
    const identity = await sessionIdentity(request, env, { includeName: true });
    proof = await signLiveProof(secret, {
      clientIp: (request.headers.get('cf-connecting-ip') ?? '').trim(),
      clientHost: incoming.host,
      ...identity,
    });
  } catch {
    return refuse(503);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const upstream = await fetch(origin + LIVE_PATH, {
      method: 'GET', redirect: 'manual', signal: controller.signal,
      headers: new Headers({ upgrade: 'websocket', origin: incoming.origin, ...proof }),
    });
    // Leave the upgraded response untouched: the edge forwards both directions.
    if (upstream.status === 101) return upstream;
    await upstream.body?.cancel().catch(() => {});
    return refuse(upstream.status === 403 ? 403 : 502);
  } catch {
    return refuse(controller.signal.aborted ? 504 : 502);
  } finally {
    clearTimeout(timer);
  }
}
