import { afterEach, describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ANSWER_AUTOEXPAND_STORAGE_KEY,
  loadAnswerAutoExpand,
  parseAnswerAutoExpand,
  saveAnswerAutoExpand,
  type AnswerAutoExpandStorage,
} from '../../utils/answerAutoExpand';

class MemoryStorage implements AnswerAutoExpandStorage {
  private store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

const throwingStorage: AnswerAutoExpandStorage = {
  getItem: () => { throw new Error('storage blocked'); },
  setItem: () => { throw new Error('storage blocked'); },
};

afterEach(() => {
  delete (globalThis as Record<string, unknown>).localStorage;
});

describe('#126 answer auto-expand preference', () => {
  test('storage key matches the issue contract', () => {
    expect(ANSWER_AUTOEXPAND_STORAGE_KEY).toBe('global-classroom-answer-autoexpand-v1');
  });

  test('parse: only the exact string "true" enables it', () => {
    expect(parseAnswerAutoExpand('true')).toBe(true);
    expect(parseAnswerAutoExpand('false')).toBe(false);
    expect(parseAnswerAutoExpand(null)).toBe(false);
    expect(parseAnswerAutoExpand('')).toBe(false);
    expect(parseAnswerAutoExpand('1')).toBe(false);
    expect(parseAnswerAutoExpand('TRUE')).toBe(false);
    expect(parseAnswerAutoExpand(' true')).toBe(false);
  });

  test('default is off (collapsed) when nothing is stored', () => {
    expect(loadAnswerAutoExpand(new MemoryStorage())).toBe(false);
    expect(loadAnswerAutoExpand(null)).toBe(false);
  });

  test('save -> load roundtrip survives reload', () => {
    const storage = new MemoryStorage();
    saveAnswerAutoExpand(true, storage);
    expect(storage.getItem(ANSWER_AUTOEXPAND_STORAGE_KEY)).toBe('true');

    // Fresh read (simulated reload) restores the preference.
    expect(loadAnswerAutoExpand(storage)).toBe(true);

    saveAnswerAutoExpand(false, storage);
    expect(storage.getItem(ANSWER_AUTOEXPAND_STORAGE_KEY)).toBe('false');
    expect(loadAnswerAutoExpand(storage)).toBe(false);
  });

  test('unavailable storage falls back silently to the default', () => {
    expect(loadAnswerAutoExpand(throwingStorage)).toBe(false);
    expect(() => saveAnswerAutoExpand(true, throwingStorage)).not.toThrow();
    expect(() => saveAnswerAutoExpand(true, null)).not.toThrow();
  });

  test('default storage path uses window localStorage when present', () => {
    (globalThis as Record<string, unknown>).localStorage = new MemoryStorage();
    expect(loadAnswerAutoExpand()).toBe(false);
    saveAnswerAutoExpand(true);
    expect(loadAnswerAutoExpand()).toBe(true);
  });

  test('no localStorage at all (node) loads the default without throwing', () => {
    expect(loadAnswerAutoExpand()).toBe(false);
    expect(() => saveAnswerAutoExpand(true)).not.toThrow();
  });
});

describe('#128 inline conversation switch wiring', () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const readSource = (relativePath: string): string =>
    readFileSync(path.join(ROOT, relativePath), 'utf8');

  test('conversation list renders the inline switch wired to the shared handler', () => {
    const listSource = readSource('components/ConversationList.tsx');
    expect(listSource).toContain('answer-autoexpand-inline-toggle');
    expect(listSource).toContain('onAnswerAutoExpandChange');
    expect(listSource).toContain('aria-pressed={answerAutoExpand}');
  });

  test('both switches share one App state/handler and therefore one stored value', () => {
    const appSource = readSource('App.tsx');
    // One state + one save handler feeding both surfaces (#128).
    expect(appSource).toMatch(/const \[answerAutoExpand, setAnswerAutoExpand\] = useState<boolean>\(\(\) => loadAnswerAutoExpand\(\)\)/);
    expect(appSource).toContain('onAnswerAutoExpandChange={handleAnswerAutoExpandChange}');
    expect(appSource.match(/onAnswerAutoExpandChange=\{handleAnswerAutoExpandChange\}/g)).toHaveLength(2);
    expect(appSource).toContain('saveAnswerAutoExpand(value)');
    // The settings toggle remains in place (#128 keeps it).
    expect(readSource('components/SettingsModal.tsx')).toContain('answer-autoexpand-toggle');
  });
});
