import { describe, expect, it, afterEach } from 'vitest';
import { pickVoiceFor, speechLanguageTags, loadVoices, speechChunkLength, splitForSpeech } from '../../utils/browserSpeech';

const voice = (lang: string, localService = true, name = lang): SpeechSynthesisVoice =>
  ({ lang, localService, name } as unknown as SpeechSynthesisVoice);

describe('browser speech voice matching', () => {
  afterEach(() => {
    delete (globalThis as any).window;
  });

  it('matches the 16 app languages by their own variants', () => {
    const cases: Array<[string, string]> = [
      ['ko', 'ko-KR'], ['en', 'en-US'], ['ja', 'ja-JP'], ['zh', 'zh-CN'],
      ['vi', 'vi-VN'], ['es', 'es-ES'], ['fr', 'fr-FR'], ['de', 'de-DE'],
      ['ru', 'ru-RU'], ['th', 'th-TH'], ['id', 'id-ID'], ['ar', 'ar-SA'],
      ['hi', 'hi-IN'], ['tl', 'fil-PH'], ['tl', 'tl-PH'], ['mn', 'mn-MN'], ['uz', 'uz-UZ'],
    ];
    for (const [code, lang] of cases) {
      expect(pickVoiceFor(code, [voice(lang)])?.lang).toBe(lang);
    }
    expect(speechLanguageTags('zh')[0]).toBe('zh-CN');
    expect(speechLanguageTags('tl')).toContain('fil');
  });

  it('prefers a local voice and never borrows another language', () => {
    const picked = pickVoiceFor('ko', [voice('ko-KR', false, 'remote'), voice('ko-KR', true, 'local')]);
    expect(picked?.name).toBe('local');
    expect(pickVoiceFor('ko', [voice('en-US'), voice('ja-JP')])).toBeNull();
    expect(pickVoiceFor('vi', [voice('en-US')])).toBeNull();
  });

  it('waits for voiceschanged when the voice list starts empty', async () => {
    const listeners: Array<() => void> = [];
    let list: SpeechSynthesisVoice[] = [];
    (globalThis as any).window = {
      setTimeout: (fn: () => void) => { void fn; return 0; },
      speechSynthesis: {
        speak: () => undefined,
        getVoices: () => list,
        addEventListener: (_: string, fn: () => void) => { listeners.push(fn); },
        removeEventListener: () => undefined,
      },
      SpeechSynthesisUtterance: class {},
    };
    const pending = loadVoices(50);
    list = [voice('ko-KR')];
    listeners.forEach((fn) => fn());
    await expect(pending).resolves.toEqual([voice('ko-KR')]);
  });
});

describe('splitting text for one utterance', () => {
  it('gives online voices shorter pieces than voices on the device', () => {
    expect(speechChunkLength(voice('vi-VN', true))).toBe(200);
    expect(speechChunkLength(voice('vi-VN', false))).toBe(120);
    expect(speechChunkLength(voice('ja-JP', false))).toBe(50);
  });

  it('keeps every word, in order, without cutting a word', () => {
    const long = `${'one two three four, '.repeat(20)}end. Short one! ${'word '.repeat(60)}`;
    const chunks = splitForSpeech(long, 120);
    expect(chunks.every((chunk) => chunk.length > 0 && chunk.length <= 120)).toBe(true);
    expect(chunks.join(' ')).toBe(long.replace(/\s+/g, ' ').trim());
  });

  it('splits text without spaces and leaves short text alone', () => {
    const chunks = splitForSpeech('가'.repeat(130), 50);
    expect(chunks.map((chunk) => chunk.length)).toEqual([50, 50, 30]);
    expect(splitForSpeech('Xin chào. Tạm biệt.', 120)).toEqual(['Xin chào. Tạm biệt.']);
    expect(splitForSpeech('   ', 120)).toEqual([]);
  });
});
