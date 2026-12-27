// Request proof shared by the Pages proxy (sign) and the API server (verify).
//
// The proxy signs the time, method, path, client IP and public host with a
// shared secret. The secret itself never travels. The body is deliberately not
// covered: it is streamed through and hashing it would cost edge CPU time.
// A logged-in request adds the verified account subject as the last signed line
// and uses the gc-proxy-v2 format.

export const PROOF_HEADERS = Object.freeze({
  timestamp: 'x-gc-proxy-timestamp',
  clientIp: 'x-gc-client-ip',
  clientHost: 'x-gc-client-host',
  subject: 'x-gc-subject',
  signature: 'x-gc-proxy-signature',
});

export const MIN_SECRET_LENGTH = 32;
export const MAX_CLOCK_SKEW_MS = 300_000;

const SUBJECT_PATTERN = /^sub_[A-Za-z0-9_-]{1,120}$/;
const encoder = new TextEncoder();

/** @param {unknown} value */
export function isSubject(value) {
  return typeof value === 'string' && SUBJECT_PATTERN.test(value);
}

/** @param {unknown} value */
export function usableSecret(value) {
  const secret = typeof value === 'string' ? value.trim() : '';
  return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

/** @param {{ timestamp: string, method: string, path: string, clientIp: string, clientHost: string }} parts @param {string | null} [subject] */
function canonical(parts, subject = null) {
  const lines = ['gc-proxy-v1', parts.timestamp, parts.method, parts.path, parts.clientIp, parts.clientHost];
  if (subject) {
    lines[0] = 'gc-proxy-v2';
    lines.push(subject);
  }
  return encoder.encode(lines.join('\n'));
}

/** @param {string} secret @param {'sign' | 'verify'} usage */
function importKey(secret, usage) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

/**
 * @param {string} secret
 * @param {{ method: string, path: string, clientIp: string, clientHost: string, subject?: string | null, now?: number }} input
 * @returns {Promise<Record<string, string>>}
 */
export async function signProof(secret, input) {
  const timestamp = String(input.now ?? Date.now());
  const subject = input.subject ?? null;
  if (subject !== null && !isSubject(subject)) throw new TypeError('invalid subject');
  const signature = new Uint8Array(await crypto.subtle.sign(
    'HMAC', await importKey(secret, 'sign'), canonical({ ...input, timestamp }, subject),
  ));
  const headers = {
    [PROOF_HEADERS.timestamp]: timestamp,
    [PROOF_HEADERS.clientIp]: input.clientIp,
    [PROOF_HEADERS.clientHost]: input.clientHost,
    [PROOF_HEADERS.signature]: Array.from(signature, (b) => b.toString(16).padStart(2, '0')).join(''),
  };
  if (subject) headers[PROOF_HEADERS.subject] = subject;
  return headers;
}

/**
 * Returns the client identity vouched for by the proxy, or null when the proof
 * is missing, malformed, expired or wrong.
 *
 * @param {string} secret
 * @param {{ method: string, path: string, getHeader: (name: string) => string | undefined, now?: number }} input
 * @returns {Promise<{ clientIp: string, clientHost: string, subject?: string } | null>}
 */
export async function verifyProof(secret, input) {
  const timestamp = input.getHeader(PROOF_HEADERS.timestamp) ?? '';
  const clientIp = input.getHeader(PROOF_HEADERS.clientIp) ?? '';
  const clientHost = input.getHeader(PROOF_HEADERS.clientHost) ?? '';
  const signature = input.getHeader(PROOF_HEADERS.signature) ?? '';
  const subjectHeader = input.getHeader(PROOF_HEADERS.subject);
  if (!/^\d{1,16}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return null;
  let subject = null;
  if (subjectHeader !== undefined && subjectHeader !== null) {
    if (!isSubject(subjectHeader)) return null;
    subject = subjectHeader;
  }
  if (Math.abs((input.now ?? Date.now()) - Number(timestamp)) > MAX_CLOCK_SKEW_MS) return null;
  const received = Uint8Array.from(signature.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  // crypto.subtle.verify compares in constant time.
  const valid = await crypto.subtle.verify(
    'HMAC', await importKey(secret, 'verify'), received,
    canonical({ timestamp, method: input.method, path: input.path, clientIp, clientHost }, subject),
  );
  if (!valid) return null;
  return subject ? { clientIp, clientHost, subject } : { clientIp, clientHost };
}
