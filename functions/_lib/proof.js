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
  role: 'x-gc-role',
  signature: 'x-gc-proxy-signature',
});

export const MIN_SECRET_LENGTH = 32;
export const MAX_CLOCK_SKEW_MS = 300_000;

const SUBJECT_PATTERN = /^sub_[A-Za-z0-9_-]{1,120}$/;
const ROLE_PATTERN = /^(admin|persona:pk_[0-9a-f]{16})$/;
const PERSONA_PREFIX = 'sub_persona_';
const encoder = new TextEncoder();

/** @param {unknown} value */
export function isSubject(value) {
  return typeof value === 'string' && SUBJECT_PATTERN.test(value);
}

/** The only two role values a signed request may carry. */
export function isRole(value) {
  return typeof value === 'string' && ROLE_PATTERN.test(value);
}

/**
 * A persona role belongs to a persona account only, and a persona account is
 * never an administrator account. v2 proofs without a role are not checked here.
 */
export function roleFitsSubject(role, subject) {
  const personaSubject = typeof subject === 'string' && subject.startsWith(PERSONA_PREFIX);
  return role.startsWith('persona:') ? personaSubject : !personaSubject;
}

/** @param {unknown} value */
export function usableSecret(value) {
  const secret = typeof value === 'string' ? value.trim() : '';
  return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

/** @param {{ timestamp: string, method: string, path: string, clientIp: string, clientHost: string }} parts @param {string | null} [subject] */
function canonical(parts, subject = null, role = null) {
  const lines = ['gc-proxy-v1', parts.timestamp, parts.method, parts.path, parts.clientIp, parts.clientHost];
  if (subject) {
    lines[0] = 'gc-proxy-v2';
    lines.push(subject);
  }
  if (role) {
    // v3 adds the role line after the subject line of v2.
    lines[0] = 'gc-proxy-v3';
    lines.push(role);
  }
  return encoder.encode(lines.join('\n'));
}

/** @param {string} secret @param {'sign' | 'verify'} usage */
function importKey(secret, usage) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

/**
 * @param {string} secret
 * @param {{ method: string, path: string, clientIp: string, clientHost: string, subject?: string | null, role?: string | null, now?: number }} input
 * @returns {Promise<Record<string, string>>}
 */
export async function signProof(secret, input) {
  const timestamp = String(input.now ?? Date.now());
  const subject = input.subject ?? null;
  const role = input.role ?? null;
  if (subject !== null && !isSubject(subject)) throw new TypeError('invalid subject');
  if (role !== null) {
    if (subject === null) throw new TypeError('role without subject');
    if (!isRole(role) || !roleFitsSubject(role, subject)) throw new TypeError('invalid role');
  }
  const signature = new Uint8Array(await crypto.subtle.sign(
    'HMAC', await importKey(secret, 'sign'), canonical({ ...input, timestamp }, subject, role),
  ));
  const headers = {
    [PROOF_HEADERS.timestamp]: timestamp,
    [PROOF_HEADERS.clientIp]: input.clientIp,
    [PROOF_HEADERS.clientHost]: input.clientHost,
    [PROOF_HEADERS.signature]: Array.from(signature, (b) => b.toString(16).padStart(2, '0')).join(''),
  };
  if (subject) headers[PROOF_HEADERS.subject] = subject;
  if (role) headers[PROOF_HEADERS.role] = role;
  return headers;
}

/**
 * Returns the client identity vouched for by the proxy, or null when the proof
 * is missing, malformed, expired or wrong.
 *
 * @param {string} secret
 * @param {{ method: string, path: string, getHeader: (name: string) => string | undefined, now?: number }} input
 * @returns {Promise<{ clientIp: string, clientHost: string, subject?: string, role?: string } | null>}
 */
export async function verifyProof(secret, input) {
  const timestamp = input.getHeader(PROOF_HEADERS.timestamp) ?? '';
  const clientIp = input.getHeader(PROOF_HEADERS.clientIp) ?? '';
  const clientHost = input.getHeader(PROOF_HEADERS.clientHost) ?? '';
  const signature = input.getHeader(PROOF_HEADERS.signature) ?? '';
  const subjectHeader = input.getHeader(PROOF_HEADERS.subject);
  const roleHeader = input.getHeader(PROOF_HEADERS.role);
  if (!/^\d{1,16}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return null;
  let subject = null;
  if (subjectHeader !== undefined && subjectHeader !== null) {
    if (!isSubject(subjectHeader)) return null;
    subject = subjectHeader;
  }
  let role = null;
  if (roleHeader !== undefined && roleHeader !== null) {
    // A role always rides with an account, and only the matching account kind.
    if (subject === null || !isRole(roleHeader) || !roleFitsSubject(roleHeader, subject)) return null;
    role = roleHeader;
  }
  if (Math.abs((input.now ?? Date.now()) - Number(timestamp)) > MAX_CLOCK_SKEW_MS) return null;
  const received = Uint8Array.from(signature.match(/../g) ?? [], (pair) => parseInt(pair, 16));
  // crypto.subtle.verify compares in constant time.
  const valid = await crypto.subtle.verify(
    'HMAC', await importKey(secret, 'verify'), received,
    canonical({ timestamp, method: input.method, path: input.path, clientIp, clientHost }, subject, role),
  );
  if (!valid) return null;
  if (role) return { clientIp, clientHost, subject, role };
  return subject ? { clientIp, clientHost, subject } : { clientIp, clientHost };
}
