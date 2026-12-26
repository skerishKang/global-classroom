import { describe, expect, test, vi } from 'vitest';
import { readUiLanguage, TRANSLATIONS, UI_LANG_KEY, UI_LANGUAGES } from '../../constants';

const expected = {
    ko: ['글로벌 클래스룸', '인터뷰', '받아쓰기', '언어 자동 감지', '닫기'],
    en: ['Global Classroom', 'Interview', 'Transcription', 'Detect language', 'Close'],
    ja: ['グローバル教室', 'インタビュー', '文字起こし', '言語を自動検出', '閉じる'],
    zh: ['全球课堂', '访谈', '听写', '自动检测语言', '关闭'],
    vi: ['Lớp học toàn cầu', 'Phỏng vấn', 'Chép lời', 'Tự động nhận diện ngôn ngữ', 'Đóng'],
    es: ['Clase global', 'Entrevista', 'Dictado', 'Detectar idioma', 'Cerrar'],
    fr: ['Classe mondiale', 'Entretien', 'Dictée', 'Détecter la langue', 'Fermer'],
    de: ['Globale Klasse', 'Interview', 'Diktat', 'Sprache erkennen', 'Schließen'],
    ru: ['Глобальный класс', 'Интервью', 'Диктовка', 'Определить язык', 'Закрыть'],
    th: ['ห้องเรียนสากล', 'สัมภาษณ์', 'ถอดเสียง', 'ตรวจหาภาษา', 'ปิด'],
    id: ['Kelas global', 'Wawancara', 'Transkripsi', 'Deteksi bahasa', 'Tutup'],
    ar: ['الصف العالمي', 'المقابلة', 'تحويل الكلام إلى نص', 'اكتشاف اللغة', 'إغلاق'],
    hi: ['वैश्विक कक्षा', 'इंटरव्यू', 'बोली से टेक्स्ट', 'भाषा पहचानें', 'बंद करें'],
    tl: ['Pandaigdigang Silid-Aralan', 'Panayam', 'Pagsasatitik', 'Tukuyin ang wika', 'Isara'],
    mn: ['Олон улсын анги', 'Ярилцлага', 'Яриаг бичвэр болгох', 'Хэлийг автоматаар таних', 'Хаах'],
    uz: ['Xalqaro sinfxona', 'Intervyu', 'Nutqni matnga aylantirish', 'Tilni avtomatik aniqlash', 'Yopish'],
};

describe('머리줄과 빈 화면 문구', () => {
    test('기존 화면 언어 설정과 실제 번역이 있는 목록을 사용한다', () => {
        expect(UI_LANGUAGES.map(language => language.code)).toEqual(Object.keys(expected));
        const getItem = vi.fn();
        vi.stubGlobal('localStorage', { getItem });
        try {
            for (const code of Object.keys(expected)) {
                getItem.mockReturnValue(code);
                expect(readUiLanguage()).toBe(code);
                expect(getItem).toHaveBeenLastCalledWith(UI_LANG_KEY);
            }
            getItem.mockReturnValue('th');
            expect(readUiLanguage()).toBe('th');
            getItem.mockReturnValue('auto');
            expect(readUiLanguage()).toBe('ko');
            getItem.mockReturnValue('unknown');
            expect(readUiLanguage()).toBe('ko');
            getItem.mockReturnValue(null);
            expect(readUiLanguage()).toBe('ko');
            getItem.mockImplementation(() => { throw new Error('Storage disabled'); });
            expect(readUiLanguage()).toBe('ko');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    for (const [code, labels] of Object.entries(expected)) {
        test(code, () => {
            const t = TRANSLATIONS[code];
            const h = t.header;
            expect(h).toBeDefined();
            expect([h.classroom, h.interview, h.transcribe, h.detect, t.summaryClose]).toEqual(labels);
            expect(h.auto.length).toBeLessThan(h.detect.length);
            for (const value of Object.values(h)) {
                expect(value.trim()).not.toBe('');
                if (code !== 'ko') expect(value).not.toMatch(/[가-힣]/);
            }
        });
    }
});
