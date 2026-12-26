import { describe, expect, test } from 'vitest';
import { TRANSLATIONS } from '../../constants';

const CARD_KEYS = [
    'cardEditOriginal', 'cardEditTranslation', 'cardSplitHere', 'cardCancel', 'cardSave',
    'cardPlay', 'cardStop', 'cardCopy', 'cardEdit', 'cardMore', 'cardCopyBoth',
    'cardMergeAbove', 'cardMergeBelow', 'cardUndo', 'cardCopyDone', 'cardCopyFailed',
    'cardMerged', 'cardUndoUnavailable', 'cardUndoChanged',
] as const;

const NINE = ['ko', 'en', 'ja', 'zh', 'vi', 'es', 'fr', 'de', 'ru'];

describe('#154 conversation card strings', () => {
    for (const lang of NINE) {
        test(`${lang} fills all ${CARD_KEYS.length} strings`, () => {
            const table = TRANSLATIONS[lang] as unknown as Record<string, string>;
            for (const key of CARD_KEYS) {
                expect(typeof table[key], `${lang}.${key} type`).toBe('string');
                expect(table[key].trim().length, `${lang}.${key} must not be empty`).toBeGreaterThan(0);
            }
        });
    }

    test('uses "합치기" for merge and does not leave the old "병합" wording', () => {
        expect(TRANSLATIONS.ko.cardMergeAbove).toContain('합치기');
        expect(TRANSLATIONS.ko.cardMergeBelow).toContain('합치기');
        for (const lang of NINE) {
            const text = TRANSLATIONS[lang].cardMergeAbove + ' ' + TRANSLATIONS[lang].cardMergeBelow;
            expect(text, `${lang} merge wording`).not.toContain('병합');
        }
    });

    test('other languages are really translated, not Korean copies', () => {
        for (const lang of ['en', 'ja', 'zh', 'vi', 'es', 'fr', 'de', 'ru']) {
            const table = TRANSLATIONS[lang];
            expect(table.cardPlay, `${lang}.cardPlay`).not.toBe(TRANSLATIONS.ko.cardPlay);
            expect(table.cardCopy, `${lang}.cardCopy`).not.toBe(TRANSLATIONS.ko.cardCopy);
            expect(table.cardEdit, `${lang}.cardEdit`).not.toBe(TRANSLATIONS.ko.cardEdit);
            expect(table.cardSave, `${lang}.cardSave`).not.toBe(TRANSLATIONS.ko.cardSave);
            expect(table.cardMergeAbove, `${lang}.cardMergeAbove`).not.toBe(TRANSLATIONS.ko.cardMergeAbove);
        }
    });
});
