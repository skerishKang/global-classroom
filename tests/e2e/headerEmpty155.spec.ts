import { expect, test, type Page } from '@playwright/test';

const tabs = [
    ['글로벌 클래스룸', '인터뷰', '받아쓰기'], ['Global Classroom', 'Interview', 'Transcription'],
    ['グローバル教室', 'インタビュー', '文字起こし'], ['全球课堂', '访谈', '听写'],
    ['Lớp học toàn cầu', 'Phỏng vấn', 'Chép lời'], ['Clase global', 'Entrevista', 'Dictado'],
    ['Classe mondiale', 'Entretien', 'Dictée'], ['Globale Klasse', 'Interview', 'Diktat'],
    ['Глобальный класс', 'Интервью', 'Диктовка'],
    ['ห้องเรียนสากล', 'สัมภาษณ์', 'ถอดเสียง'],
    ['Kelas global', 'Wawancara', 'Transkripsi'],
    ['الصف العالمي', 'المقابلة', 'تحويل الكلام إلى نص'],
    ['वैश्विक कक्षा', 'इंटरव्यू', 'बोली से टेक्स्ट'],
    ['Pandaigdigang Silid-Aralan', 'Panayam', 'Pagsasatitik'],
    ['Олон улсын анги', 'Ярилцлага', 'Яриаг бичвэр болгох'],
    ['Xalqaro sinfxona', 'Intervyu', 'Nutqni matnga aylantirish']
];
const auto = ['자동 감지', 'Auto', '自動', '自动', 'Tự động', 'Auto', 'Auto', 'Auto', 'Авто',
    'อัตโนมัติ',
    'Otomatis',
    'تلقائي',
    'अपने आप',
    'Awtomatiko',
    'Автоматаар',
    'Avtomatik'
];
const detect = ['언어 자동 감지', 'Detect language', '言語を自動検出', '自动检测语言', 'Tự động nhận diện ngôn ngữ',
    'Detectar idioma', 'Détecter la langue', 'Sprache erkennen', 'Определить язык',
    'ตรวจหาภาษา',
    'Deteksi bahasa',
    'اكتشاف اللغة',
    'भाषा पहचानें',
    'Tukuyin ang wika',
    'Хэлийг автоматаар таних',
    'Tilni avtomatik aniqlash'
];
const close = ['닫기', 'Close', '閉じる', '关闭', 'Đóng', 'Cerrar', 'Fermer', 'Schließen', 'Закрыть',
    'ปิด',
    'Tutup',
    'إغلاق',
    'बंद करें',
    'Isara',
    'Хаах',
    'Yopish'
];

const locales = ['ko', 'en', 'ja', 'zh', 'vi', 'es', 'fr', 'de', 'ru',
    'th',
    'id',
    'ar',
    'hi',
    'tl',
    'mn',
    'uz'
];
const names = ['한국어', 'English', '日本語', '中文', 'Tiếng Việt', 'Español', 'Français', 'Deutsch', 'Русский',
    'ภาษาไทย',
    'Bahasa Indonesia',
    'العربية',
    'हिन्दी',
    'Tagalog',
    'Монгол',
    'Oʻzbek'
];

const micLabels = ['마이크 켜기', 'Turn on mic', 'マイクをオンにする', '打开麦克风', 'Bật micrô', 'Activar el micrófono', 'Activer le micro', 'Mikrofon einschalten', 'Включить микрофон', 'เปิดไมโครโฟน', 'Nyalakan mikrofon', 'تشغيل الميكروفون', 'माइक चालू करें', 'Buksan ang mikropono', 'Микрофон асаах', 'Mikrofonni yoqish'];

async function open(page: Page, width: number, lang = 'ko', withCards = false) {
    await page.setViewportSize({ width, height: width === 1024 ? 768 : width === 360 ? 800 : 844 });
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort();
        if (url.pathname.endsWith('/auth/me')) return route.fulfill({ status: 401, json: { authenticated: false } });
        if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: {} });
        return route.continue();
    });
    await page.addInitScript(({ lang, withCards }) => {
        if (!localStorage.getItem('global_class_ui_lang')) localStorage.setItem('global_class_ui_lang', lang);
        if (!withCards) return;
        const now = Date.now();
        const items = ['One', 'Two'].map((original, i) => ({
            id: `item-${i}`, original, translated: `문장 ${i}`, timestamp: now + i, isTranslating: false,
        }));
        localStorage.setItem('global_classroom_sessions', JSON.stringify([
            { id: 'sample', title: '수업', createdAt: now, updatedAt: now, items },
        ]));
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } });
    }, { lang, withCards });
    await page.goto('/classroom');
    await expect(page.locator('header nav')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
}

// Check the painted text, not just the flex item's box. Overflow-hidden on the
// app shell otherwise masks a clipped right edge, and ellipses mask long names.
async function audit(page: Page, width: number) {
    return page.evaluate(expectedWidth => {
        const issues: string[] = [];
        if (innerWidth !== expectedWidth || document.documentElement.scrollWidth > innerWidth) issues.push('viewport');
        const header = document.querySelector('header')!;
        const logo = header.querySelector('svg')!.getBoundingClientRect();
        const title = header.querySelector('h1')!;
        const min = innerWidth >= 1024 ? 36 : 44;
        if (logo.width !== logo.height || !logo.width) issues.push(`logo ${logo.width} × ${logo.height}`);
        if (parseFloat(getComputedStyle(title).fontSize) < 14) issues.push('title too small');
        const controls = Array.from(document.querySelectorAll<HTMLElement>(
            'header button, header select, header a, [data-testid="language-bar"] :is(select,button)',
        )).filter(el => el.getBoundingClientRect().width);
        const boxes = controls.map(el => el.getBoundingClientRect());
        const overlap = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        for (const [i, el] of controls.entries()) {
            const r = boxes[i];
            const label = el.getAttribute('aria-label') || el.title || el.innerText;
            if (r.left < 0 || r.right > innerWidth || r.height < min) issues.push(`${label}: ${r.left}..${r.right} h=${r.height}`);
            if (boxes.slice(i + 1).some(other => overlap(r, other))) issues.push(`overlap: ${label}`);
            for (const x of [r.left + 6, r.left + r.width / 2, r.right - 6]) {
                if (!el.contains(document.elementFromPoint(x, r.top + r.height / 2))) issues.push(`covered: ${label}`);
            }
        }
        for (const el of document.querySelectorAll<HTMLElement>('header h1, header a, header button, [data-choice], [data-tool-label]')) {
            if (!el.getClientRects().length) continue;
            const r = el.getBoundingClientRect();
            if (el.scrollWidth > el.clientWidth + 1 || r.left < 0 || r.right > innerWidth) issues.push(`clipped: ${el.innerText}`);
            const range = new Range();
            range.selectNodeContents(el);
            if (el === title) {
                if (range.getClientRects().length !== 1) issues.push('title wrapped');
                if (boxes.some(box => overlap(range.getBoundingClientRect(), box))) issues.push('title overlaps control');
            }
            if (el.matches('[data-choice], [data-tool-label]')) {
                const box = el.closest('label,button')!.getBoundingClientRect();
                if (r.left < box.left || r.right > box.right) issues.push(`outside button: ${el.textContent}`);
            }
        }
        return issues;
    }, width);
}

for (const [i, lang] of locales.entries()) {
    test(`${lang} 머리줄·언어 줄: 360, 390, 1024`, async ({ page }) => {
        await open(page, 360, lang);
        const header = page.locator('header');
        const ui = header.locator('select').first();
        await expect(ui).toHaveValue(lang);
        for (const width of [360, 390, 1024]) {
            await page.setViewportSize({ width, height: width === 360 ? 800 : width === 390 ? 844 : 768 });
            expect(await audit(page, width), `${width} ${lang}`).toEqual([]);
            await expect(header.getByTestId('login')).toBeVisible();
            await expect(header.getByTestId('new-conversation')).toBeVisible();
            const heading = (await header.locator('h1').boundingBox())!;
            const login = (await header.getByTestId('login').boundingBox())!;
            const selector = (await ui.boundingBox())!;
            if (lang === 'ar') expect(selector.x + selector.width).toBeLessThanOrEqual(heading.x);
            else expect(heading.x + heading.width).toBeLessThanOrEqual(selector.x);
            await expect(page.locator('html')).toHaveAttribute('lang', lang);
            await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
            expect(heading.y).toBeGreaterThanOrEqual(login.y);
            expect(heading.y + heading.height).toBeLessThanOrEqual(login.y + login.height);
            await expect(header.locator('label svg')).toBeVisible();
            await expect(page.getByTestId('language-bar').locator('label svg')).toHaveCount(2);
            const mic = page.getByTitle(micLabels[i], { exact: true });
            await expect(mic).toHaveCount(1);
            await expect(mic).toBeVisible();
            await expect(header.locator('nav a')).toHaveText(tabs[i]);
            await expect(header.locator('[data-choice]:visible').first()).toHaveText(width === 1024 ? names[i] : lang.toUpperCase());
            await expect(page.getByTestId('language-bar').locator('[data-choice]:visible').first()).toHaveText(
                width === 1024 ? detect[i] : auto[i],
            );
            const tools = header.getByTestId('tools').getByRole('button');
            await expect(tools).toHaveCount(4);
            for (const item of await tools.all()) {
                await expect(item).toHaveAccessibleName(/\S/);
                if (width === 1024) await expect(item.locator('[data-tool-label]')).toBeVisible();
            }
            if (width === 1024) {
                const nav = (await header.locator('nav').boundingBox())!;
                const tool = (await tools.first().boundingBox())!;
                expect(Math.abs(nav.y + nav.height / 2 - tool.y - tool.height / 2)).toBeLessThan(1);
            }
        }
    });
}

test('언어 선택·전환과 화면 이동을 키보드로 할 수 있다', async ({ page }) => {
    await open(page, 360);
    const ui = page.locator('header select').first();
    await expect(ui.locator('option')).toHaveText(names);
    await page.keyboard.press('Tab');
    await expect(ui).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(ui).toHaveValue('en');
    await expect(page.locator('header nav a')).toHaveText(tabs[1]);
    const input = page.getByRole('combobox', { name: 'Input', exact: true });
    const output = page.getByRole('combobox', { name: 'Output', exact: true });
    const spoken = names;
    await expect(input.locator('option')).toHaveText([detect[1], ...spoken]);
    await expect(output.locator('option')).toHaveText(spoken);
    await input.focus();
    await page.keyboard.press('ArrowDown');
    await expect(input).toHaveValue('ko');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: /Swap/ })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(output).toBeFocused();
    await page.keyboard.press('End');
    await expect(output).toHaveValue('uz');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await expect(output).toHaveValue('ko');
    await expect(input).toHaveValue('uz');
    for (const code of locales) {
        await output.selectOption(code);
        const value = output.locator('..').locator('[data-choice]');
        await expect(value).toHaveText(await output.locator('option:checked').innerText());
        expect(await audit(page, 360), code).toEqual([]);
    }
    await page.getByRole('link', { name: 'Interview', exact: true }).press('Enter');
    await expect(page.getByTestId('interview-routing-source')).toHaveText(auto[1], { useInnerText: true });
    await expect(page.locator('header nav a')).toHaveText(tabs[1]);
    expect(await audit(page, 360)).toEqual([]);
    await page.getByRole('link', { name: 'Transcription' }).press('Enter');
    await expect(page.getByTestId('transcribe-status')).toBeVisible();
    await expect(page.locator('header nav a')).toHaveText(tabs[1]);
    expect(await audit(page, 360)).toEqual([]);
});

test('빈 화면에는 하단 마이크만 있고 PC 안내에는 터치 문구가 없다', async ({ page }) => {
    await open(page, 1024);
    await expect(page.getByTitle('마이크 켜기')).toHaveCount(1);
    await expect(page.locator('div.fixed.bottom-0').getByTitle('마이크 켜기')).toBeVisible();
    const pane = page.getByTestId('conversation-scroll');
    expect(await pane.innerText()).not.toMatch(/터치|모바일 팁/);
    expect(await pane.innerText()).toContain('Tab');
    await expect(pane.getByRole('listitem')).toHaveCount(4);
    await expect(pane.getByRole('list')).toHaveCSS('list-style-position', 'outside');
});

for (const width of [360, 390, 1024]) {
    test(`${width} 작은 높이에서도 안내 끝을 스크롤해서 볼 수 있다`, async ({ page }) => {
        await open(page, width);
        await page.setViewportSize({ width, height: 540 });
        const pane = page.getByTestId('conversation-scroll');
        const guide = pane.getByText('빠른 안내', { exact: true }).locator('..');
        await expect(guide).toHaveAttribute('data-testid', 'quick-guide');
        const bounds = (await pane.boundingBox())!;
        await page.mouse.move(width / 2, bounds.y + 40);
        await page.mouse.wheel(0, 1400);
        await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
        const visibleEnd = () => guide.evaluate(el => {
            const r = el.getBoundingClientRect();
            const footer = document.querySelector('div.fixed.bottom-0')!;
            const mic = footer.querySelector('[title="마이크 켜기"]')!;
            const limit = Math.min(mic.getBoundingClientRect().top, footer.getBoundingClientRect().top);
            return r.bottom < limit && el.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 5));
        });
        await expect.poll(visibleEnd).toBe(true);
        await page.getByTestId('text-input-toggle').click();
        await expect(page.locator('#translation-input')).toBeFocused();
        await pane.focus();
        await expect(pane).toBeFocused();
        await page.keyboard.press('End');
        await expect.poll(visibleEnd).toBe(true);
    });
}

test('열여섯 화면 언어로 복사 알림 닫기와 도구 사용', async ({ page }) => {
    await open(page, 390, 'ko', true);
    const ui = page.locator('header select').first();
    for (const [i, code] of locales.entries()) {
        await ui.selectOption(code);
        await page.getByTestId('card-copy').first().click();
        const toast = page.getByTestId('app-toast');
        await toast.getByRole('button', { name: close[i], exact: true }).click();
        await expect(toast).toHaveCount(0);
    }
    await ui.selectOption('en');
    const tools = page.getByTestId('tools');
    const mode = tools.getByRole('button', { name: /Output/ });
    await mode.click();
    await expect(mode).toHaveAttribute('aria-pressed', 'true');
    await expect(mode).toContainText('Output');
    await mode.press('Enter');
    await expect(mode).toHaveAttribute('aria-pressed', 'false');
    await tools.getByRole('button', { name: /Export/ }).click();
    await expect(page.getByRole('heading', { name: 'Export', exact: true })).toBeVisible();
    await page.locator('header h1').click();
    await tools.getByRole('button', { name: /Live/ }).click();
    await expect(page.getByRole('heading', { name: /Live/ })).toBeVisible();
});
