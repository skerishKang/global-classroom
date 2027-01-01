import { test, expect, type Page } from '@playwright/test';

/**
 * #194 — five usability fixes:
 *  1 chalkboard translation stays as a row and can be reopened
 *  2 an edited original is translated again; a hand-written translation is not
 *  3 conversation rename
 *  4 blank conversations are not stacked
 *  5 a guest is offered sign-in instead of a hand-raise button
 */
async function memberRoutes(page: Page, { signedIn = true } = {}) {
    const translateCalls: string[] = [];
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
    await page.route('**/auth/me', route => route.fulfill(signedIn
        ? { json: { authenticated: true, user: { ref: 'aaaabbbbcccc', name: '수진' } } }
        : { status: 401, json: { authenticated: false } }));
    await page.route('**/api/*', route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/membership') return route.fulfill({ json: { gate: false } });
        if (path === '/api/translate') {
            const body = route.request().postDataJSON();
            translateCalls.push(String(body?.text ?? ''));
            return route.fulfill({ json: { translated: '번역 ' + translateCalls.length } });
        }
        if (path === '/api/detect-language') return route.fulfill({ json: { code: 'ko' } });
        if (path === '/api/tts') return route.fulfill({ json: { audioBase64: '' } });
        if (path === '/api/session-metadata') return route.fulfill({ json: { title: '요약 제목', summary: '요약' } });
        return route.fulfill({ json: {} });
    });
    return { translateCalls };
}

async function typeLine(page: Page, text: string) {
    await page.getByTestId('text-input-toggle').click();
    await page.locator('#translation-input').fill(text);
    await page.locator('#translation-input').press('Enter');
}

test('원문을 고치면 번역을 다시 하고, 번역까지 고친 줄은 다시 번역을 단추로 남긴다', async ({ page }) => {
    const { translateCalls } = await memberRoutes(page);
    await page.goto('/classroom');
    await typeLine(page, '오늘은 문법을 배웁니다.');
    await expect(page.getByTestId('card-translated-text').last()).toHaveText('번역 1');
    expect(translateCalls).toEqual(['오늘은 문법을 배웁니다.']);

    // 원문만 고친다 → 바로 다시 번역하고 표시가 사라진다.
    await page.getByRole('button', { name: '수정' }).last().click();
    await page.locator('textarea').first().fill('오늘은 문법을 배웠습니다.');
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByTestId('card-translated-text').last()).toHaveText('번역 2');
    await expect(page.getByTestId('card-retranslate')).toHaveCount(0);

    // 번역도 같이 고치면 자동으로 바꾸지 않고 표시와 [다시 번역]만 남긴다.
    await page.getByRole('button', { name: '수정' }).last().click();
    await page.locator('textarea').first().fill('오늘은 문법을 배웠습니다!');
    await page.locator('textarea').nth(1).fill('내가 고친 번역');
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByTestId('card-translated-text').last()).toHaveText('내가 고친 번역');
    await expect(page.getByTestId('card-retranslate')).toBeVisible();
    expect(translateCalls).toHaveLength(2);
    await page.getByTestId('card-retranslate').click();
    await expect(page.getByTestId('card-translated-text').last()).toHaveText('번역 3');
    await expect(page.getByTestId('card-retranslate')).toHaveCount(0);
});

test('바뀐 것이 없으면 번역을 다시 하지 않는다', async ({ page }) => {
    const { translateCalls } = await memberRoutes(page);
    await page.goto('/classroom');
    await typeLine(page, '그대로인 문장.');
    await expect(page.getByTestId('card-translated-text').last()).toHaveText('번역 1');
    await page.getByRole('button', { name: '수정' }).last().click();
    await page.getByRole('button', { name: '저장' }).click();
    await page.waitForTimeout(500);
    expect(translateCalls).toHaveLength(1);
    await expect(page.getByTestId('card-retranslate')).toHaveCount(0);
});

test('대화 기록에서 이름을 바꾸고 새로고침 뒤에도 남는다', async ({ page }) => {
    await memberRoutes(page);
    await page.goto('/classroom');
    await typeLine(page, '첫 번째 대화입니다.');
    await expect(page.getByTestId('card-translated-text').last()).toHaveText('번역 1');
    await page.getByTestId('profile-toggle').click();
    await page.getByTestId('profile-menu').getByRole('button', { name: '대화 기록' }).click();
    await page.getByTestId('history-rename').first().click();
    await page.getByTestId('history-rename-input').fill('  1주차 수업  ');
    await page.getByTestId('history-rename-input').press('Enter');
    await expect(page.getByRole('dialog')).toContainText('1주차 수업');
    await page.reload();
    await page.getByTestId('profile-toggle').click();
    await page.getByTestId('profile-menu').getByRole('button', { name: '대화 기록' }).click();
    await expect(page.getByRole('dialog')).toContainText('1주차 수업');
});

test('빈 대화는 새 대화를 눌러도 쌓이지 않고 기록에 보이지 않는다', async ({ page }) => {
    await memberRoutes(page);
    await page.goto('/classroom');
    for (let i = 0; i < 3; i += 1) {
        await page.getByTestId('new-conversation').click();
        await page.waitForTimeout(200);
    }
    const sessions = await page.evaluate(() => JSON.parse(localStorage.getItem('global_classroom_sessions') || '[]'));
    expect(sessions.length).toBe(1);
    await page.getByTestId('profile-toggle').click();
    await page.getByTestId('profile-menu').getByRole('button', { name: '대화 기록' }).click();
    await expect(page.getByRole('dialog')).toContainText('이 브라우저에 저장된 대화가 없습니다');
});

test('칠판 번역은 대화 줄로 남고 알림이 사라져도 다시 열 수 있다', async ({ page }) => {
    const { translateCalls } = await memberRoutes(page);
    await page.route('**/api/vision', route => route.fulfill({
        json: { originalText: '오늘의 과제\n1. 물의 순환', translatedText: 'Bài tập hôm nay\n1. Tuần hoàn của nước' },
    }));
    await page.addInitScript(() => {
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
            configurable: true,
            value: async () => {
                const canvas = document.createElement('canvas');
                canvas.width = 320; canvas.height = 180;
                const context = canvas.getContext('2d')!;
                const paint = () => { context.fillStyle = 'white'; context.fillRect(0, 0, 320, 180); };
                paint();
                const stream = canvas.captureStream(20);
                const paintTimer = window.setInterval(paint, 40);
                for (const track of stream.getTracks()) {
                    const oldStop = track.stop.bind(track);
                    track.stop = () => { window.clearInterval(paintTimer); oldStop(); };
                }
                return stream;
            },
        });
    });
    await page.goto('/classroom');
    await page.getByRole('button', { name: '칠판 촬영' }).first().click();
    await page.getByRole('button', { name: '촬영', exact: true }).click();
    await page.getByRole('button', { name: '원래 페이지로 돌아가기' }).click();
    await expect(page.getByTestId('card-board-badge')).toHaveText('칠판');
    await expect(page.getByTestId('card-original')).toContainText('오늘의 과제');
    await expect(page.getByTestId('card-translated-text')).toContainText('Bài tập hôm nay');
    // 줄은 다시 번역하지 않는다.
    expect(translateCalls).toHaveLength(0);
    await page.getByTestId('card-vision-open').click();
    await expect(page.getByText('감지된 텍스트')).toBeVisible();
});

test('로그인하지 않은 손님에게는 손들기 대신 로그인 안내와 방 번호 기억이 나온다', async ({ page }) => {
    await memberRoutes(page, { signedIn: false });
    await page.routeWebSocket('**/api/live-room', ws => {
        ws.onMessage(data => {
            const cmd = JSON.parse(String(data));
            if (cmd.type !== 'join') return;
            ws.send(JSON.stringify({ type: 'joined', id: 'guest', roomId: '123456', seq: 0, epoch: 'a', ticket: 'opaque', host: false }));
            ws.send(JSON.stringify({ type: 'state', restricted: true, hand: 'idle', pending: [], peers: [] }));
        });
    });
    await page.route('**/auth/login**', route => route.fulfill({ status: 200, contentType: 'text/html', body: 'login' }));
    await page.goto('/classroom');
    await page.getByTestId('tools').getByRole('button').last().click();
    await page.locator('#room-id-input').fill('123456');
    await page.getByTestId('live-join').click();
    await expect(page.getByTestId('live-sharing-modal')).toHaveCount(0);
    // 다시 열면 제한 안내와 로그인 단추가 보이고, 손들기 단추는 없다.
    await page.getByTestId('tools').getByRole('button').last().click();
    await expect(page.getByTestId('live-guest-login')).toBeVisible();
    await expect(page.getByText('로그인하면 손을 들고 말할 수 있어요')).toBeVisible();
    await expect(page.getByTestId('live-raise')).toHaveCount(0);
    await page.getByTestId('live-guest-login').click();
    expect(await page.evaluate(() => sessionStorage.getItem('gc_live_pending_room'))).toBe('123456');
    // 로그인하고 돌아온 것처럼 새로 열면 방 번호가 미리 채워진다.
    await page.goto('/classroom');
    await page.getByTestId('tools').getByRole('button').last().click();
    await expect(page.locator('#room-id-input')).toHaveValue('123456');
    // 한 번 쓰고 나면 지워진다.
    expect(await page.evaluate(() => sessionStorage.getItem('gc_live_pending_room'))).toBeNull();
});

/** Holds every translation after the first until the test lets it go. */
async function holdTranslations(page: Page) {
    const held: Array<(text: string) => Promise<void>> = [];
    let first = true;
    await page.route('**/api/translate', async route => {
        if (first) { first = false; return route.fulfill({ json: { translated: '첫 번역' } }); }
        await new Promise<void>(resolve => {
            held.push(async text => { await route.fulfill({ json: { translated: text } }); resolve(); });
        });
    });
    return held;
}

async function editRow(page: Page, original: string, translated?: string) {
    await page.getByRole('button', { name: '수정' }).last().click();
    await page.locator('textarea').first().fill(original);
    if (translated !== undefined) await page.locator('textarea').nth(1).fill(translated);
    await page.getByRole('button', { name: '저장' }).click();
}

test('인터뷰에서는 원문을 고쳐도 저절로 다시 번역하지 않는다', async ({ page }) => {
    const { translateCalls } = await memberRoutes(page);
    await page.goto('/?mode=interview');
    const box = page.getByRole('textbox', { name: '인터뷰 텍스트 입력' });
    await box.fill('저는 학생입니다.');
    await box.press('Enter');
    await expect(page.getByText('번역 1')).toBeVisible();
    const before = translateCalls.length;
    await page.getByTitle('원문 수정').first().click();
    await page.getByRole('textbox', { name: '원문 수정' }).fill('저는 대학생입니다.');
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByText('원문이 수정됨 · 다시 번역 권장')).toBeVisible();
    await page.waitForTimeout(500);
    expect(translateCalls.length).toBe(before);
});

test('다시 번역하는 동안 새 대화로 옮겨도 번역은 원래 대화에 남는다', async ({ page }) => {
    await memberRoutes(page);
    const held = await holdTranslations(page);
    await page.goto('/classroom');
    await typeLine(page, '처음 문장');
    await expect(page.getByTestId('card-translated-text').last()).toHaveText('첫 번역');
    await editRow(page, '고친 문장');
    await expect.poll(() => held.length).toBe(1);
    await page.getByTestId('new-conversation').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '새 대화', exact: true }).click();
    await held[0]('새 번역');
    await expect.poll(() => page.evaluate(() => {
        const rows = JSON.parse(localStorage.getItem('global_classroom_sessions') || '[]')
            .flatMap((session: any) => session.items || []);
        return rows.map((row: any) => [row.original, row.translated, row.isTranslating]);
    })).toEqual([['고친 문장', '새 번역', false]]);
});

test('미리 채운 방 번호는 모두 지울 수 있다', async ({ page }) => {
    await memberRoutes(page);
    await page.addInitScript(() => sessionStorage.setItem('gc_live_pending_room', '123456'));
    await page.goto('/classroom');
    await page.getByTestId('tools').getByRole('button').last().click();
    await expect(page.locator('#room-id-input')).toHaveValue('123456');
    await page.locator('#room-id-input').fill('');
    await expect(page.locator('#room-id-input')).toHaveValue('');
});
