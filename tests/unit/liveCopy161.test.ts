import { describe, expect, test, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import LiveSharingModal from '../../components/LiveSharingModal';
import { TRANSLATIONS, UI_LANGUAGES } from '../../constants';

const labels = [
    'shareReconnecting', 'shareEnded', 'shareLogoutPrompt', 'shareReadLogin', 'shareReadKey',
    'shareMicRevoked',
    'shareFull', 'shareLimited', 'shareAlreadyHosting', 'shareUnavailable', 'shareForbidden',
] as const;

describe('실시간 공유 안내', () => {
    test('16개 언어에서 상태, 이용 조건, 실패 원인을 각각 번역한다', () => {
        expect(UI_LANGUAGES).toHaveLength(16);
        for (const { code } of UI_LANGUAGES) {
            const screen = TRANSLATIONS[code].screen;
            for (const key of labels) {
                expect(screen[key], `${code}.${key}`).toMatch(/\S/);
                if (code !== 'en') expect(screen[key]).not.toBe(TRANSLATIONS.en.screen[key]);
            }
            expect(new Set(labels.map(key => screen[key])).size).toBe(labels.length);
        }
    });

    test('방장 로그아웃과 원문만 보는 두 경우에 필요한 조치를 구분한다', () => {
        const screen = TRANSLATIONS.ko.screen;
        expect(screen.shareReconnecting).toBe('다시 연결하는 중');
        expect(screen.shareEnded).toBe('방이 종료됨');
        expect(screen.shareMicRevoked).toBe('발언권이 끝나 마이크를 껐어요. 말하려면 다시 손을 들어 주세요.');
        expect(screen.shareLogoutPrompt).toBe('공유방을 종료하고 로그아웃하시겠습니까?');
        expect(screen.shareReadLogin).toMatch(/원문.*번역.*로그인/);
        expect(screen.shareReadKey).toMatch(/원문.*번역.*개인 키.*등록/);
    });
});

// Run the modal's handlers in Node, retaining state between renders without a browser.
const state = vi.hoisted(() => ({ index: 0, values: [] as unknown[] }));
vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    useState(initial: unknown) {
        const index = state.index++;
        if (!(index in state.values)) state.values[index] = initial;
        return [state.values[index], (value: unknown) => { state.values[index] = value; }];
    },
}));

type Props = Parameters<typeof LiveSharingModal>[0];
const ko = TRANSLATIONS.ko;
function dialog(options: Partial<Props> = {}) {
    state.values = [];
    const done = async () => {};
    const props: Props = {
        t: ko, uiLangCode: 'ko', title: ko.header.live, isOpen: true, signedIn: true,
        requestLogin: vi.fn(), loginLabel: ko.loginModalTitle, loginRequired: ko.interviewUi.loginRequired,
        closeLabel: ko.summaryClose, onClose: vi.fn(), roomId: null, roomStatus: 'idle', connection: 'idle',
        onJoin: done, onCreate: done, onLeave: done, micRestricted: true, handRaiseStatus: 'idle',
        pendingHandRaises: [], onToggleMicRestriction: done, onRaiseHand: done, onLowerHand: done,
        onApproveHandRaise: done, onDenyHandRaise: done, localStream: null, remoteStreams: {},
        isVideoOn: false, onStartVideo: done, onStopVideo: done, ...options,
    };
    const render = () => {
        state.index = 0;
        return LiveSharingModal(props);
    };
    const html = () => renderToStaticMarkup(render()) as string;
    const control = (id: string) => {
        const nodes = [render()];
        for (const node of nodes) {
            const p = node?.props;
            if (!p) continue;
            if (p.id === id || p['data-testid'] === id || p.role === id || p['aria-label'] === id) return p;
            nodes.push(...[p.children].flat(2));
        }
        throw new Error(`Missing control: ${id}`);
    };
    const enterCode = () => control('room-id-input').onChange({ target: { value: '012345' } });
    return { props, html, control, enterCode };
}

describe('공유방 연결 상태', () => {
    test('재연결 중에는 방장 작업, 연결 인원, 전송 중 표시를 보여 주지 않는다', () => {
        const { html } = dialog({
            roomStatus: 'hosting', connection: 'reconnecting', roomId: '012345',
            isVideoOn: true, remoteStreams: { peer: {} as MediaStream },
        });
        const markup = html();
        expect(markup.includes(ko.screen.shareReconnecting)).toBe(true);
        expect(markup.includes(ko.screen.shareHosting)).toBe(false);
        expect(markup.includes('role="switch"')).toBe(false);
        expect(markup.includes(ko.screen.shareConnected.replace('{count}', '1'))).toBe(false);
    });

    test('종료 후에는 예전 방의 손들기 대신 새 방 입장을 제공한다', () => {
        const { html } = dialog({ roomStatus: 'joined', connection: 'ended', roomId: '012345' });
        const markup = html();
        expect(markup.includes(ko.screen.shareEnded)).toBe(true);
        expect(markup.includes(ko.screen.shareRaiseHand)).toBe(false);
        expect(markup.includes('012345')).toBe(false);
        expect(markup.includes('id="room-id-input"')).toBe(true);
    });

    test('손들기 목록에서 기본 이름만 화면 언어에 맞춰 표시한다', () => {
        const pendingHandRaises = ['Student', 'Guest', '', 'Student Kim'].map((displayName, index) => ({
            studentUid: String(index), displayName,
        }));
        for (const { code } of UI_LANGUAGES) {
            const t = TRANSLATIONS[code];
            const { html } = dialog({
                t, uiLangCode: code, roomStatus: 'hosting', connection: 'connected', pendingHandRaises,
            });
            const names = Array.from(html().matchAll(/<bdi dir="auto"[^>]*>([^<]*)<\/bdi>/g), match => match[1]);
            expect(names, code).toEqual([t.screen.shareParticipant, t.screen.shareGuest, t.screen.shareGuest, 'Student Kim']);
        }
    });

    test('아랍어 공유 창은 오른쪽부터, 방 번호는 왼쪽부터 읽고 두 영상을 자르지 않는다', () => {
        const { html } = dialog({
            t: TRANSLATIONS.ar, uiLangCode: 'ar', roomStatus: 'joined', connection: 'connected',
            roomId: '012345', isVideoOn: true, localStream: {} as MediaStream,
            remoteStreams: { peer: {} as MediaStream },
        });
        const markup = html();
        expect(markup.includes('dir="rtl"')).toBe(true);
        expect(markup.includes('<bdi dir="ltr">012345</bdi>')).toBe(true);
        expect(markup.includes('overflow-y-auto')).toBe(true);
        expect(markup.match(/<video\b/g)?.length).toBe(2);
        expect(markup.match(/<video[^>]*object-contain/g)?.length).toBe(2);
    });
});

describe('공유방 요청 결과', () => {
    test.each([
        ['InvalidRoomError', 'shareInvalidRoom'],
        ['RoomFullError', 'shareFull'],
        ['RoomLimitedError', 'shareLimited'],
        ['AlreadyHostingError', 'shareAlreadyHosting'],
        ['UnavailableError', 'shareUnavailable'],
        ['ForbiddenError', 'shareForbidden'],
    ] as const)('%s: 만들기, 입장, 방장 작업에 같은 현지화 안내를 표시한다', async (name, key) => {
        const reject = async () => { throw Object.assign(new Error('internal'), { name }); };
        const entry = dialog({ onCreate: reject, onJoin: reject });
        await entry.control('live-create').onClick();
        expect(entry.html().includes(ko.screen[key])).toBe(true);
        entry.enterCode();
        await entry.control('live-join').onClick();
        expect(entry.html().includes(ko.screen[key])).toBe(true);
        expect(entry.props.onClose).not.toHaveBeenCalled();
        const host = dialog({ roomStatus: 'hosting', connection: 'connected', onToggleMicRestriction: reject });
        await host.control('switch').onClick();
        expect(host.html().includes(ko.screen[key])).toBe(true);
        expect(host.html().includes('internal')).toBe(false);
        host.props.t = TRANSLATIONS.ar;
        expect(host.html().includes(TRANSLATIONS.ar.screen[key])).toBe(true);
        host.props.connection = 'ended';
        expect(host.html().includes(TRANSLATIONS.ar.screen[key])).toBe(false);
    });

    test('비회원의 입장 대기 중에는 방 생성 중으로 표시하지 않고, 입장 후 창을 닫는다', async () => {
        const onJoin = vi.fn(async () => {});
        const guest = dialog({ signedIn: false, onJoin });
        guest.enterCode();
        const pending = guest.control('live-join').onClick();
        expect(guest.control('live-join').disabled).toBe(true);
        expect(guest.control('live-create').disabled).toBe(true);
        expect(guest.html().includes(ko.screen.shareCreating)).toBe(false);
        await pending;
        expect(onJoin).toHaveBeenCalledWith('012345');
        expect(guest.props.onClose).toHaveBeenCalledOnce();
    });

    test.each([true, false])('생성 응답을 기다릴 때만 닫기를 잠근다 (성공: %s)', async success => {
        const host = dialog({ onCreate: async () => {
            if (!success) throw new Error();
            return '012345';
        } });
        const pending = host.control('live-create').onClick();
        const close = host.control(host.props.closeLabel);
        close.onClick();
        expect(host.props.onClose).not.toHaveBeenCalled();
        expect(close.disabled).toBe(true);
        await pending;
        const unlocked = host.control(host.props.closeLabel);
        expect(unlocked.disabled).toBe(false);
        unlocked.onClick();
        expect(host.props.onClose).toHaveBeenCalledOnce();
    });

    test('참여자는 입장 응답을 기다리는 중에도 닫기로 취소할 수 있다', async () => {
        let cancel!: () => void;
        const onJoin = () => new Promise<void>((_, reject) => { cancel = () => reject(new Error()); });
        const onClose = vi.fn(() => cancel());
        const entry = dialog({ onJoin, onClose });
        entry.enterCode();
        const pending = entry.control('live-join').onClick();
        const close = entry.control(entry.props.closeLabel);
        expect(close.disabled).not.toBe(true);
        close.onClick();
        await pending;
        expect(onClose).toHaveBeenCalledOnce();
        expect(entry.control('live-join').disabled).toBe(false);
    });

    test('방을 만들면 방 번호를 확인할 수 있게 창을 열어 둔다', async () => {
        const onCreate = vi.fn(async () => '012345');
        const host = dialog({ onCreate });
        await host.control('live-create').onClick();
        expect(onCreate).toHaveBeenCalledOnce();
        expect(host.props.onClose).not.toHaveBeenCalled();
    });

    test('방 번호가 숫자 여섯 자리가 아니면 입장 요청 없이 안내한다', async () => {
        const onJoin = vi.fn(async () => {});
        const entry = dialog({ onJoin });
        entry.control('room-id-input').onChange({ target: { value: '12345x' } });
        await entry.control('live-join').onClick();
        expect(onJoin).not.toHaveBeenCalled();
        expect(entry.html().includes(ko.screen.shareInvalidRoom)).toBe(true);
        entry.enterCode();
        expect(entry.html().includes(ko.screen.shareInvalidRoom)).toBe(false);
    });

    test('카메라 권한 문제와 공유방 접근 거부를 구분한다', async () => {
        const participant = dialog({
            roomStatus: 'joined', connection: 'connected',
            onStartVideo: async () => { throw new Error(); },
        });
        await participant.control('live-start-video').onClick();
        expect(participant.html().includes(ko.screen.shareVideoFailed)).toBe(true);
        participant.props.onStartVideo = async () => { throw Object.assign(new Error(), { name: 'ForbiddenError' }); };
        await participant.control('live-start-video').onClick();
        expect(participant.html().includes(ko.screen.shareForbidden)).toBe(true);
        expect(participant.html().includes(ko.screen.shareVideoFailed)).toBe(false);
    });

    test.each(['live-create', 'live-start-video'])('%s: 비회원에게는 로그인만 안내한다', async id => {
        const action = vi.fn(async () => {});
        const inRoom = id !== 'live-create';
        const guest = dialog({
            signedIn: false, roomStatus: inRoom ? 'joined' : 'idle', connection: inRoom ? 'connected' : 'idle',
            onCreate: action, onRaiseHand: action, onStartVideo: action,
        });
        await guest.control(id).onClick();
        expect(action).not.toHaveBeenCalled();
        expect(guest.props.requestLogin).not.toHaveBeenCalled();
        expect(guest.html().includes(ko.interviewUi.loginRequired)).toBe(true);
    });

    // #194: a guest no longer gets a hand-raise button that only asks for a sign-in.
    test('live-raise: 비회원에게는 손들기 단추 대신 로그인 안내와 로그인 단추를 보여 준다', async () => {
        const action = vi.fn(async () => {});
        const guest = dialog({
            signedIn: false, roomStatus: 'joined', connection: 'connected', micRestricted: true, onRaiseHand: action,
        });
        expect(guest.html()).not.toContain('data-testid="live-raise"');
        expect(guest.html()).toContain('data-testid="live-guest-login"');
        expect(guest.html()).toContain(ko.screen.shareGuestLoginPrompt);
        await guest.control('live-guest-login').onClick();
        expect(action).not.toHaveBeenCalled();
        expect(guest.props.requestLogin).toHaveBeenCalledTimes(1);
    });
});
