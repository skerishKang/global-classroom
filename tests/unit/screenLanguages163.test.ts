import { describe, expect, test } from 'vitest';
import { TRANSLATIONS, UI_LANGUAGES } from '../../constants';

const codes = ['ko', 'en', 'ja', 'zh', 'vi', 'es', 'fr', 'de', 'ru', 'th', 'id', 'ar', 'hi', 'tl', 'mn', 'uz'];

function entries(source: object, prefix = ''): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(source)) {
        if (typeof value === 'string') result[prefix + key] = value;
        else Object.assign(result, entries(value, `${prefix}${key}.`));
    }
    return result;
}

// Only these exact (path, value, locales) combinations may be identical.
const sameAsEnglish: Record<string, [string, string]> = {
    'dialogs.settingsPairsExample': ['KO -> EN\nVI -> KO', 'ko ja zh vi es fr de ru th id tl'],
    'dialogs.settingsLangEn': ['English', 'ko'],
    'dialogs.settingsLangTh': ['Thai', 'tl'],
    'dialogs.settingsLangHi': ['Hindi', 'es fr de tl'],
    'dialogs.settingsLangTl': ['Tagalog', 'ko fr de tl'],
    'dialogs.settingsLangUz': ['Uzbek', 'tl'],
    'dialogs.settingsManual': ['Manual', 'es'],
    'dialogs.settingsMic': ['Microphone', 'fr'],
    'dialogs.tierAdminName': ['Admin', 'es fr de id tl uz'],
    'interviewUi.error': ['Error', 'es'],
    'header.menu': ['Services', 'fr'],
    'header.interview': ['Interview', 'de'],
    'header.auto': ['Auto', 'es fr de'],
    'appTitle': ['Global Classroom', 'ko th id ar hi tl mn uz'],
    'connectionError': ['Error', 'es'],
    'visionError': ['Error', 'es'],
    'autoScroll': ['Auto Scroll', 'es'],
    'shortcutTitle': ['Shortcuts', 'de'],
    'screen.interviewTitle': ['Interview', 'de'],
};

test('영어와 똑같은 값은 명시된 언어와 문구에서만 허용한다', () => {
    const english = entries(TRANSLATIONS.en);
    const actual: typeof sameAsEnglish = {};
    for (const code of codes.filter(code => code !== 'en')) {
        for (const [key, value] of Object.entries(entries(TRANSLATIONS[code]))) {
            if (value !== english[key]) continue;
            const previous = actual[key]?.[1];
            actual[key] = [value, previous ? `${previous} ${code}` : code];
        }
    }
    expect(actual).toEqual(sameAsEnglish);
});

const variables = (value: string) => (value.match(/\{\w+\}/g) || []).sort();

describe('화면 번역', () => {
    const english = entries(TRANSLATIONS.en);
    test('화면 언어와 번역 표가 정확히 열여섯 가지다', () => {
        expect(UI_LANGUAGES.map(language => language.code)).toEqual(codes);
        expect(Object.keys(TRANSLATIONS).sort()).toEqual([...codes].sort());
    });
    for (const code of codes) {
        test(`${code}: 모든 문구와 변수 자리를 제공한다`, () => {
            if (code !== 'en') expect(TRANSLATIONS[code]).not.toBe(TRANSLATIONS.en);
            const labels = entries(TRANSLATIONS[code]);
            expect(Object.keys(labels).sort()).toEqual(Object.keys(english).sort());
            for (const [key, text] of Object.entries(labels)) {
                expect(text.trim(), key).not.toBe('');
                expect(variables(text), key).toEqual(variables(english[key]));
            }
        });
    }
});
