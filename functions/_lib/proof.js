// Request proof shared by the Pages proxy (sign) and the API server (verify).
//
// The proxy signs the time, method, path, client IP and public host with a
// shared secret. The secret itself never travels. The body is deliberately not
// covered: it is streamed through and hashing it would cost edge CPU time.

export const PROOF_HEADERS = Object.freeze({
  timestamp: 'x-gc-proxy-timestamp',
  clientIp: 'x-gc-client-ip',
  clientHost: 'x-gc-client-host',
  signature: 'x-gc-proxy-signature',
});

export const MIN_SECRET_LENGTH = 32;
export const MAX_CLOCK_SKEW_MS = 300_000;

const encoder = new TextEncoder();

/** @param {unknown} value */
export function usableSecret(value) {
  const secret = typeof value === 'string' ? value.trim() : '';
  return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

/** @param {{ timestamp: string, method: string, path: string, clientIp: string, clientHost: string }} parts */
function canonical(parts) {
  return encoder.encode(
    ['gc-proxy-v1', parts.timestamp, parts.method, parts.path, parts.clientIp, parts.clientHost].join('\n'),
  );
}

/** @param {string} secret @param {'sign' | 'verify'} usage */
function importKey(secret, usage) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

/**
 * @param {string} secret
 * @param {{ method: string, path: string, clientIp: string, clientHost: string, now?: number }} input
 * @returns {Promise<Record<string, string>>}
 */
export async function signProof(secret, input) {
  const timestamp = String(input.now ?? Date.now());
  const signature = new Uint8Array(await crypto.subtle.sign(
    'HMAC', await importKey(secret, 'sign'), canonical({ ...input, timestamp }),
  ));
  return {
    [PROOF_HEADERS.timestamp]: timestamp,
    [PROOF_HEADERS.clientIp]: input.clientIp,
    [PROOF_HEADERS.clientHost]: input.clientHost,
    [PROOF_HEADERS.signature]: Array.from(signature, (b) => b.toString(16).padStart(2, '0')).join(''),
  };
}

/**
 * Returns the client identity vouched for by the proxy, or null when the proof
 * is missing, malformed, expired or wrong.
 *
 * @param {string} secret
 * @param {{ method: string, path: string, getHeader: (name: string) => string | undefined, now?: number }} input
 * @returns {Promise<{ clientIp: string, clientHost: string } | null>}
 */
export async function verifyProof(secret, input) {
  const timestamp = input.getHeader(PROOF_HEADERS.timestamp) ?? '';
  const clientIp = input.getHeader(PROOF_HEADERS.clientIp) ?? '';
  const clientHost = input.getHeader(PROOF_HEADERS.clientHost) ?? '';
  const signature = input.getHeader(PROOF_HEADERS.signature) ?? '';
  if (!/^\d{1,16}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return null;
  if (Math.abs((input.now ?? Date.now()) - Number(timestamp)) > MAX_CLOCK_SKEW_MS) return null;
  const received = Uint8Array.from(signature.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  // crypto.subtle.verify compares in constant time.
  const valid = await crypto.subtle.verify(
    'HMAC', await importKey(secret, 'verify'), received,
    canonical({ timestamp, method: input.method, path: input.path, clientIp, clientHost }),
  );
  return valid ? { clientIp, clientHost } : null;
}
