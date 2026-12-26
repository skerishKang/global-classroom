import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TRANSLATIONS, UI_LANGUAGES } from '../../constants';

describe('앱 확인 창과 알림', () => {
    for (const file of ['App.tsx', 'components/CameraView.tsx', 'hooks/useAudioPlayer.ts', 'hooks/useAuth.ts']) {
        it(`${file}에서 브라우저 알림 창이나 확인 창을 호출하지 않는다`, () => {
            expect(readFileSync(file, 'utf8')).not.toMatch(/\b(?:alert|confirm)\s*\(/);
        });
    }

    const keys = Object.keys(TRANSLATIONS.ko.dialogs).sort();
    for (const { code } of UI_LANGUAGES) {
        it(`${code}: 안내 문구와 변수 자리가 빠지지 않는다`, () => {
            const labels = TRANSLATIONS[code].dialogs;
            expect(Object.keys(labels).sort()).toEqual(keys);
            expect(labels.erasePrompt).not.toBe(labels.newPrompt);
            if (code !== 'ko') expect(labels.erasePrompt).not.toBe(TRANSLATIONS.ko.dialogs.erasePrompt);
            for (const key of keys) {
                const value = labels[key as keyof typeof labels];
                const reference = TRANSLATIONS.ko.dialogs[key as keyof typeof labels];
                expect(value.trim(), key).not.toBe('');
                expect((value.match(/\{\w+\}/g) || []).sort(), key).toEqual((reference.match(/\{\w+\}/g) || []).sort());
            }
        });
    }
});
