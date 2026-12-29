import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';

const sharedAccess = { gate: true, signedIn: true, access: 'shared', tier: 'plus' };
const ownKey = { gate: true, signedIn: true, access: 'own_key', tier: 'free' };

async function memberRoutes(page: Page, json: object = sharedAccess, status = 200) {
    const calls: string[] = [];
    const metadata: { received: boolean; local: boolean }[] = [];
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
    await page.route('**/auth/me', route => route.fulfill({ json: { authenticated: true, user: { ref: 'aaaabbbbcccc' } } }));
    await page.route('**/api/*', route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/membership') return route.fulfill({ status, json });
        if (path === '/api/session-metadata') {
            const { history } = route.request().postDataJSON();
            metadata.push({ received: history.includes('Remote'), local: history.includes('Local') });
            return route.fulfill({ json: { title: '대화', summary: '요약' } });
        }
        if (path === '/api/translate' || path === '/api/detect-language') calls.push(path);
        if (path === '/api/live-token') return route.fulfill({ json: {} });
        return route.fulfill({ json: { code: 'en', translated: '번역 결과' } });
    });
    return { calls, metadata };
}

function admit(ws: WebSocketRoute, roomId: string, host = false) {
    ws.send(JSON.stringify({ type: 'joined', roomId, host, id: host ? 'host' : 'student', seq: 0, epoch: 'a', ticket: 'opaque' }));
    ws.send(JSON.stringify({ type: 'state', restricted: false, hand: 'idle', pending: [], peers: [] }));
}

async function classroom(page: Page, captions = true) {
    const sent: string[] = [];
    let room!: WebSocketRoute;
    const sendCaption = (seq: number) => room.send(JSON.stringify({
        type: 'text', seq, text: `Remote ${seq}`, lang: 'auto', from: 'host',
    }));
    await page.routeWebSocket('**/api/live-room', ws => {
        ws.onMessage(data => {
            const cmd = JSON.parse(String(data));
            sent.push(cmd.type);
            if (cmd.type === 'create') return admit(ws, '123456', true);
            if (cmd.type !== 'join') return;
            room = ws;
            admit(ws, cmd.roomId);
            if (captions) [1, 2].forEach(sendCaption);
        });
    });
    await page.goto('/classroom');
    await expect(page.getByTestId('profile-toggle')).toBeVisible();
    return {
        sent, sendCaption,
        restrict: (hand: 'idle' | 'approved') => room.send(JSON.stringify({
            type: 'state', restricted: true, hand, pending: [], peers: [],
        })),
        end: () => room.send(JSON.stringify({ type: 'ended' })),
        disconnect: () => room.close(),
    };
}

const share = (page: Page) => page.getByTestId('tools').getByRole('button').last();
const closeModal = (page: Page) => page.getByTestId('live-sharing-modal').getByRole('button', { name: '닫기', exact: true }).click();

async function enter(page: Page, roomId = '123456') {
    await share(page).click();
    await page.locator('#room-id-input').fill(roomId);
    await page.getByTestId('live-join').click();
    await expect(page.getByTestId('live-sharing-modal')).toHaveCount(0);
}

async function createRoom(page: Page) {
    await share(page).click();
    await page.getByTestId('live-create').click();
    await expect(page.getByTestId('live-room-code')).toContainText('123456');
    await closeModal(page);
}

async function leave(page: Page) {
    await share(page).click();
    await page.getByTestId('live-leave').click();
    await expect(page.locator('#room-id-input')).toBeVisible();
    await closeModal(page);
}

async function newConversation(page: Page) {
    await page.getByTestId('new-conversation').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '새 대화', exact: true }).click();
    await expect(page.getByTestId('conversation-card')).toHaveCount(0);
}

async function typeLocal(page: Page) {
    await page.getByTestId('text-input-toggle').click();
    const input = page.locator('#translation-input');
    await input.fill('Local');
    await input.press('Enter');
    await expect(page.getByTestId('card-original').last()).toHaveText('Local');
    await expect(page.getByTestId('card-translated-text').last()).toHaveText('번역 결과');
}

for (const role of ['guest', 'free', 'member']) {
    test(`live captions: ${role} sees each source once with only permitted translations`, async ({ page }) => {
        const calls: string[] = [];
        const sent: string[] = [];
        const member = role !== 'guest';
        const shared = role === 'member';
        await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
        await page.route('**/auth/me', route => route.fulfill(member
            ? { json: { authenticated: true, user: { ref: 'aaaabbbbcccc', name: '수강생' } } }
            : { status: 401, json: { authenticated: false } }));
        await page.route('**/api/*', route => {
            const path = new URL(route.request().url()).pathname;
            if (path === '/api/membership') return route.fulfill({ json: {
                gate: true, signedIn: member, access: shared ? 'shared' : 'own_key', tier: shared ? 'plus' : 'free',
            } });
            if (path === '/api/translate' || path === '/api/detect-language') calls.push(path);
            return route.fulfill({ json: { translated: '수업 내용' } });
        });
        await page.routeWebSocket('**/api/live-room', ws => {
            ws.onMessage(data => {
                const cmd = JSON.parse(String(data));
                sent.push(cmd.type);
                if (cmd.type !== 'join') return;
                ws.send(JSON.stringify({ type: 'joined', id: 'student', roomId: '123456', seq: 7, epoch: 'a', ticket: 'opaque', host: false }));
                ws.send(JSON.stringify({ type: 'state', restricted: false, hand: 'idle', pending: [], peers: [] }));
                for (const seq of [8, 8, 9]) ws.send(JSON.stringify({ type: 'text', seq, text: `Lesson ${seq}`, lang: 'en', from: 'host' }));
            });
        });
        await page.goto('/classroom');
        await page.getByTestId('tools').getByRole('button').last().click();
        await page.locator('#room-id-input').fill('123456');
        await page.getByRole('button', { name: '입장' }).click();
        // 기대값: 재전송을 포함해도 원문은 두 줄, 수신 글의 역송신은 없음.
        await expect(page.getByText('Lesson 8', { exact: true })).toHaveCount(1);
        await expect(page.getByText('Lesson 9', { exact: true })).toBeVisible();
        const notice = page.getByTestId('live-read-notice');
        if (shared) {
            await expect(page.getByText('수업 내용', { exact: true })).toHaveCount(2);
            await expect(notice).toHaveCount(0);
        } else {
            await expect(notice).toHaveCount(1);
            await expect(notice).toContainText(member ? '개인 키' : '로그인');
            await expect(notice.getByRole('button').first()).toBeVisible();
        }
        expect(calls).toEqual(shared ? ['/api/translate', '/api/translate'] : []);
        expect(sent).toEqual(['join']);

        const output = page.locator('header button[title*="출력 모드"]');
        await output.click();
        await expect(output).toHaveAttribute('aria-pressed', 'true');
        if (shared) {
            await expect(page.getByTestId('card-original')).toHaveCount(0);
            await expect(page.getByTestId('card-translated-text')).toHaveCount(2);
        } else {
            await expect(page.getByTestId('card-original')).toHaveText(['Lesson 8', 'Lesson 9']);
            await expect(page.getByTestId('card-original').first()).toBeVisible();
            await expect(page.getByTestId('card-original').last()).toBeVisible();
        }
    });
}

for (const [reason, status, body] of [
    ['미확인', 200, { gate: true, signedIn: true, access: 'unknown', tier: null }],
    ['응답 실패', 503, { gate: false }],
    ['누락', 200, {}],
    ['잘못된 형식', 200, { gate: 'false' }],
] as const) {
    test(`회원 등급 ${reason}: 원문과 안내 하나만 표시하고 언어 감지도 하지 않는다`, async ({ page }) => {
        const { calls } = await memberRoutes(page, body, status);
        const { sent } = await classroom(page);
        await enter(page);
        await expect(page.getByTestId('card-original')).toHaveText(['Remote 1', 'Remote 2']);
        const notice = page.getByTestId('live-read-notice');
        await expect(notice).toHaveCount(1);
        await expect(notice).toContainText('회원 등급을 확인하지 못했습니다.');
        await expect(page.getByTestId('card-translating')).toHaveCount(0);
        await expect(page.getByTestId('card-translated-text')).toHaveCount(0);
        expect(calls).toEqual([]);
        expect(sent).toEqual(['join']);
    });
}

test('등급을 기다리는 동안 원문을 표시하고 재확인 후에도 키가 없으면 원문만 유지한다', async ({ page }) => {
    const { calls } = await memberRoutes(page);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let retry = false;
    await page.route('**/api/membership', async route => {
        if (retry) return route.fulfill({ json: ownKey });
        await pending;
        return route.fulfill({ status: 503, json: {} });
    });
    await classroom(page);
    await enter(page);
    await expect(page.getByTestId('card-original')).toHaveText(['Remote 1', 'Remote 2']);
    expect(calls).toEqual([]);
    release();
    const notice = page.getByTestId('live-read-notice');
    await expect(notice).toContainText('회원 등급을 확인하지 못했습니다.');
    retry = true;
    await notice.getByRole('button', { name: '재시도' }).click();
    await expect(notice).toContainText('개인 키');
    await expect(notice.getByRole('button', { name: '설정 열기' })).toBeVisible();
    expect(calls).toEqual([]);
});

test('등급 제한이 명시적으로 꺼져 있으면 회원은 수신 원문을 번역한다', async ({ page }) => {
    const { calls } = await memberRoutes(page, { gate: false });
    await classroom(page);
    await enter(page);
    await expect(page.getByTestId('card-translated-text')).toHaveText(['번역 결과', '번역 결과']);
    await expect(page.getByTestId('live-read-notice')).toHaveCount(0);
    expect(calls.filter(path => path === '/api/detect-language')).toHaveLength(2);
    expect(calls.filter(path => path === '/api/translate')).toHaveLength(2);
});

test('무료 회원이 퇴장하고 새 대화를 열어도 수신 전용 기록은 남고 자동 요약하지 않는다', async ({ page }) => {
    const { calls, metadata } = await memberRoutes(page, ownKey);
    await classroom(page);
    await enter(page);
    await expect(page.getByTestId('live-read-notice')).toContainText('개인 키');
    await expect(page.getByTestId('card-original')).toHaveText(['Remote 1', 'Remote 2']);
    await leave(page);
    await newConversation(page);
    await page.reload();
    await expect(page.getByTestId('profile-toggle')).toBeVisible();
    expect(await page.evaluate(() => {
        const sessions = JSON.parse(localStorage.getItem('global_classroom_sessions') || '[]');
        return sessions.some((s: { items: { original: string }[] }) =>
            s.items.map(item => item.original).join('|') === 'Remote 1|Remote 2');
    })).toBe(true);
    expect(calls).toEqual([]);
    expect(metadata).toEqual([]);
    // Positive control: the next, local session still goes through the same metadata route.
    await typeLocal(page);
    await newConversation(page);
    await expect.poll(() => metadata).toEqual([{ received: false, local: true }]);
});

test('무료 회원의 입장과 동시에 받은 원문 한 줄과 이전 대화를 퇴장·새로고침 후에도 따로 보존한다', async ({ page }) => {
    const { calls, metadata } = await memberRoutes(page, ownKey);
    await page.addInitScript(() => {
        if (localStorage.getItem('global_classroom_sessions')) return;
        const now = Date.now();
        localStorage.setItem('global_classroom_sessions', JSON.stringify([{
            id: 'prior', createdAt: now, updatedAt: now, title: '이전 대화', summary: '기존 요약',
            items: [{ id: 'local', original: 'Local', translated: '이전 번역', timestamp: now }],
        }]));
    });
    const { sent } = await classroom(page, false);
    await expect(page.getByTestId('card-original')).toHaveText(['Local']);
    // Two separate socket sends could let the admission render finish before the first caption.
    await page.evaluate(() => {
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function (this: WebSocket, data) {
            if (new URL(this.url).pathname === '/api/live-room' && JSON.parse(String(data)).type === 'join') {
                WebSocket.prototype.send = send;
                const receive = this.onmessage!;
                this.onmessage = event => {
                    receive.call(this, event);
                    if (JSON.parse(event.data).type !== 'joined') return;
                    receive.call(this, new MessageEvent('message', { data: JSON.stringify({
                        type: 'text', seq: 1, text: 'Remote 1', lang: 'auto', from: 'host',
                    }) }));
                };
            }
            send.call(this, data);
        };
    });
    await enter(page);
    await expect(page.getByTestId('live-read-notice')).toContainText('개인 키');
    await expect(page.getByTestId('card-original')).toHaveText(['Remote 1']);
    await leave(page);
    await page.reload();
    await expect(page.getByTestId('card-original')).toHaveText(['Remote 1']);
    await expect(page.getByTestId('card-translated-text')).toHaveCount(0);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('global_classroom_sessions') || '[]'));
    expect(saved).toMatchObject([
        { items: [{ original: 'Remote 1', translated: '', receivedLive: true }] },
        { id: 'prior', items: [{ original: 'Local', translated: '이전 번역' }] },
    ]);
    await newConversation(page);
    expect(sent).toEqual(['join', 'leave']);
    expect(calls).toEqual([]);
    expect(metadata).toEqual([]);
});

test('새로고침 후에도 번역한 수신 원문은 혼합 대화의 요약 요청에 들어가지 않는다', async ({ page }) => {
    const { metadata } = await memberRoutes(page);
    const { sendCaption } = await classroom(page);
    await enter(page);
    await expect(page.getByTestId('card-translated-text')).toHaveCount(2);
    await typeLocal(page);
    await expect(page.getByTestId('card-translated-text')).toHaveCount(3);
    sendCaption(3);
    await expect(page.getByTestId('card-translated-text')).toHaveCount(4);
    await leave(page);
    // A local row merged with a received one must retain the same protection.
    await page.getByTestId('card-more').last().click();
    await page.getByTestId('menu-merge-above').click();
    await expect(page.getByTestId('card-original').last()).toHaveText('Local Remote 3');
    const input = page.locator('#translation-input');
    await input.fill('Local');
    await input.press('Enter');
    await expect(page.getByTestId('card-translated-text')).toHaveCount(4);
    await page.reload();
    await expect(page.getByTestId('card-original')).toHaveText(['Remote 1', 'Remote 2', 'Local Remote 3', 'Local']);
    await newConversation(page);
    await expect.poll(() => metadata).toEqual([{ received: false, local: true }]);
});

async function mockSpeech(page: Page) {
    await page.addInitScript(() => {
        // Keep callbacks already queued before stop(), including interim speech.
        const recognizers: Recognition[] = [];
        class Recognition {
            onstart!: () => void;
            onresult!: (event: object) => void;
            stopped = false;
            start() { recognizers.push(this); this.onstart(); }
            stop() { this.stopped = true; }
        }
        Object.defineProperty(window, 'SpeechRecognition', { value: Recognition });
        Object.defineProperty(window, 'AudioContext', { value: class {
            async resume() {}
            async close() {}
        } });
        window.addEventListener('test-speech', event => {
            const detail = (event as CustomEvent).detail;
            const { index, text, final } = detail;
            detail.stopped = recognizers[index].stopped;
            recognizers[index].onresult({ resultIndex: 0, results: [{ 0: { transcript: text }, isFinal: final }] });
        });
    });
    return (index: number, text: string, final: boolean) => page.evaluate(detail => {
        window.dispatchEvent(new CustomEvent('test-speech', { detail }));
        return detail.stopped;
    }, { index, text, final, stopped: false });
}

async function startSpeech(page: Page, speak: Awaited<ReturnType<typeof mockSpeech>>) {
    await page.getByTitle('마이크 켜기').click();
    await expect(page.getByTitle('마이크 끄기')).toBeVisible();
    expect(await speak(0, 'Before', false)).toBe(false);
    await expect(page.getByText('Before', { exact: true })).toBeVisible();
}

async function expectSpeechStopped(page: Page, speak: Awaited<ReturnType<typeof mockSpeech>>) {
    expect.soft(await speak(0, 'After', false)).toBe(true);
    await expect(page.getByText('Before', { exact: true })).toHaveCount(0);
    await expect(page.getByText('After', { exact: true })).toHaveCount(0);
    await expect(page.getByTitle('마이크 켜기')).toBeVisible();
}

test('브라우저 인식도 제한 즉시 끝내고 재승인 뒤 옛 인식 결과를 버린다', async ({ page }) => {
    const { calls } = await memberRoutes(page);
    const speak = await mockSpeech(page);
    const room = await classroom(page, false);
    await enter(page);
    await startSpeech(page, speak);
    room.restrict('idle');
    await expect(page.getByTitle('발언권이 제한되었습니다.')).toBeDisabled();
    expect(await speak(0, 'Late', false)).toBe(true);
    await expect(page.getByTestId('card-original')).toHaveText(['Before']);
    room.restrict('approved');
    await page.getByTitle('마이크 켜기').click();
    await expect(page.getByTitle('마이크 끄기')).toBeVisible();
    expect(await speak(0, 'Old', true)).toBe(true);
    await expect(page.getByTestId('card-original')).toHaveText(['Before']);
    expect(calls).toEqual([]);
    expect(await speak(1, 'New', true)).toBe(false);
    await expect(page.getByTestId('card-original')).toHaveText(['Before', 'New']);
    await expect.poll(() => room.sent).toEqual(['join', 'text']);
});

test('전 방의 늦은 발화는 새 방에 표시·번역·송신하지 않고 새 마이크의 발화만 처리한다', async ({ page }) => {
    const { calls } = await memberRoutes(page);
    const speak = await mockSpeech(page);
    const { sent } = await classroom(page, false);
    await enter(page);
    await startSpeech(page, speak);
    await leave(page);
    await expectSpeechStopped(page, speak);
    await enter(page, '654321');
    expect(await speak(0, 'Late', true)).toBe(true);
    await speak(0, 'Delayed', false);
    await expect(page.getByTitle('마이크 켜기')).toBeVisible();
    await expect(page.getByTestId('conversation-card')).toHaveCount(0);
    await expect(page.getByText('Delayed', { exact: true })).toHaveCount(0);
    expect(calls).toEqual([]);
    expect(sent).toEqual(['join', 'leave', 'join']);
    await page.getByTitle('마이크 켜기').click();
    await expect(page.getByTitle('마이크 끄기')).toBeVisible();
    await speak(1, 'Current', true);
    await expect(page.getByTestId('card-original')).toHaveText(['Current']);
    await expect(page.getByTestId('card-translated-text')).toHaveText('번역 결과');
    expect(calls).toEqual(['/api/detect-language', '/api/translate']);
    await expect.poll(() => sent).toEqual(['join', 'leave', 'join', 'text']);
});

test('방장이 직접 방을 종료하면 로그아웃하지 않아도 마이크를 끄고 임시 자막을 지운다', async ({ page }) => {
    await memberRoutes(page);
    const speak = await mockSpeech(page);
    const { sent } = await classroom(page, false);
    await createRoom(page);
    await startSpeech(page, speak);
    await leave(page);
    await expectSpeechStopped(page, speak);
    await expect(page.getByTestId('profile-toggle')).toBeVisible();
    expect(sent).toEqual(['create', 'end']);
});

for (const reason of ['서버 종료', '재연결 시 계정 변경']) {
    test(`${reason}: 공유 방문이 끝나면 마이크를 끄고 임시 자막을 지운다`, async ({ page }) => {
        const { calls } = await memberRoutes(page);
        const speak = await mockSpeech(page);
        const room = await classroom(page, false);
        await enter(page);
        await startSpeech(page, speak);
        if (reason === '서버 종료') {
            room.end();
        } else {
            await page.route('**/auth/me', route => route.fulfill({ json: { authenticated: true, user: { ref: 'ddddccccbbbb' } } }));
            await room.disconnect();
            await expect(page.getByTestId('live-status')).toContainText('다시 연결하는 중');
        }
        await expect(page.getByTestId('live-status')).toBeVisible();
        await expect(page.getByTestId('live-status')).toHaveText('방이 종료됨');
        await expectSpeechStopped(page, speak);
        expect(calls).toEqual([]);
        expect(room.sent).toEqual(['join']);
    });
}

test('방 입장에 실패해도 일반 대화의 마이크와 임시 자막은 유지한다', async ({ page }) => {
    await memberRoutes(page);
    const speak = await mockSpeech(page);
    const { sent } = await classroom(page, false);
    await startSpeech(page, speak);
    await page.route('**/auth/me', route => route.fulfill({ status: 503, json: {} }));
    await share(page).click();
    await page.locator('#room-id-input').fill('123456');
    await page.getByTestId('live-join').click();
    await expect(page.getByTestId('live-error')).toBeVisible();
    await closeModal(page);
    await expect(page.getByText('Before', { exact: true })).toBeVisible();
    expect(await speak(0, 'Outside', false)).toBe(false);
    await expect(page.getByText('Outside', { exact: true })).toBeVisible();
    expect(sent).toEqual([]);
});

test('방 종료를 보낼 수 없으면 로그아웃을 보류하고 재연결 후에만 종료한다', async ({ page }) => {
    await memberRoutes(page);
    const speak = await mockSpeech(page);
    const sent: string[] = [];
    const errors: string[] = [];
    let host!: WebSocketRoute;
    let resume: WebSocketRoute | undefined;
    let logouts = 0;
    page.on('pageerror', err => errors.push(err.name));
    await page.route('**/auth/logout', route => {
        logouts++;
        return route.fulfill({ json: { ok: true, revoked: true } });
    });
    await page.routeWebSocket('**/api/live-room', ws => {
        ws.onMessage(data => {
            const { type } = JSON.parse(String(data));
            sent.push(type);
            if (type === 'create') {
                host = ws;
                admit(ws, '123456', true);
            }
            if (type === 'resume') resume = ws;
        });
    });
    const confirmLogout = async () => {
        await page.getByTestId('profile-toggle').click();
        await page.getByTestId('profile-menu').getByRole('button', { name: '로그아웃' }).click();
        const dialog = page.getByRole('alertdialog');
        await expect(dialog).toContainText('공유방을 종료하고 로그아웃하시겠습니까?');
        await dialog.getByRole('button', { name: '로그아웃' }).click();
    };
    await page.goto('/classroom');
    await expect(page.getByTestId('profile-toggle')).toBeVisible();
    await createRoom(page);
    await startSpeech(page, speak);
    await host.close();
    await expect(page.getByTestId('live-status')).toContainText('다시 연결하는 중');
    await confirmLogout();
    await expect(page.getByTestId('app-toast')).toContainText('요청을 처리하지 못했습니다.');
    await expect(page.getByTestId('profile-toggle')).toBeVisible();
    expect(logouts).toBe(0);
    await expect(page.getByText('Before', { exact: true })).toBeVisible();
    expect(await speak(0, 'Before', false)).toBe(false);
    await expect.poll(() => sent).toEqual(['create', 'resume']);
    admit(resume!, '123456', true);
    await expect(page.getByTestId('live-status')).toHaveCount(0);
    await expect(page.getByTitle('마이크 끄기')).toBeVisible();
    await expect(page.getByText('Before', { exact: true })).toBeVisible();
    await confirmLogout();
    await expect(page.getByTestId('login')).toBeVisible();
    await expectSpeechStopped(page, speak);
    await expect.poll(() => sent).toEqual(['create', 'resume', 'end']);
    expect(logouts).toBe(1);
    expect(errors).toEqual([]);
});
