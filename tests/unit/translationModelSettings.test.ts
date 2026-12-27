import { describe, expect, test } from 'vitest';

import { DEFAULT_TRANSLATION_MODEL, TRANSLATION_MODELS } from '../../constants';
import { createDefaultSettings, parseStoredSettings } from '../../utils/settingsStorage';

describe('translation model setting', () => {
  test('defaults to auto', () => {
    expect(DEFAULT_TRANSLATION_MODEL).toBe('auto');
    expect(createDefaultSettings().translationModel).toBe('auto');
  });

  test.each(TRANSLATION_MODELS.map((model) => model.id))('valid saved model %s stays', (id) => {
    expect(parseStoredSettings(JSON.stringify({ translationModel: id })).translationModel).toBe(id);
  });

  test.each([
    ['old gemini-2.5-flash', 'gemini-2.5-flash'],
    ['old gemini-2.5-flash-lite', 'gemini-2.5-flash-lite'],
    ['old gemini-2.0-flash', 'gemini-2.0-flash'],
    ['unknown', 'not-a-model'],
    ['empty', ''],
    ['non-string', 42],
    ['null', null],
  ])('%s stored model becomes auto', (_label, value) => {
    expect(parseStoredSettings(JSON.stringify({ translationModel: value })).translationModel).toBe('auto');
  });

  test('missing model becomes auto', () => {
    expect(parseStoredSettings(JSON.stringify({})).translationModel).toBe('auto');
  });

  test('other settings and stored keys survive the model migration', () => {
    const restored = parseStoredSettings(JSON.stringify({
      translationModel: 'gemini-2.5-flash',
      driveBackupMode: 'auto',
      audioCacheEnabled: false,
      recordOriginalEnabled: false,
      audioInputMode: 'system',
      userApiKey: 'local-key-123',
      savedApiKeys: ['slot-a', 'slot-b'],
      interviewTargets: ['ko', 'en', 'vi'],
    }));

    expect(restored).toEqual({
      translationModel: 'auto',
      driveBackupMode: 'auto',
      audioCacheEnabled: false,
      recordOriginalEnabled: false,
      audioInputMode: 'system',
      userApiKey: 'local-key-123',
      userGroqApiKey: '',
      savedApiKeys: ['slot-a', 'slot-b'],
      interviewTargets: ['ko', 'en', 'vi'],
    });
  });
});
