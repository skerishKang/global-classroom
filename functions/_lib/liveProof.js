import { isRole, isSubject, PROOF_HEADERS, roleFitsSubject, usableSecret } from './proof.js';

export const LIVE_PATH = '/api/live-room';
export const LIVE_PROOF_HEADERS = Object.freeze({ ...PROOF_HEADERS, name: 'x-gc-live-name' });
const MAX_AGE_MS = 30_000;
const encoder = new TextEncoder();

/** Display only. Never substitute an account identifier or email for a missing name. */
export function liveDisplayName(value) {
  if (typeof value !== 'string' || value.length > 80) return undefined;
  const name = value.normalize('NFKC').trim();
  if (name.length > 80 || !/\p{L}/u.test(name) || /[@\p{C}\p{Zl}\p{Zp}]|(?:sub|pk)_/iu.test(name)) return undefined;
  if ((name.match(/\p{N}/gu) ?? []).length >= 4) return undefined;
  return name;
}

function validIdentity({ clientIp, clientHost, subject, role, name }) {
  if (typeof clientIp !== 'string' || !/^[0-9a-f:.]{0,64}$/i.test(clientIp)) return false;
  if (typeof clientHost !== 'string' || !/^[a-z0-9.:[\]-]{1,260}$/i.test(clientHost)) return false;
  if (subject == null) return role == null && name == null;
  if (!isSubject(subject)) return false;
  if (role == null) return !subject.startsWith('sub_persona_');
  return isRole(role) && roleFitsSubject(role, subject);
}

// A fixed domain and fixed-width field list keep upgrades separate from all
// ordinary requests. The optional name travels as header-safe UTF-8 escapes.
function canonical(timestamp, { clientIp, clientHost, subject, role, name }) {
  return encoder.encode([
    'gc-live-room-v1', timestamp, 'GET', LIVE_PATH, clientIp, clientHost,
    subject ?? '', role ?? '', name ?? '',
  ].join('\n'));
}

function key(secret, usage) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

/**
 * @param {string} secret
 * @param {{ clientIp: string, clientHost: string, subject?: string, role?: string, name?: string, now?: number }} input
 * @returns {Promise<Record<string, string>>}
 */
export async function signLiveProof(secret, input) {
  const shared = usableSecret(secret);
  if (!shared || !validIdentity(input)) throw new TypeError('invalid live proof input');
  const timestamp = String(input.now ?? Date.now());
  const name = encodeURIComponent(liveDisplayName(input.name) ?? '');
  const bytes = canonical(timestamp, { ...input, name });
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await key(shared, 'sign'), bytes));
  const h = LIVE_PROOF_HEADERS;
  return {
    [h.timestamp]: timestamp,
    [h.clientIp]: input.clientIp,
    [h.clientHost]: input.clientHost,
    ...(input.subject ? { [h.subject]: input.subject } : {}),
    ...(input.role ? { [h.role]: input.role } : {}),
    ...(name ? { [h.name]: name } : {}),
    [h.signature]: Array.from(signature, b => b.toString(16).padStart(2, '0')).join(''),
  };
}

/**
 * @param {string} secret
 * @param {{ method: string, path: string, getHeader: (name: string) => string | undefined, now?: number }} input
 * @returns {Promise<{ clientIp: string, clientHost: string, subject?: string, role?: string, name?: string } | null>}
 */
export async function verifyLiveProof(secret, { method, path, getHeader, now = Date.now() }) {
  const shared = usableSecret(secret);
  if (!shared || method !== 'GET' || path !== LIVE_PATH) return null;
  const h = LIVE_PROOF_HEADERS;
  const timestamp = getHeader(h.timestamp) ?? '';
  const signature = getHeader(h.signature) ?? '';
  if (!/^\d{1,16}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return null;
  if (Math.abs(now - Number(timestamp)) > MAX_AGE_MS) return null;
  const fields = {
    clientIp: getHeader(h.clientIp), clientHost: getHeader(h.clientHost),
    subject: getHeader(h.subject), role: getHeader(h.role), name: getHeader(h.name),
  };
  if (!validIdentity(fields)) return null;
  const received = Uint8Array.from(signature.match(/../g), pair => parseInt(pair, 16));
  if (!await crypto.subtle.verify('HMAC', await key(shared, 'verify'), received, canonical(timestamp, fields))) return null;
  const { clientIp, clientHost, subject, role } = fields;
  let name;
  if (fields.name != null) {
    try { name = liveDisplayName(decodeURIComponent(fields.name)); } catch { return null; }
    if (!name || encodeURIComponent(name) !== fields.name) return null;
  }
  return { clientIp, clientHost, ...(subject ? { subject } : {}), ...(role ? { role } : {}), ...(name ? { name } : {}) };
}
