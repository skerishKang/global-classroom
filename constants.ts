import ko from './locales/ko';
import en from './locales/en';
import ja from './locales/ja';
import zh from './locales/zh';
import vi from './locales/vi';
import es from './locales/es';
import fr from './locales/fr';
import de from './locales/de';
import ru from './locales/ru';
import th from './locales/th';
import id from './locales/id';
import ar from './locales/ar';
import hi from './locales/hi';
import tl from './locales/tl';
import mn from './locales/mn';
import uz from './locales/uz';
import { Language, TranslationMap, VoiceOption } from './types';

// TODO: Replace with your actual Google Cloud OAuth 2.0 Client ID
// Format: "1234567890-abcdefg.apps.googleusercontent.com"
export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || "";

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.coursework.me',
  'https://www.googleapis.com/auth/classroom.coursework.students',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email'
].join(' ');

if (!GOOGLE_CLIENT_ID) {
  console.warn("VITE_GOOGLE_CLIENT_ID가 설정되지 않았습니다. Google 로그인 기능이 제한될 수 있습니다.");
}

export const SUPPORTED_LANGUAGES: Language[] = [
  { code: 'auto', name: '언어 자동 감지 (Auto)', flag: '✨' },
  { code: 'ko', name: '한국어 (Korean)', flag: '🇰🇷' },
  { code: 'en', name: 'English', flag: '🇺🇸' },
  { code: 'ja', name: '日本語 (Japanese)', flag: '🇯🇵' },
  { code: 'zh', name: '中文 (Chinese)', flag: '🇨🇳' },
  { code: 'vi', name: 'Tiếng Việt', flag: '🇻🇳' },
  { code: 'es', name: 'Español', flag: '🇪🇸' },
  { code: 'fr', name: 'Français', flag: '🇫🇷' },
  { code: 'de', name: 'Deutsch', flag: '🇩🇪' },
  { code: 'ru', name: 'Русский', flag: '🇷🇺' },
  { code: 'th', name: 'ภาษาไทย (Thai)', flag: '🇹🇭' },
  { code: 'id', name: 'Bahasa Indo', flag: '🇮🇩' },
  { code: 'ar', name: 'العربية (Arabic)', flag: '🇸🇦' },
  { code: 'hi', name: 'हिन्दी (Hindi)', flag: '🇮🇳' },
  { code: 'tl', name: 'Tagalog', flag: '🇵🇭' },
  { code: 'mn', name: 'Монгол (Mongolian)', flag: '🇲🇳' },
  { code: 'uz', name: 'Oʻzbek (Uzbek)', flag: '🇺🇿' },
];

// Legacy: a Google profile used to be stored here and treated as the signed-in user. It is only cleaned up now.
export const GOOGLE_USER_STORAGE_KEY = 'google_user';
export const ACCESS_TOKEN_STORAGE_KEY = 'google_access_token';
// The PADIEM member (ref) who connected the Google token above; the token is dropped for anyone else.
export const GOOGLE_TOKEN_OWNER_STORAGE_KEY = 'google_access_token_owner';
export const SETTINGS_KEY = 'global_class_settings';
export const UI_LANG_KEY = 'global_class_ui_lang';
export const HISTORY_RENDER_STEP = 50;

export const VOICE_OPTIONS: VoiceOption[] = [
  { name: 'Kore', label: 'Kore', gender: 'Female', style: 'Calm' },
  { name: 'Puck', label: 'Puck', gender: 'Male', style: 'Deep' },
  { name: 'Charon', label: 'Charon', gender: 'Male', style: 'Authoritative' },
  { name: 'Fenrir', label: 'Fenrir', gender: 'Male', style: 'Resonant' },
  { name: 'Zephyr', label: 'Zephyr', gender: 'Female', style: 'Energetic' },
];

export const MODEL_LIVE = 'gemini-2.5-flash-native-audio-preview-09-2025';
// 기본 번역 모델을 경량 모델로 설정 (무료 쿼터 확보용)
export const MODEL_TRANSLATE = 'gemini-2.5-flash-lite';
export const MODEL_VISION = 'gemini-3.5-flash-lite';
export const MODEL_TTS = 'gemini-2.5-flash-preview-tts';

// 번역에 사용 가능한 모델들 (무료 제한량 많은 순서)
export const TRANSLATION_MODELS = [
  { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash Lite', desc: '무료 1,000+ RPD, 빠름', recommended: true },
  { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash', desc: 'GA 안정 버전', recommended: false },
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', desc: '최신, 고품질', recommended: false },
] as const;

export const DEFAULT_TRANSLATION_MODEL = 'gemini-2.5-flash-lite';

export const TRANSLATIONS: Record<string, TranslationMap> = {
  ko, en, ja, zh, vi, es, fr, de, ru, th, id, ar, hi, tl, mn, uz,
};

export const UI_LANGUAGES = SUPPORTED_LANGUAGES.filter(language => language.code !== 'auto');

export function readUiLanguage(): string {
  try {
    const saved = localStorage.getItem(UI_LANG_KEY);
    if (saved && UI_LANGUAGES.some(language => language.code === saved)) return saved;
  } catch {
    // Storage may be disabled. Language changes still work in memory.
  }
  return 'ko';
}

export function applyUiLanguage(code: string): void {
  document.documentElement.lang = code;
  document.documentElement.dir = code === 'ar' ? 'rtl' : 'ltr';
}
