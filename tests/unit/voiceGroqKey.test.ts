// #132 follow-up: only a browser with its own Gemini key and no Groq key needs the hint.
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { needsGroqKey } from '../../utils/apiKey';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

describe('needsGroqKey', () => {
  test('true only when a Gemini key is set and the Groq key is not', () => {
    expect(needsGroqKey({ userApiKey: 'gemini-key-a', userGroqApiKey: '' })).toBe(true);
    expect(needsGroqKey({ userApiKey: 'gemini-key-a', userGroqApiKey: '   ' })).toBe(true);
    expect(needsGroqKey({ userApiKey: 'gemini-key-a', userGroqApiKey: 'groq-key-a' })).toBe(false);
  });

  test('false when there is no Gemini key at all', () => {
    expect(needsGroqKey({ userApiKey: '', userGroqApiKey: '' })).toBe(false);
    expect(needsGroqKey({ userApiKey: '', userGroqApiKey: 'groq-key-a' })).toBe(false);
    expect(needsGroqKey(null)).toBe(false);
    expect(needsGroqKey(undefined)).toBe(false);
  });

  test('both voice screens use the one helper and skip the Groq step', () => {
    for (const file of ['hooks/useInterviewLive.ts', 'hooks/useGeminiLive.ts']) {
      const source = read(file);
      expect(source, file).toMatch(/needsGroqKey/);
      expect(source, file).toContain('interviewGroqKeyNeeded');
    }
    const gemini = read('hooks/useGeminiLive.ts');
    const retryAt = gemini.indexOf('const recoverTurnWithGroq');
    expect(gemini.indexOf('needsGroqKey', retryAt)).toBeGreaterThan(retryAt);
  });

  test('the new message exists in every locale and mentions Groq', () => {
    const codes = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'id', 'ja', 'ko', 'mn', 'ru', 'th', 'tl', 'uz', 'vi', 'zh'];
    for (const code of codes) {
      const source = read(`locales/${code}.ts`);
      const match = source.match(/interviewGroqKeyNeeded: "([^"]*)"/);
      expect(match, code).not.toBeNull();
      expect(match![1], code).toContain('Groq');
    }
  });
});
