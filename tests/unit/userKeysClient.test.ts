import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildAiHeaders,
  getClassApiKey,
  setClassApiKey,
} from '../../utils/apiKey';
import {
  createDefaultSettings,
  loadSettings,
  parseStoredSettings,
  persistSettings,
} from '../../utils/settingsStorage';
import { SETTINGS_KEY } from '../../constants';

const ROOT = path.resolve(import.meta.dirname, '../..');
const PERSONAL_GEMINI = 'AIzaPersonalGeminiFake00000001';
const CLASS_GEMINI = 'AIzaClassGeminiFake0000000001';
const PERSONAL_GROQ = 'gsk_personal_groq_header_000001';
const CLASS_KEY_STORAGE = 'padiem.classApiKey';

function memoryStorage() {
  const backing = new Map<string, string>();
  return {
    getItem: (key: string) => (backing.has(key) ? backing.get(key)! : null),
    setItem: (key: string, value: string) => void backing.set(key, String(value)),
    removeItem: (key: string) => void backing.delete(key),
    clear: () => void backing.clear(),
    backing,
  };
}

let localStorageMock: ReturnType<typeof memoryStorage>;

beforeEach(() => {
  localStorageMock = memoryStorage();
  vi.stubGlobal('localStorage', localStorageMock);
  vi.stubGlobal('sessionStorage', memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildAiHeaders with personal Groq key', () => {
  test('personal Gemini key and Groq key are both sent', () => {
    const headers = buildAiHeaders({ userApiKey: PERSONAL_GEMINI, userGroqApiKey: PERSONAL_GROQ });
    expect(headers['x-user-api-key']).toBe(PERSONAL_GEMINI);
    expect(headers['x-user-groq-key']).toBe(PERSONAL_GROQ);
  });

  test('class Gemini key also pairs with the Groq key', () => {
    setClassApiKey(CLASS_GEMINI);
    expect(getClassApiKey()).toBe(CLASS_GEMINI);
    const headers = buildAiHeaders({ userGroqApiKey: PERSONAL_GROQ });
    expect(headers['x-user-api-key']).toBe(CLASS_GEMINI);
    expect(headers['x-user-groq-key']).toBe(PERSONAL_GROQ);
  });

  test('a Groq key alone is never sent without a Gemini key', () => {
    const headers = buildAiHeaders({ userApiKey: '', userGroqApiKey: PERSONAL_GROQ });
    expect(headers['x-user-api-key']).toBeUndefined();
    expect(headers['x-user-groq-key']).toBeUndefined();
    expect(headers['x-device-id']).toBeTruthy();
    expect(headers['x-trial-session']).toBeTruthy();
  });

  test('a personal Gemini key without a Groq key sends only the Gemini header', () => {
    const headers = buildAiHeaders({ userApiKey: PERSONAL_GEMINI, userGroqApiKey: '   ' });
    expect(headers).toEqual({ 'x-user-api-key': PERSONAL_GEMINI });
  });

  test('the Groq key is trimmed', () => {
    const headers = buildAiHeaders({ userApiKey: PERSONAL_GEMINI, userGroqApiKey: `  ${PERSONAL_GROQ}  ` });
    expect(headers['x-user-groq-key']).toBe(PERSONAL_GROQ);
  });

  test('resetting the class key does not leak the old class key', () => {
    setClassApiKey(CLASS_GEMINI);
    setClassApiKey('');
    const headers = buildAiHeaders({ userGroqApiKey: PERSONAL_GROQ });
    expect(headers['x-user-api-key']).toBeUndefined();
    expect(headers['x-user-groq-key']).toBeUndefined();
    expect(localStorageMock.getItem(CLASS_KEY_STORAGE)).toBeNull();
  });
});

describe('userGroqApiKey in local settings', () => {
  test('new settings include userGroqApiKey as empty', () => {
    expect(createDefaultSettings().userGroqApiKey).toBe('');
  });

  test('save and reload keep both keys in localStorage only', () => {
    const settings = {
      ...createDefaultSettings(),
      userApiKey: PERSONAL_GEMINI,
      userGroqApiKey: PERSONAL_GROQ,
    };
    persistSettings(settings);
    expect([...localStorageMock.backing.keys()]).toEqual([SETTINGS_KEY]);
    const stored = JSON.parse(localStorageMock.getItem(SETTINGS_KEY)!) as Record<string, unknown>;
    expect(stored.userApiKey).toBe(PERSONAL_GEMINI);
    expect(stored.userGroqApiKey).toBe(PERSONAL_GROQ);

    const loaded = loadSettings();
    expect(loaded.userApiKey).toBe(PERSONAL_GEMINI);
    expect(loaded.userGroqApiKey).toBe(PERSONAL_GROQ);
  });

  test('old stored settings without userGroqApiKey open with an empty Groq key and keep everything else', () => {
    const oldBlob = JSON.stringify({
      driveBackupMode: 'auto',
      audioCacheEnabled: false,
      recordOriginalEnabled: false,
      audioInputMode: 'system',
      userApiKey: PERSONAL_GEMINI,
      savedApiKeys: ['slot-a'],
      interviewTargets: ['ko', 'en'],
    });
    const restored = parseStoredSettings(oldBlob);
    expect(restored.userGroqApiKey).toBe('');
    expect(restored.userApiKey).toBe(PERSONAL_GEMINI);
    expect(restored.savedApiKeys).toEqual(['slot-a']);
    expect(restored.driveBackupMode).toBe('auto');
    expect(restored.interviewTargets).toEqual(['ko', 'en']);
  });

  test('invalid stored userGroqApiKey becomes empty', () => {
    expect(parseStoredSettings(JSON.stringify({ userGroqApiKey: 123 })).userGroqApiKey).toBe('');
    expect(parseStoredSettings(JSON.stringify({ userGroqApiKey: null })).userGroqApiKey).toBe('');
  });

  test('the Groq key stays out of cloud/backup payloads and settings writes are local-only', () => {
    const storageSource = readFileSync(path.join(ROOT, 'utils/settingsStorage.ts'), 'utf8');
    expect(storageSource).toMatch(/localStorage\.setItem/);
    expect(storageSource).not.toMatch(/from\s+['"][^'"]*firebase[^'"]*['"]|\bsetDoc\b|\bgetDoc\b/);
    const appSource = readFileSync(path.join(ROOT, 'App.tsx'), 'utf8');
    expect(appSource).not.toContain('saveUserProfile');
    expect(appSource).not.toContain('getUserProfile');

    const modalSource = readFileSync(path.join(ROOT, 'components/SettingsModal.tsx'), 'utf8');
    expect(modalSource).toContain('id="user-groq-api-key"');
    expect(modalSource).toContain('name="userGroqApiKey"');
    expect(modalSource).toContain('type="password"');
    expect(modalSource).toContain('https://console.groq.com/keys');
    expect(modalSource).toContain('rel="noreferrer"');
    expect(modalSource).toContain('{t.dialogs.settingsGroqKeyHint}');

    // The TTS/Drive path forwards the key only as a request header, never as a document field.
    const ttsSource = readFileSync(path.join(ROOT, 'utils/tts.ts'), 'utf8');
    expect(ttsSource).toMatch(/buildAiHeaders\(\{ userApiKey, userGroqApiKey \}\)/);
    const driveSource = readFileSync(path.join(ROOT, 'utils/googleDrive.ts'), 'utf8');
    expect(driveSource).toContain('options?.userGroqApiKey');
    expect(driveSource).not.toMatch(/userGroqApiKey\s*:/);
  });
});
