import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

// #153: the transcription page speaks to end users: account/key controls only for a
// server-confirmed administrator, no build-time notes, plain Korean wording, a real
// drop zone for the file tab, an honest header status, and the same export formats.

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5180';

type Role = 'out' | 'member' | 'admin' | 'unavailable' | 'network-fail' | 'admin-delayed';

const MEMBER = { ref: '0123456789ab', name: 'Kim Minseo', picture: '', email: 'member@example.test', emailVerified: true };
const WORDS_RESPONSE = {
  text: '안녕하세요 반갑습니다',
  words: [
    { speaker: 'spk_1', text: '안녕하세요', start: 0.4, end: 1.2 },
    { speaker: 'spk_1', text: '반갑습니다', start: 1.3, end: 2.0 },
  ],
};

type SetupOptions = {
    role: Role;
    accounts?: Record<string, boolean>;
    transcribeFile?: (route: import('@playwright/test').Route) => Promise<void> | void;
    liveToken?: (route: import('@playwright/test').Route) => Promise<void> | void;
    signedIn?: boolean;
};

async function openTranscribe(browser: Browser, options: SetupOptions) {
    const context: BrowserContext = await browser.newContext({ baseURL: BASE_URL, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const state = { accountsCalls: 0, fileCalls: 0, accountsBody: JSON.stringify({ accounts: options.accounts || { '1': true, '2': false }, defaultAccount: '1' }) };
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
    await page.route('**/auth/me', async (route) => {
        if (options.role === 'out') return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ authenticated: false }) });
        if (options.role === 'member') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ authenticated: true, isAdmin: false, user: MEMBER }) });
        if (options.role === 'unavailable') return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'unavailable' }) });
        if (options.role === 'network-fail') return route.abort();
        if (options.role === 'admin-delayed') await new Promise((resolve) => setTimeout(resolve, 1500));
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ authenticated: true, isAdmin: true, user: MEMBER }) });
    });
    await page.route('**/api/transcribe-accounts', (route) => {
        state.accountsCalls += 1;
        return route.fulfill({ status: 200, contentType: 'application/json', body: state.accountsBody });
    });
    await page.route('**/api/transcribe-file', async (route) => {
        state.fileCalls += 1;
        if (options.transcribeFile) return options.transcribeFile(route);
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(WORDS_RESPONSE) });
    });
    await page.route('**/api/live-token', (route) => (options.liveToken ? options.liveToken(route) : route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '연결할 수 없습니다.' }) })));
    await page.goto('/transcribe', { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'AI 받아쓰기' }).waitFor({ state: 'visible', timeout: 15000 });
    if (options.role === 'admin') {
        await expect(page.getByRole('group', { name: '받아쓰기 계정 선택' })).toBeVisible({ timeout: 5000 });
    }
    return { context, page, state };
}

const accountGroup = (page: Page) => page.getByRole('group', { name: '받아쓰기 계정 선택' });
const dropzone = (page: Page) => page.getByTestId('transcribe-dropzone');
const selectedFile = (page: Page) => page.getByTestId('selected-file');
const startButton = (page: Page) => page.getByRole('button', { name: '받아쓰기 시작', exact: true });
const statusPill = (page: Page) => page.getByTestId('transcribe-status');

async function chooseViaInput(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
    await page.locator('input[type="file"]').setInputFiles(file);
}

const AUDIO_BUFFER = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00]);

async function dropFile(page: Page, name: string, type: string, size = 4) {
    const handle = await page.evaluateHandle(({ fileName, fileType, byteCount }) => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(byteCount)], fileName, { type: fileType }));
        return dt;
    }, { fileName: name, fileType: type, byteCount: size });
    await page.getByTestId('transcribe-file-panel').dispatchEvent('drop', { dataTransfer: handle });
}

async function downloadText(page: Page, name: string) {
    const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name, exact: true }).click(),
    ]);
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return { fileName: download.suggestedFilename(), text: Buffer.concat(chunks).toString('utf8') };
}

// ---------------------------------------------------------------------------------------
// 1. Show / hide by role
// ---------------------------------------------------------------------------------------

test('로그인 안 함·일반 회원에게는 계정 줄과 JSON 이 없고, 관리자에게만 보인다', async ({ browser }) => {
    // Signed out
    const out = await openTranscribe(browser, { role: 'out' });
    await expect(out.page.getByRole('heading', { name: 'AI 받아쓰기' })).toBeVisible();
    await expect(accountGroup(out.page)).toHaveCount(0);
    await expect(out.page.getByText('받아쓰기 계정')).toHaveCount(0);
    await expect(out.page.getByRole('button', { name: '연결 상태 확인' })).toHaveCount(0);
    await expect(out.page.getByRole('button', { name: 'JSON', exact: true })).toHaveCount(0);
    expect(out.state.accountsCalls, 'signed-out still asks /api/transcribe-accounts as before').toBeGreaterThanOrEqual(1);
    await out.context.close();

    // Normal member
    const member = await openTranscribe(browser, { role: 'member' });
    await expect(accountGroup(member.page)).toHaveCount(0);
    await expect(member.page.getByRole('button', { name: '연결 상태 확인' })).toHaveCount(0);
    await expect(member.page.getByText('오늘 파일 받아쓰기 시도')).toHaveCount(0);
    await expect(member.page.getByRole('button', { name: 'JSON', exact: true })).toHaveCount(0);
    expect(member.state.accountsCalls).toBeGreaterThanOrEqual(1);
    await member.context.close();

    // Administrator
    const admin = await openTranscribe(browser, { role: 'admin' });
    await expect(accountGroup(admin.page)).toBeVisible();
    await expect(admin.page.getByRole('button', { name: /계정 1/ })).toBeVisible();
    await expect(admin.page.getByRole('button', { name: /계정 2/ })).toBeVisible();
    await expect(admin.page.getByRole('button', { name: '연결 상태 확인' })).toBeVisible();
    await expect(admin.page.getByText('계정 2는 키를 등록한 후 사용할 수 있습니다.')).toBeVisible();
    await expect(admin.page.getByText('오늘 파일 받아쓰기 시도')).toBeVisible();
    // Admin wording no longer names the old servers.
    const adminText = await admin.page.locator('body').innerText();
    expect(adminText).not.toMatch(/Netlify|Google|Gemini/);
    await admin.context.close();
});

test('/auth/me 가 확인 중이거나 실패하면 계정 줄은 보이지 않는다', async ({ browser }) => {
    // While the server answer is still pending, an administrator is not known yet.
    const delayedCtx = await browser.newContext({ baseURL: BASE_URL, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const delayed = await delayedCtx.newPage();
    await delayed.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
    await delayed.route('**/auth/me', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ authenticated: true, isAdmin: true, user: MEMBER }) });
    });
    await delayed.route('**/api/transcribe-accounts', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ accounts: { '1': true, '2': false }, defaultAccount: '1' }) }));
    await delayed.goto('/transcribe', { waitUntil: 'domcontentloaded' });
    await delayed.getByRole('heading', { name: 'AI 받아쓰기' }).waitFor({ state: 'visible', timeout: 15000 });
    await expect(accountGroup(delayed)).toHaveCount(0); // not known yet
    await expect(delayed.getByRole('button', { name: '연결 상태 확인' })).toHaveCount(0);
    await expect(accountGroup(delayed)).toBeVisible({ timeout: 5000 }); // appears once the server says admin
    await delayedCtx.close();

    // Failed /auth/me answers hide the controls (503 and a network failure).
    for (const role of ['unavailable', 'network-fail'] as const) {
        const failed = await openTranscribe(browser, { role });
        await failed.page.waitForTimeout(600);
        await expect(accountGroup(failed.page), `${role}: account group`).toHaveCount(0);
        await expect(failed.page.getByRole('button', { name: '연결 상태 확인' }), `${role}: refresh button`).toHaveCount(0);
        await expect(failed.page.getByText('받아쓰기 계정'), `${role}: account label`).toHaveCount(0);
        await failed.context.close();
    }
});

test('일반 회원 화면 글자에 만드는 사람용 안내와 옛 이름이 없다', async ({ browser }) => {
    const { context, page } = await openTranscribe(browser, { role: 'member' });
    const text = await page.locator('body').innerText();
    for (const banned of ['Google', 'Gemini', 'Netlify', 'API', '계정 1', '계정 2', 'Clean Verbatim', '전사', '자동 재연결', '구현되지 않았', '연결 0회', '연결 횟수']) {
        expect(text, `member text must not contain "${banned}"`).not.toContain(banned);
    }
    for (const wanted of ['AI 받아쓰기', '실시간 받아쓰기', '파일 받아쓰기', '녹음 시간', '누적 녹음', '받아쓰기 시작', '받아쓰기 결과']) {
        expect(text, `member text must contain "${wanted}"`).toContain(wanted);
    }
    expect(text).toContain('AI가 받아 적은 글이라 틀린 곳이 있을 수 있습니다. 중요한 내용은 소리를 들으며 확인하세요.');
    // The live card carries only the recording time lines.
    expect(text).toMatch(/녹음 시간\s*\n00:00\.0 \/ 10:00\s*\n누적 녹음 00:00\.0/);
    await expect(statusPill(page)).toHaveText('준비됨');
    await context.close();
});

test('관리자 계정 줄: 계정 2는 키가 등록되지 않았다고 안내하고, 연결 상태 확인 뒤 계정 2로 보낸다', async ({ browser }) => {
    let twoEnabled = false;
    let sentAccount = '';
    const context = await browser.newContext({ baseURL: BASE_URL, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
    await page.route('**/auth/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ authenticated: true, isAdmin: true, user: MEMBER }) }));
    await page.route('**/api/transcribe-accounts', (route) => route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ accounts: { '1': true, '2': twoEnabled }, defaultAccount: '1' }),
    }));
    await page.route('**/api/transcribe-file', async (route) => {
        const raw = route.request().postDataBuffer()?.toString('latin1') || '';
        sentAccount = /name="account"\r\n\r\n2\r\n/.test(raw) ? '2' : /name="account"\r\n\r\n1\r\n/.test(raw) ? '1' : 'wrong';
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(WORDS_RESPONSE) });
    });
    await page.goto('/transcribe', { waitUntil: 'domcontentloaded' });
    await expect(accountGroup(page)).toBeVisible();
    const one = page.getByRole('button', { name: /계정 1/ });
    const two = page.getByRole('button', { name: /계정 2/ });
    await expect(one).toHaveAttribute('aria-pressed', 'true');
    await expect(two).toBeDisabled();
    await expect(two).toContainText('미연결');
    await expect(two).toHaveAttribute('title', '키가 등록되지 않았습니다');

    twoEnabled = true;
    await page.getByRole('button', { name: '연결 상태 확인' }).click();
    await expect(two).toBeEnabled();
    await page.getByRole('button', { name: '연결 상태 확인' }).click(); // second refresh reflects the new state
    await expect(two).toBeEnabled();
    await two.click();
    await expect(two).toHaveAttribute('aria-pressed', 'true');
    await expect(one).toHaveAttribute('aria-pressed', 'false');

    await chooseViaInput(page, { name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await startButton(page).click();
    await expect(page.getByRole('textbox', { name: '받아쓰기 구간 1' })).toBeVisible();
    expect(sentAccount).toBe('2');
    await context.close();
});

test('관리자가 아니면 계정 1로 보내고, 계정 1을 쓸 수 없으면 시작 단추가 잠긴다', async ({ browser }) => {
    let sentAccount = '';
    const { context, page } = await openTranscribe(browser, {
        role: 'member',
        accounts: { '1': true, '2': true },
        transcribeFile: async (route) => {
            const raw = route.request().postDataBuffer()?.toString('latin1') || '';
            sentAccount = /name="account"\r\n\r\n1\r\n/.test(raw) ? '1' : /name="account"\r\n\r\n2\r\n/.test(raw) ? '2' : 'wrong';
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(WORDS_RESPONSE) });
        },
    });
    await chooseViaInput(page, { name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await startButton(page).click();
    await expect(page.getByRole('textbox', { name: '받아쓰기 구간 1' })).toBeVisible();
    expect(sentAccount).toBe('1');
    await context.close();

    // Account 1 unavailable: a member cannot pick account 2, so the start button stays disabled.
    const blocked = await openTranscribe(browser, { role: 'member', accounts: { '1': false, '2': true } });
    await chooseViaInput(blocked.page, { name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await expect(selectedFile(blocked.page)).toBeVisible();
    await expect(startButton(blocked.page)).toBeDisabled();
    await blocked.context.close();
});

// ---------------------------------------------------------------------------------------
// 2. File choosing: click, drag & drop, keyboard, validation
// ---------------------------------------------------------------------------------------

test('눌러서 파일을 고르면 이름·크기·다른 파일 고르기가 보이고 시작할 수 있다', async ({ browser }) => {
    const { context, page } = await openTranscribe(browser, { role: 'member' });
    await expect(dropzone(page)).toBeVisible();
    await expect(startButton(page)).toBeDisabled();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), dropzone(page).click()]);
    await chooser.setFiles({ name: 'lesson.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(2048, 1) });
    await expect(selectedFile(page)).toBeVisible();
    await expect(page.getByTestId('selected-file-name')).toHaveText('lesson.mp3');
    await expect(selectedFile(page)).toContainText('2KB');
    await expect(page.getByRole('button', { name: '다른 파일 고르기' })).toBeVisible();
    await expect(dropzone(page)).toHaveCount(0);
    await expect(startButton(page)).toBeEnabled();

    // "다른 파일 고르기" opens the picker again and swaps the file.
    const [chooser2] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '다른 파일 고르기' }).click()]);
    await chooser2.setFiles({ name: 'second.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(4096, 1) });
    await expect(page.getByTestId('selected-file-name')).toHaveText('second.wav');
    await context.close();
});

test('끌어다 놓기로도 파일을 고른다', async ({ browser }) => {
    const { context, page } = await openTranscribe(browser, { role: 'member' });
    await dropFile(page, 'dropped.webm', 'audio/webm', 1024);
    await expect(selectedFile(page)).toBeVisible();
    await expect(page.getByTestId('selected-file-name')).toHaveText('dropped.webm');
    await expect(selectedFile(page)).toContainText('1KB');
    await expect(startButton(page)).toBeEnabled();
    await context.close();
});

test('4MB를 넘거나 소리 파일이 아니면 보내기 전에 바로 알린다', async ({ browser }) => {
    const { context, page, state } = await openTranscribe(browser, { role: 'member' });
    const alert = page.getByRole('alert');

    // Over 4MB
    await chooseViaInput(page, { name: 'huge.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(4 * 1024 * 1024 + 1, 1) });
    await expect(alert).toContainText('파일이 너무 큽니다. 4MB 이하의 소리 파일을 골라 주세요.');
    await expect(selectedFile(page)).toHaveCount(0);
    await expect(startButton(page)).toBeDisabled();
    expect(state.fileCalls, 'too-large file must not be sent').toBe(0);

    // Not an audio file
    await chooseViaInput(page, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await expect(alert).toContainText('소리 파일이 아닙니다. MP3, WAV, WebM, M4A 파일을 골라 주세요.');
    await expect(selectedFile(page)).toHaveCount(0);
    await expect(startButton(page)).toBeDisabled();
    expect(state.fileCalls).toBe(0);

    // Dropped, over 4MB text file: still refused before sending
    await dropFile(page, 'big.mp3', 'audio/mpeg', 4 * 1024 * 1024 + 1);
    await expect(alert).toContainText('파일이 너무 큽니다');
    expect(state.fileCalls).toBe(0);

    // A good file clears the message and enables the start button
    await chooseViaInput(page, { name: 'ok.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await expect(selectedFile(page)).toBeVisible();
    await expect(alert).toHaveCount(0);
    await expect(startButton(page)).toBeEnabled();
    expect(state.fileCalls).toBe(0);
    await context.close();
});

test('키보드로도 파일을 고른다 (기본 input 은 화면 낭독기용으로 남는다)', async ({ browser }) => {
    const { context, page } = await openTranscribe(browser, { role: 'member' });
    // The native input stays in the page with a readable name.
    const native = page.getByLabel('받아쓰기할 소리 파일 고르기');
    await expect(native).toHaveCount(1);
    await expect(native).not.toHaveAttribute('aria-hidden', 'true');

    // Subscribe before tabbing: enabling the browser's file chooser interception
    // is asynchronous and must not race the Enter key.
    let chooserCount = 0;
    page.on('filechooser', () => { chooserCount += 1; });
    const originalInput = await native.elementHandle();
    await page.locator('body').click({ position: { x: 2, y: 2 } });
    let reached = false;
    for (let i = 0; i < 40; i += 1) {
        await page.keyboard.press('Tab');
        const isDropzone = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'transcribe-dropzone');
        if (isDropzone) { reached = true; break; }
    }
    expect(reached, 'Tab reaches the drop zone button').toBe(true);
    await expect(dropzone(page)).toBeFocused();
    expect(chooserCount, 'No file chooser before Enter').toBe(0);
    const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.keyboard.press('Enter'),
    ]);
    expect(await chooser.element().evaluate((input, original) => input === original, originalInput)).toBe(true);
    await chooser.setFiles({ name: 'keyboard.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await expect(page.getByTestId('selected-file-name')).toHaveText('keyboard.mp3');
    expect(chooserCount, 'Enter opens exactly one file chooser').toBe(1);
    await context.close();
});

// ---------------------------------------------------------------------------------------
// 3. Processing, header status, errors
// ---------------------------------------------------------------------------------------

test('처리 중에는 돌아가는 표시와 "받아 적는 중입니다"가 보이고 파일을 바꿀 수 없다', async ({ browser }) => {
    let release: () => void = () => { };
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { context, page } = await openTranscribe(browser, {
        role: 'member',
        transcribeFile: async (route) => {
            await gate;
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(WORDS_RESPONSE) });
        },
    });
    await chooseViaInput(page, { name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await startButton(page).click();

    const processing = page.getByTestId('transcribe-processing');
    await expect(processing).toBeVisible();
    await expect(processing).toContainText('받아 적는 중입니다');
    const spinner = processing.locator('.animate-spin');
    await expect(spinner).toHaveCount(1);
    await expect(spinner).toBeVisible();
    await expect(statusPill(page)).toHaveText('처리 중');
    const processingText = await processing.innerText();
    expect(processingText, 'no time estimate numbers').not.toMatch(/\d/);

    // Cannot swap the file while it is being transcribed.
    await expect(page.getByRole('button', { name: '다른 파일 고르기' })).toBeDisabled();
    await expect(startButton(page)).toBeDisabled();
    await dropFile(page, 'replacement.wav', 'audio/wav', 64);
    await expect(page.getByTestId('selected-file-name')).toHaveText('sample.mp3');

    release();
    await expect(page.getByRole('textbox', { name: '받아쓰기 구간 1' })).toHaveValue('안녕하세요 반갑습니다');
    await expect(processing).toHaveCount(0);
    await expect(statusPill(page)).toHaveText('준비됨');
    await expect(page.getByRole('button', { name: '다른 파일 고르기' })).toBeEnabled();
    await context.close();
});

test('머리줄 상태 표시가 준비됨 → 오류 → 준비됨, 그리고 실시간 연결 중·오류를 보여 준다', async ({ browser }) => {
    // File request error -> error pill + server message kept as-is
    const serverError = '파일 전사는 현재 4MB 이하로 제한됩니다.';
    let fail = true;
    const { context, page } = await openTranscribe(browser, {
        role: 'member',
        transcribeFile: async (route) => {
            if (fail) {
                await route.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: serverError }) });
            } else {
                await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(WORDS_RESPONSE) });
            }
        },
    });
    await expect(statusPill(page)).toHaveText('준비됨');
    await chooseViaInput(page, { name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await startButton(page).click();
    await expect(page.getByRole('alert')).toHaveText('파일이 너무 큽니다. 4MB 이하의 소리 파일을 골라 주세요.');
    await expect(page.getByRole('alert')).not.toContainText(serverError);
    await expect(statusPill(page)).toHaveText('오류');
    fail = false;
    await chooseViaInput(page, { name: 'sample2.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await expect(statusPill(page)).toHaveText('준비됨');
    await context.close();

    // Live start: fake microphone pieces + a slow token answer -> 연결 중 -> 오류
    const liveCtx = await browser.newContext({ baseURL: BASE_URL, serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const livePage = await liveCtx.newPage();
    await livePage.addInitScript(() => {
        class FakeAudioContext {
            state = 'running';
            destination = { connect: () => { }, disconnect: () => { } };
            createMediaStreamSource() { return { connect: () => { }, disconnect: () => { } }; }
            createScriptProcessor() { return { connect: () => { }, disconnect: () => { }, onaudioprocess: null }; }
            resume() { return Promise.resolve(); }
            close() { return Promise.resolve(); }
        }
        (window as any).AudioContext = FakeAudioContext;
        (window as any).MediaRecorder = class {
            static isTypeSupported() { return true; }
            state = 'inactive';
            onstop: any = null;
            start() { this.state = 'recording'; }
            stop() { this.state = 'inactive'; this.onstop?.(); }
        };
        const track = { stop: () => { } };
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
    });
    await livePage.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
    await livePage.route('**/auth/me', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ authenticated: false }) }));
    await livePage.route('**/api/transcribe-accounts', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ accounts: { '1': true, '2': false }, defaultAccount: '1' }) }));
    await livePage.route('**/api/live-token', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'private upstream error' }) });
    });
    await livePage.goto('/transcribe', { waitUntil: 'domcontentloaded' });
    await livePage.getByRole('tab', { name: '실시간 받아쓰기' }).click();
    await livePage.getByRole('button', { name: '받아쓰기 시작', exact: true }).click();
    await expect(statusPill(livePage)).toHaveText('연결 중', { timeout: 5000 });
    await expect(statusPill(livePage)).toHaveText('오류', { timeout: 6000 });
    await expect(livePage.getByRole('alert')).toHaveText('지금은 연결할 수 없습니다. 관리자에게 받아쓰기 설정을 확인해 달라고 요청하세요.');
    await expect(livePage.getByRole('alert')).not.toContainText('private upstream');
    await liveCtx.close();
});

// ---------------------------------------------------------------------------------------
// 4. Results, editing, downloads (format unchanged)
// ---------------------------------------------------------------------------------------

test('결과를 고치고 내려받으면 고치기 전과 같은 형식이고, JSON 은 관리자에게만 있다', async ({ browser }) => {
    const member = await openTranscribe(browser, { role: 'member' });
    await expect(member.page.getByText('마이크로 받아쓰기를 시작하거나 파일을 올리면 결과가 표시됩니다.')).toBeVisible();
    await chooseViaInput(member.page, { name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await startButton(member.page).click();
    const textarea = member.page.getByRole('textbox', { name: '받아쓰기 구간 1' });
    await expect(textarea).toHaveValue('안녕하세요 반갑습니다');
    const speaker = member.page.getByRole('textbox', { name: '말한 사람 1' });
    await expect(speaker).toHaveValue('spk_1');
    await expect(member.page.getByRole('heading', { name: /받아쓰기 결과/ })).toContainText('(1구간)');
    await expect(member.page.getByRole('button', { name: 'JSON', exact: true })).toHaveCount(0);

    await textarea.fill('수정한 문장');
    await speaker.fill('선생님');

    const timed = await downloadText(member.page, '시간 넣은 글');
    expect(timed.fileName).toBe('transcript-timed.txt');
    expect(timed.text).toBe('[00:00.4 - 00:02.0] 선생님: 수정한 문장');

    const draft = await downloadText(member.page, '말한 사람별 글');
    expect(draft.fileName).toBe('transcript-draft.md');
    expect(draft.text).toBe('**선생님:** 수정한 문장');
    await member.context.close();

    // Administrator also gets JSON with the same keys and values as before.
    const admin = await openTranscribe(browser, { role: 'admin' });
    await chooseViaInput(admin.page, { name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await startButton(admin.page).click();
    const adminTextarea = admin.page.getByRole('textbox', { name: '받아쓰기 구간 1' });
    await expect(adminTextarea).toHaveValue('안녕하세요 반갑습니다');
    await adminTextarea.fill('수정한 문장');
    const json = await downloadText(admin.page, 'JSON');
    expect(json.fileName).toBe('transcript.json');
    const parsed = JSON.parse(json.text);
    expect(parsed.source).toBe('padiem-transcribe');
    expect(parsed.timestampPrecision).toBe('word offsets, model output (review required)');
    expect(parsed.words).toEqual(WORDS_RESPONSE.words);
    expect(parsed.text).toBe('안녕하세요 반갑습니다');
    expect(parsed.editedLines).toEqual([{ speaker: 'spk_1', text: '수정한 문장', start: 0.4, end: 2 }]);
    await admin.context.close();
});

test('말한 사람이 비어 있으면 "말한 사람 모름"으로 보이고, 실시간 줄 이름은 "실시간"이다', async ({ browser }) => {
    const { context, page } = await openTranscribe(browser, {
        role: 'member',
        transcribeFile: async (route) => {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: '받아쓴 글만 있음' }) });
        },
    });
    await chooseViaInput(page, { name: 'sample.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
    await startButton(page).click();
    await expect(page.getByRole('textbox', { name: '받아쓰기 구간 1' })).toHaveValue('받아쓴 글만 있음');
    await expect(page.getByRole('textbox', { name: '말한 사람 1' })).toHaveValue('말한 사람 모름');
    // The live tab explanation uses the easy wording.
    await page.getByRole('tab', { name: '실시간 받아쓰기' }).click();
    const livePanelText = await page.locator('main').innerText();
    expect(livePanelText).toContain('실시간 받아쓰기에는 말한 사람과 시간이 표시되지 않습니다.');
    expect(livePanelText).not.toContain('전사');
    await context.close();
});

// ---------------------------------------------------------------------------------------
// 5. Geometry: 360 / 390 / 1024 — no overflow, no clipping, no mid-word breaks, sizes
// ---------------------------------------------------------------------------------------

type Rect = { x: number; y: number; r: number; b: number; w: number; h: number };
type Audit = {
    vw: number;
    docOverflow: number;
    outside: string[];
    overlaps: string[];
    small: string[];
    broken: string[];
    smallButtons: string[];
};

async function auditLayout(page: Page): Promise<Audit> {
    return page.evaluate(() => {
        const round = (n: number) => Math.round(n * 100) / 100;
        const rectOf = (el: Element): Rect => { const b = el.getBoundingClientRect(); return { x: round(b.left), y: round(b.top), r: round(b.right), b: round(b.bottom), w: round(b.width), h: round(b.height) }; };
        const vw = window.innerWidth;
        const visible = (el: Element) => {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            const b = el.getBoundingClientRect();
            return b.width > 0 && b.height > 0;
        };
        const outside: string[] = [];
        const small: string[] = [];
        const broken: string[] = [];
        const smallButtons: string[] = [];
        const minButton = vw >= 1024 ? 36 : 44;

        // Every visible button must sit inside the screen and meet the height floor.
        for (const btn of Array.from(document.querySelectorAll('button'))) {
            if (!visible(btn)) continue;
            const name = (btn.getAttribute('aria-label') || btn.textContent || '').trim().slice(0, 30);
            const b = rectOf(btn);
            if (b.x < -0.5 || b.r > vw + 0.5) outside.push(`button:${name} [${b.x}..${b.r}]`);
            if (b.h < minButton - 0.01) smallButtons.push(`button:${name} ${b.h}px < ${minButton}px`);
        }

        // Text: inside the screen, at least 12px, and a word split over two lines is a break.
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const seen = new Set<Element>();
        let node: Node | null;
        while ((node = walker.nextNode())) {
            const text = (node.nodeValue || '').trim();
            const el = node.parentElement;
            if (!text || !el || seen.has(el)) continue;
            if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'OPTION'].includes(el.tagName)) continue;
            if (!visible(el)) continue;
            seen.add(el);
            const cs = getComputedStyle(el);
            if (parseFloat(cs.fontSize) < 11.99) small.push(`"${text.slice(0, 24)}" ${cs.fontSize}`);
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const r of Array.from(range.getClientRects())) {
                if (r.width === 0) continue;
                if (r.left < -0.5 || r.right > vw + 0.5) outside.push(`text:"${text.slice(0, 24)}" [${round(r.left)}..${round(r.right)}]`);
            }
            // words split on spaces; a hyphen is a legal break point. A word part shown on two line tops is broken.
            const raw = node.nodeValue || '';
            let cursor = 0;
            for (const word of text.split(/\s+/).filter(Boolean)) {
                const start = raw.indexOf(word, cursor);
                if (start < 0) continue;
                cursor = start + word.length;
                let offset = start;
                for (const part of word.split(/(?<=-)/)) {
                    const wordRange = document.createRange();
                    wordRange.setStart(node, offset);
                    wordRange.setEnd(node, offset + part.length);
                    const tops = new Set(Array.from(wordRange.getClientRects()).filter((r) => r.width > 0.5).map((r) => Math.round(r.top)));
                    if (tops.size > 1) broken.push(`${part} in "${text.slice(0, 30)}"`);
                    offset += part.length;
                }
            }
        }

        // Neighbouring buttons (and links) never overlap each other.
        const clickables = Array.from(document.querySelectorAll('button, a[href], [role="tab"]')).filter(visible);
        const overlaps: string[] = [];
        for (let i = 0; i < clickables.length; i += 1) {
            for (let j = i + 1; j < clickables.length; j += 1) {
                const a = clickables[i]; const b = clickables[j];
                if (a.contains(b) || b.contains(a)) continue;
                const ra = rectOf(a); const rb = rectOf(b);
                if (ra.x < rb.r - 0.01 && rb.x < ra.r - 0.01 && ra.y < rb.b - 0.01 && rb.y < ra.b - 0.01) {
                    overlaps.push(`${(a.textContent || a.getAttribute('aria-label') || '').trim().slice(0, 16)} x ${(b.textContent || b.getAttribute('aria-label') || '').trim().slice(0, 16)}`);
                }
            }
        }
        const docWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
        return { vw, docOverflow: docWidth - vw, outside, overlaps, small, broken, smallButtons };
    });
}

async function expectClean(page: Page, where: string) {
    const audit = await auditLayout(page);
    expect(audit.docOverflow, `${where}: document horizontal overflow ${audit.docOverflow}px`).toBeLessThanOrEqual(0);
    expect(audit.outside, `${where}: outside the screen: ${audit.outside.join('; ')}`).toEqual([]);
    expect(audit.overlaps, `${where}: overlapping neighbours: ${audit.overlaps.join('; ')}`).toEqual([]);
    expect(audit.small, `${where}: text under 12px: ${audit.small.join('; ')}`).toEqual([]);
    expect(audit.broken, `${where}: words split over lines: ${audit.broken.join('; ')}`).toEqual([]);
    expect(audit.smallButtons, `${where}: buttons too short: ${audit.smallButtons.join('; ')}`).toEqual([]);
}

for (const vp of [{ width: 360, height: 844 }, { width: 390, height: 844 }, { width: 1024, height: 768 }]) {
    test(`폭 ${vp.width}: 파일 탭(고르기 전·고른 뒤·처리 중·결과·오류), 실시간 탭, 관리자 화면이 화면 안에 깔끔하게 들어간다`, async ({ browser }) => {
        let release: () => void = () => { };
        const gate = new Promise<void>((resolve) => { release = resolve; });
        let mode: 'ok' | 'error' | 'hold' = 'hold';
        const context = await browser.newContext({ baseURL: BASE_URL, serviceWorkers: 'block', viewport: vp });
        const page = await context.newPage();
        await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => route.abort());
        await page.route('**/auth/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ authenticated: true, isAdmin: true, user: MEMBER }) }));
        await page.route('**/api/transcribe-accounts', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ accounts: { '1': true, '2': false }, defaultAccount: '1' }) }));
        await page.route('**/api/transcribe-file', async (route) => {
            if (mode === 'hold') { await gate; }
            if (mode === 'error') {
                await route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: '파일 전사에 실패했습니다. Google 모델 지원 여부와 파일 형식을 확인해 주세요.' }) });
                return;
            }
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(WORDS_RESPONSE) });
        });
        await page.goto('/transcribe', { waitUntil: 'domcontentloaded' });
        await expect(accountGroup(page)).toBeVisible({ timeout: 10000 });
        const where = (state: string) => `${vp.width} ${state}`;

        // File tab, before choosing (also: admin account row on screen)
        await expectClean(page, where('file-choose'));

        // Chosen
        await chooseViaInput(page, { name: 'lesson-recording-2026.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
        await expect(selectedFile(page)).toBeVisible();
        await expectClean(page, where('file-chosen'));

        // Processing
        await startButton(page).click();
        await expect(page.getByTestId('transcribe-processing')).toBeVisible();
        await expectClean(page, where('file-processing'));
        release();
        await expect(page.getByRole('textbox', { name: '받아쓰기 구간 1' })).toBeVisible();
        await expectClean(page, where('file-result'));

        // Error
        mode = 'error';
        await chooseViaInput(page, { name: 'again.mp3', mimeType: 'audio/mpeg', buffer: AUDIO_BUFFER });
        await startButton(page).click();
        await expect(page.getByRole('alert')).toBeVisible();
        await expectClean(page, where('file-error'));

        // Validation error (too large)
        await chooseViaInput(page, { name: 'huge.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(4 * 1024 * 1024 + 1, 1) });
        await expect(page.getByRole('alert')).toContainText('4MB');
        await expectClean(page, where('file-invalid'));

        // Live tab
        await page.getByRole('tab', { name: '실시간 받아쓰기' }).click();
        await expect(page.getByRole('button', { name: '녹음 파일 저장' })).toHaveCount(0);
        await expectClean(page, where('live'));

        await context.close();
    });
}
