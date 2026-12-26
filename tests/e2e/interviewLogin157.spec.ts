import { test, expect, type Page } from '@playwright/test';

const member = { ref: '0123456789ab', name: '가상 회원', picture: '', email: '', emailVerified: false };

async function mockSession(page: Page, signedIn = false) {
    const starts: string[] = [];
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
    await page.route('**/auth/me', route => route.fulfill(signedIn
        ? { json: { authenticated: true, user: member } }
        : { status: 401, json: { authenticated: false } }));
    await page.route('**/auth/login**', route => {
        starts.push(new URL(route.request().url()).search);
        return route.fulfill({ contentType: 'text/html', body: '로그인 요청 확인' });
    });
    await page.route('**/api/session-metadata', route => route.fulfill({ json: { title: '연습', summary: '복습' } }));
    return starts;
}

test('PC 받아쓰기 탭 세 개의 너비와 높이는 통역 탭과 같다', async ({ page }) => {
    await mockSession(page);
    await page.route('**/api/transcribe-accounts', route => route.fulfill({ json: { accounts: { '1': true, '2': false }, defaultAccount: '1' } }));
    const measure = async (path: string) => {
        await page.goto(path);
        const tabs = page.locator('header nav a');
        await expect(tabs).toHaveCount(3);
        await page.evaluate(() => document.fonts.ready);
        return tabs.evaluateAll(links => links.map(a => [a.clientWidth, a.clientHeight]));
    };
    for (const width of [1024, 1366]) {
        await page.setViewportSize({ width, height: 768 });
        const classroom = await measure('/classroom');
        expect(await measure('/transcribe')).toEqual(classroom);
    }
});

async function seedConversation(page: Page) {
    await page.addInitScript(() => {
        if (window.name === 'seeded') return;
        window.name = 'seeded';
        const now = Date.now();
        const items = [{ id: 'a1', timestamp: now, original: 'First sentence.', translated: '첫 문장입니다.', isTranslating: false, sourceKind: 'voice' }];
        localStorage.setItem('global_classroom_sessions', JSON.stringify([{ id: 's1', createdAt: now, updatedAt: now, title: '연습', items }]));
    });
}

test('인터뷰 상태는 연결 대기, 마이크 오류, 재시도, 듣기, 중지를 알린다', async ({ page }) => {
    await mockSession(page);
    await page.addInitScript(() => {
        Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true });
        Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true });
        let attempts = 0;
        Object.defineProperty(navigator, 'mediaDevices', { value: {
            getUserMedia: async () => {
                if (++attempts === 1) throw new Error('Microphone unavailable');
                return { getTracks: () => [{ stop() {} }] };
            },
        } });
        class Recorder {
            static isTypeSupported() { return true; }
            state = 'inactive';
            start() { this.state = 'recording'; }
            stop() { this.state = 'inactive'; }
        }
        Object.defineProperty(window, 'MediaRecorder', { value: Recorder });
    });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/live-token', async route => {
        await gate;
        await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    });
    await page.goto('/interview');
    const badge = page.getByTestId('interview-status');
    await expect(badge).toHaveText('준비됨');
    await expect(badge).toHaveAttribute('role', 'status');
    await expect(badge).toHaveAttribute('aria-live', 'polite');
    await page.getByTitle('마이크 켜기').click();
    try {
        await expect(badge).toHaveText('연결 중');
    } finally {
        release();
    }
    await expect(badge).toHaveText('오류');
    await expect(page.locator('body')).not.toContainText(/GEMINI|GROQ|BROWSER STT|Whisper|fallback/i);
    await page.getByRole('button', { name: '재시도' }).click();
    await expect(badge).toHaveText('듣는 중');
    await page.getByTitle('마이크 끄기').click();
    await expect(badge).toHaveText('준비됨');
});

for (const width of [360, 390, 1024]) {
    test(`${width}: 새 대화 알림과 입력, 집중 단추가 인터뷰 안내를 가리지 않는다`, async ({ page }) => {
        await mockSession(page);
        await seedConversation(page);
        await page.setViewportSize({ width, height: width === 360 ? 720 : width === 390 ? 844 : 768 });
        await page.goto('/interview');
        await expect(page.getByTestId('transcript-cell')).toContainText('받아쓴 글');
        await page.getByTestId('new-conversation').click();
        await page.getByRole('alertdialog').getByRole('button', { name: '새 대화', exact: true }).click();
        const toast = page.getByTestId('app-toast');
        await expect(toast).toContainText('새 대화가 시작되었습니다.');
        const pane = page.getByTestId('interview-empty-scroll');
        const read = () => page.evaluate(() => {
            const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
            const guide = box('[data-testid="interview-guide"]')!;
            const input = document.querySelector('textarea')!.parentElement!.getBoundingClientRect();
            const focus = box('[data-testid="interview-focus-toggle"]')!;
            const alert = box('[data-testid="app-toast"]');
            const scroll = box('[data-testid="interview-empty-scroll"]')!;
            const visible = document.elementFromPoint(innerWidth / 2, guide.bottom - 5);
            return {
                clear: scroll.bottom <= focus.top && focus.bottom < input.top && (!alert || (alert.bottom <= guide.top && alert.bottom < focus.top)),
                end: guide.bottom <= scroll.bottom && !!visible?.closest('[data-testid="interview-guide"]'),
            };
        });
        expect((await read()).clear).toBe(true);
        await toast.getByRole('button', { name: '닫기' }).click();
        await pane.focus();
        await page.keyboard.press('End');
        if (width === 360) await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
        await expect.poll(read).toEqual({ clear: true, end: true });
    });
}

for (const signedIn of [false, true]) {
    test(`인터뷰 머리줄·자동 펼침 줄 16개 언어에서 잘리지 않는다: ${signedIn ? '회원' : '손님'}`, async ({ page }) => {
        await mockSession(page, signedIn);
        await page.goto('/interview');
        const header = page.locator('header');
        const account = page.getByTestId(signedIn ? 'profile-toggle' : 'login');
        await expect(account).toBeVisible();
        for (const width of [360, 390, 1024]) {
            await page.setViewportSize({ width, height: width === 360 ? 800 : width === 390 ? 844 : 768 });
            for (const code of ['ko', 'en', 'ja', 'zh', 'vi', 'es', 'fr', 'de', 'ru', 'th', 'id', 'ar', 'hi', 'tl', 'mn', 'uz']) {
                await header.locator('select').first().selectOption(code);
                await expect(header.locator('select').first()).toHaveValue(code);
                await page.evaluate(() => document.fonts.ready);
                const defects = await page.evaluate(() => {
                    const status = document.querySelector('[data-testid="interview-status"]')!;
                    const row = status.parentElement!;
                    const controls = [...document.querySelectorAll('header button, header a, header select, header h1'), ...row.children]
                        .filter(el => el.getBoundingClientRect().width);
                    const issues: string[] = [];
                    if (document.documentElement.scrollWidth > innerWidth) issues.push('overflow');
                    if (status.closest('header') || !row.querySelector('[data-testid="answer-autoexpand-inline-toggle"]')) issues.push('row');
                    for (const [i, el] of controls.entries()) {
                        const rect = el.getBoundingClientRect();
                        const label = el.textContent || el.tagName;
                        if (rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight) issues.push(`outside: ${label}`);
                        if (el.matches('h1')) {
                            // The glyphs extend beyond a tight line box, but must stay in the header.
                            const text = new Range();
                            text.selectNodeContents(el);
                            const painted = text.getBoundingClientRect();
                            const parent = el.closest('header')!.getBoundingClientRect();
                            if (text.getClientRects().length !== 1 || painted.top < parent.top || painted.bottom > parent.bottom
                                || painted.left < parent.left || painted.right > parent.right) issues.push(`title: ${label}`);
                            for (const button of controls.filter(other => other.matches('button, a, select'))) {
                                const b = button.getBoundingClientRect();
                                if (painted.left < b.right && b.left < painted.right && painted.top < b.bottom && b.top < painted.bottom) issues.push(`title overlap: ${label}`);
                            }
                        } else if (!el.matches('select') && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) {
                            issues.push(`clip: ${label}`);
                        }
                        if (el.matches('button, a, select')) {
                            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
                            if (!el.contains(hit)) issues.push(`covered: ${label}`);
                        }
                        for (const other of controls.slice(i + 1)) {
                            const b = other.getBoundingClientRect();
                            if (rect.left < b.right && b.left < rect.right && rect.top < b.bottom && b.top < rect.bottom) issues.push(`overlap: ${label}`);
                        }
                    }
                    return issues;
                });
                expect(defects, `${width}/${code}`).toEqual([]);
                await expect(account).toBeVisible();
                await expect(page.getByTestId('interview-status')).toBeVisible();
                await expect(header).not.toContainText(/AUTO ·|GEMINI LIVE|BROWSER STT|GROQ STT/);
                if (signedIn) {
                    await account.click();
                    const menu = header.getByTestId('profile-menu');
                    await expect(menu.getByRole('button')).toHaveCount(4);
                    expect(await menu.evaluate(el => [...el.querySelectorAll('button')].every(button => {
                        const rect = button.getBoundingClientRect();
                        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
                        return button.contains(hit) && button.scrollWidth <= button.clientWidth && rect.left >= 0 && rect.right <= innerWidth;
                    })), `${code}/${width} profile`).toBe(true);
                    await page.keyboard.press('Escape');
                    await expect(menu).toHaveCount(0);
                    await expect(account).toBeFocused();
                }
            }
        }
    });
}

test('로그인 전 인터뷰에서는 기록·설정과 로그인, 통역에서는 로그인만 제공한다', async ({ page }) => {
    const starts = await mockSession(page);
    const header = page.locator('header');
    await page.goto('/classroom');
    await expect(header.getByRole('button', { name: /대화 기록|^설정$/ })).toHaveCount(0);
    await page.goto('/interview');
    await header.getByRole('button', { name: '대화 기록' }).click();
    await expect(page.getByRole('heading', { name: '대화 기록' })).toBeVisible();
    await page.reload();
    await header.getByRole('button', { name: '인터뷰 설정' }).click();
    await expect(page.getByText('인터뷰 통역 · 용어집')).toBeVisible();
    expect(starts).toEqual([]);
    await page.reload();
    await header.getByTestId('login').click();
    await page.waitForURL('**/auth/login**');
    expect(starts).toEqual(['?next=%2Finterview']);
});

test('인터뷰 프로필 메뉴의 설정·기록·새 대화·로그아웃은 현재 화면에서 작동한다', async ({ page }) => {
    await mockSession(page, true);
    await seedConversation(page);
    await page.setViewportSize({ width: 360, height: 800 });
    const profile = page.getByTestId('profile-toggle');
    const menu = page.getByTestId('profile-menu');
    for (const label of ['설정', '대화 기록', '새 대화', '로그아웃']) {
        await page.goto('/interview');
        await profile.click();
        await expect(menu).toContainText('가상 회원');
        if (label === '로그아웃') await page.route('**/auth/logout', route => route.fulfill({ json: { ok: true, revoked: true } }));
        await menu.getByRole('button', { name: label, exact: true }).click();
        await expect(menu).toHaveCount(0);
        if (label === '설정') await expect(page.getByText('인터뷰 통역 · 용어집')).toBeVisible();
        if (label === '대화 기록') await expect(page.getByRole('heading', { name: label })).toBeVisible();
        if (label === '새 대화') {
            await page.getByRole('alertdialog').getByRole('button', { name: '새 대화', exact: true }).click();
            await expect(page.getByTestId('interview-row')).toHaveCount(0);
            await expect(page.getByTestId('interview-empty-visual')).toBeVisible();
            expect(await page.evaluate(() => localStorage.getItem('global_classroom_sessions'))).toContain('First sentence.');
        }
        if (label === '로그아웃') await expect(page.getByTestId('login')).toBeVisible();
        await expect(page).toHaveURL(/\/interview$/);
    }
});

test('공유방 만들기를 누른 뒤에 로그인을 제안하고 직접 누른 뒤에도 대화가 보존된다', async ({ page }) => {
    const starts = await mockSession(page);
    await page.route('**/api/detect-language', route => route.fulfill({ json: { code: 'en' } }));
    await page.route('**/api/translate', route => route.fulfill({ json: { translated: '첫 문장입니다.' } }));
    await page.goto('/classroom');
    await page.getByTestId('text-input-toggle').click();
    const input = page.locator('#translation-input');
    await input.fill('First sentence.');
    await input.press('Enter');
    await expect(page.getByText('첫 문장입니다.', { exact: true })).toBeVisible();
    await expect(page.getByTestId('card-original')).toHaveText('First sentence.');
    await page.getByTestId('tools').getByRole('button').last().click();
    await page.getByRole('button', { name: '새로운 공유방 만들기' }).click();
    const prompt = page.getByTestId('login-required');
    await expect(prompt).toContainText('로그인이 필요합니다');
    await expect(page.getByTestId('card-original')).toHaveText('First sentence.');
    expect(starts).toEqual([]);
    await prompt.getByRole('button', { name: '로그인' }).click();
    await page.waitForURL('**/auth/login**');
    // The existing login contract maps the classroom to the root route.
    expect(starts).toEqual(['?next=%2F']);
    await page.goto('/');
    const saved = await page.evaluate(() => localStorage.getItem('global_classroom_sessions'));
    expect(saved).toContain('First sentence.');
    expect(saved).toContain('첫 문장입니다.');
});

test('비회원도 공유방에 입장하고 나갈 수 있고 손들기와 비디오에는 로그인 안내가 뜬다', async ({ page }) => {
    const starts = await mockSession(page);
    // Keep the room hook and UI intact. Replace only the remote document store in the dev server.
    await page.route('**/firebase_firestore.js*', route => route.fulfill({
        contentType: 'application/javascript',
        body: `
          const room = { exists: () => true, data: () => ({ status: 'active', micRestricted: true }) };
          export const getFirestore = () => ({});
          export const doc = (db, path, id) => id;
          export const getDoc = async id => id === '123456' ? room : { exists: () => false };
          export const onSnapshot = (ref, callback) => {
              if (ref === '123456') callback(room);
              return () => {};
          };
          export const collection = () => ({}), orderBy = () => null, query = () => null, Timestamp = {};
          const unexpected = () => { throw new Error('Unexpected guest write'); };
          export { unexpected as setDoc, unexpected as addDoc, unexpected as limit, unexpected as where,
              unexpected as updateDoc, unexpected as deleteDoc, unexpected as collectionGroup,
              unexpected as serverTimestamp, unexpected as runTransaction };
        `,
    }));
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.name));
    await page.goto('/classroom');
    const share = page.getByTestId('tools').getByRole('button').last();
    await share.click();
    await page.locator('#room-id-input').fill('123456');
    await page.getByRole('button', { name: '입장' }).click();
    await expect(page.locator('#room-id-input')).toHaveCount(0);
    const prompt = page.getByTestId('login-required');
    for (const name of ['손들기', '비디오 켜기']) {
        await share.click();
        await expect(page.getByText('강의 시청 중')).toBeVisible();
        await expect(prompt).toHaveCount(0);
        await page.getByRole('button', { name: new RegExp(name) }).click();
        await expect(prompt).toContainText('로그인이 필요합니다');
        await expect(prompt.getByRole('button', { name: '로그인' })).toBeVisible();
        await page.getByRole('button', { name: '닫기', exact: true }).click();
    }
    await share.click();
    await page.getByRole('button', { name: '방 나가기' }).click();
    await expect(page.locator('#room-id-input')).toBeVisible();
    expect(starts).toEqual([]);
    expect(errors).toEqual([]);
});
