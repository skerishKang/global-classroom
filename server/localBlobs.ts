// Local replacement for the small part of @netlify/blobs used by _rateLimit.ts.
//
// The server bundle maps '@netlify/blobs' to this file, so the trial counter code
// runs unchanged: same store name, same keys, and a write is visible to the very
// next read. Values survive restarts because they live in a SQLite file.
import { DatabaseSync } from 'node:sqlite';

let database: DatabaseSync | null = null;

/** Opens the database once at startup so a bad path fails the boot instead of silently using memory. */
export function openLocalBlobs(file: string): void {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 2000;
    CREATE TABLE IF NOT EXISTS blobs (
      store TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (store, key)
    ) WITHOUT ROWID;
  `);
  database = db;
}

/** The one open SQLite handle, for other tables in the same database file. */
export function localDatabase(): DatabaseSync | null {
  return database;
}

export function closeLocalBlobs(): void {
  database?.close();
  database = null;
}

/** Used by the health check. */
export function localBlobsReady(): boolean {
  try {
    return database !== null && database.prepare('SELECT 1 AS ok').get()?.ok === 1;
  } catch {
    return false;
  }
}

export function getStore({ name }: { name: string; consistency?: string }) {
  if (!database) throw new Error('local blob store is not open');
  const read = database.prepare('SELECT value FROM blobs WHERE store = ? AND key = ?');
  const write = database.prepare(
    'INSERT INTO blobs (store, key, value) VALUES (?, ?, ?) ON CONFLICT (store, key) DO UPDATE SET value = excluded.value',
  );
  const listKeys = database.prepare('SELECT key FROM blobs WHERE store = ?');
  const remove = database.prepare('DELETE FROM blobs WHERE store = ? AND key = ?');
  return {
    async get(key: string, _options?: { type: 'json' }): Promise<unknown> {
      const row = read.get(name, key);
      return row ? JSON.parse(String(row.value)) : null;
    },
    async setJSON(key: string, value: unknown): Promise<void> {
      write.run(name, key, JSON.stringify(value));
    },
    async list(): Promise<{ blobs: Array<{ key: string }> }> {
      const rows = listKeys.all(name) as Array<{ key: string }>;
      return { blobs: rows.map((row) => ({ key: String(row.key) })) };
    },
    async delete(key: string): Promise<void> {
      remove.run(name, key);
    },
  };
}
