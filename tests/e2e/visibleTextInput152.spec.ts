import { test, expect, type Page } from '@playwright/test';

// #152: the text input has a visible toggle button (no long-press), the open
// state is remembered in this browser without stealing focus on return, a
// closed row takes no Tab focus, the send button has a real glyph + name,
// IME Enter does not send, the interview screen keeps its own input, and the
// row never covers the last conversation card. All traffic is stubbed.

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5180';
const INPUT_OPEN_KEY = 'global_class_text_input_open';

const MIC_MOCK = () => {
    class FakeAudioContext {
        state = 'running';
        sampleRate = 48000;
        currentTime = 0;
        destination = { connect: () => { }, disconnect: () => { } };
        createMediaStreamSource() { return { connect: () => { }, disconnect: () => { }, bufferSource: null }; }
        createScriptProcessor() {
            const node = { connect: () => { }, disconnect: () => { }, onaudioprocess: null, bufferSource: null };
            setTimeout(() => node.onaudioprocess && node.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(1024) } }), 0);
            return node;
        }
        createGain() { return { connect: () => { }, disconnect: () => { }, gain: { value: 1, setValueAtTime: () => { } } }; }
        createAnalyser() { return { connect: () => { }, disconnect: () => { }, fftSize: 2048, smoothingTimeConstant: 0.8, getByteTimeDomainData: (a: Float32Array) => a.fill(128) }; }
        resume() { return Promise.resolve(); }
        close() { return Promise.resolve(); }
        decodeAudioData() { return Promise.resolve({ getChannelData: () => new Float32Array(16) }); }
    }
    (window as any).AudioContext = FakeAudioContext;
    (window as any).webkitAudioContext = FakeAudioContext;
    const fakeStream = { getTracks: () => [{ stop: () => { } }], getAudioTracks: () => [{ stop: () => { } }] };
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => fakeStream, enumerateDevices: async () => [] },
    });
    let callbacks: any = null;
    (window as any).ai_client = {
        live: {
            connect: async (args: any) => {
                callbacks = args.callbacks;
                const session = { sendRealtimeInput: () => { }, close: () => { } };
                window.setTimeout(() => callbacks?.onopen?.(), 0);
                return session;
            },
        },
    };
};

async function seedAndRoute(page: Page, options: { lang?: string; micMock?: boolean; path?: string } = {}) {
    const lang = options.lang || 'ko';
    await page.addInitScript(({ langValue, useMicMock }) => {
        // Seed once per browser context so a reload keeps what the app persisted.
        if (localStorage.getItem('__seeded152')) return;
        localStorage.clear();
        localStorage.setItem('__seeded152', '1');
        localStorage.setItem('global_class_ui_lang', langValue);
        localStorage.setItem('global_class_settings', JSON.stringify({
            driveBackupMode: 'manual', audioCacheEnabled: true,
            recordOriginalEnabled: true, interviewTargets: ['ko', 'en'],
        }));
        const now = 1_800_000_000_000;
        localStorage.setItem('global_classroom_sessions', JSON.stringify([{
            id: 'local_152_1', createdAt: now, updatedAt: now, title: '시험 대화',
            items: [
                { id: 's1', original: 'Good morning, everyone.', translated: '좋은 아침입니다, 여러분.', isTranslating: false, timestamp: now },
                { id: 's2', original: '오늘은 날씨에 대해 이야기해 봅시다.', translated: "Let us talk about today's weather.", isTranslating: false, timestamp: now + 1000 },
            ],
        }]));
        if (useMicMock) (window as any).__micMock152 = true;
    }, { langValue: lang, useMicMock: Boolean(options.micMock) });
    if (options.micMock) await page.addInitScript(MIC_MOCK);
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
    await page.route('**/auth/me', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ authenticated: false }) }));
    await page.route('**/auth/logout', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }));
    await page.route('**/live-token', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: 'stub-token' }) }));
    await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        const json = (payload: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
        if (url.pathname.endsWith('/api/live-token')) return json({ token: 'stub-token' });
        if (url.pathname.endsWith('/api/detect-language')) return json({ code: 'ko' });
        if (url.pathname.endsWith('/api/translate')) {
            let body: any = {};
            try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* not json */ }
            return json({ translated: '번역: ' + String(body.text || '') });
        }
        return json({ ok: true });
    });
    await page.goto(BASE_URL + (options.path || '/'), { waitUntil: 'domcontentloaded' });
    await page.getByTestId('text-input-toggle').or(page.locator('header')).first().waitFor({ timeout: 15000 });
}

const toggle = (page: Page) => page.getByTestId('text-input-toggle');
const input = (page: Page) => page.locator('#translation-input');
const micButton = (page: Page) => page.getByTitle(/^(마이크 켜기|마이크 끄기)$/);

type GeoBox = { x: number; y: number; r: number; b: number; w: number; h: number };
type GeoItem = { name: string; box: GeoBox };
type MenuGeo = {
    vw: number;
    mic: GeoBox;
    micCenterDiff: number;
    buttons: GeoItem[];
    spans: (GeoItem & { fontSize: number; broken: string[] })[];
    overlaps: string[];
    micGap: { input: number | null; send: number | null };
    seam: string;
    seamAlpha: number;
};

// #152 follow-up: measure the real rendered boxes (getBoundingClientRect), not scrollWidth.
async function menuGeometry(page: Page): Promise<MenuGeo> {
    return page.evaluate(() => {
        const r2 = (n: number) => Math.round(n * 100) / 100;
        const boxOf = (el: Element): GeoBox => {
            const b = el.getBoundingClientRect();
            return { x: r2(b.left), y: r2(b.top), r: r2(b.right), b: r2(b.bottom), w: r2(b.width), h: r2(b.height) };
        };
        const vw = window.innerWidth;
        const fixed = document.querySelector('div.fixed.bottom-0') as HTMLElement;
        const bar = fixed.lastElementChild as HTMLElement;
        const toggleEl = bar.querySelector('[data-testid="text-input-toggle"]') as HTMLElement | null;
        const micEl = (toggleEl?.parentElement?.querySelector('button') || null) as HTMLElement | null;
        if (!micEl) throw new Error('mic button not found');
        const buttons = Array.from(bar.querySelectorAll('button'));
        const spans = Array.from(bar.querySelectorAll('span'));

        // A word part (split on spaces; a hyphen is a legal break point) that shows up
        // on more than one line was broken in the middle of a word.
        const brokenOf = (span: Element): string[] => {
            const out: string[] = [];
            const node = Array.from(span.childNodes).find((n) => n.nodeType === 3) || null;
            const text = span.textContent || '';
            if (!node) return out;
            let cursor = 0;
            for (const word of text.split(/\s+/).filter(Boolean)) {
                const start = text.indexOf(word, cursor);
                cursor = start + word.length;
                let p = start;
                for (const part of word.split(/(?<=-)/)) {
                    const range = document.createRange();
                    range.setStart(node, p);
                    range.setEnd(node, p + part.length);
                    const tops = new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0.5).map((r) => Math.round(r.top)));
                    if (tops.size > 1) out.push(part);
                    p += part.length;
                }
            }
            return out;
        };

        const items: { name: string; el: Element; box: GeoBox }[] = [
            ...buttons.map((b) => ({ name: `button:${(b.getAttribute('title') || b.textContent || '').trim()}`, el: b, box: boxOf(b) })),
            ...spans.map((s) => ({ name: `label:${(s.textContent || '').trim()}`, el: s, box: boxOf(s) })),
        ];
        const overlaps: string[] = [];
        for (let i = 0; i < items.length; i += 1) {
            for (let j = i + 1; j < items.length; j += 1) {
                const a = items[i];
                const b = items[j];
                // a label lives inside its own button; that is not a neighbour overlap.
                if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
                if (a.box.x < b.box.r - 0.01 && b.box.x < a.box.r - 0.01 && a.box.y < b.box.b - 0.01 && b.box.y < a.box.b - 0.01) {
                    overlaps.push(`${a.name} x ${b.name}`);
                }
            }
        }

        const mic = boxOf(micEl);
        const inputEl = document.querySelector('#translation-input');
        const sendEl = inputEl ? inputEl.parentElement!.querySelector('button') : null;
        const micGap = {
            input: inputEl ? r2(mic.y - boxOf(inputEl).b) : null,
            send: sendEl ? r2(mic.y - boxOf(sendEl).b) : null,
        };
        let seam = 'none';
        let seamAlpha = 0;
        if (inputEl) {
            const rowBottom = Math.max(boxOf(inputEl).b, sendEl ? boxOf(sendEl).b : 0);
            const midY = Math.round((rowBottom + bar.getBoundingClientRect().top) / 2);
            const hit = document.elementFromPoint(8, midY);
            seam = hit ? (hit.closest('div.fixed.bottom-0') ? 'fixed' : (hit.getAttribute('data-testid') || hit.tagName)) : 'none';
            if (hit) {
                // Chromium may serialise the colour as rgb(), rgba() or oklab(); read the alpha only.
                const bg = getComputedStyle(hit).backgroundColor || '';
                if (!bg || bg === 'transparent') seamAlpha = 0;
                else {
                    const slash = /\/\s*([\d.]+%?)\s*\)/.exec(bg);
                    const rgba = /rgba?\(([^)]+)\)/.exec(bg);
                    if (slash) seamAlpha = slash[1].endsWith('%') ? parseFloat(slash[1]) / 100 : Number(slash[1]);
                    else if (rgba) {
                        const parts = rgba[1].split(/[,\s/]+/).filter(Boolean);
                        seamAlpha = parts.length >= 4 ? (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : Number(parts[3])) : 1;
                    } else seamAlpha = 1;
                }
            }
        }

        return {
            vw,
            mic,
            micCenterDiff: r2(mic.x + mic.w / 2 - vw / 2),
            buttons: items.filter((i) => i.name.startsWith('button:')).map((i) => ({ name: i.name, box: i.box })),
            spans: spans.map((s) => ({
                name: `label:${(s.textContent || '').trim()}`,
                box: boxOf(s),
                fontSize: parseFloat(getComputedStyle(s).fontSize),
                broken: brokenOf(s),
            })),
            overlaps,
            micGap,
            seam,
            seamAlpha,
        };
    });
}

const UI_CODES = ['ko', 'en', 'ja', 'zh', 'vi', 'es', 'fr', 'de', 'ru', 'th', 'id', 'ar', 'hi', 'tl', 'mn', 'uz'];

function outsideViewport(geo: MenuGeo, width: number): string[] {
    const out: string[] = [];
    for (const item of [...geo.buttons, ...geo.spans]) {
        if (item.box.x < -0.01 || item.box.r > width + 0.01) out.push(`${item.name} [${item.box.x} .. ${item.box.r}]`);
    }
    return out;
}

test('글자 입력 단추로 열고 닫고, 다시 열면 쓰던 글이 남는다', async ({ page }) => {
    await seedAndRoute(page);
    const button = toggle(page);
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toHaveAttribute('aria-controls', 'translation-input');
    await expect(input(page)).toHaveCount(0); // closed: not mounted

    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(input(page)).toBeVisible();
    await expect(button).toContainText('입력 닫기');

    await input(page).fill('임시 초안 글자');
    await button.click(); // close
    await expect(input(page)).toHaveCount(0);
    await expect(button).toContainText('글자 입력');

    await button.click(); // reopen
    await expect(input(page)).toBeVisible();
    await expect(input(page)).toHaveValue('임시 초안 글자'); // typed text survives
});

test('보내면 번역 카드가 생기고, 빈 글은 보내지지 않으며 보내기 단추에 이름이 있다', async ({ page }) => {
    await seedAndRoute(page);
    await toggle(page).click();
    const send = page.getByRole('button', { name: '보내기', exact: true });
    await expect(send).toBeVisible();
    const sendBox = await send.boundingBox();
    expect(sendBox!.height).toBeGreaterThanOrEqual(44);
    expect(sendBox!.width).toBeGreaterThanOrEqual(44);

    const cards = page.getByText('번역: 세 번째 문장');
    await input(page).fill('세 번째 문장');
    await input(page).press('Enter');
    await expect(cards).toBeVisible();
    await expect(input(page)).toHaveValue(''); // cleared after send

    const before = await page.locator('#translation-input').inputValue();
    await input(page).press('Enter'); // empty text sends nothing
    expect(before).toBe('');
    await expect(cards).toHaveCount(1);
});

test('여닫는 동작이 마이크를 켜거나 끄지 않는다', async ({ page }) => {
    await seedAndRoute(page, { micMock: true });
    const mic = micButton(page);
    await expect(mic).toBeVisible();
    await expect(mic).toHaveAttribute('title', '마이크 켜기');

    await toggle(page).click();
    await toggle(page).click();
    await expect(mic).toHaveAttribute('title', '마이크 켜기'); // still off

    await mic.click(); // connect via the stubbed live session
    await expect(mic).toHaveAttribute('title', '마이크 끄기', { timeout: 8000 });
    await toggle(page).click();
    await toggle(page).click();
    await expect(mic).toHaveAttribute('title', '마이크 끄기'); // still on
});

test('마이크 단추를 1초 눌렀다 떼도 한 번만 켜지고 입력칸은 열리지 않는다', async ({ page }) => {
    await seedAndRoute(page, { micMock: true });
    const mic = micButton(page);
    const box = await mic.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(1100); // longer than the old 500ms long-press
    await page.mouse.up();
    await expect(mic).toHaveAttribute('title', '마이크 끄기', { timeout: 8000 }); // toggled once, on
    await expect(input(page)).toHaveCount(0); // long-press no longer opens the row

    await mic.click(); // a short click turns it back off
    await expect(mic).toHaveAttribute('title', '마이크 켜기', { timeout: 8000 });
});

test('열림 상태를 이 브라우저에 기억하고, 다시 들어와도 초점을 뺏지 않는다', async ({ page }) => {
    await seedAndRoute(page);
    // First visit: closed.
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');

    await toggle(page).click();
    await expect(page.evaluate((key) => localStorage.getItem(key), INPUT_OPEN_KEY)).resolves.toBe('open');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(input(page)).toBeVisible({ timeout: 10000 }); // remembered open
    const focusedId = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.id || '');
    expect(focusedId).not.toBe('translation-input'); // keyboard does not pop up by itself

    await toggle(page).click(); // close
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false', { timeout: 10000 });
    await expect(input(page)).toHaveCount(0);
});

test('닫힌 입력칸은 Tab 초점이 들어가지 않는다', async ({ page }) => {
    await seedAndRoute(page);
    await expect(input(page)).toHaveCount(0);
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    const seen: string[] = [];
    for (let i = 0; i < 25; i += 1) {
        await page.keyboard.press('Tab');
        seen.push(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.id || ''));
    }
    expect(seen).not.toContain('translation-input');
});

test('한글·일본어·중국어 조합 중 Enter는 보내지 않고, 보내면 한 번만 보낸다', async ({ page }) => {
    await seedAndRoute(page);
    await toggle(page).click();
    const field = input(page);
    await field.fill('날씨');
    // Enter that only confirms the IME composition must not send.
    await field.evaluate((el) => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true, bubbles: true, cancelable: true }));
    });
    await expect(page.getByText('번역: 날씨')).toHaveCount(0);
    await expect(field).toHaveValue('날씨');

    // Safari-style: the Enter that ends a composition reports isComposing=false and keyCode 229.
    await field.evaluate((el) => {
        const ev = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
        Object.defineProperty(ev, 'keyCode', { get: () => 229 });
        Object.defineProperty(ev, 'which', { get: () => 229 });
        el.dispatchEvent(ev);
    });
    await expect(page.getByText('번역: 날씨')).toHaveCount(0);
    await expect(field).toHaveValue('날씨');

    // A real Enter sends exactly once.
    await field.press('Enter');
    await expect(page.getByText('번역: 날씨')).toBeVisible();
    await expect(page.getByText('번역: 날씨')).toHaveCount(1);
    await expect(field).toHaveValue('');
});

test('인터뷰 화면에는 글자 입력 단추와 길게 누르기 안내가 없다', async ({ page }) => {
    await seedAndRoute(page, { path: '/?mode=interview' });
    await expect(toggle(page)).toHaveCount(0);
    await expect(page.getByText(/길게 누르면/)).toHaveCount(0);
    // The interview screen keeps its own always-visible input.
    await expect(page.locator('textarea').first()).toBeVisible({ timeout: 10000 });
});

test('통역에서 입력칸을 열어 둔 채 인터뷰로 가도 아래 여백이 처음 온 사람과 같다', async ({ browser }) => {
    const openedCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const opened = await openedCtx.newPage();
    await seedAndRoute(opened);
    await toggle(opened).click();
    await expect(opened.evaluate((key) => localStorage.getItem(key), INPUT_OPEN_KEY)).resolves.toBe('open');
    await opened.goto(BASE_URL + '/?mode=interview', { waitUntil: 'domcontentloaded' });
    const scrollA = opened.locator('[data-testid="conversation-scroll"]');
    await scrollA.waitFor({ state: 'visible', timeout: 10000 });
    await opened.waitForTimeout(400);
    const padAfterOpen = await scrollA.evaluate((el) => getComputedStyle(el).paddingBottom);

    const freshCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const fresh = await freshCtx.newPage();
    await seedAndRoute(fresh, { path: '/?mode=interview' });
    const scrollB = fresh.locator('[data-testid="conversation-scroll"]');
    await scrollB.waitFor({ state: 'visible', timeout: 10000 });
    await fresh.waitForTimeout(400);
    const padFresh = await scrollB.evaluate((el) => getComputedStyle(el).paddingBottom);

    expect(padAfterOpen, `interview padding after open=${padAfterOpen}, first visit=${padFresh}`).toBe(padFresh);
    await openedCtx.close();
    await freshCtx.close();
});

for (const width of [390, 1024]) {
    test(`폭 ${width}: 입력칸·보내기 단추가 마이크와 8px 이상 떨어지고 틈이 비치지 않는다`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
        await seedAndRoute(page);
        await toggle(page).click();
        await expect(input(page)).toBeVisible();
        await page.waitForTimeout(150);
        const geo = await menuGeometry(page);
        expect(geo.micGap.input, `input bottom to mic top at ${width}: ${geo.micGap.input}px`).toBeGreaterThanOrEqual(8);
        expect(geo.micGap.send, `send bottom to mic top at ${width}: ${geo.micGap.send}px`).toBeGreaterThanOrEqual(8);
        // The band between the row and the bar is painted by the footer (conversation text does not show through).
        expect(geo.seam, `element seen in the seam at ${width}`).toBe('fixed');
        expect(geo.seamAlpha, `seam background opacity at ${width}`).toBeGreaterThanOrEqual(0.9);
    });
}

for (const lang of UI_CODES) {
    test(`폭 390·360 ${lang}: 메뉴 단추·글자가 화면 안에 있고 겹치지 않으며 글자가 낱말 가운데서 끊기지 않는다`, async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        await seedAndRoute(page, { lang });
        for (const width of [390, 360]) {
            await page.setViewportSize({ width, height: 844 });
            await page.waitForTimeout(120);
            for (const state of ['closed', 'open']) {
                const isOpen = (await toggle(page).getAttribute('aria-expanded')) === 'true';
                if ((state === 'open') !== isOpen) await toggle(page).click();
                await page.waitForTimeout(160);
                const geo = await menuGeometry(page);
                const where = `${lang} ${width} ${state}`;
                expect(Math.abs(geo.micCenterDiff), `${where} mic centre offset: ${geo.micCenterDiff}px`).toBeLessThanOrEqual(4);
                const out = outsideViewport(geo, width);
                expect(out, `${where} outside viewport: ${out.join('; ')}`).toEqual([]);
                expect(geo.overlaps, `${where} overlaps: ${geo.overlaps.join('; ')}`).toEqual([]);
                const small = geo.spans.filter((s) => s.fontSize < 12).map((s) => `${s.name}:${s.fontSize}px`);
                expect(small, `${where} text under 12px: ${small.join(', ')}`).toEqual([]);
                const broken = geo.spans.flatMap((s) => s.broken);
                expect(broken, `${where} mid-word breaks: ${broken.join(', ')}`).toEqual([]);
            }
        }
        await context.close();
    });
}

for (const vp of [{ width: 390, height: 844, min: 44 }, { width: 1024, height: 768, min: 36 }]) {
    test(`폭 ${vp.width}에서 단추 크기· 간격· 넘침· 카드 가림이 없다`, async ({ page }) => {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await seedAndRoute(page);
        const button = toggle(page);
        await expect(button).toBeVisible();
        const closedBox = await button.boundingBox();
        expect(closedBox!.height).toBeGreaterThanOrEqual(vp.min);

        const mic = micButton(page);
        const micBox = await mic.boundingBox();
        expect(closedBox!.y - (micBox!.y + micBox!.height)).toBeGreaterThanOrEqual(8); // not mis-tappable

        await button.click();
        await expect(input(page)).toBeVisible();
        // Labels never overflow or clip at this width (ko here; vi checked below).
        for (const el of [button, page.getByRole('button', { name: '보내기', exact: true })]) {
            const box = await el.boundingBox();
            expect(box!.x).toBeGreaterThanOrEqual(0);
            expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 1);
        }

        // With a conversation, the last card clears the open row and the menu.
        await input(page).fill('마지막 문장입니다');
        await input(page).press('Enter');
        await expect(page.getByText('번역: 마지막 문장입니다')).toBeVisible();
        await page.locator('[data-testid="conversation-scroll"]').evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await page.waitForTimeout(300);
        const card = await page.getByText('번역: 마지막 문장입니다').boundingBox();
        const row = await input(page).boundingBox();
        expect(card!.y + card!.height).toBeLessThanOrEqual(row!.y + 1); // card fully above the row
    });
}

test('폭 390 베트남어·독일어에서 단추 글자가 넘거나 끊기지 않는다', async ({ page, browser }) => {
    for (const lang of ['vi', 'de']) {
        // localStorage is shared per context, so each language gets a fresh one.
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const fresh = await context.newPage();
        await seedAndRoute(fresh, { lang });
        const button = toggle(fresh);
        const closedBox = await button.boundingBox();
        expect(closedBox!.x).toBeGreaterThanOrEqual(0);
        expect(closedBox!.x + closedBox!.width).toBeLessThanOrEqual(391);
        const closedGeo = await menuGeometry(fresh);
        expect(outsideViewport(closedGeo, 390), `${lang} closed outside: ${outsideViewport(closedGeo, 390).join('; ')}`).toEqual([]);
        expect(closedGeo.overlaps, `${lang} closed overlaps: ${closedGeo.overlaps.join('; ')}`).toEqual([]);
        expect(Math.abs(closedGeo.micCenterDiff), `${lang} closed mic centre offset ${closedGeo.micCenterDiff}px`).toBeLessThanOrEqual(4);

        await button.click();
        await expect(button).toBeVisible();
        await fresh.waitForTimeout(150);
        const openBox = await button.boundingBox();
        expect(openBox!.x).toBeGreaterThanOrEqual(0);
        expect(openBox!.x + openBox!.width).toBeLessThanOrEqual(391);
        // No vertical clipping of the label, and measured boxes stay inside the screen and never touch a neighbour.
        const clipped = await button.evaluate((el) => {
            const span = el.querySelector('span');
            return span ? span.scrollHeight > span.clientHeight + 1 : false;
        });
        expect(clipped).toBe(false);
        const openGeo = await menuGeometry(fresh);
        expect(outsideViewport(openGeo, 390), `${lang} open outside: ${outsideViewport(openGeo, 390).join('; ')}`).toEqual([]);
        expect(openGeo.overlaps, `${lang} open overlaps: ${openGeo.overlaps.join('; ')}`).toEqual([]);
        expect(Math.abs(openGeo.micCenterDiff), `${lang} open mic centre offset ${openGeo.micCenterDiff}px`).toBeLessThanOrEqual(4);
        await context.close();
    }
});