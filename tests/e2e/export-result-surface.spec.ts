import { test, expect, Page, type Download } from '@playwright/test';
import { readFile } from 'node:fs/promises';

/**
 * Issue #66 — the export surface reports Drive/Docs/Classroom outcomes in one
 * non-blocking result surface instead of a blocking `alert()`, and a successful
 * Drive backup no longer opens the folder tab by itself.
 *
 * Every Google endpoint is mocked, so no live Google API is called. Runs on both
 * the desktop and the Pixel 5 project, which covers the mobile layout.
 */

const SESSION_FOLDER_ID = 'e2e-session-folder';
const DRIVE_FOLDER_URL = `https://drive.google.com/drive/folders/${SESSION_FOLDER_ID}`;
const DOC_ID = 'e2eDocIdentifier';
const original = '오늘의 수업 기록입니다.';
const translated = 'Notes from class.';

test.beforeEach(async ({ page }) => {
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
    await page.route('**/api/detect-language', route => route.fulfill({ json: { code: 'ko' } }));
    await page.route('**/api/translate', route => route.fulfill({ json: { translated } }));
    await page.route('**/api/tts', route => route.fulfill({ json: { audioBase64: 'AAAAAA==' } }));
    await page.route('**/api/session-metadata', route => route.fulfill({ json: { title: '수업', summary: '기록' } }));
});

const addConversation = async (page: Page) => {
    await page.getByTestId('text-input-toggle').click();
    const input = page.locator('#translation-input');
    await input.fill(original);
    await input.press('Enter');
    await expect(page.getByText(translated, { exact: true })).toBeVisible();
};

const checkTranscript = async (download: Download) => {
    expect(download.suggestedFilename()).toMatch(/^GlobalClassroom_Transcript_.*\.txt$/);
    const file = await download.path();
    expect(file).toBeTruthy();
    const text = await readFile(file!, 'utf8');
    expect(text).toContain(`Original: ${original}`);
    expect(text).toContain(`Translated: ${translated}`);
};

const openExportMenu = async (page: Page) => {
    const trigger = page.locator('header').getByRole('button', { name: /내보내기/ });
    await expect(trigger).toBeVisible({ timeout: 15000 });
    await trigger.click();
};

const chooseExport = async (page: Page, label: string) => {
    await openExportMenu(page);
    await page.getByRole('button', { name: label, exact: true }).click();
};

/**
 * Seed a signed-in PADIEM member who has connected Google, so the export path does not
 * fall back to the login modal. Sign-in is PADIEM (the server's /auth/me, stubbed here);
 * the Google access token is only a connector and is kept for that member's ref.
 */
const E2E_MEMBER_REF = '0123456789ab';
const signInWithFakeGoogleSession = async (page: Page) => {
    await page.route('**/auth/me', (route) =>
        route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
                authenticated: true,
                user: { ref: E2E_MEMBER_REF, name: 'E2E User', picture: '', email: 'e2e@example.com', emailVerified: true },
                isAdmin: false,
            }),
        }));
    await page.addInitScript((ref) => {
        window.sessionStorage.setItem('google_access_token', 'e2e-fake-access-token');
        window.sessionStorage.setItem('google_access_token_owner', ref);
    }, E2E_MEMBER_REF);
};

const json = (body: unknown, status = 200) => ({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
});

/** Folder lookups come back empty so every folder is created through the mock. */
const mockDriveBackup = async (page: Page) => {
    await page.route('**/www.googleapis.com/drive/v3/files**', async (route) => {
        const request = route.request();
        if (request.method() === 'POST') {
            return route.fulfill(json({ id: SESSION_FOLDER_ID }));
        }
        return route.fulfill(json({ files: [] }));
    });

    await page.route('**/www.googleapis.com/upload/drive/v3/files**', async (route) => {
        return route.fulfill(json({ id: 'e2e-uploaded-file', name: 'transcript.txt' }));
    });
};

const mockDocsExport = async (page: Page, options: { createFails?: boolean } = {}) => {
    await page.route('**/docs.googleapis.com/v1/documents**', async (route) => {
        if (route.request().url().includes('batchUpdate')) {
            return route.fulfill(json({ replies: [] }));
        }
        if (options.createFails) {
            return route.fulfill(json({ error: { message: 'forbidden' } }, 403));
        }
        return route.fulfill(json({ documentId: DOC_ID }));
    });
};

const mockClassroom = async (page: Page, options: { submitFails?: boolean } = {}) => {
    await page.route('**/classroom.googleapis.com/v1/courses?courseStates=ACTIVE**', async (route) => {
        return route.fulfill(json({ courses: [{ id: 'course-1', name: 'E2E 수업', section: '1부' }] }));
    });

    await page.route('**/classroom.googleapis.com/v1/courses/course-1/courseWork**', async (route) => {
        if (options.submitFails) {
            return route.fulfill(json({ error: { message: 'quotaExceeded' } }, 500));
        }
        return route.fulfill(json({ id: 'coursework-1' }));
    });
};

/**
 * Records any blocking dialog so a regression back to `alert()` fails the test
 * instead of silently blocking the run.
 */
const watchDialogs = (page: Page): string[] => {
    const dialogs: string[] = [];
    page.on('dialog', async (dialog) => {
        dialogs.push(`${dialog.type()}: ${dialog.message()}`);
        await dialog.dismiss();
    });
    return dialogs;
};

test.describe('export result surface (#66)', () => {
    test('드라이브 백업 성공은 알림 없이 결과 화면에서 폴더를 직접 연다', async ({ page, context }) => {
        const dialogs = watchDialogs(page);
        await signInWithFakeGoogleSession(page);
        await mockDriveBackup(page);
        // The destination tab is only reachable through the explicit action, so
        // it is stubbed at context level to prove the click actually navigates.
        await context.route('https://drive.google.com/**', async (route) => {
            return route.fulfill({ status: 200, contentType: 'text/html', body: '<title>stub drive folder</title>' });
        });
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await addConversation(page);

        await chooseExport(page, 'Google Drive 백업');

        const surface = page.getByTestId('export-result-surface');
        await expect(surface).toBeVisible({ timeout: 15000 });
        await expect(surface).toContainText('Drive 백업 완료');

        const action = page.getByTestId('export-result-action');
        await expect(action).toHaveText('Drive 폴더 열기');
        await expect(action).toHaveAttribute('href', DRIVE_FOLDER_URL);
        await expect(action).toHaveAttribute('target', '_blank');
        await expect(action).toHaveAttribute('rel', 'noopener noreferrer');

        // No automatic popup, no blocking dialog.
        expect(dialogs).toEqual([]);
        expect(context.pages()).toHaveLength(1);

        const popupPromise = context.waitForEvent('page');
        await action.click();
        const popup = await popupPromise;
        await popup.waitForLoadState('domcontentloaded');
        expect(popup.url()).toBe(DRIVE_FOLDER_URL);
    });

    test('Docs 저장 성공은 생성된 문서를 여는 동작을 노출한다', async ({ page, context }) => {
        const dialogs = watchDialogs(page);
        const downloads: string[] = [];
        page.on('download', download => downloads.push(download.suggestedFilename()));
        await signInWithFakeGoogleSession(page);
        await mockDocsExport(page);
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await addConversation(page);

        const write = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith(`${DOC_ID}:batchUpdate`));
        await chooseExport(page, 'Google Docs 저장');
        const content = (await write).postDataJSON().requests[0].insertText.text;
        expect(content).toContain(original);
        expect(content).toContain(translated);

        const surface = page.getByTestId('export-result-surface');
        await expect(surface).toBeVisible({ timeout: 15000 });
        await expect(surface).toContainText('Google Docs 저장 완료');

        const action = page.getByTestId('export-result-action');
        await expect(action).toHaveText('문서 열기');
        await expect(action).toHaveAttribute('href', `https://docs.google.com/document/d/${DOC_ID}/edit`);
        expect(downloads).toEqual([]);
        expect(dialogs).toEqual([]);
        expect(context.pages()).toHaveLength(1);
    });

    test('Docs 저장이 실패하면 성공으로 알리지 않고 로컬 다운로드를 알린다', async ({ page }) => {
        const dialogs = watchDialogs(page);
        await signInWithFakeGoogleSession(page);
        await mockDocsExport(page, { createFails: true });

        const downloadPromise = page.waitForEvent('download');
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await addConversation(page);
        await chooseExport(page, 'Google Docs 저장');

        const surface = page.getByTestId('export-result-surface');
        await expect(surface).toBeVisible({ timeout: 15000 });
        await expect(surface).toContainText('텍스트 파일로만 저장됨');
        await expect(surface).toContainText('Google Docs에 저장하지 못했습니다');
        await expect(surface).toContainText('텍스트 파일로 다운로드');
        await expect(page.getByTestId('export-result-action')).toHaveCount(0);

        const download = await downloadPromise;
        expect(download.suggestedFilename()).toMatch(/^GlobalClassroom_Transcript_/);
        await checkTranscript(download);
        expect(dialogs).toEqual([]);
    });

    test('로그인 없이 기기에 저장을 선택하면 대화가 담긴 텍스트 파일만 내려받는다', async ({ page }) => {
        const dialogs = watchDialogs(page);
        const requests: string[] = [];
        await page.route('**/auth/me', route => route.fulfill(json({ authenticated: false }, 401)));
        await page.route('**/auth/login**', route => route.abort());
        await page.addInitScript(() => { window.sessionStorage.clear(); });

        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await addConversation(page);
        page.on('request', request => {
            if (/\/auth\/login|(?:docs|www|classroom)\.googleapis\.com/.test(request.url())) requests.push(request.url());
        });
        const downloadPromise = page.waitForEvent('download');
        await chooseExport(page, '이 기기에 파일로 저장');

        const surface = page.getByTestId('app-toast');
        await expect(surface).toBeVisible({ timeout: 15000 });
        await expect(surface).toContainText('이 기기에');
        await expect(surface).toContainText('텍스트 파일로 다운로드');
        await expect(page.getByTestId('export-result-surface')).toHaveCount(0);
        await expect(page.getByTestId('export-result-action')).toHaveCount(0);

        await checkTranscript(await downloadPromise);
        expect(requests).toEqual([]);
        expect(dialogs).toEqual([]);
    });

    test('Classroom 제출 성공과 실패 모두 결과 화면으로 보고한다', async ({ page }) => {
        const dialogs = watchDialogs(page);
        await signInWithFakeGoogleSession(page);
        await mockClassroom(page);
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await addConversation(page);

        await chooseExport(page, 'Classroom 제출');
        await page.getByRole('button', { name: /E2E 수업/ }).click();

        const surface = page.getByTestId('export-result-surface');
        await expect(surface).toBeVisible({ timeout: 15000 });
        await expect(surface).toContainText('Classroom 제출 완료');
        await expect(page.getByTestId('export-result-action')).toHaveCount(0);
        expect(dialogs).toEqual([]);
    });

    test('Classroom 제출 실패는 알림 대신 오류 결과 화면을 띄운다', async ({ page }) => {
        const dialogs = watchDialogs(page);
        await signInWithFakeGoogleSession(page);
        await mockClassroom(page, { submitFails: true });
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await addConversation(page);

        await chooseExport(page, 'Classroom 제출');
        await page.getByRole('button', { name: /E2E 수업/ }).click();

        const surface = page.getByTestId('export-result-surface');
        await expect(surface).toBeVisible({ timeout: 15000 });
        await expect(surface).toContainText('내보내기 실패');
        await expect(surface).toContainText('Classroom 제출 실패');
        await expect(page.getByTestId('export-result-action')).toHaveCount(0);
        expect(dialogs).toEqual([]);
    });

    test('결과 화면은 닫기 버튼으로 사라지고 다시 열 수 있다', async ({ page }) => {
        const dialogs = watchDialogs(page);
        await signInWithFakeGoogleSession(page);
        await mockDocsExport(page);
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await addConversation(page);

        await chooseExport(page, 'Google Docs 저장');
        const surface = page.getByTestId('export-result-surface');
        await expect(surface).toBeVisible({ timeout: 15000 });

        await surface.getByRole('button', { name: '닫기' }).click();
        await expect(surface).toHaveCount(0);

        await chooseExport(page, 'Google Docs 저장');
        await expect(surface).toBeVisible();
        expect(dialogs).toEqual([]);
    });
});

test.describe('부분 허용한 Google 권한', () => {
    test('빠진 권한을 알리고, 모두 허용해 다시 연결하면 저장된다', async ({ page }) => {
        const dialogs = watchDialogs(page);
        await signInWithFakeGoogleSession(page);
        const created: string[] = [];
        await mockDocsExport(page);
        page.on('request', (request) => {
            if (request.url().includes('docs.googleapis.com')) created.push(request.url());
        });
        await page.route('https://accounts.google.com/**', (route) => route.abort());
        await page.route('**/oauth2/v3/userinfo', (route) =>
            route.fulfill(json({ sub: 'e2e-user', name: 'E2E User', email: 'e2e@example.com', picture: '' })));
        // The connector only starts with a client ID, which the dev server has none of.
        await page.route('**/constants.ts*', async (route) => {
            const response = await route.fetch();
            const body = (await response.text()).replace('import.meta.env.VITE_GOOGLE_CLIENT_ID', '"e2e-client-id"');
            await route.fulfill({ response, body });
        });
        await page.addInitScript(() => {
            window.sessionStorage.setItem('google_granted_scopes', 'https://www.googleapis.com/auth/drive.file');
            // Stand-in for Google's token popup: the user ticks everything this time.
            (window as any).google = {
                accounts: {
                    oauth2: {
                        initTokenClient: (config: any) => {
                            (window as any).__tokenClientReady = true;
                            return {
                                requestAccessToken: () =>
                                    config.callback({ access_token: 'e2e-fake-access-token-2', scope: config.scope }),
                            };
                        },
                    },
                },
            };
        });
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => (window as any).__tokenClientReady === true);
        await addConversation(page);

        await chooseExport(page, 'Google Docs 저장');
        const surface = page.getByTestId('export-result-surface');
        await expect(surface).toContainText('Google 권한 화면에서 항목을 모두 체크해 주세요');
        await expect(page.getByTestId('export-result-detail')).toHaveText('빠진 권한: Google Docs 문서 만들기');
        expect(created).toEqual([]);

        await page.getByTestId('export-result-reconnect').click();
        await expect(surface).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => window.sessionStorage.getItem('google_access_token')))
            .toBe('e2e-fake-access-token-2');

        await chooseExport(page, 'Google Docs 저장');
        await expect(surface).toContainText('Google Docs 저장 완료');
        expect(dialogs).toEqual([]);
    });
});

test.describe('저장 이름의 날짜', () => {
    test.use({ timezoneId: 'Asia/Seoul' });

    test('한국 아침에 저장하면 그날 날짜가 붙는다', async ({ page }) => {
        await page.clock.setFixedTime(new Date('2026-12-24T23:34:35.935Z'));
        await signInWithFakeGoogleSession(page);
        await mockDocsExport(page);
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await addConversation(page);

        const createRequest = page.waitForRequest((request) =>
            request.method() === 'POST' && request.url().endsWith('/v1/documents'));
        await chooseExport(page, 'Google Docs 저장');

        expect((await createRequest).postDataJSON().title).toBe('Global Classroom Notes - 2026-12-25');
    });
});
