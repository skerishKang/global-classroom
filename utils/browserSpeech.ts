// Reading translated text aloud with the browser's own speechSynthesis.
//
// No server request is made here. The voice must match the language of the
// line; when this device has none for that language nothing is spoken.

export type BrowserSpeechEnd = 'done' | 'canceled' | 'error';

const SPEECH_LANG_ALIASES: Record<string, string[]> = {
  zh: ['zh-CN', 'zh-TW', 'zh-HK', 'zh'],
  tl: ['fil', 'tl', 'fil-PH'],
  mn: ['mn', 'mn-MN'],
  uz: ['uz', 'uz-UZ'],
  ar: ['ar', 'ar-SA'],
  hi: ['hi', 'hi-IN'],
  id: ['id', 'id-ID'],
  vi: ['vi', 'vi-VN'],
  th: ['th', 'th-TH'],
  ja: ['ja', 'ja-JP'],
  ko: ['ko', 'ko-KR'],
  en: ['en', 'en-US', 'en-GB'],
  es: ['es', 'es-ES'],
  fr: ['fr', 'fr-FR'],
  de: ['de', 'de-DE'],
  ru: ['ru', 'ru-RU'],
};

export function speechAvailable(): boolean {
  return typeof window !== 'undefined'
    && typeof (window as any).speechSynthesis?.speak === 'function'
    && typeof (window as any).SpeechSynthesisUtterance === 'function';
}

/** Acceptable BCP-47 tags for one of the app's language codes. */
export function speechLanguageTags(code: string): string[] {
  const key = String(code || '').toLowerCase();
  const aliases = SPEECH_LANG_ALIASES[key];
  if (aliases) return aliases;
  return key ? [key] : [];
}

/** Voices whose language matches the code; a local voice is preferred. */
export function pickVoiceFor(code: string, voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const tags = speechLanguageTags(code).map((tag) => tag.toLowerCase());
  const matching = voices.filter((voice) => {
    const lang = String(voice.lang || '').toLowerCase().replace(/_/g, '-');
    if (!lang) return false;
    return tags.some((tag) => lang === tag || lang.startsWith(`${tag}-`));
  });
  if (matching.length === 0) return null;
  return matching.find((voice) => voice.localService) ?? matching[0];
}

/** Waits up to a second for the voice list to arrive (it starts empty). */
export function loadVoices(timeoutMs = 1000): Promise<SpeechSynthesisVoice[]> {
  if (!speechAvailable()) return Promise.resolve([]);
  const current = window.speechSynthesis.getVoices() || [];
  if (current.length > 0) return Promise.resolve(current);
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.speechSynthesis.removeEventListener?.('voiceschanged', finish);
      resolve(window.speechSynthesis.getVoices() || []);
    };
    window.speechSynthesis.addEventListener?.('voiceschanged', finish);
    window.setTimeout(finish, timeoutMs);
  });
}

/**
 * Longest text for one utterance. Online voices can stop in the middle of a long
 * utterance (about 14 seconds in Chrome), so they get shorter pieces.
 */
export function speechChunkLength(voice: SpeechSynthesisVoice): number {
  if (voice.localService) return 200;
  return /^(ko|ja|zh|th)/i.test(voice.lang) ? 50 : 120;
}

/** Splits at sentence ends; a long sentence is cut at a space or comma when it has one. */
export function splitForSpeech(text: string, maxLength: number): string[] {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  const sentences = normalized.match(/[^.!?。！？]+[.!?。！？]*|[.!?。！？]+/g) ?? [];
  const chunks: string[] = [];
  let current = '';
  const flush = () => { if (current.trim()) chunks.push(current.trim()); current = ''; };
  for (const sentence of sentences) {
    if ((current + sentence).trim().length <= maxLength) { current += sentence; continue; }
    flush();
    let rest = sentence.trim();
    while (rest.length > maxLength) {
      const head = rest.slice(0, maxLength + 1);
      const at = Math.max(head.lastIndexOf(' '), ...[',', '،', '、', '，'].map((mark) => head.slice(0, maxLength).lastIndexOf(mark) + 1));
      const cut = at >= maxLength / 2 ? at : maxLength;
      chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    current = rest;
  }
  flush();
  return chunks;
}

let sequence = 0;

export function cancelSpeech(): void {
  sequence += 1;
  if (!speechAvailable()) return;
  try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
}

/** Speaks one utterance; resolves 'canceled' when stopped from outside. */
export function speakOne(text: string, lang: string, voice: SpeechSynthesisVoice | null): Promise<BrowserSpeechEnd> {
  return new Promise((resolve) => {
    const token = ++sequence;
    let utterance: SpeechSynthesisUtterance;
    try {
      utterance = new SpeechSynthesisUtterance(text);
    } catch {
      resolve('error');
      return;
    }
    if (voice) utterance.voice = voice;
    else utterance.lang = lang;
    utterance.lang = voice?.lang || lang;
    utterance.onend = () => resolve(sequence === token ? 'done' : 'canceled');
    utterance.onerror = (event: any) => {
      const reason = String(event?.error || '');
      resolve(reason === 'canceled' || reason === 'interrupted' ? 'canceled' : 'error');
    };
    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      resolve('error');
    }
  });
}
