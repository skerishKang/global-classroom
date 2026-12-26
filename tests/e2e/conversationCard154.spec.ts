import { test, expect, type Browser, type Page } from '@playwright/test';

// #154: general classroom conversation cards get one always-visible action row
// at the bottom of the translation box (play / copy / edit / more), a more-menu
// with copy-both and merge actions, an undo toast for merges, and translated
// labels in 9 languages. Interview cards stay as they were.

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5180';
const NOW = 1_800_000_000_000;

type SeedItem = {
    id: string; original: string; translated: string; isTranslating?: boolean; timestamp: number;
    audioBase64?: string; audioProvenance?: string; audioUrl?: string;
    speakerHint?: 'me' | 'counterpart'; sourceKind?: 'voice' | 'text' | 'image'; activeTarget?: string;
};
type SeedSession = { id: string; createdAt: number; updatedAt: number; title: string; items: SeedItem[] };

function makeItem(id: string, original: string, translated: string, offset: number, extra: Partial<SeedItem> = {}): SeedItem {
    return { id, original, translated, isTranslating: false, timestamp: NOW + offset * 1000, ...extra };
}

function threeCards(): SeedItem[] {
    return [
        makeItem('a1', 'First sentence of the lesson.', '수업의 첫 번째 문장입니다.', 1, { audioUrl: 'https://example.test/audio/a1.webm', audioBase64: 'QUFB' }),
        makeItem('a2', 'Second sentence in the middle.', '가운데 있는 두 번째 문장입니다.', 2, { audioBase64: 'QkJC', audioProvenance: 'vi:hash:voice:model' }),
        makeItem('a3', 'Third and last sentence.', '세 번째이자 마지막 문장입니다.', 3, { audioBase64: 'Q0ND' }),
    ];
}

function session(id: string, title: string, items: SeedItem[], updatedAt = NOW): SeedSession {
    return { id, createdAt: NOW, updatedAt, title, items };
}

type OpenOptions = {
    sessions: SeedSession[];
    lang?: string;
    viewport?: { width: number; height: number };
    touch?: boolean;
    translateDelayMs?: number;
    copyFail?: boolean;
    path?: string;
    accounts?: Record<string, boolean>;
};

async function openApp(browser: Browser, options: OpenOptions) {
    const context = await browser.newContext({
        baseURL: BASE_URL,
        serviceWorkers: 'block',
        viewport: options.viewport || { width: 390, height: 844 },
        ...(options.touch ? { hasTouch: true, isMobile: true } : {}),
    });
    const page = await context.newPage();
    const lang = options.lang || 'ko';
    await page.addInitScript(({ sessions, langValue, copyFail }) => {
        localStorage.clear();
        localStorage.setItem('global_class_ui_lang', langValue);
        localStorage.setItem('global_class_settings', JSON.stringify({
            driveBackupMode: 'manual', audioCacheEnabled: true, recordOriginalEnabled: true, interviewTargets: ['ko', 'en'],
        }));
        localStorage.setItem('global_classroom_sessions', JSON.stringify(sessions));
        (window as any).__copied = [];
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
                writeText: async (text: string) => {
                    if (copyFail) throw new Error('clipboard denied');
                    (window as any).__copied.push(text);
                },
            },
        });
    }, { sessions: options.sessions, langValue: lang, copyFail: Boolean(options.copyFail) });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
    await page.route('**/auth/me', route => route.fulfill({ status: 401, json: { authenticated: false } }));
    await page.route('**/live-token', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: 'stub' }) }));
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        const json = (payload: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
        if (url.pathname.endsWith('/api/detect-language')) return json({ code: 'ko' });
        if (url.pathname.endsWith('/api/transcribe-accounts')) return json({ accounts: options.accounts || { '1': true, '2': false }, defaultAccount: '1' });
        if (url.pathname.endsWith('/api/translate')) {
            let body: any = {};
            try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* not json */ }
            if (options.translateDelayMs) await new Promise((resolve) => setTimeout(resolve, options.translateDelayMs));
            return json({ translated: '번역: ' + String(body.text || '') });
        }
        return json({ ok: true });
    });
    await page.goto(options.path || '/', { waitUntil: 'domcontentloaded' });
    await page.locator('header').waitFor({ state: 'visible', timeout: 15000 });
    await page.waitForTimeout(500);
    return { context, page };
}

const cards = (page: Page) => page.locator('[data-testid="conversation-card"]');
const copiedTexts = (page: Page) => page.evaluate(() => (window as any).__copied as string[]);

async function cardContent(page: Page) {
    return page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="conversation-card"]')).map((card) => ({
        original: card.querySelector('[data-testid="card-original"]')?.textContent?.trim() || '',
        translated: card.querySelector('[data-testid="card-translated-text"]')?.textContent?.trim() || '',
    })));
}

async function cardAudit(page: Page) {
    return page.evaluate(() => {
        const round = (n: number) => Math.round(n * 100) / 100;
        const rect = (el: Element) => { const b = el.getBoundingClientRect(); return { x: round(b.left), y: round(b.top), r: round(b.right), b: round(b.bottom), w: round(b.width), h: round(b.height) }; };
        const vw = window.innerWidth;
        const issues: string[] = [];
        const cards = Array.from(document.querySelectorAll('[data-testid="conversation-card"]'));
        const buttons: { name: string; r: ReturnType<typeof rect> }[] = [];
        for (const card of cards) {
            const box = card.querySelector('[data-testid="card-translation"]');
            if (!box) { issues.push('no translation box'); continue; }
            const boxRect = rect(box);
            const text = card.querySelector('[data-testid="card-translated-text"]');
            const textRect = text ? rect(text) : null;
            for (const btn of Array.from(card.querySelectorAll('[data-testid="card-actions"] button'))) {
                const r = rect(btn);
                const name = btn.getAttribute('data-testid') || 'button';
                buttons.push({ name, r });
                if (r.x < boxRect.x - 0.5 || r.r > boxRect.r + 0.5) issues.push(`${name} leaves translation box [${r.x}..${r.r}] vs [${boxRect.x}..${boxRect.r}]`);
                if (r.x < -0.5 || r.r > vw + 0.5) issues.push(`${name} outside screen [${r.x}..${r.r}]`);
                if (r.h < 44 - 0.01) issues.push(`${name} height ${r.h} < 44`);
                if (textRect && r.x < textRect.r - 0.01 && textRect.x < r.r - 0.01 && r.y < textRect.b - 0.01 && textRect.y < r.b - 0.01) {
                    issues.push(`${name} overlaps translated text`);
                }
                if (textRect && r.y < textRect.b - 0.01) issues.push(`${name} is not below the translated text (btn top ${r.y}, text bottom ${textRect.b})`);
                const label = btn.querySelector('span:not([aria-hidden])');
                if (label && label.textContent && label.textContent.trim()) {
                    const lr = rect(label);
                    const lcs = getComputedStyle(label);
                    if (lcs.display !== 'none' && (lr.x < r.x - 0.6 || lr.r > r.r + 0.6)) issues.push(`${name} label clipped [${lr.x}..${lr.r}] in [${r.x}..${r.r}]`);
                }
            }
            const orig = card.querySelector('[data-testid="card-original"]');
            if (orig && orig.querySelector('button')) issues.push('floating button inside original text box');
        }
        for (let i = 0; i < buttons.length; i += 1) {
            for (let j = i + 1; j < buttons.length; j += 1) {
                const a = buttons[i].r; const b = buttons[j].r;
                if (a.x < b.r - 0.01 && b.x < a.r - 0.01 && a.y < b.b - 0.01 && b.y < a.b - 0.01) issues.push(`${buttons[i].name} overlaps ${buttons[j].name}`);
            }
        }
        const docWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
        if (docWidth > vw + 1) issues.push(`document overflow ${docWidth - vw}px`);
        return { issues, vw };
    });
}

// Colour helpers mirroring the #150 audit: canvas resolves oklch/oklab/rgb to sRGB bytes.
async function contrastAudit(page: Page) {
    return page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        const parse = (css: string): [number, number, number, number] => {
            if (!css || css === 'transparent') return [0, 0, 0, 0];
            ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1);
            const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255];
        };
        const over = (fg: number[], bg: number[]): [number, number, number, number] => [fg[0] * fg[3] + bg[0] * (1 - fg[3]), fg[1] * fg[3] + bg[1] * (1 - fg[3]), fg[2] * fg[3] + bg[2] * (1 - fg[3]), 1];
        const lum = (rgb: number[]) => { const c = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }; return 0.2126 * c(rgb[0]) + 0.7152 * c(rgb[1]) + 0.0722 * c(rgb[2]); };
        const bgFor = (el: Element) => {
            const chain: Element[] = []; for (let n: Element | null = el; n; n = n.parentElement) chain.push(n); chain.reverse();
            let bg: [number, number, number, number] = [255, 255, 255, 1];
            for (const n of chain) { const c = parse(getComputedStyle(n).backgroundColor); if (c[3] > 0) bg = over(c, bg); }
            return bg;
        };
        const bad: string[] = [];
        const small: string[] = [];
        const roots = Array.from(document.querySelectorAll('[data-testid="conversation-card"], [data-testid="app-toast"]'));
        for (const root of roots) {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            const seen = new Set<Element>();
            let node: Node | null;
            while ((node = walker.nextNode())) {
                const text = (node.nodeValue || '').trim();
                const el = node.parentElement;
                if (!text || !el || seen.has(el)) continue;
                seen.add(el);
                const cs = getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden') continue;
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height) continue;
                if (parseFloat(cs.fontSize) < 11.99) small.push(`"${text.slice(0, 20)}" ${cs.fontSize}`);
                const fg = parse(cs.color);
                const bg = bgFor(el);
                const comp = over([fg[0], fg[1], fg[2], fg[3]], bg);
                const l1 = lum(comp); const l2 = lum(bg);
                const cr = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                if (cr < 4.5 - 0.001) bad.push(`"${text.slice(0, 20)}" ${cr.toFixed(2)}:1`);
            }
        }
        return { bad, small };
    });
}

async function openMenu(page: Page, cardIndex: number) {
    await cards(page).nth(cardIndex).getByTestId('card-more').click();
    await expect(page.getByTestId('card-menu')).toHaveCount(1);
}

// ---------------------------------------------------------------------------------------
// 1. Layout at 390 / 360 / 1024
// ---------------------------------------------------------------------------------------

test('390·360에서 단추가 글자와 겹치지 않고 번역 칸 아래 줄에 있으며, 높이 44px·대비 4.5:1을 지킨다', async ({ browser }) => {
    const { context, page } = await openApp(browser, {
        sessions: [session('s1', '카드 시험', [
            makeItem('c1', 'Good morning, everyone. Today we will talk about the weather and the seasons in detail.', '좋은 아침입니다, 여러분. 오늘은 날씨와 계절에 대해 자세히 이야기해 봅시다.', 1),
            makeItem('c2', 'Second sentence with a shorter translation.', '짧은 두 번째 문장.', 2),
        ])],
    });
    for (const width of [390, 360]) {
        await page.setViewportSize({ width, height: 844 });
        await page.waitForTimeout(200);
        const audit = await cardAudit(page);
        expect(audit.issues, `${width}: ${audit.issues.join('; ')}`).toEqual([]);
        const areas = await contrastAudit(page);
        expect(areas.small, `${width} small text: ${areas.small.join('; ')}`).toEqual([]);
        expect(areas.bad, `${width} low contrast: ${areas.bad.join('; ')}`).toEqual([]);
        // All four actions are visible on every card (mobile included, no hover needed).
        for (let i = 0; i < 2; i += 1) {
            const card = cards(page).nth(i);
            for (const id of ['card-play', 'card-copy', 'card-edit', 'card-more']) {
                await expect(card.getByTestId(id), `${width} card ${i} ${id}`).toBeVisible();
            }
        }
    }
    // Only play carries the purple border; the rest are quiet buttons.
    const borders = await cards(page).first().evaluate((card) => {
        const get = (id: string) => getComputedStyle(card.querySelector(`[data-testid="${id}"]`)!).borderTopWidth;
        return { play: get('card-play'), copy: get('card-copy'), edit: get('card-edit'), more: get('card-more') };
    });
    expect(parseFloat(borders.play)).toBeGreaterThan(0);
    expect(parseFloat(borders.copy)).toBe(0);
    expect(parseFloat(borders.edit)).toBe(0);
    expect(parseFloat(borders.more)).toBe(0);
    // The more button shows only the three dots on narrow screens.
    const moreLabel = await cards(page).first().getByTestId('card-more').locator('span').evaluate((el) => getComputedStyle(el).display);
    expect(moreLabel).toBe('none');
    // At 1024 the buttons are at least 36px high and the more label is readable.
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForTimeout(200);
    const desktopHeights = await cards(page).first().locator('[data-testid="card-actions"] button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    expect(desktopHeights.every((h) => h >= 36 - 0.01), `1024 heights ${desktopHeights.join(',')}`).toBe(true);
    const moreLabelDesktop = await cards(page).first().getByTestId('card-more').locator('span').evaluate((el) => getComputedStyle(el).display);
    expect(moreLabelDesktop).not.toBe('none');
    await context.close();
});

// ---------------------------------------------------------------------------------------
// 2. Copy: translation only / both, success and failure toasts
// ---------------------------------------------------------------------------------------

test('복사는 번역만, 더보기의 원문과 번역 복사는 둘 다 복사하고 성공을 알린다', async ({ browser }) => {
    const { context, page } = await openApp(browser, {
        sessions: [session('s1', '복사 시험', [
            makeItem('a1', 'First sentence of the lesson.', '수업의 첫 번째 문장입니다.', 1),
            makeItem('a2', 'Third and last sentence.', '세 번째이자 마지막 문장입니다.', 2),
        ])],
    });
    await cards(page).first().getByTestId('card-copy').click();
    await expect(page.getByTestId('app-toast').filter({ hasText: '복사했습니다.' })).toBeVisible();
    expect(await copiedTexts(page)).toEqual(['수업의 첫 번째 문장입니다.']);

    // "원문과 번역 복사" lives inside the more menu.
    await openMenu(page, 0);
    await expect(page.getByTestId('menu-copy-both')).toHaveText('원문과 번역 복사');
    await page.getByTestId('menu-copy-both').click();
    const copied = await copiedTexts(page);
    expect(copied[copied.length - 1]).toBe('First sentence of the lesson.\n수업의 첫 번째 문장입니다.');
    await expect(page.getByTestId('card-menu')).toHaveCount(0);
    await context.close();
});

test('390 터치 화면에서 마우스 없이 번역과 원문을 복사한다', async ({ browser }) => {
    const { context, page } = await openApp(browser, { touch: true, sessions: [session('s1', '터치', threeCards())] });
    try {
        const middle = cards(page).nth(1);
        await middle.getByTestId('card-copy').tap();
        await expect(page.getByTestId('app-toast')).toHaveText('복사했습니다.');
        await middle.getByTestId('card-more').tap();
        await page.getByTestId('menu-copy-both').tap();
        expect(await copiedTexts(page)).toEqual([
            '가운데 있는 두 번째 문장입니다.',
            'Second sentence in the middle.\n가운데 있는 두 번째 문장입니다.',
        ]);
    } finally {
        await context.close();
    }
});

test('복사에 실패하면 실패 알림이 보인다', async ({ browser }) => {
    const { context, page } = await openApp(browser, { copyFail: true, sessions: [session('s1', '복사 실패', [
        makeItem('a1', 'First sentence of the lesson.', '수업의 첫 번째 문장입니다.', 1),
    ])] });
    await cards(page).first().getByTestId('card-copy').click();
    const toast = page.getByTestId('app-toast').filter({ hasText: '복사하지 못했습니다. 직접 선택해 복사해 주세요.' });
    await expect(toast).toBeVisible();
    expect(await copiedTexts(page)).toEqual([]);
    await context.close();
});

// ---------------------------------------------------------------------------------------
// 3. More menu: open/close, Esc, outside click, keyboard, one at a time
// ---------------------------------------------------------------------------------------

async function expectMenuClearOfContent(page: Page) {
    const overlaps = await page.getByTestId('card-menu').evaluate(menu => {
        const m = menu.getBoundingClientRect();
        const content = document.querySelectorAll('[data-testid="card-original"], [data-testid="card-translated-text"], [data-testid="card-actions"] button:not([role="menuitem"])');
        return Array.from(content).filter(el => {
            const b = el.getBoundingClientRect();
            return b.left < m.right && b.right > m.left && b.top < m.bottom && b.bottom > m.top;
        }).map(el => el.getAttribute('data-testid'));
    });
    expect(overlaps).toEqual([]);
}

for (const height of [866, 880, 900]) {
    test(`390×${height}: 다른 카드의 더보기를 한 번 눌러 메뉴를 옮긴다`, async ({ browser }) => {
        const { context, page } = await openApp(browser, {
            sessions: [session('s1', '메뉴 전환', threeCards())],
            viewport: { width: 390, height },
        });
        try {
            await openMenu(page, 1);
            const triggers = page.getByTestId('card-more');
            await triggers.first().click();
            await expect(triggers.first()).toHaveAttribute('aria-expanded', 'true');
            await expect(triggers.nth(1)).toHaveAttribute('aria-expanded', 'false');
            await expect(page.getByRole('menu')).toHaveCount(1);
            await expect(cards(page).first().getByRole('menu')).toBeVisible();
            await expectMenuClearOfContent(page);
            await page.keyboard.press('Escape');
            await expect(triggers.first()).toBeFocused();
        } finally {
            await context.close();
        }
    });
}

test('더보기 메뉴는 열기·닫기·Esc·바깥 누르기·키보드로 동작하고 한 번에 하나만 열린다', async ({ browser }) => {
    const { context, page } = await openApp(browser, { sessions: [session('s1', '메뉴 시험', threeCards())] });

    // Click to open; only one menu open at a time (opening another closes the first).
    await openMenu(page, 1);
    await expect(cards(page).nth(1).getByTestId('card-more')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('menuitem')).toHaveCount(3);
    const micTop = await page.getByTitle('마이크 켜기').evaluate(el => el.getBoundingClientRect().top);
    const lastRow = cards(page).last().getByTestId('card-actions');
    expect(await lastRow.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThan(micTop);
    await cards(page).nth(0).getByTestId('card-more').click();
    await expect(page.getByTestId('card-menu')).toHaveCount(1);
    await expect(cards(page).nth(1).getByTestId('card-more')).toHaveAttribute('aria-expanded', 'false');
    await expect(cards(page).nth(0).getByTestId('card-more')).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('card-menu')).toHaveCount(0);

    // Esc closes the menu and returns focus to its button.
    await openMenu(page, 2);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('card-menu')).toHaveCount(0);
    const focusedAfterEsc = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return { testid: el?.getAttribute('data-testid') || '', cardIndex: el ? Array.from(document.querySelectorAll('[data-testid="conversation-card"]')).indexOf(el.closest('[data-testid="conversation-card"]') as Element) : -1 };
    });
    expect(focusedAfterEsc.testid).toBe('card-more');
    expect(focusedAfterEsc.cardIndex).toBe(2);

    // Clicking the same button again closes it.
    await cards(page).first().getByTestId('card-more').click();
    await expect(page.getByTestId('card-menu')).toHaveCount(1);
    await cards(page).first().getByTestId('card-more').click();
    await expect(page.getByTestId('card-menu')).toHaveCount(0);

    // Outside click closes it.
    await openMenu(page, 0);
    await page.getByTestId('conversation-scroll').click({ position: { x: 4, y: 4 } });
    await expect(page.getByTestId('card-menu')).toHaveCount(0);

    // Keyboard: focus the button, Enter opens, focus lands on the first item,
    // ArrowDown moves between items, Enter picks one.
    await cards(page).first().getByTestId('card-more').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('card-menu')).toHaveCount(1);
    const focusedFirst = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') || '');
    expect(focusedFirst).toBe('menu-copy-both');
    await page.keyboard.press('ArrowDown');
    const focusedSecond = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('data-testid') || '');
    expect(focusedSecond).toBe('menu-merge-below');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('card-menu')).toHaveCount(0);
    expect(await copiedTexts(page)).toEqual(['First sentence of the lesson.\n수업의 첫 번째 문장입니다.']);
    await context.close();
});

test('첫 카드에는 위 합치기가, 마지막 카드에는 아래 합치기가 없고 한 장뿐이면 더보기가 없다', async ({ browser }) => {
    const three = await openApp(browser, { sessions: [session('s1', '첫·마지막', threeCards())] });
    await openMenu(three.page, 0);
    await expect(three.page.getByTestId('menu-merge-above')).toHaveCount(0);
    await expect(three.page.getByTestId('menu-merge-below')).toHaveCount(1);
    await expect(three.page.getByTestId('menu-merge-below')).toContainText('아래 문장과 합치기');
    await three.page.keyboard.press('Escape');

    await openMenu(three.page, 1);
    await expect(three.page.getByTestId('menu-merge-above')).toHaveCount(1);
    await expect(three.page.getByTestId('menu-merge-below')).toHaveCount(1);
    await expect(three.page.getByTestId('menu-merge-above')).toContainText('위 문장과 합치기');
    await three.page.keyboard.press('Escape');

    await openMenu(three.page, 2);
    await expect(three.page.getByTestId('menu-merge-above')).toHaveCount(1);
    await expect(three.page.getByTestId('menu-merge-below')).toHaveCount(0);
    await three.context.close();

    // A single card has no merge action at all; its menu only offers copy-both.
    const single = await openApp(browser, { sessions: [session('s1', '한 장', [makeItem('only', 'Only sentence.', '문장 하나.', 1)])] });
    await expect(cards(single.page)).toHaveCount(1);
    await openMenu(single.page, 0);
    await expect(single.page.getByRole('menuitem')).toHaveCount(1);
    await expect(single.page.getByTestId('menu-copy-both')).toBeVisible();
    await expect(single.page.getByTestId('menu-merge-above')).toHaveCount(0);
    await expect(single.page.getByTestId('menu-merge-below')).toHaveCount(0);
    await single.context.close();
});

test('맨 아래 카드와 화면 아래쪽 카드의 더보기 메뉴가 아래 메뉴·입력칸에 가리지 않는다', async ({ browser }) => {
    const many: SeedItem[] = Array.from({ length: 7 }, (_, i) => makeItem(`m${i + 1}`, `Filler sentence number ${i + 1} for scrolling.`, `스크롤용 문장 ${i + 1}번입니다.`, i + 1));
    const { context, page } = await openApp(browser, { sessions: [session('s1', '아래 카드', many)] });
    const pane = page.getByTestId('conversation-scroll');
    const scrollBottom = async () => {
        await pane.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await page.waitForTimeout(300);
    };

    const readMenuGeo = () => page.evaluate(() => {
        const menu = document.querySelector('[data-testid="card-menu"]') as HTMLElement;
        const fixed = document.querySelector('div.fixed.bottom-0') as HTMLElement;
        const mb = menu.getBoundingClientRect();
        const fb = fixed.getBoundingClientRect();
        const points = [mb.top + 6, (mb.top + mb.bottom) / 2, mb.bottom - 6].map((y) => {
            const hit = document.elementFromPoint(mb.left + mb.width / 2, y);
            return Boolean(hit && menu.contains(hit));
        });
        return { placement: menu.getAttribute('data-placement'), menuTop: mb.top, menuBottom: mb.bottom, fixedTop: fb.top, points };
    });

    const expectNotCovered = async (label: string) => {
        const geo = await readMenuGeo();
        expect(geo.menuBottom, `${label}: menu bottom ${geo.menuBottom} must stay above the footer/input top ${geo.fixedTop}`).toBeLessThanOrEqual(geo.fixedTop + 0.5);
        expect(geo.menuTop, `${label}: menu top inside viewport`).toBeGreaterThanOrEqual(0);
        expect(geo.points, `${label}: menu hit-test points`).toEqual([true, true, true]);
        await expectMenuClearOfContent(page);
    };

    // Scrolled to the very bottom: the last card's menu is fully above the bottom controls.
    await scrollBottom();
    await openMenu(page, many.length - 1);
    await expectNotCovered('last card, closed input');
    await page.keyboard.press('Escape');

    // Scroll a card that sits low in the screen (its more button just above the footer):
    // there is no room below, so the menu must flip upward and stay uncovered.
    // Put the 4th card's more button ~24px above the footer top by scrolling.
    await page.evaluate(() => {
        const paneEl = document.querySelector('[data-testid="conversation-scroll"]') as HTMLElement;
        const footer = document.querySelector('div.fixed.bottom-0') as HTMLElement;
        const btn = document.querySelectorAll('[data-testid="conversation-card"]')[3].querySelector('[data-testid="card-more"]') as HTMLElement;
        const footerTop = footer.getBoundingClientRect().top;
        paneEl.scrollTop = 0;
        const currentBottom = btn.getBoundingClientRect().bottom;
        paneEl.scrollTop = currentBottom - (footerTop - 24);
    });
    await page.waitForTimeout(300);
    const btnPos = await page.evaluate(() => {
        const btn = document.querySelectorAll('[data-testid="conversation-card"]')[3].querySelector('[data-testid="card-more"]') as HTMLElement;
        const footer = document.querySelector('div.fixed.bottom-0') as HTMLElement;
        return { btnBottom: btn.getBoundingClientRect().bottom, footerTop: footer.getBoundingClientRect().top };
    });
    expect(btnPos.footerTop - btnPos.btnBottom).toBeLessThan(80); // really near the bottom of the screen
    await openMenu(page, 3);
    await expect.poll(async () => (await readMenuGeo()).placement, { message: 'low card menu placement' }).toBe('up');
    await expectNotCovered('low card, closed input');
    await page.keyboard.press('Escape');

    // With the text input row open, the last card's menu still clears the input row.
    await scrollBottom();
    await page.getByTestId('text-input-toggle').click();
    await expect(page.locator('#translation-input')).toBeVisible();
    await scrollBottom();
    await openMenu(page, many.length - 1);
    await expectNotCovered('last card, open input');
    await page.keyboard.press('Escape');

    // And a low card above the open input row flips upward as well.
    await page.evaluate(() => {
        const paneEl = document.querySelector('[data-testid="conversation-scroll"]') as HTMLElement;
        const footer = document.querySelector('div.fixed.bottom-0') as HTMLElement;
        const btn = document.querySelectorAll('[data-testid="conversation-card"]')[3].querySelector('[data-testid="card-more"]') as HTMLElement;
        const footerTop = footer.getBoundingClientRect().top;
        paneEl.scrollTop = 0;
        const currentBottom = btn.getBoundingClientRect().bottom;
        paneEl.scrollTop = currentBottom - (footerTop - 24);
    });
    await page.waitForTimeout(300);
    await openMenu(page, 3);
    await expect.poll(async () => (await readMenuGeo()).placement, { message: 'low card (input open) placement' }).toBe('up');
    await expectNotCovered('low card, open input');
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 1024, height: 768 });
    for (const open of [true, false]) {
        if (!open) await page.getByTestId('text-input-toggle').click();
        await expect(page.locator('#translation-input')).toHaveCount(open ? 1 : 0);
        await scrollBottom();
        await openMenu(page, many.length - 1);
        await expectNotCovered(`1024 last card, input open: ${open}`);
        await page.keyboard.press('Escape');
    }
    await context.close();
});

// ---------------------------------------------------------------------------------------
// 4. Merge + undo
// ---------------------------------------------------------------------------------------

test('위·아래로 합치고 되돌리면 두 카드의 내용·순서·저장된 음성이 그대로 돌아온다', async ({ browser }) => {
    const seeded = threeCards();
    const { context, page } = await openApp(browser, { sessions: [session('s1', '합치기', seeded)] });

    // Merge the middle card with the one above it.
    await openMenu(page, 1);
    await page.getByTestId('menu-merge-above').click();
    await expect(cards(page)).toHaveCount(2);
    await expect.poll(() => cardContent(page)).toEqual([
        { original: 'First sentence of the lesson. Second sentence in the middle.', translated: '수업의 첫 번째 문장입니다. 가운데 있는 두 번째 문장입니다.' },
        { original: 'Third and last sentence.', translated: '세 번째이자 마지막 문장입니다.' },
    ]);
    const toast = page.getByTestId('app-toast').filter({ hasText: '문장을 합쳤습니다.' });
    await expect(toast).toBeVisible();
    await expect(toast.getByTestId('toast-action')).toHaveText('되돌리기');

    await toast.getByTestId('toast-action').click();
    await expect(cards(page)).toHaveCount(3);
    await expect.poll(() => cardContent(page)).toEqual([
        { original: 'First sentence of the lesson.', translated: '수업의 첫 번째 문장입니다.' },
        { original: 'Second sentence in the middle.', translated: '가운데 있는 두 번째 문장입니다.' },
        { original: 'Third and last sentence.', translated: '세 번째이자 마지막 문장입니다.' },
    ]);
    await page.waitForTimeout(1000); // let the debounced save flush
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('global_classroom_sessions') || '[]')[0].items);
    expect(stored.map((i: any) => i.id)).toEqual(['a1', 'a2', 'a3']);
    // Saved audio (audioUrl / provenance) comes back exactly; audioBase64 is an in-memory cache.
    expect(stored[0].audioUrl).toBe('https://example.test/audio/a1.webm');
    expect(stored[1].audioProvenance).toBe('vi:hash:voice:model');
    expect(stored.map((i: any) => i.original)).toEqual(['First sentence of the lesson.', 'Second sentence in the middle.', 'Third and last sentence.']);

    // Merge the first card with the one below it, then undo again.
    await openMenu(page, 0);
    await page.getByTestId('menu-merge-below').click();
    await expect(cards(page)).toHaveCount(2);
    await expect.poll(() => cardContent(page)).toEqual([
        { original: 'First sentence of the lesson. Second sentence in the middle.', translated: '수업의 첫 번째 문장입니다. 가운데 있는 두 번째 문장입니다.' },
        { original: 'Third and last sentence.', translated: '세 번째이자 마지막 문장입니다.' },
    ]);
    await page.getByTestId('toast-action').last().click();
    await expect(cards(page)).toHaveCount(3);
    await expect.poll(() => cardContent(page)).toEqual(seeded.map((s) => ({ original: s.original, translated: s.translated })));
    await context.close();
});

test('합친 뒤 새 문장이 붙어도 되돌리기는 새 문장을 지우지 않는다', async ({ browser }) => {
    const { context, page } = await openApp(browser, { sessions: [session('s1', '합친 뒤 새 문장', [
        makeItem('n1', 'Alpha sentence one.', '알파 문장 하나.', 1),
        makeItem('n2', 'Beta sentence two.', '베타 문장 둘.', 2),
    ])] });
    await openMenu(page, 1);
    await page.getByTestId('menu-merge-above').click();
    await expect(cards(page)).toHaveCount(1);

    // A new sentence is sent while the undo toast is still showing.
    await page.getByTestId('text-input-toggle').click();
    const field = page.locator('#translation-input');
    await field.fill('새로 붙은 문장');
    await field.press('Enter');
    await expect(page.getByText('번역: 새로 붙은 문장')).toBeVisible();
    await expect(cards(page)).toHaveCount(2);

    await page.getByTestId('toast-action').click();
    await expect(cards(page)).toHaveCount(3);
    await expect.poll(() => cardContent(page)).toEqual([
        { original: 'Alpha sentence one.', translated: '알파 문장 하나.' },
        { original: 'Beta sentence two.', translated: '베타 문장 둘.' },
        { original: '새로 붙은 문장', translated: '번역: 새로 붙은 문장' },
    ]);
    await context.close();
});

test('다른 대화로 바뀐 뒤 되돌리기를 누르면 다른 대화에는 적용하지 않고 안내한다', async ({ browser }) => {
    const two = [session('s1', '첫 대화', [
        makeItem('d1', 'Alpha sentence one.', '알파 문장 하나.', 1),
        makeItem('d2', 'Beta sentence two.', '베타 문장 둘.', 2),
    ], NOW + 5000), session('s2', '다른 대화', [makeItem('e1', 'Other session sentence.', '다른 대화 문장.', 3)], NOW)];
    const { context, page } = await openApp(browser, { sessions: two });
    // Newest session (s1) is loaded first.
    await expect(page.getByText('Alpha sentence one.')).toBeVisible();
    await openMenu(page, 1);
    await page.getByTestId('menu-merge-above').click();
    await expect(cards(page)).toHaveCount(1);
    await expect(page.getByTestId('toast-action')).toHaveText('되돌리기');

    // Switch to another conversation via "새 대화".
    await page.locator('header button[title*="새 대화"]').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '새 대화', exact: true }).click();
    await expect(cards(page)).toHaveCount(0);

    await page.getByTestId('toast-action').click();
    await expect(page.getByTestId('app-toast').filter({ hasText: '다른 대화로 바뀌어 되돌릴 수 없습니다.' })).toBeVisible();
    await expect(cards(page)).toHaveCount(0); // nothing pasted into the new conversation

    // The merged card in the original conversation is untouched, the other conversation too.
    await page.waitForTimeout(1000);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('global_classroom_sessions') || '[]'));
    const first = stored.find((s: any) => s.id === 's1');
    const other = stored.find((s: any) => s.id === 's2');
    expect(first.items.map((i: any) => i.original)).toEqual(['Alpha sentence one. Beta sentence two.']);
    expect(other.items.map((i: any) => i.original)).toEqual(['Other session sentence.']);
    await context.close();
});

// ---------------------------------------------------------------------------------------
// Older undo actions must not replace a newer version of the same card.
for (const change of ['수정 저장', '수정 중', '다시 합치기'] as const) {
    test(`합친 카드 ${change} 뒤에는 이전 되돌리기가 내용을 덮어쓰지 않는다`, async ({ browser }) => {
        const { context, page } = await openApp(browser, { sessions: [session('s1', '되돌리기', threeCards())] });
        try {
            await openMenu(page, 1);
            await page.getByTestId('menu-merge-above').click();
            await expect(cards(page)).toHaveCount(2);
            const first = cards(page).first();
            const undo = page.getByTestId('toast-action');
            if (change === '다시 합치기') {
                await openMenu(page, 0);
                await page.getByTestId('menu-merge-below').click();
                await expect(undo).toHaveCount(2);
                await expect(cards(page)).toHaveCount(1);
            } else {
                await first.getByTestId('card-edit').click();
                await first.getByRole('textbox', { name: '번역 결과' }).fill('직접 고친 번역');
                if (change === '수정 저장') {
                    await first.getByRole('button', { name: '저장', exact: true }).click();
                    await expect(first.getByTestId('card-translated-text')).toHaveText('직접 고친 번역');
                }
            }
            const before = await cardContent(page);
            await undo.first().click();
            expect(await cardContent(page)).toEqual(before);
            await expect(page.getByTestId('app-toast').filter({ hasText: '문장이 바뀌어 되돌릴 수 없습니다.' })).toBeVisible();
            if (change === '수정 중') {
                await expect(first.getByRole('textbox', { name: '번역 결과' })).toHaveValue('직접 고친 번역');
            } else if (change === '다시 합치기') {
                await undo.click();
                await expect(cards(page)).toHaveCount(2);
                await expect(first.getByTestId('card-original')).toHaveText('First sentence of the lesson. Second sentence in the middle.');
                await expect(cards(page).last().getByTestId('card-original')).toHaveText('Third and last sentence.');
            }
        } finally {
            await context.close();
        }
    });
}

test('빈 번역과 공백뿐인 번역은 재생·복사 없이 수정과 합치기만 제공한다', async ({ browser }) => {
    const { context, page } = await openApp(browser, { sessions: [session('s1', '빈 번역', [
        makeItem('empty', 'No translation.', '', 1),
        makeItem('spaces', 'Whitespace.', '  \n ', 2),
    ])] });
    try {
        for (let i = 0; i < 2; i += 1) {
            const card = cards(page).nth(i);
            await expect(card.getByTestId('card-edit')).toBeVisible();
            await expect(card.getByTestId('card-play')).toHaveCount(0);
            await expect(card.getByTestId('card-copy')).toHaveCount(0);
            await openMenu(page, i);
            await expect(page.getByTestId('menu-copy-both')).toHaveCount(0);
            await expect(page.getByRole('menuitem')).toHaveCount(1);
            await page.keyboard.press('Escape');
        }
    } finally {
        await context.close();
    }
});

test('긴 낱말도 카드 안에서 줄을 바꾸고 휴대폰 단추의 너비와 높이가 모두 44px 이상이다', async ({ browser }) => {
    const token = 'abcdefghij'.repeat(9);
    const { context, page } = await openApp(browser, {
        viewport: { width: 360, height: 800 },
        sessions: [session('s1', '긴 낱말', [makeItem('long', token, token, 1)])],
    });
    try {
        const sizes = await page.getByTestId('card-actions').getByRole('button').evaluateAll(buttons =>
            buttons.map(button => Math.min(button.getBoundingClientRect().width, button.getBoundingClientRect().height)));
        expect(sizes).toHaveLength(4);
        expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
        for (const id of ['card-original', 'card-translated-text', 'conversation-scroll']) {
            expect(await page.getByTestId(id).evaluate(el => el.scrollWidth - el.clientWidth), id).toBeLessThanOrEqual(1);
        }
    } finally {
        await context.close();
    }
});

test('더보기에서 Tab으로 나가면 메뉴가 닫히고 단축키로 복사하면 단추에 초점이 돌아온다', async ({ browser }) => {
    const { context, page } = await openApp(browser, { sessions: [session('s1', '키보드', threeCards())] });
    try {
        const first = cards(page).first();
        await first.getByTestId('card-edit').focus();
        await page.keyboard.press('Tab');
        await expect(first.getByTestId('card-more')).toBeFocused();
        await page.keyboard.press('Enter');
        await page.keyboard.press('End');
        await expect(page.getByTestId('menu-merge-below')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(cards(page).nth(1).getByTestId('card-play')).toBeFocused();
        await expect(page.getByTestId('card-menu')).toHaveCount(0);
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Space');
        await expect(page.getByTestId('menu-copy-both')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(first.getByTestId('card-more')).toBeFocused();
        expect(await copiedTexts(page)).toEqual(['First sentence of the lesson.\n수업의 첫 번째 문장입니다.']);
    } finally {
        await context.close();
    }
});

test('1024에서 합친 뒤 카드 높이가 줄어도 자동 스크롤은 유지된다', async ({ browser }) => {
    const { context, page } = await openApp(browser, {
        viewport: { width: 1024, height: 768 },
        sessions: [session('s1', '끝 위치', threeCards())],
    });
    try {
        const pane = page.getByTestId('conversation-scroll');
        await expect(pane).toHaveAttribute('data-following-latest', 'true');
        await openMenu(page, 1);
        await page.getByTestId('menu-merge-above').click();
        await expect(cards(page)).toHaveCount(2);
        await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0);
        await expect(pane).toHaveAttribute('data-following-latest', 'true');
        await expect(page.getByTestId('scroll-latest-button')).toHaveCount(0);
    } finally {
        await context.close();
    }
});

test('합치기 알림은 마이크와 열린 입력칸을 가리지 않는다', async ({ browser }) => {
    const { context, page } = await openApp(browser, { sessions: [session('s1', '알림', threeCards())] });
    try {
        await openMenu(page, 1);
        await page.getByTestId('menu-merge-above').click();
        const toast = page.getByTestId('app-toast');
        await expect(toast.getByTestId('toast-action')).toBeVisible();
        const toastBottom = () => toast.evaluate(el => el.getBoundingClientRect().bottom);
        for (const width of [390, 1024]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
            const mic = page.locator('div.fixed.bottom-0').getByTitle('마이크 켜기');
            expect(await toastBottom()).toBeLessThan(await mic.evaluate(el => el.getBoundingClientRect().top));
            await toast.evaluate(el => {
                const observer = new MutationObserver(() => {
                    const panel = document.querySelector('#translation-input')?.closest('div.fixed.bottom-0');
                    if (!panel) return;
                    observer.disconnect();
                    const gap = panel.getBoundingClientRect().top - el.getBoundingClientRect().bottom;
                    el.dataset.firstGap = String(gap);
                });
                delete el.dataset.firstGap;
                observer.observe(document.body, { childList: true, subtree: true });
            });
            await page.getByTestId('text-input-toggle').click();
            await expect(page.locator('#translation-input')).toBeVisible();
            expect(Number(await toast.getAttribute('data-first-gap'))).toBeGreaterThan(0);
            expect(await toastBottom()).toBeLessThan(await page.locator('div.fixed.bottom-0').evaluate(el => el.getBoundingClientRect().top));
            await page.getByTestId('text-input-toggle').click();
        }
        await toast.getByTestId('toast-action').click();
        await expect(cards(page)).toHaveCount(3);
    } finally {
        await context.close();
    }
});

test('원문을 숨긴 뒤 세 번역이 모두 들어가면 첫 문장도 잘리지 않는다', async ({ browser }) => {
    const { context, page } = await openApp(browser, { sessions: [session('s1', '첫 문장', threeCards())] });
    try {
        await page.locator('header button[title*="출력 모드"]').click();
        await expect(page.getByTestId('card-original')).toHaveCount(0);
        await expect(cards(page).first()).toBeInViewport({ ratio: 1 });
        await expect(cards(page).last()).toBeInViewport({ ratio: 1 });
    } finally {
        await context.close();
    }
});

// 5. Output-only, translating card and follow behaviour
// ---------------------------------------------------------------------------------------

test('번역만 보기 모드와 번역 중인 카드에서도 모양이 깨지지 않고, 번역이 끝나면 자동 스크롤이 맞춰진다', async ({ browser }) => {
    const many: SeedItem[] = Array.from({ length: 6 }, (_, i) => makeItem(`o${i + 1}`, `Output mode sentence ${i + 1}.`, `출력 모드 문장 ${i + 1}번입니다.`, i + 1));
    const { context, page } = await openApp(browser, { sessions: [session('s1', '번역만 보기', many)], translateDelayMs: 700 });

    // Output-only: original boxes disappear, translation boxes keep the action row.
    await page.locator('header button[title*="출력 모드"]').click();
    await expect(page.getByTestId('card-original')).toHaveCount(0);
    await expect(page.getByTestId('card-translation')).toHaveCount(6);
    await expect(cards(page).first().getByTestId('card-actions')).toBeVisible();
    for (const width of [390, 360]) {
        await page.setViewportSize({ width, height: 844 });
        await page.waitForTimeout(200);
        const audit = await cardAudit(page);
        expect(audit.issues, `output-only ${width}: ${audit.issues.join('; ')}`).toEqual([]);
    }
    await page.locator('header button[title*="출력 모드"]').click();
    await expect(page.getByTestId('card-original')).toHaveCount(6);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);

    // Translating card: no action row while pending.
    await page.getByTestId('text-input-toggle').click();
    const field = page.locator('#translation-input');
    await field.fill('번역 중인 새 문장');
    await field.press('Enter');
    const lastCard = cards(page).last();
    await expect(lastCard.getByTestId('card-translating')).toBeVisible();
    await expect(lastCard.getByTestId('card-actions')).toHaveCount(0);
    // Once the translation lands, the action row appears and follow stays pinned to the bottom.
    await expect(lastCard.getByTestId('card-actions')).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('conversation-scroll')).toHaveAttribute('data-following-latest', 'true');
    await expect.poll(async () => page.getByTestId('conversation-scroll').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(64);
    const lastActionsBottom = await lastCard.getByTestId('card-actions').evaluate((el) => el.getBoundingClientRect().bottom);
    const footerTop = await page.evaluate(() => (document.querySelector('div.fixed.bottom-0') as HTMLElement).getBoundingClientRect().top);
    expect(lastActionsBottom, 'last card action row must sit above the bottom controls').toBeLessThanOrEqual(footerTop);
    await context.close();
});

// ---------------------------------------------------------------------------------------
// 6. Nine languages: no overflow at 390 and 360, 36px buttons at 1024
// ---------------------------------------------------------------------------------------

const NINE_LANGS = ['ko', 'en', 'ja', 'zh', 'vi', 'es', 'fr', 'de', 'ru'];

for (const lang of NINE_LANGS) {
    test(`${lang}: 390·360에서 카드 단추와 메뉴가 넘치지 않고, 1024에서 높이 36px을 지킨다`, async ({ browser }) => {
        const { context, page } = await openApp(browser, { lang, sessions: [session('s1', 'card', [
            makeItem('l1', 'First sentence of the lesson.', 'First translated sentence of the lesson.', 1),
            makeItem('l2', 'Second sentence follows here.', 'Second translated sentence follows here.', 2),
            makeItem('l3', 'Third and last sentence.', 'Third translated sentence here.', 3),
        ])] });
        for (const width of [390, 360]) {
            await page.setViewportSize({ width, height: 844 });
            await page.waitForTimeout(200);
            const audit = await cardAudit(page);
            expect(audit.issues, `${lang} ${width}: ${audit.issues.join('; ')}`).toEqual([]);
            // The more menu also stays inside the screen.
            await openMenu(page, 1);
            const menu = await page.evaluate(() => {
                const el = document.querySelector('[data-testid="card-menu"]') as HTMLElement;
                const b = el.getBoundingClientRect();
                const items = Array.from(el.querySelectorAll('[role="menuitem"]')).map((item) => item.getBoundingClientRect());
                const vw = window.innerWidth;
                return { left: b.left, right: b.right, vw, itemRight: Math.max(...items.map((r) => r.right)), itemLeft: Math.min(...items.map((r) => r.left)) };
            });
            expect(menu.left, `${lang} ${width} menu left ${menu.left}`).toBeGreaterThanOrEqual(-0.5);
            expect(menu.right, `${lang} ${width} menu right ${menu.right} > ${menu.vw}`).toBeLessThanOrEqual(menu.vw + 0.5);
            expect(menu.itemLeft).toBeGreaterThanOrEqual(-0.5);
            expect(menu.itemRight).toBeLessThanOrEqual(menu.vw + 0.5);
            await expectMenuClearOfContent(page);
            await page.keyboard.press('Escape');
        }
        await page.setViewportSize({ width: 1024, height: 768 });
        await page.waitForTimeout(200);
        const audit1024 = await cardAudit(page);
        // cardAudit enforces the 44px mobile floor; at 1024 check the 36px floor separately.
        expect(audit1024.issues.filter((issue) => !issue.includes('height')), `${lang} 1024: ${audit1024.issues.join('; ')}`).toEqual([]);
        const heights = await cards(page).first().locator('[data-testid="card-actions"] button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
        expect(heights.every((h) => h >= 36 - 0.01), `${lang} 1024 heights ${heights.join(',')}`).toBe(true);
        await context.close();
    });
}

// ---------------------------------------------------------------------------------------
// 7. Edit box in the current language, and the interview screen untouched
// ---------------------------------------------------------------------------------------

test('수정 상자 문구가 화면 언어로 나오고 저장·취소·나누기가 동작한다', async ({ browser }) => {
    const { context, page } = await openApp(browser, { lang: 'en', sessions: [session('s1', 'edit', [
        makeItem('e1', 'First sentence of the lesson.', 'First translated sentence of the lesson.', 1),
    ])] });
    await cards(page).first().getByTestId('card-edit').click();
    await expect(page.getByRole('textbox', { name: 'Original text' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Translation' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Split here' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Translation' }).fill('Edited translation.');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(cards(page).first().getByTestId('card-translated-text')).toHaveText('Edited translation.');
    await context.close();
});

test('인터뷰 화면 카드는 예전 그대로다 (떠 있는 수정·호버 단추, 대화 카드 단추 줄 없음)', async ({ browser }) => {
    const { context, page } = await openApp(browser, {
        path: '/?mode=interview',
        sessions: [session('s1', '인터뷰', [
            { id: 'i1', original: 'Tell me about yourself.', translated: '자기소개를 해 주세요.', isTranslating: false, timestamp: NOW, speakerHint: 'counterpart', sourceKind: 'voice', activeTarget: 'ko' },
        ])],
    });
    await expect(page.getByTestId('interview-row')).toHaveCount(1);
    await expect(page.getByTestId('conversation-card')).toHaveCount(0);
    await expect(page.getByTestId('card-actions')).toHaveCount(0);
    const actions = page.getByTestId('translation-row-actions').first();
    await expect(actions).toBeVisible();
    await expect(actions.getByRole('button', { name: '번역 수정' })).toBeVisible();
    await expect(actions.getByRole('button', { name: '재생' })).toBeVisible();
    await context.close();
});

test('인터뷰 번역만 보기의 복사·합치기는 통역 화면의 알림을 띄우지 않는다', async ({ browser }) => {
    const { context, page } = await openApp(browser, {
        path: '/?mode=interview',
        viewport: { width: 1024, height: 768 },
        sessions: [session('s1', '인터뷰', threeCards())],
    });
    try {
        await page.locator('header button[title*="출력 모드"]').click();
        await expect(page.getByTestId('card-actions')).toHaveCount(0);
        await page.getByTitle('복사', { exact: true }).first().click();
        expect(await copiedTexts(page)).toEqual(['First sentence of the lesson.\n수업의 첫 번째 문장입니다.']);
        expect(await page.getByTestId('app-toast').count()).toBe(0);
        await page.getByTitle('아래 항목과 병합').first().click();
        await expect(page.getByTitle('복사', { exact: true })).toHaveCount(2);
        expect(await page.getByTestId('app-toast').count()).toBe(0);
    } finally {
        await context.close();
    }
});
