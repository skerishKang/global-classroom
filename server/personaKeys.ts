// Persona (test member) keys: only a hash and a short prefix live on the API
// server. The key itself is shown once, written to the file the operator asks
// for, and never stored or logged.
import { createHash, randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';

export const PERSONA_KEY_PREFIX = 'pak_';
export const PERSONA_SUBJECT_PREFIX = 'sub_persona_';
export const PERSONA_KEY_PATTERN = /^pak_[A-Za-z0-9_-]{43}$/;
export const PERSONA_ID_PATTERN = /^pk_[0-9a-f]{16}$/;
export const PERSONA_SUBJECT_PATTERN = /^sub_persona_[0-9a-f]{24}$/;
export const PERSONA_HANDLE_PATTERN = /^[a-z0-9-]{2,32}$/;
export const PERSONA_NAME_MAX = 40;

export class PersonaKeyError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'PersonaKeyError';
    this.code = code;
  }
}

const sha256hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
const hex = (bytes: number): string => randomBytes(bytes).toString('hex');

/** The public shape of one row. The hash never leaves this module. */
export interface PersonaKeySummary {
  id: string;
  handle: string;
  keyPrefix: string;
  name: string;
  subject: string;
  createdAt: string;
  lastLoginAt: string | null;
  revokedAt: string | null;
}

export interface PersonaKeyIssued {
  summary: PersonaKeySummary;
  /** Returned only to the caller that writes it to the operator's file. */
  key: string;
}

export interface PersonaStore {
  issue(handle: string, name: string): PersonaKeyIssued;
  list(): PersonaKeySummary[];
  revoke(id: string): boolean;
  login(key: string, now?: string): { keyId: string; subject: string; name: string } | null;
  check(keyId: string, subject: string): boolean;
}

export function validateHandle(value: unknown): string {
  if (typeof value !== 'string' || !PERSONA_HANDLE_PATTERN.test(value)) throw new PersonaKeyError('invalid_handle');
  return value;
}

export function validateName(value: unknown): string {
  if (typeof value !== 'string') throw new PersonaKeyError('invalid_name');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > PERSONA_NAME_MAX) throw new PersonaKeyError('invalid_name');
  return trimmed;
}

export function validateId(value: unknown): string {
  if (typeof value !== 'string' || !PERSONA_ID_PATTERN.test(value)) throw new PersonaKeyError('invalid_id');
  return value;
}

/**
 * Refuses to touch a database another user owns (Linux only). Running the tool
 * as root must not leave a file the service can no longer write.
 */
export function refuseForeignDatabase(file: string): void {
  if (process.platform !== 'linux') return;
  try {
    const stat = statSync(file);
    const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
    if (uid >= 0 && stat.uid !== uid) throw new PersonaKeyError('database_owner_mismatch');
  } catch (error) {
    if (error instanceof PersonaKeyError) throw error;
    // A missing file is fine: it will be created by this user.
  }
}

export function openPersonaKeys(db: DatabaseSync): PersonaStore {
  db.exec(`
    CREATE TABLE IF NOT EXISTS persona_keys (
      id TEXT PRIMARY KEY,
      key_hash TEXT NOT NULL UNIQUE,
      key_prefix TEXT NOT NULL,
      handle TEXT NOT NULL,
      name TEXT NOT NULL,
      subject TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_login_at TEXT,
      revoked_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS persona_keys_active_handle
      ON persona_keys (handle) WHERE revoked_at IS NULL;
  `);

  const activeByHandle = db.prepare('SELECT id FROM persona_keys WHERE handle = ? AND revoked_at IS NULL LIMIT 1');
  const subjectByHandle = db.prepare('SELECT subject FROM persona_keys WHERE handle = ? ORDER BY created_at ASC LIMIT 1');
  const insert = db.prepare(`INSERT INTO persona_keys
      (id, key_hash, key_prefix, handle, name, subject, created_at, last_login_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`);
  const selectAll = db.prepare(`SELECT id, handle, key_prefix, name, subject, created_at, last_login_at, revoked_at
    FROM persona_keys ORDER BY created_at ASC`);
  const revokeStmt = db.prepare('UPDATE persona_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL');
  const loginStmt = db.prepare(`SELECT id, subject, name FROM persona_keys
    WHERE key_hash = ? AND revoked_at IS NULL LIMIT 1`);
  const touchLogin = db.prepare('UPDATE persona_keys SET last_login_at = ? WHERE id = ?');
  const checkStmt = db.prepare('SELECT 1 AS ok FROM persona_keys WHERE id = ? AND subject = ? AND revoked_at IS NULL LIMIT 1');

  const summary = (row: any): PersonaKeySummary => ({
    id: String(row.id),
    handle: String(row.handle),
    keyPrefix: String(row.key_prefix),
    name: String(row.name),
    subject: String(row.subject),
    createdAt: String(row.created_at),
    lastLoginAt: row.last_login_at === null ? null : String(row.last_login_at),
    revokedAt: row.revoked_at === null ? null : String(row.revoked_at),
  });

  return {
    issue(handle, name) {
      const cleanHandle = validateHandle(handle);
      const cleanName = validateName(name);
      if (activeByHandle.get(cleanHandle)) throw new PersonaKeyError('handle_in_use');
      const existing = subjectByHandle.get(cleanHandle) as { subject?: string } | undefined;
      const subject = existing?.subject && PERSONA_SUBJECT_PATTERN.test(existing.subject)
        ? String(existing.subject)
        : `${PERSONA_SUBJECT_PREFIX}${hex(12)}`;
      const id = `pk_${hex(8)}`;
      const key = `${PERSONA_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
      const createdAt = new Date().toISOString();
      insert.run(id, sha256hex(key), key.slice(0, 8), cleanHandle, cleanName, subject, createdAt);
      return {
        key,
        summary: { id, handle: cleanHandle, keyPrefix: key.slice(0, 8), name: cleanName, subject, createdAt, lastLoginAt: null, revokedAt: null },
      };
    },

    list() {
      return (selectAll.all() as any[]).map(summary);
    },

    revoke(id) {
      const cleanId = validateId(id);
      const result = revokeStmt.run(new Date().toISOString(), cleanId);
      return Number(result.changes) > 0;
    },

    login(key, now = new Date().toISOString()) {
      if (typeof key !== 'string' || !PERSONA_KEY_PATTERN.test(key)) return null;
      const row = loginStmt.get(sha256hex(key)) as { id?: string; subject?: string; name?: string } | undefined;
      if (!row?.id) return null;
      touchLogin.run(now, String(row.id));
      return { keyId: String(row.id), subject: String(row.subject), name: String(row.name) };
    },

    check(keyId, subject) {
      if (typeof keyId !== 'string' || !PERSONA_ID_PATTERN.test(keyId)) return false;
      if (typeof subject !== 'string' || !PERSONA_SUBJECT_PATTERN.test(subject)) return false;
      return Boolean(checkStmt.get(keyId, subject));
    },
  };
}

// ---------------------------------------------------------------------------
// Failure limiter (only failures are counted, and only up to a bound)
// ---------------------------------------------------------------------------

export interface PersonaLimiter {
  /** Seconds to wait when this client is already blocked, else 0. */
  blocked(key: string, now?: number): number;
  /** Record one failed attempt. */
  fail(key: string, now?: number): void;
}

export function createPersonaLimiter(options: {
  windowMs?: number;
  limit?: number;
  maxKeys?: number;
  now?: () => number;
} = {}): PersonaLimiter {
  const windowMs = options.windowMs ?? 10 * 60 * 1000;
  const limit = options.limit ?? 10;
  const maxKeys = options.maxKeys ?? 5_000;
  const now = options.now ?? (() => Date.now());
  const failures = new Map<string, { startedAt: number; count: number }>();

  const prune = (current: number) => {
    for (const [key, row] of failures) {
      if (current - row.startedAt >= windowMs) failures.delete(key);
      else if (failures.size <= maxKeys) break;
    }
    while (failures.size > maxKeys) {
      const oldest = failures.keys().next().value;
      if (oldest === undefined) break;
      failures.delete(oldest);
    }
  };

  return {
    blocked(key, at = now()) {
      const row = failures.get(key);
      if (!row) return 0;
      if (at - row.startedAt >= windowMs) {
        failures.delete(key);
        return 0;
      }
      if (row.count < limit) return 0;
      return Math.max(1, Math.ceil((row.startedAt + windowMs - at) / 1000));
    },
    fail(key, at = now()) {
      const row = failures.get(key);
      if (!row || at - row.startedAt >= windowMs) {
        failures.delete(key);
        failures.set(key, { startedAt: at, count: 1 });
        prune(at);
        return;
      }
      row.count += 1;
    },
  };
}
