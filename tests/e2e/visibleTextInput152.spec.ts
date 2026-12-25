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
        await button.click();
        await expect(button).toBeVisible();
        const openBox = await button.boundingBox();
        expect(openBox!.x).toBeGreaterThanOrEqual(0);
        expect(openBox!.x + openBox!.width).toBeLessThanOrEqual(391);
        // No vertical clipping of the label, and side labels wrap instead of clipping.
        const clipped = await button.evaluate((el) => {
            const span = el.querySelector('span');
            return span ? span.scrollHeight > span.clientHeight + 1 : false;
        });
        expect(clipped).toBe(false);
        const sideOverflow = await fresh.evaluate(() => {
            const bad: string[] = [];
            document.querySelectorAll('div.fixed span').forEach((el) => {
                if (el.scrollWidth > el.clientWidth + 1) bad.push(el.textContent || '');
            });
            return bad;
        });
        expect(sideOverflow).toEqual([]);
        await context.close();
    }
});