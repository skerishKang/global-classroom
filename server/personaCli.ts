// Operator tool for persona keys: server.mjs --persona-key issue|list|revoke.
// Only GC_TRIAL_DB is needed; the server is not started by this option.
import { writeFileSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  PersonaKeyError,
  openPersonaKeys,
  refuseForeignDatabase,
  validateHandle,
  validateId,
  validateName,
  type PersonaKeySummary,
} from './personaKeys';

const USAGE = 'usage: server.mjs --persona-key issue --handle <handle> --name <name> --out <file> | list | revoke --id <pk_...>';

function option(args: string[], name: string): string | null {
  const index = args.indexOf(name);
  if (index < 0 || index + 1 >= args.length) return null;
  const value = args[index + 1];
  return typeof value === 'string' ? value : null;
}

function printRecord(record: PersonaKeySummary): void {
  console.log([
    `id=${record.id}`,
    `handle=${record.handle}`,
    `prefix=${record.keyPrefix}`,
    `created_at=${record.createdAt}`,
    `last_login_at=${record.lastLoginAt ?? ''}`,
    `revoked_at=${record.revokedAt ?? ''}`,
  ].join(' '));
}

/** Returns the process exit code. Nothing here ever prints the key itself. */
export function runPersonaCli(args: string[]): number {
  const command = args[0];
  const rest = args.slice(1);
  const trialDb = (process.env.GC_TRIAL_DB || '').trim();
  if (!trialDb) {
    console.error('GC_TRIAL_DB is not set');
    return 1;
  }

  let db: DatabaseSync | null = null;
  try {
    refuseForeignDatabase(trialDb);
    db = new DatabaseSync(trialDb);
    db.exec('PRAGMA busy_timeout = 2000;');
    const store = openPersonaKeys(db);

    if (command === 'issue') {
      const handle = validateHandle(option(rest, '--handle'));
      const name = validateName(option(rest, '--name'));
      const out = option(rest, '--out');
      if (!out) throw new PersonaKeyError('missing_out');
      if (existsSync(out)) throw new PersonaKeyError('file_exists');

      const issued = store.issue(handle, name);
      try {
        // New file only, readable by its owner alone.
        writeFileSync(out, issued.key, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      } catch {
        // A failed write must leave nothing behind in the table either.
        db.prepare('DELETE FROM persona_keys WHERE id = ?').run(issued.summary.id);
        throw new PersonaKeyError('file_write_failed');
      }
      printRecord(issued.summary);
      return 0;
    }

    if (command === 'list') {
      for (const record of store.list()) printRecord(record);
      return 0;
    }

    if (command === 'revoke') {
      const id = validateId(option(rest, '--id'));
      if (!store.revoke(id)) throw new PersonaKeyError('not_found');
      console.log(`revoked id=${id}`);
      return 0;
    }

    console.error(USAGE);
    return 2;
  } catch (error) {
    console.error(error instanceof PersonaKeyError ? error.code : 'persona_key_failed');
    return 1;
  } finally {
    db?.close();
  }
}
