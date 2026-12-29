import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';

const notice = '발언권이 끝나 마이크를 껐어요. 말하려면 다시 손을 들어 주세요.';
const off = '마이크 끄기';
const on = '마이크 켜기';
const locked = '발언권이 제한되었습니다.';
type Hand = 'idle' | 'approved' | 'denied' | 'pending';

// Keep the real classroom capture, drain and socket handlers. Only the inputs
// (a local audio track, transcription callbacks and server frames) are synthetic.
async function setup(page: Page, initial: Hand = 'approved', delayOpen = false) {
    let ws: WebSocketRoute;
    let resumes = 0;
    const sent: string[] = [];
    const translated: string[] = [];
    const state = (hand: Hand, restricted = true, grant?: string, received = 0) => ws.send(JSON.stringify({
        type: 'state', hand, restricted, pending: [], peers: [], ...(grant && { grant, received }),
    }));
    const joined = (epoch = 'first') => ws.send(JSON.stringify({
        type: 'joined', roomId: '123456', host: false, id: 'student', seq: 0, epoch, ticket: 'opaque',
    }));
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
    await page.route('**/auth/me', route => route.fulfill({ json: { authenticated: true, user: { ref: 'aaaabbbbcccc' } } }));
    await page.route('**/api/*', route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/api/membership') return route.fulfill({ json: { gate: true, signedIn: true, access: 'shared', tier: 'plus' } });
        if (path === '/api/live-token') return route.fulfill({ json: { token: 'fixture' } });
        if (path === '/api/translate') translated.push(route.request().postDataJSON().text);
        return route.fulfill({ json: { code: 'en', translated: '번역 결과' } });
    });
    await page.routeWebSocket('**/api/live-room', socket => {
        socket.onMessage(data => {
            const cmd = JSON.parse(String(data));
            if (cmd.type === 'text') sent.push(cmd.text);
            if (cmd.type === 'resume') {
                ws = socket;
                resumes++;
            }
            if (cmd.type === 'join') {
                ws = socket;
                joined();
                state(initial, initial !== 'idle');
            }
        });
    });
    await page.addInitScript(hold => {
        const tracks: MediaStreamTrack[] = [];
        const sessions: { onopen(): void; onmessage(event: object): void }[] = [];
        const drains: number[] = [];
        const closed: number[] = [];
        const sources: AudioContext[] = [];
        let processor: ScriptProcessorNode;
        const create = AudioContext.prototype.createScriptProcessor;
        AudioContext.prototype.createScriptProcessor = function (...args) {
            processor = create.apply(this, args);
            return processor;
        };
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
            getUserMedia: async () => {
                const audio = new AudioContext();
                sources.push(audio);
                const { stream } = audio.createMediaStreamDestination();
                tracks.push(...stream.getAudioTracks());
                return stream;
            },
        } });
        Object.assign(window, {
            ai_client: { live: { connect: async ({ callbacks }: { callbacks: typeof sessions[number] }) => {
                const i = sessions.push(callbacks) - 1;
                if (!hold) window.setTimeout(() => callbacks.onopen(), 0);
                return {
                    sendRealtimeInput: (msg: { audioStreamEnd?: boolean }) => {
                        if (msg.audioStreamEnd) drains.push(i);
                    },
                    close: () => closed.push(i),
                };
            } } },
            micFixture: {
                inspect: () => ({ tracks: tracks.map(track => track.readyState), drains, closed, count: sessions.length }),
                open: () => sessions[0].onopen(),
                emptyTurn: () => {
                    const inputBuffer = processor.context.createBuffer(1, 1024, 16000);
                    inputBuffer.getChannelData(0).fill(0.05);
                    processor.onaudioprocess!.call(processor, { inputBuffer } as AudioProcessingEvent);
                    sessions[0].onmessage({ serverContent: { turnComplete: true } });
                },
                speak: (i: number, text: string, final: boolean) => sessions[i].onmessage({ serverContent: final
                    ? { inputTranscription: { text, finished: true }, turnComplete: true }
                    : { interimInputTranscription: { text } } }),
            },
        });
    }, delayOpen);
    await page.goto('/classroom');
    await expect(page.getByTestId('profile-toggle')).toBeVisible();
    await page.getByTestId('tools').getByRole('button').last().click();
    await page.locator('#room-id-input').fill('123456');
    await page.getByTestId('live-join').click();
    await expect(page.getByTestId('live-sharing-modal')).toHaveCount(0);
    const inspect = () => page.evaluate(() => (window as any).micFixture.inspect());
    const speak = (text: string, final = true, i = 0) => page.evaluate(
        args => (window as any).micFixture.speak(...args), [i, text, final]);
    const start = async () => {
        await page.getByTitle(on, { exact: true }).click();
        if (delayOpen) await expect.poll(async () => (await inspect()).count).toBe(1);
        else await expect.poll(async () => (await inspect()).tracks.at(-1)).toBe('live');
    };
    const interrupt = async () => {
        await ws.close();
        await expect(page.getByTestId('live-status')).toHaveText('다시 연결하는 중');
        await expect.poll(() => resumes).toBe(1);
    };
    const ended = () => ws.send(JSON.stringify({ type: 'ended' }));
    return { start, state, interrupt, joined, sent, translated, inspect, speak, ended };
}

for (const cause of ['서버 재시작', '방장이 제한을 켬', '승인 취소', '거절', '재접속 시 승인 소실']) {
    test(`${cause}: 장치를 놓고 끝말은 본인에게 한 번만 남기며 재승인 후에도 전송하지 않는다`, async ({ page }) => {
        const r = await setup(page, cause === '방장이 제한을 켬' ? 'idle' : 'approved');
        await r.start();
        await r.speak('Partial', false);
        await expect(page.getByText('Partial', { exact: true })).toBeVisible();
        if (cause === '서버 재시작' || cause === '재접속 시 승인 소실') {
            await r.interrupt();
            await r.speak('Offline');
            await expect(page.getByTestId('card-original')).toHaveText(['Offline']);
            await r.speak('Partial', false);
            r.joined(cause === '서버 재시작' ? 'next' : 'first');
        }
        const hand = cause === '거절' ? 'denied' : 'idle';
        r.state(hand);
        r.state(hand);
        await expect(page.getByTitle(locked, { exact: true })).toBeDisabled();
        await expect.poll(async () => (await r.inspect()).tracks, { timeout: 1800 }).toEqual(['ended']);
        expect((await r.inspect()).drains).toEqual([0]);
        await expect(page.getByText(notice, { exact: true })).toHaveCount(1);
        await r.speak('Final tail');
        await expect(page.getByTestId('card-original').filter({ hasText: 'Final tail' })).toHaveCount(1);
        await expect(page.getByText('Partial', { exact: true })).toHaveCount(0);
        await expect.poll(async () => (await r.inspect()).closed).toContain(0);
        r.state('approved');
        await r.start();
        await r.speak('Stale');
        await r.speak('New', true, 1);
        await expect.poll(() => r.sent).toEqual(['New']);
        expect(r.translated).not.toContain('Final tail');
        await expect(page.getByText(notice, { exact: true })).toHaveCount(1);
        await page.getByTitle(off, { exact: true }).click();
        await expect.poll(async () => (await r.inspect()).tracks).toEqual(['ended', 'ended']);
        expect(r.sent).toEqual(['New']);
    });
}

test('발언권이 끝나고 최종 응답이 없어도 마지막 임시 자막이 본인 기록에 한 번 남는다', async ({ page }) => {
    const r = await setup(page);
    await r.start();
    await r.speak('Last words', false);
    await expect(page.getByText('Last words', { exact: true })).toBeVisible();
    r.state('idle');
    await expect(page.getByTestId('card-original')).toHaveText(['Last words'], { timeout: 3000 });
    expect(r.sent).toEqual([]);
    expect(r.translated).toEqual([]);
});

test('마이크 연결 중 제한되면 뒤늦게 열린 세션은 닫고 장치를 잡지 않는다', async ({ page }) => {
    const r = await setup(page, 'idle', true);
    await r.start();
    r.state('idle');
    await expect(page.getByTitle(locked, { exact: true })).toBeDisabled();
    await page.evaluate(() => (window as any).micFixture.open());
    await expect.poll(async () => (await r.inspect()).closed, { timeout: 1800 }).toContain(0);
    expect((await r.inspect()).tracks).toEqual([]);
    await expect(page.getByText(notice, { exact: true })).toHaveCount(1);
    expect(r.sent).toEqual([]);
});

test('승인이 유지된 짧은 단절: 상태 확인까지 기다리고 확정 문장을 순서대로 한 번씩만 전송한다', async ({ page }) => {
    const r = await setup(page);
    await r.start();
    await r.speak('First');
    await expect.poll(() => r.sent).toEqual(['First']);
    await r.interrupt();
    await r.speak('Second');
    await expect(page.getByTestId('card-original')).toHaveText(['First', 'Second']);
    r.joined();
    await r.speak('Third');
    await expect(page.getByTestId('card-original')).toHaveText(['First', 'Second', 'Third']);
    expect(r.sent).toEqual(['First']);
    r.state('approved');
    r.state('approved');
    await expect.poll(() => r.sent).toEqual(['First', 'Second', 'Third']);
    await r.speak('Fourth');
    await expect.poll(() => r.sent).toEqual(['First', 'Second', 'Third', 'Fourth']);
    await expect(page.getByTestId('card-original')).toHaveText(r.sent);
    expect(await r.inspect()).toMatchObject({ tracks: ['live'], drains: [], count: 1 });
    await expect(page.getByText(notice, { exact: true })).toHaveCount(0);
});

test('단절 중 제한을 켰다 풀어도 그동안의 말은 학생 기록에만 남는다', async ({ page }) => {
    const r = await setup(page, 'idle');
    r.state('idle', false, 'a'.repeat(22));
    await r.start();
    await r.interrupt();
    await r.speak('Private');
    await expect(page.getByTestId('card-original')).toHaveText(['Private']);
    r.joined();
    r.state('idle', false, 'b'.repeat(22));
    // 기대값: 최종 상태가 허용이어도 이전 발화는 번역하거나 방에 보내지 않는다.
    await expect.poll(async () => (await r.inspect()).tracks).toEqual(['ended']);
    await expect(page.getByText(notice, { exact: true })).toHaveCount(1);
    expect(r.translated).toEqual([]);
    expect(r.sent).toEqual([]);
    await r.start();
    await r.speak('Fresh', true, 1);
    await expect.poll(() => r.sent).toEqual(['Fresh']);
    await expect(page.getByTestId('card-original')).toHaveText(['Private', 'Fresh']);
});

test('단절 중 종료된 방의 복귀 응답은 장치와 대기 발화를 정리한다', async ({ page }) => {
    const r = await setup(page);
    await r.start();
    await r.interrupt();
    await r.speak('Unsent');
    await expect(page.getByTestId('card-original')).toHaveText(['Unsent']);
    r.ended();
    await expect(page.getByText('방이 종료됨', { exact: true })).toBeVisible();
    await expect.poll(async () => (await r.inspect()).tracks).toEqual(['ended']);
    expect(r.sent).toEqual([]);
    expect(r.translated).toEqual([]);
});

test('재연결 중에도 본인이 끌 수 있고 이후 제한 상태가 와도 다시 켜지지 않는다', async ({ page }) => {
    const r = await setup(page);
    await r.start();
    await r.interrupt();
    await page.getByTitle(off, { exact: true }).click();
    await expect.poll(async () => (await r.inspect()).tracks).toEqual(['ended']);
    r.joined();
    r.state('idle');
    await expect(page.getByTitle(locked, { exact: true })).toBeDisabled();
    await expect(page.getByText(notice, { exact: true })).toHaveCount(0);
});

test('서버가 바뀐 입장 응답만 와도 상태를 기다리지 않고 마이크를 놓는다', async ({ page }) => {
    const r = await setup(page);
    await r.start();
    await r.interrupt();
    r.joined('next');
    await expect.poll(async () => (await r.inspect()).tracks, { timeout: 1800 }).toEqual(['ended']);
    await expect(page.getByText(notice, { exact: true })).toHaveCount(1);
    await r.speak('Private');
    await expect(page.getByTestId('card-original')).toHaveText(['Private']);
    r.state('idle');
    await expect(page.getByTitle(locked, { exact: true })).toBeDisabled();
    await expect(page.getByText(notice, { exact: true })).toHaveCount(1);
    expect(r.sent).toEqual([]);
    expect(r.translated).toEqual([]);
});

test('같은 방에서 새 대화로 바꾼 뒤 발언권이 끝나도 이전 임시 자막은 넘어오지 않는다', async ({ page }) => {
    const r = await setup(page);
    await r.start();
    await r.speak('Previous', false);
    await expect(page.getByText('Previous', { exact: true })).toBeVisible();
    await page.getByTestId('new-conversation').click();
    await expect.poll(async () => (await r.inspect()).tracks).toEqual(['ended']);
    await r.start();
    r.state('idle');
    await expect.poll(async () => (await r.inspect()).tracks).toEqual(['ended', 'ended']);
    await expect(page.getByText(notice, { exact: true })).toBeVisible();
    await expect(page.getByTestId('card-original')).toHaveCount(0);
    await expect(page.getByText('Previous', { exact: true })).toHaveCount(0);
    expect(r.sent).toEqual([]);
    expect(r.translated).toEqual([]);
});

for (const recoveryFirst of [true, false]) {
    test(`승인 취소 때 이전 발화 복구와 끝말 확정을 각각 한 번 보존한다 (복구 먼저: ${recoveryFirst})`, async ({ page }) => {
        const r = await setup(page);
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        await page.route('**/api/transcribe', async route => {
            await held;
            await route.fulfill({ json: { text: 'Earlier' } });
        });
        await r.start();
        const requested = page.waitForRequest('**/api/transcribe');
        await page.evaluate(() => (window as any).micFixture.emptyTurn());
        await requested;
        await r.speak('Partial', false);
        await expect(page.getByText('Partial', { exact: true })).toBeVisible();
        r.state('idle');
        await expect.poll(async () => (await r.inspect()).drains).toEqual([0]);
        const originals = page.getByTestId('card-original');
        if (recoveryFirst) {
            release();
            await expect(originals.filter({ hasText: 'Earlier' })).toHaveCount(1);
            await r.speak('Latest');
        } else {
            await r.speak('Latest');
            await expect(originals).toHaveText(['Latest']);
            release();
        }
        await expect(originals).toHaveText(['Earlier', 'Latest']);
        expect(r.sent).toEqual([]);
        expect(r.translated).toEqual([]);
    });
}

test('제한 없는 방의 수동 끄기는 기존처럼 끝말을 한 번 송신한다', async ({ page }) => {
    const r = await setup(page, 'idle');
    await r.start();
    await r.speak('Free', false);
    await page.getByTitle(off, { exact: true }).click();
    await r.speak('Free final');
    await expect.poll(() => r.sent).toEqual(['Free final']);
    await expect(page.getByTestId('card-original')).toHaveText(['Free final']);
    await expect(page.getByText(notice, { exact: true })).toHaveCount(0);
});
