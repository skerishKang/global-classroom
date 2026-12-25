import { test, expect, type BrowserContext, type Page, type Route } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// #151: the summary modal renders structured summaries (no raw markdown marks),
// copies/saves readable plain text, caches the result in memory, reuses an
// in-flight request on reopen, ignores late answers for a changed conversation,
// keeps failures separate from results, and passes the mobile/desktop design
// checks. All AI and auth traffic is stubbed; no real request leaves the page.

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5180';
const SESSIONS_KEY = 'global_classroom_sessions';
const MEMBER = {
    authenticated: true,
    user: { ref: '0123456789ab', name: 'Kim Minseo', picture: '', email: 'member@example.test', emailVerified: true },
};

const SAMPLE_MARKDOWN = [
    '## 📝 요약',
    '- **첫째** 항목입니다',
    '- 둘째 항목입니다',
    '',
    '## 💡 핵심 주제',
    '1. 주제 하나',
    '2) 주제 둘',
    '',
    '마지막 **문단**입니다. <b>HTML</b>은 글자로 보입니다.',
].join('\n');

const SAMPLE_PLAIN = [
    '📝 요약',
    '',
    '• 첫째 항목입니다',
    '• 둘째 항목입니다',
    '',
    '💡 핵심 주제',
    '',
    '1. 주제 하나',
    '2. 주제 둘',
    '',
    '마지막 문단입니다. <b>HTML</b>은 글자로 보입니다.',
].join('\n');

const summarizeButton = (page: Page) => page.locator('header button[title*="AI 요약"], header button[title*="AI Summary"]');
const summaryDialog = (page: Page) => page.getByTestId('summary-modal');

function conversationItem(id: string, original: string, translated: string, timestamp: number) {
    return { id, original, translated, isTranslating: false, timestamp };
}

type SeedSession = {
    id: string;
    createdAt: number;
    updatedAt: number;
    title?: string;
    items: ReturnType<typeof conversationItem>[];
};

function defaultSessions(now = 1_800_000_000_000): SeedSession[] {
    return [{
        id: 'local_summary_1',
        createdAt: now,
        updatedAt: now,
        title: '테스트 대화',
        items: [
            conversationItem('i1', 'Good morning, everyone.', '좋은 아침입니다, 여러분.', now),
            conversationItem('i2', '오늘은 날씨와 계절에 대해 이야기해 봅시다.', 'Let us talk about the weather and seasons.', now + 1000),
        ],
    }];
}

async function seedAndOpen(page: Page, options: { sessions?: SeedSession[]; lang?: string; signedIn?: boolean; path?: string } = {}) {
    const sessions = options.sessions || defaultSessions();
    const lang = options.lang || 'ko';
    const signedIn = Boolean(options.signedIn);
    await page.addInitScript(({ sessionsValue, langValue }) => {
        if ((window as any).__summarySeeded) return;
        (window as any).__summarySeeded = true;
        localStorage.clear();
        localStorage.setItem('global_class_ui_lang', langValue);
        localStorage.setItem('global_class_settings', JSON.stringify({
            driveBackupMode: 'manual', audioCacheEnabled: true,
            recordOriginalEnabled: true, interviewTargets: ['ko', 'en'],
        }));
        localStorage.setItem('global_classroom_sessions', JSON.stringify(sessionsValue));
    }, { sessionsValue: sessions, langValue: lang });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
    await page.route('**/auth/me', (route) => route.fulfill(
        signedIn
            ? { status: 200, contentType: 'application/json', body: JSON.stringify(MEMBER) }
            : { status: 401, contentType: 'application/json', body: JSON.stringify({ authenticated: false }) },
    ));
    await page.route('**/auth/logout', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) }));
    await page.goto(BASE_URL + (options.path || '/'), { waitUntil: 'domcontentloaded' });
    if (signedIn) {
        await page.locator('header button').filter({ hasText: /^K$/ }).waitFor({ state: 'visible', timeout: 10000 });
    } else {
        await summarizeButton(page).waitFor({ state: 'visible', timeout: 10000 });
    }
}

type SummarizeBehavior = (body: any, route: Route) => Promise<void> | void;

async function stubApis(page: Page, onSummarize: SummarizeBehavior) {
    const calls: any[] = [];
    await page.route('**/api/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const json = (payload: unknown, status = 200) => route.fulfill({
            status, contentType: 'application/json', body: JSON.stringify(payload),
        });
        let body: any = {};
        try { body = JSON.parse(request.postData() || '{}'); } catch { /* not json */ }
        if (url.pathname.endsWith('/api/detect-language')) {
            return json({ code: /[가-힣]/.test(String(body.text || '')) ? 'ko' : 'en' });
        }
        if (url.pathname.endsWith('/api/translate')) {
            return json({ translated: '번역: ' + String(body.text || '') });
        }
        if (url.pathname.endsWith('/api/summarize')) {
            calls.push(body);
            return onSummarize(body, route);
        }
        return json({ ok: true });
    });
    return calls;
}

async function enterTextModeAndSend(page: Page, text: string) {
    const input = page.locator('#translation-input');
    if (!(await input.isVisible().catch(() => false))) {
        const mainButton = page.getByTitle(/길게 눌러 키보드 모드/);
        const box = await mainButton.boundingBox();
        expect(box, 'main button visible').toBeTruthy();
        await page.mouse.move(box!.x + box.width / 2, box!.y + box.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(750);
        await page.mouse.up();
    }
    await expect(input).toBeVisible();
    await input.fill(text);
    await input.press('Enter');
    await expect(page.getByText(`번역: ${text}`)).toBeVisible();
}

test('요약을 모양 있게 보여 주고 복사·파일 저장·재열기·Esc 닫기를 처리한다', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await seedAndOpen(page);
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let behavior: SummarizeBehavior = async (_body, route) => {
        await firstGate;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ summary: SAMPLE_MARKDOWN }) });
    };
    const calls = await stubApis(page, (body, route) => behavior(body, route));

    // Loading state with the wait hint.
    await summarizeButton(page).click();
    const dialog = page.getByRole('dialog', { name: '대화 요약 리포트' });
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('summary-loading')).toBeVisible();
    await expect(dialog.getByText('보통 15~20초 걸립니다')).toBeVisible();
    await expect(page.getByTestId('summary-copy')).toHaveCount(0);
    await expect.poll(() => calls.length).toBe(1);
    expect(calls[0].lang).toBe('ko');
    expect(calls[0].history).toContain('Good morning, everyone.');
    releaseFirst();

    // Formatted result: heading, bullet/numbered lists, bold, paragraph.
    await expect(page.getByTestId('summary-content')).toBeVisible();
    const modal = summaryDialog(page);
    await expect(modal.locator('h3')).toHaveText(['📝 요약', '💡 핵심 주제']);
    await expect(modal.locator('ul li')).toHaveCount(2);
    await expect(modal.locator('ol li')).toHaveCount(2);
    await expect(modal.locator('strong')).toHaveText(['첫째', '문단']);
    const inner = await modal.innerText();
    expect(inner).not.toContain('##');
    expect(inner).not.toContain('**');
    expect(inner).not.toMatch(/(^|\n)\s*[-*]\s+/);
    expect(inner).toContain('마지막 문단입니다. <b>HTML</b>은 글자로 보입니다.');
    await expect(modal.locator('b, img, script')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__summaryXss)).toBeUndefined();
    await expect(page.getByTestId('summary-close')).toHaveAttribute('aria-label', '닫기');

    // Copy puts readable plain text on the clipboard and shows a toast.
    await page.getByTestId('summary-copy').click();
    await expect(page.getByText('요약을 복사했습니다.')).toBeVisible();
    const copiedText = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
    expect(copiedText).toBe(SAMPLE_PLAIN);
    expect(copiedText).not.toMatch(/[#*]|(^|\n)-\s/);

    // Save downloads a UTF-8 .txt named with the local date and readable text.
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('summary-save').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^GlobalClassroom_Summary_\d{4}-\d{2}-\d{2}\.txt$/);
    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    expect(await readFile(filePath!, 'utf8')).toBe(SAMPLE_PLAIN);
    await expect(page.getByText('요약을 파일로 저장했습니다.')).toBeVisible();

    // Close, reopen same conversation/language: cached, no extra request.
    await page.getByTestId('summary-footer').getByRole('button', { name: '닫기' }).click();
    await expect(dialog).toHaveCount(0);
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toBeVisible();
    await page.waitForTimeout(400);
    expect(calls.length).toBe(1);
    await expect(page.getByTestId('summary-loading')).toHaveCount(0);

    // Esc closes; top close button has a name and closes too.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toBeVisible();
    expect(calls.length).toBe(1);
    await page.getByTestId('summary-close').click();
    await expect(dialog).toHaveCount(0);

    // "다시 요약" forces a fresh request and replaces the cached result.
    let releaseRegenerate!: () => void;
    const regenerateGate = new Promise<void>((resolve) => { releaseRegenerate = resolve; });
    behavior = async (_body, route) => {
        await regenerateGate;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ summary: '## 📝 요약\n- 새로 만든 요약' }) });
    };
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toBeVisible();
    await page.getByTestId('summary-regenerate').click();
    await expect(page.getByTestId('summary-loading')).toBeVisible();
    await expect.poll(() => calls.length).toBe(2);
    releaseRegenerate();
    await expect(page.getByTestId('summary-content')).toContainText('새로 만든 요약');
    await expect(page.getByTestId('summary-content')).not.toContainText('첫째 항목입니다');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toContainText('새로 만든 요약');
    await page.waitForTimeout(400);
    expect(calls.length).toBe(2);
});

test('화면 언어나 대화가 바뀌면 캐시를 쓰지 않고 새로 요청한다', async ({ page }) => {
    await seedAndOpen(page);
    const calls = await stubApis(page, async (body, route) => {
        await route.fulfill({
            status: 200, contentType: 'application/json',
            body: JSON.stringify({ summary: `## 📝 요약\n- lang=${body.lang} call=${Date.now()}` }),
        });
    });

    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toBeVisible();
    await expect.poll(() => calls.length).toBe(1);
    expect(calls[0].lang).toBe('ko');
    await page.keyboard.press('Escape');

    // UI language change invalidates the cached summary and sends the new lang.
    await page.locator('header select').first().selectOption('en');
    await expect(page.locator('header button[title*="AI Summary"]')).toBeVisible();
    await page.locator('header button[title*="AI Summary"]').click();
    await expect(page.getByTestId('summary-content')).toBeVisible();
    await expect.poll(() => calls.length).toBe(2);
    expect(calls[1].lang).toBe('en');
    await page.keyboard.press('Escape');

    // One-character conversation change invalidates the cache.
    await page.locator('header select').first().selectOption('ko');
    await enterTextModeAndSend(page, '추가된 문장 하나');
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toBeVisible();
    await expect.poll(() => calls.length).toBe(3);
    expect(calls[2].history).toContain('추가된 문장 하나');
    await page.keyboard.press('Escape');
});

test('다른 기록을 불러오거나 새 대화를 시작하면 새로 요청한다', async ({ page }) => {
    const now = 1_800_000_000_000;
    const sessions: SeedSession[] = [
        {
            id: 'session_a', createdAt: now - 5000, updatedAt: now - 5000, title: 'Session A',
            items: [
                conversationItem('a1', 'Alpha question one', '알파 하나', now - 5000),
                conversationItem('a2', 'Alpha question two', '알파 둘', now - 4000),
            ],
        },
        {
            id: 'session_b', createdAt: now - 1000, updatedAt: now - 1000, title: 'Session B',
            items: [
                conversationItem('b1', 'Beta discussion one', '베타 하나', now - 1000),
                conversationItem('b2', 'Beta discussion two', '베타 둘', now - 500),
            ],
        },
    ];
    await seedAndOpen(page, { sessions, signedIn: true });
    const calls = await stubApis(page, async (body, route) => {
        await route.fulfill({
            status: 200, contentType: 'application/json',
            body: JSON.stringify({ summary: `## 📝 요약\n- ${String(body.history).split('\n')[0]} call ${Date.now()}` }),
        });
    });
    // Latest session (B) is loaded on mount.
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toContainText('Beta discussion one');
    await expect.poll(() => calls.length).toBe(1);
    await page.keyboard.press('Escape');

    // Load another saved conversation from History.
    await page.locator('header button').filter({ hasText: /^K$/ }).click();
    await page.getByRole('button', { name: '학습 기록', exact: true }).click();
    await expect(page.getByRole('heading', { name: '이전 히스토리' })).toBeVisible();
    const historyHeading = page.getByRole('heading', { name: '이전 히스토리' });
    const historyModal = historyHeading.locator('..').locator('..').locator('..');
    await historyModal.getByRole('button').filter({ hasText: 'Session A' }).first().click();
    await page.getByRole('button', { name: '불러오기' }).click();
    await expect(page.getByRole('heading', { name: '이전 히스토리' })).toHaveCount(0);
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toContainText('Alpha question one');
    await expect.poll(() => calls.length).toBe(2);
    expect(calls[1].history).toContain('Alpha question one');
    expect(calls[1].history).not.toContain('Beta discussion');
    await page.keyboard.press('Escape');

    // New conversation: confirm, add two new messages, summary requests fresh history.
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('header button[title*="새 대화"]').click();
    await expect(page.locator('body')).not.toContainText('Alpha question one');
    await enterTextModeAndSend(page, '새 대화 첫 문장');
    await enterTextModeAndSend(page, '새 대화 둘째 문장');
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toContainText('새 대화 첫 문장');
    await expect.poll(() => calls.length).toBe(3);
    expect(calls[2].history).toContain('새 대화 첫 문장');
    expect(calls[2].history).not.toContain('Alpha question');
});

test('요청 중에 닫았다 다시 열면 이어서 보여 주고, 바뀐 대화에는 옛 결과를 보여 주지 않는다', async ({ page }) => {
    await seedAndOpen(page);
    const pending: Array<{ body: any; respond: (summary: string) => Promise<void> }> = [];
    const calls = await stubApis(page, async (body, route) => {
        let unblock!: () => void;
        const gate = new Promise<void>((resolve) => { unblock = resolve; });
        pending.push({
            body,
            respond: async (summary: string) => {
                await route.fulfill({
                    status: 200, contentType: 'application/json',
                    body: JSON.stringify({ summary }),
                });
                unblock();
            },
        });
        await gate;
    });

    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-loading')).toBeVisible();
    await expect.poll(() => pending.length).toBe(1);
    expect(calls.length).toBe(1);

    // Close while in flight, reopen: no second request, still loading.
    await page.keyboard.press('Escape');
    await expect(summaryDialog(page)).toHaveCount(0);
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-loading')).toBeVisible();
    await page.waitForTimeout(400);
    expect(calls.length).toBe(1);
    expect(pending.length).toBe(1);

    // Conversation changes while the first request is still pending.
    await page.keyboard.press('Escape');
    await enterTextModeAndSend(page, '대화가 바뀐 뒤의 문장');
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-loading')).toBeVisible();
    await expect.poll(() => pending.length).toBe(2);
    expect(calls.length).toBe(2);
    expect(pending[1].body.history).toContain('대화가 바뀐 뒤의 문장');
    expect(pending[0].body.history).not.toContain('대화가 바뀐 뒤의 문장');

    // The old answer arrives late: it must not replace the new conversation's summary.
    await pending[0].respond('## 📝 요약\n- 옛 대화의 결과');
    await page.waitForTimeout(400);
    await expect(page.getByTestId('summary-loading')).toBeVisible();
    await expect(summaryDialog(page)).not.toContainText('옛 대화의 결과');

    await pending[1].respond('## 📝 요약\n- 새 대화의 결과');
    await expect(page.getByTestId('summary-content')).toContainText('새 대화의 결과');
    await expect(summaryDialog(page)).not.toContainText('옛 대화의 결과');
    await page.keyboard.press('Escape');
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toContainText('새 대화의 결과');
    await page.waitForTimeout(400);
    expect(calls.length).toBe(2);
});

test('창이 열린 동안 새 문장이 붙어도 요청은 1회이고 다시 요약·재열기는 바뀐 대화로 1회 요청한다', async ({ page }) => {
    await seedAndOpen(page);
    // The /api stubs must exist before the first send below.
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let behavior: SummarizeBehavior = async (_body, route) => {
        await firstGate;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ summary: '## 📝 요약\n- 첫 요청 결과' }) });
    };
    const calls = await stubApis(page, (body, route) => behavior(body, route));
    // Keyboard mode on before the modal covers the screen, so new sentences can
    // still be sent while the summary window is open.
    await enterTextModeAndSend(page, '미리 보낸 문장');

    // (a) one request while waiting; three sentences arrive without extra requests.
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-loading')).toBeVisible();
    await expect.poll(() => calls.length).toBe(1);
    await enterTextModeAndSend(page, '기다리는 중 하나');
    await enterTextModeAndSend(page, '기다리는 중 둘');
    await enterTextModeAndSend(page, '기다리는 중 셋');
    expect(calls.length, '(a) requests sent while waiting').toBe(1);
    await expect(page.getByTestId('summary-loading')).toBeVisible();
    releaseFirst();
    await expect(page.getByTestId('summary-content')).toContainText('첫 요청 결과');

    // (b) the result stays put while more sentences arrive.
    await enterTextModeAndSend(page, '결과 보는 중 하나');
    await expect(page.getByTestId('summary-content')).toContainText('첫 요청 결과');
    expect(calls.length, '(b) requests after the result').toBe(1);

    // (c) "다시 요약" requests once with the latest conversation.
    let releaseRegen!: () => void;
    const regenGate = new Promise<void>((resolve) => { releaseRegen = resolve; });
    behavior = async (_body, route) => {
        await regenGate;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ summary: '## 📝 요약\n- 다시 요약 결과' }) });
    };
    await page.getByTestId('summary-regenerate').click();
    await expect(page.getByTestId('summary-loading')).toBeVisible();
    await expect.poll(() => calls.length).toBe(2);
    expect(calls[1].history).toContain('결과 보는 중 하나');
    releaseRegen();
    await expect(page.getByTestId('summary-content')).toContainText('다시 요약 결과');

    // (d) close and reopen: one request for the changed conversation.
    await page.keyboard.press('Escape');
    await expect(summaryDialog(page)).toHaveCount(0);
    await enterTextModeAndSend(page, '재열기 앞 문장');
    behavior = async (_body, route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ summary: '## 📝 요약\n- 재열기 결과' }) });
    };
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-content')).toContainText('재열기 결과');
    await expect.poll(() => calls.length).toBe(3);
    expect(calls[2].history).toContain('재열기 앞 문장');
});

test('실패·429 안내·다시 시도를 결과와 분리하고 실패는 기억하지 않는다', async ({ page }) => {
    await seedAndOpen(page);
    let attempt = 0;
    const calls = await stubApis(page, async (_body, route) => {
        attempt += 1;
        if (attempt === 1) {
            await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'boom' }) });
            return;
        }
        if (attempt === 2) {
            await route.fulfill({
                status: 429, contentType: 'application/json',
                body: JSON.stringify({ error: 'AI 기능 사용량이 일시적으로 제한에 도달했습니다. 잠시 후 다시 시도해 주세요.' }),
            });
            return;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ summary: SAMPLE_MARKDOWN }) });
    });

    // Generic failure: message + retry, no copy/save.
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-error')).toBeVisible();
    await expect(page.getByTestId('summary-error')).toContainText('요약에 실패했습니다. 잠시 후 다시 시도해 주세요.');
    await expect(page.getByTestId('summary-retry')).toBeVisible();
    await expect(page.getByTestId('summary-copy')).toHaveCount(0);
    await expect(page.getByTestId('summary-save')).toHaveCount(0);
    await expect.poll(() => calls.length).toBe(1);
    const retryBox = await page.getByTestId('summary-retry').boundingBox();
    expect(retryBox!.height).toBeGreaterThanOrEqual(44);

    // Failures are not cached: reopening sends a new request and shows the 429 guidance.
    await page.getByTestId('summary-close').click();
    await expect(summaryDialog(page)).toHaveCount(0);
    await summarizeButton(page).click();
    await expect(page.getByTestId('summary-error')).toContainText('AI 기능 사용량이 일시적으로 제한에 도달했습니다. 잠시 후 다시 시도해 주세요.');
    await expect.poll(() => calls.length).toBe(2);
    await expect(page.getByTestId('summary-copy')).toHaveCount(0);
    await expect(page.getByTestId('summary-save')).toHaveCount(0);

    // Retry succeeds and restores the result actions.
    await page.getByTestId('summary-retry').click();
    await expect(page.getByTestId('summary-content')).toBeVisible();
    await expect.poll(() => calls.length).toBe(3);
    await expect(page.getByTestId('summary-copy')).toBeVisible();
    await expect(page.getByTestId('summary-save')).toBeVisible();
    await expect(page.getByTestId('summary-error')).toHaveCount(0);

    // Copy failure is announced through the toast system.
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText: () => Promise.reject(new Error('denied')) },
        });
    });
    await page.getByTestId('summary-copy').click();
    await expect(page.getByText('복사에 실패했습니다. 직접 선택해 복사해 주세요.')).toBeVisible();
});

function buildLongSummary(): string {
    const bullets = Array.from({ length: 28 }, (_, index) => `- ${index + 1}번째 핵심 내용은 **중요한** 설명을 담고 있습니다.`);
    const topics = Array.from({ length: 10 }, (_, index) => `${index + 1}. 주제 ${index + 1}`);
    return [
        '## 📝 요약',
        ...bullets,
        '',
        '## 💡 핵심 주제',
        ...topics,
        '',
        '마지막 문단은 창 안에서만 스크롤됩니다.',
    ].join('\n');
}

async function auditDialogText(page: Page) {
    return await page.evaluate(() => {
        const root = document.querySelector('[data-testid="summary-modal"]') as HTMLElement | null;
        if (!root) return { small: ['모달 없음'], contrast: ['모달 없음'], checked: 0 };
        const canvas = document.createElement('canvas');
        canvas.width = 1; canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        const parseColor = (css: string): [number, number, number, number] => {
            if (!css) return [0, 0, 0, 0];
            if (css === 'transparent') return [0, 0, 0, 0];
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = '#000000';
            ctx.fillStyle = css;
            ctx.fillRect(0, 0, 1, 1);
            const d = ctx.getImageData(0, 0, 1, 1).data;
            return [d[0], d[1], d[2], d[3] / 255];
        };
        const over = (fg: number[], bg: number[]): [number, number, number, number] => {
            const a = fg[3];
            return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
        };
        const lum = (rgb: number[]) => {
            const conv = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
            return 0.2126 * conv(rgb[0]) + 0.7152 * conv(rgb[1]) + 0.0722 * conv(rgb[2]);
        };
        const ratio = (a: number[], b: number[]) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
        const gradientColor = (image: string) => {
            if (!image || image === 'none') return null;
            const m = image.match(/(rgba?\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)|color\([^)]*\)|#[0-9a-fA-F]{3,8})/);
            return m ? parseColor(m[1]) : null;
        };
        const backgroundFor = (el: Element) => {
            const chain: Element[] = [];
            let n: Element | null = el;
            while (n) { chain.push(n); n = n.parentElement; }
            chain.reverse();
            let bg: [number, number, number, number] = [255, 255, 255, 1];
            for (const node of chain) {
                const cs = getComputedStyle(node);
                const bc = parseColor(cs.backgroundColor);
                if (bc[3] > 0) bg = over(bc, bg);
                const gc = gradientColor(cs.backgroundImage);
                if (gc && gc[3] > 0) bg = over(gc, bg);
            }
            return bg;
        };
        const opacityFor = (el: Element) => {
            let op = 1;
            let n: Element | null = el;
            while (n) { const v = parseFloat(getComputedStyle(n).opacity); if (Number.isFinite(v)) op *= v; n = n.parentElement; }
            return op;
        };
        const visible = (el: Element) => {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
            if (parseFloat(cs.opacity) === 0) return false;
            if (el.closest('[aria-hidden="true"], svg')) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
        };
        const small: string[] = [];
        const contrast: string[] = [];
        let checked = 0;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
            const el = node.parentElement;
            const text = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
            if (!el || !text) continue;
            if (!visible(el)) continue;
            if (/^[\p{Extended_Pictographic}\p{Emoji_Component}\uFE0F\u200D\s]+$/u.test(text)) continue;
            checked += 1;
            const cs = getComputedStyle(el);
            const fs = parseFloat(cs.fontSize);
            if (fs < 11.99) small.push(`${fs}px "${text.slice(0, 40)}"`);
            const bg = backgroundFor(el);
            const fgRaw = parseColor(cs.color);
            const op = opacityFor(el);
            const fg = over([fgRaw[0], fgRaw[1], fgRaw[2], fgRaw[3] * op], bg);
            const cr = ratio(fg, bg);
            if (cr < 4.5 - 0.001) contrast.push(`${cr.toFixed(2)}:1 "${text.slice(0, 40)}"`);
        }
        return { checked, small, contrast };
    });
}

test('390과 1024에서 글자·대비·단추 높이·스크롤·넘침을 지킨다', async ({ browser }) => {
    const longSummary = buildLongSummary();
    for (const viewport of [{ width: 390, height: 844 }, { width: 1024, height: 768 }]) {
        const context: BrowserContext = await browser.newContext({ baseURL: BASE_URL, serviceWorkers: 'block', viewport, deviceScaleFactor: 1 });
        const page = await context.newPage();
        try {
            await context.addInitScript(() => {
                const now = 1_800_000_000_000;
                localStorage.clear();
                localStorage.setItem('global_class_ui_lang', 'ko');
                localStorage.setItem('global_class_settings', JSON.stringify({
                    driveBackupMode: 'manual', audioCacheEnabled: true, recordOriginalEnabled: true, interviewTargets: ['ko', 'en'],
                }));
                localStorage.setItem('global_classroom_sessions', JSON.stringify([{
                    id: 'local_design_1', createdAt: now, updatedAt: now, title: '디자인 시험',
                    items: [
                        { id: 'd1', original: 'Good morning, everyone.', translated: '좋은 아침입니다.', isTranslating: false, timestamp: now },
                        { id: 'd2', original: '오늘은 날씨를 이야기합니다.', translated: 'We talk about the weather today.', isTranslating: false, timestamp: now + 1000 },
                    ],
                }]));
            });
            await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
            await page.route('**/auth/me', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ authenticated: false }) }));
            await page.route('**/api/**', async (route) => {
                const url = new URL(route.request().url());
                if (url.pathname.endsWith('/api/summarize')) {
                    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ summary: longSummary }) });
                }
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
            });
            await page.goto(BASE_URL + '/', { waitUntil: 'domcontentloaded' });
            await summarizeButton(page).waitFor({ state: 'visible', timeout: 10000 });
            await summarizeButton(page).click();
            const dialog = page.getByTestId('summary-modal');
            await expect(page.getByTestId('summary-content')).toBeVisible();

            const layout = await page.evaluate(() => {
                const modal = document.querySelector('[data-testid="summary-modal"]') as HTMLElement;
                const body = document.querySelector('[data-testid="summary-body"]') as HTMLElement;
                const footer = document.querySelector('[data-testid="summary-footer"]') as HTMLElement;
                const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; };
                const buttons = Array.from(footer.querySelectorAll('button')).map((button) => {
                    const range = document.createRange();
                    range.selectNodeContents(button);
                    return {
                        testid: button.getAttribute('data-testid') || button.textContent?.trim(),
                        ...rect(button),
                        textRects: range.getClientRects().length,
                        afterScrollVisible: false,
                    };
                });
                const close = rect(document.querySelector('[data-testid="summary-close"]') as Element);
                // Scroll the summary body to the bottom: footer buttons must stay put and visible.
                body.scrollTop = body.scrollHeight;
                const footerAfterScroll = rect(footer);
                for (const button of buttons) {
                    const el = footer.querySelector(`[data-testid="${button.testid}"]`) || Array.from(footer.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === button.testid);
                    if (el) {
                        const r = el.getBoundingClientRect();
                        button.afterScrollVisible = r.top >= 0 && r.bottom <= window.innerHeight && r.top >= footerAfterScroll.top - 1 && r.bottom <= footerAfterScroll.bottom + 1;
                    }
                }
                const modalStyle = getComputedStyle(modal);
                return {
                    viewport: { width: window.innerWidth, height: window.innerHeight },
                    modal: rect(modal),
                    body: { ...rect(body), scrollHeight: body.scrollHeight, clientHeight: body.clientHeight, overflowY: getComputedStyle(body).overflowY },
                    footer: rect(footer),
                    footerAfterScroll,
                    buttons,
                    close,
                    docOverflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth,
                    modalOverflow: modal.scrollWidth - modal.clientWidth,
                    modalScrolls: modal.scrollHeight > modal.clientHeight + 1,
                    modalRadius: modalStyle.borderRadius,
                };
            });

            expect(layout.docOverflow, `${viewport.width}: document overflow`).toBeLessThanOrEqual(0);
            expect(layout.modalOverflow, `${viewport.width}: modal overflow`).toBeLessThanOrEqual(0);
            expect(layout.modal.top, `${viewport.width}: modal top`).toBeGreaterThanOrEqual(0);
            expect(layout.modal.bottom, `${viewport.width}: modal bottom`).toBeLessThanOrEqual(viewport.height);
            expect(layout.body.overflowY, `${viewport.width}: body scroll`).toBe('auto');
            expect(layout.body.scrollHeight, `${viewport.width}: long summary scrolls inside body`).toBeGreaterThan(layout.body.clientHeight);
            expect(layout.footer.bottom, `${viewport.width}: footer stays inside viewport after body scroll`).toBeLessThanOrEqual(viewport.height);
            expect(layout.footerAfterScroll.bottom, `${viewport.width}: footer fixed while body scrolls`).toBeCloseTo(layout.footer.bottom, 0);
            expect(layout.close.height, `${viewport.width}: close button height`).toBeGreaterThanOrEqual(44);
            expect(layout.close.right, `${viewport.width}: close button inside modal`).toBeLessThanOrEqual(layout.modal.right);

            expect(layout.buttons.map((button) => button.testid)).toEqual(['summary-regenerate', 'summary-copy', 'summary-save', expect.any(String)]);
            for (const button of layout.buttons) {
                expect(button.height, `${viewport.width} ${button.testid} height`).toBeGreaterThanOrEqual(44);
                expect(button.width, `${viewport.width} ${button.testid} width`).toBeGreaterThan(button.height);
                expect(button.left, `${viewport.width} ${button.testid} left`).toBeGreaterThanOrEqual(layout.modal.left);
                expect(button.right, `${viewport.width} ${button.testid} right`).toBeLessThanOrEqual(layout.modal.right + 1);
                expect(button.textRects, `${viewport.width} ${button.testid} single line`).toBe(1);
                expect(button.afterScrollVisible, `${viewport.width} ${button.testid} visible after scroll`).toBe(true);
            }

            const audit = await auditDialogText(page);
            expect(audit.checked).toBeGreaterThan(10);
            expect(audit.small, `${viewport.width}: dialog text under 12px`).toEqual([]);
            expect(audit.contrast, `${viewport.width}: dialog text under 4.5:1`).toEqual([]);

            // Top close button and a footer button are keyboard/click reachable while scrolled.
            await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
        } finally {
            await context.close();
        }
    }
});
