import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useLiveSharing } from '../../hooks/useLiveSharing';

/**
 * Issue #33 regression tests.
 *
 * Covers: room lifecycle stability across startWebRTC, socket listener
 * ownership/disposal, leave/rejoin callback isolation, and delivery of server-side allocation errors.
 *
 * The repo ships without jsdom/@testing-library, so the hook runs against a
 * minimal React dispatcher that reproduces the exact semantics this issue is
 * about: an effect re-runs its previous cleanup whenever a dependency
 * changes identity (the root cause of WEBRTC_START_RESETS_ROOM).
 */
const reactRuntime = vi.hoisted(() => {
    interface EffectSlot {
        deps: unknown[] | undefined;
        cleanup: (() => void) | undefined;
        mounted: boolean;
    }

    let hookIndex = 0;
    let stateSlots: unknown[] = [];
    let refSlots: Array<{ current: unknown } | undefined> = [];
    let callbackSlots: Array<{ value: unknown; deps: unknown[] | undefined } | undefined> = [];
    let memoSlots: Array<{ value: unknown; deps: unknown[] | undefined } | undefined> = [];
    let effectSlots: Array<EffectSlot | undefined> = [];
    let dirty = false;
    let pendingEffects: Array<() => void> = [];

    const depsChanged = (prev: unknown[] | undefined, next: unknown[] | undefined): boolean => {
        if (prev === undefined || next === undefined) return true;
        if (prev.length !== next.length) return true;
        return prev.some((value, index) => !Object.is(value, next[index]));
    };

    const useState = <T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] => {
        const index = hookIndex++;
        if (!(index in stateSlots)) {
            stateSlots[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
        }
        const setState = (next: T | ((prev: T) => T)): void => {
            const prev = stateSlots[index] as T;
            const value = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
            if (!Object.is(prev, value)) {
                stateSlots[index] = value;
                dirty = true;
            }
        };
        return [stateSlots[index] as T, setState];
    };

    const useRef = <T>(initial: T): { current: T } => {
        const index = hookIndex++;
        if (!(index in refSlots)) {
            refSlots[index] = { current: initial };
        }
        return refSlots[index] as { current: T };
    };

    const useCallback = <T>(factory: T, deps: unknown[] | undefined): T => {
        const index = hookIndex++;
        const slot = callbackSlots[index];
        if (!slot || depsChanged(slot.deps, deps)) {
            callbackSlots[index] = { value: factory, deps };
        }
        return callbackSlots[index]!.value as T;
    };

    const useMemo = <T>(factory: () => T, deps: unknown[] | undefined): T => {
        const index = hookIndex++;
        const slot = memoSlots[index];
        if (!slot || depsChanged(slot.deps, deps)) {
            memoSlots[index] = { value: factory(), deps };
        }
        return memoSlots[index]!.value as T;
    };

    const useEffect = (effect: () => void | (() => void), deps?: unknown[]): void => {
        const index = hookIndex++;
        let slot = effectSlots[index];
        if (!slot) {
            slot = { deps: undefined, cleanup: undefined, mounted: false };
            effectSlots[index] = slot;
        }
        const currentSlot = slot;
        const changed = !currentSlot.mounted || depsChanged(currentSlot.deps, deps);
        currentSlot.deps = deps;
        if (changed) {
            pendingEffects.push(() => {
                if (currentSlot.cleanup) currentSlot.cleanup();
                const result = effect();
                currentSlot.cleanup = typeof result === 'function' ? result : undefined;
                currentSlot.mounted = true;
            });
        }
    };

    const renderOnce = (component: () => unknown): unknown => {
        hookIndex = 0;
        return component();
    };

    const flush = (component: () => unknown): void => {
        let guard = 0;
        while (dirty || pendingEffects.length > 0) {
            guard += 1;
            if (guard > 200) throw new Error('render loop did not settle');
            if (dirty) {
                dirty = false;
                renderOnce(component);
            }
            const runs = pendingEffects;
            pendingEffects = [];
            runs.forEach(run => run());
        }
    };

    const runUnmount = (): void => {
        pendingEffects = [];
        effectSlots.forEach(slot => {
            if (!slot) return;
            if (slot.mounted && slot.cleanup) slot.cleanup();
            slot.mounted = false;
            slot.cleanup = undefined;
        });
    };

    const reset = (): void => {
        hookIndex = 0;
        stateSlots = [];
        refSlots = [];
        callbackSlots = [];
        memoSlots = [];
        effectSlots = [];
        dirty = false;
        pendingEffects = [];
    };

    const createRenderer = <T>(component: () => T) => {
        let current: T | undefined;
        const wrapped = (): T => {
            current = component();
            return current;
        };
        return {
            render(): void {
                renderOnce(wrapped);
                flush(wrapped);
            },
            flush(): void {
                flush(wrapped);
            },
            unmount(): void {
                runUnmount();
            },
            get current(): T {
                if (current === undefined) throw new Error('renderer has not mounted yet');
                return current;
            },
        };
    };

    return { useState, useRef, useCallback, useMemo, useEffect, createRenderer, reset };
});

vi.mock('react', () => ({
    useState: reactRuntime.useState,
    useRef: reactRuntime.useRef,
    useCallback: reactRuntime.useCallback,
    useMemo: reactRuntime.useMemo,
    useEffect: reactRuntime.useEffect,
}));

class Socket {
    static list: Socket[] = [];
    sent: any[] = [];
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(public url: string) { Socket.list.push(this); }
    send(frame: string) { this.sent.push(JSON.parse(frame)); }
    open() {
        this.readyState = 1;
        this.onopen?.();
    }
    close() {
        this.readyState = 3;
        this.onclose?.();
    }
    receive(packet: object) { this.onmessage?.({ data: JSON.stringify(packet) }); }
    joined(host = false, seq = 0, epoch = 'one', roomId = '123456') {
        this.receive({ type: 'joined', roomId, ticket: 'opaque', id: 'self', host, seq, epoch });
        this.receive({ type: 'state', hand: 'idle', pending: [], peers: [], restricted: false });
    }
    text(seq: number) { this.receive({ type: 'text', from: 'other', text: String(seq), lang: 'en', seq }); }
}

const refresh = vi.fn(async () => Response.json({ authenticated: true, user: { ref: 'aaaabbbbcccc' } }));
const stop = vi.fn();
const received = vi.fn();
const entered = vi.fn();
const user = { uid: 'aaaabbbbcccc' };
function render() {
    const view = reactRuntime.createRenderer(() => useLiveSharing({ user, onMessageReceived: received, onEntered: entered }));
    view.render();
    return view;
}

beforeEach(() => {
    vi.useFakeTimers();
    reactRuntime.reset();
    Socket.list = [];
    vi.stubGlobal('location', new URL('https://class.example/'));
    vi.stubGlobal('fetch', refresh);
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } });
});
afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

async function open(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    const socket = Socket.list.at(-1)!;
    expect(socket.url).toBe('wss://class.example/api/live-room');
    socket.open();
    return socket;
}

async function enter(view: ReturnType<typeof render>, host = false) {
    const pending = host ? view.current.createRoom() : view.current.joinRoom('123456');
    const socket = await open();
    expect(socket.sent).toEqual([host ? { type: 'create', delivery: 2 } : { type: 'join', roomId: '123456', delivery: 2 }]);
    socket.joined(host);
    await pending;
    view.flush();
    return socket;
}

describe('#33 video and listener ownership', () => {
    test.each([true, false])('video start/stop preserves room, leave closes only for host=%s', async host => {
        const view = render();
        const socket = await enter(view, host);
        for (let i = 0; i < 3; i++) {
            await view.current.startWebRTC();
            view.flush();
            expect(view.current).toMatchObject({ isVideoOn: true, roomStatus: host ? 'hosting' : 'joined', roomId: '123456', isHost: host });
            await view.current.stopWebRTC();
            view.flush();
            expect(view.current.isVideoOn).toBe(false);
            expect(socket.sent.slice(-2)).toEqual([{ type: 'video', value: true }, { type: 'video', value: false }]);
        }
        expect(stop).toHaveBeenCalledTimes(3);
        expect(Socket.list).toHaveLength(1);
        await view.current.leaveRoom();
        view.flush();
        expect(socket.sent.at(-1)).toEqual({ type: host ? 'end' : 'leave' });
        expect(socket.readyState).toBe(3);
        expect(socket.onmessage).toBeNull();
        expect(view.current.roomStatus).toBe('idle');
    });

    test.each(['approved', 'unrestricted'])('video audio stays off after permission returns: %s', async mode => {
        const view = render();
        const socket = await enter(view);
        const audio = vi.fn();
        const camera = vi.fn();
        const getUserMedia = vi.fn(async () => ({ getTracks: () => [
            { kind: 'audio', stop: audio }, { kind: 'video', stop: camera },
        ] }));
        vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
        await view.current.startWebRTC();
        view.flush();
        expect(view.current.isVideoOn).toBe(true);
        const state = { type: 'state', hand: 'idle', restricted: true, pending: [], peers: [] };
        socket.receive(state);
        view.flush();
        expect(audio).toHaveBeenCalledOnce();
        expect(camera).toHaveBeenCalledOnce();
        expect(view.current.isVideoOn).toBe(false);
        await view.current.startWebRTC();
        socket.receive({ ...state, restricted: mode === 'approved', hand: mode === 'approved' ? 'approved' : 'idle' });
        view.flush();
        expect(view.current.isVideoOn).toBe(false);
        expect(getUserMedia).toHaveBeenCalledOnce();
        expect(socket.sent.filter(row => row.type === 'video').map(row => row.value)).toEqual([true, false]);
        await view.current.startWebRTC();
        view.flush();
        expect(view.current.isVideoOn).toBe(true);
        expect(getUserMedia).toHaveBeenCalledTimes(2);
        view.unmount();
    });

    test('a capture prompt crossing revocation cannot publish late audio', async () => {
        const view = render();
        const socket = await enter(view);
        let finish!: () => void;
        const gate = new Promise<void>(resolve => { finish = resolve; });
        vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => {
            await gate;
            return { getTracks: () => [{ kind: 'audio', stop }] };
        } } });
        const pending = view.current.startWebRTC();
        const state = { type: 'state', hand: 'idle', restricted: true, pending: [], peers: [] };
        socket.receive(state);
        socket.receive({ ...state, restricted: false });
        finish();
        await pending;
        view.flush();
        expect(stop).toHaveBeenCalledOnce();
        expect(view.current.isVideoOn).toBe(false);
        expect(socket.sent.map(p => p.type)).toEqual(['join']);
        view.unmount();
    });

    test('unmount closes signaling and media but does not end a recoverable room', async () => {
        const view = render();
        const socket = await enter(view, true);
        await view.current.startWebRTC();
        view.unmount();
        expect(stop).toHaveBeenCalledOnce();
        expect(socket.onmessage).toBeNull();
        expect(socket.onclose).toBeNull();
        expect(socket.readyState).toBe(3);
        expect(socket.sent.map(p => p.type)).not.toContain('end');
        expect(vi.getTimerCount()).toBe(0);
    });

    test('queued callback cannot write to a new room; new messages arrive once', async () => {
        const view = render();
        const a = await enter(view);
        const stale = a.onmessage!;
        await view.current.leaveRoom();
        const b = await enter(view);
        stale({ data: JSON.stringify({ type: 'ended' }) });
        stale({ data: JSON.stringify({ type: 'text', seq: 1, text: 'old', lang: 'en' }) });
        b.text(1);
        b.text(1);
        expect(received.mock.calls).toEqual([['1', 'en']]);
        expect(entered).toHaveBeenCalledTimes(2);
        view.unmount();
    });
});

describe('#161 visit-scoped transcripts', () => {
    test.each(['654321', '123456'])('a delayed broadcast cannot follow a new visit to %s', async roomId => {
        const view = render();
        const idle = view.current;
        await enter(view);
        const previous = view.current;
        await previous.leaveRoom();
        const pending = view.current.joinRoom(roomId);
        const next = await open();
        next.joined(false, 0, 'one', roomId);
        await pending;
        view.flush();

        idle.broadcastMessage('1', 'en');
        previous.broadcastMessage('2', 'en');
        expect(next.sent.map(p => p.type)).toEqual(['join']);
        expect(previous.isCurrentVisit()).toBe(false);
        expect(view.current.isCurrentVisit()).toBe(true);
        view.current.broadcastMessage('3', 'en');
        expect(next.sent.map(p => p.type)).toEqual(['join', 'text']);
        view.unmount();
    });

    test('idle and room callbacks expire at admission, exit and unmount, not on ordinary renders', async () => {
        const view = render();
        const idle = view.current.isCurrentVisit;
        view.render();
        expect(view.current.isCurrentVisit).toBe(idle);
        expect(idle()).toBe(true);
        entered.mockImplementationOnce(() => expect(idle()).toBe(false));
        await enter(view, true);
        const host = view.current.isCurrentVisit;
        expect(host()).toBe(true);
        await view.current.leaveRoom();
        expect(host()).toBe(false);
        view.flush();
        expect(idle()).toBe(false);
        const outside = view.current.isCurrentVisit;
        expect(outside()).toBe(true);
        view.unmount();
        expect(outside()).toBe(false);
    });

    test('state and reconnection preserve both callbacks until the server ends the visit', async () => {
        const view = render();
        const first = await enter(view);
        const { isCurrentVisit, broadcastMessage } = view.current;
        const sameVisit = () => {
            view.flush();
            expect(view.current.isCurrentVisit).toBe(isCurrentVisit);
            expect(view.current.broadcastMessage).toBe(broadcastMessage);
            expect(isCurrentVisit()).toBe(true);
        };
        first.receive({ type: 'state', hand: 'approved', pending: [], peers: [], restricted: true });
        sameVisit();
        first.close();
        sameVisit();
        const resumed = await open(500);
        resumed.joined(false, 0, 'two');
        sameVisit();
        broadcastMessage('1', 'en');
        expect(resumed.sent.map(p => p.type)).toEqual(['resume', 'text']);
        resumed.receive({ type: 'ended' });
        expect(isCurrentVisit()).toBe(false);
        view.unmount();
    });

    test('a lost grant invalidates old speech immediately, even if the room approves again before rendering', async () => {
        const view = render();
        const socket = await enter(view);
        const before = view.current.broadcastMessage;
        const state = { type: 'state', hand: 'idle', restricted: true, peers: [], pending: [] };
        socket.receive(state);
        before('revoked', 'en');
        socket.receive({ ...state, hand: 'approved' });
        before('old grant', 'en');
        view.flush();
        before('late', 'en');
        view.current.broadcastMessage('new', 'en');
        expect(socket.sent.filter(x => x.type === 'text').map(x => x.text)).toEqual(['new']);
        view.unmount();
    });

    test('a reconnect cannot release unsent speech before state, after revocation or on a new server', async () => {
        const view = render();
        const first = await enter(view);
        const say = view.current.broadcastMessage;
        first.close();
        say('in backoff', 'en');
        const second = await open(500);
        second.receive({ type: 'joined', roomId: '123456', host: false, epoch: 'one', ticket: 'opaque', seq: 0 });
        say('before state', 'en');
        expect(second.sent.map(x => x.type)).toEqual(['resume']);
        const state = { type: 'state', hand: 'idle', restricted: true, pending: [], peers: [] };
        second.receive(state);
        second.receive({ ...state, hand: 'approved' });
        view.flush();
        expect(second.sent.map(x => x.type)).toEqual(['resume']);
        second.close();
        view.current.broadcastMessage('old server', 'en');
        const third = await open(500);
        third.joined(false, 0, 'other');
        expect(third.sent.map(x => x.type)).toEqual(['resume']);
        view.unmount();
    });

    test('a callback captured while blocked cannot speak on the next approval', async () => {
        const view = render();
        const socket = await enter(view);
        const state = { type: 'state', hand: 'idle', restricted: true, pending: [], peers: [] };
        socket.receive(state);
        view.flush();
        expect(view.current.canStartMic()).toBe(false);
        const blocked = view.current.broadcastMessage;
        socket.receive({ ...state, hand: 'approved' });
        view.flush();
        expect(view.current.canStartMic()).toBe(true);
        blocked('blocked', 'en');
        view.current.broadcastMessage('new', 'en');
        expect(socket.sent.filter(x => x.type === 'text').map(x => x.text)).toEqual(['new']);
        view.unmount();
    });

    test('the reconnect queue uses the same Unicode limit as the server', async () => {
        const view = render();
        const first = await enter(view);
        const message = '🙂'.repeat(2000);
        first.close();
        expect(view.current.canStartMic()).toBe(false);
        view.current.broadcastMessage(message, 'en');
        const second = await open(500);
        second.joined();
        expect(second.sent.filter(x => x.type === 'text').map(x => x.text)).toEqual([message]);
        view.unmount();
    });

    test('switching accounts and back does not restore old room or idle callbacks', async () => {
        let account = user;
        const view = reactRuntime.createRenderer(() => useLiveSharing({ user: account, onMessageReceived: received }));
        view.render();
        const idle = view.current.isCurrentVisit;
        await enter(view);
        const first = view.current;
        account = { uid: 'ddddccccbbbb' };
        view.render();
        expect(first.isCurrentVisit()).toBe(false);
        const other = view.current.isCurrentVisit;
        expect(other()).toBe(true);
        account = user;
        view.render();
        expect(other()).toBe(false);
        expect(idle()).toBe(false);
        const next = await enter(view);
        first.broadcastMessage('1', 'en');
        expect(next.sent.map(p => p.type)).toEqual(['join']);
        const current = view.current.isCurrentVisit;
        view.unmount();
        expect(current()).toBe(false);
    });
});

describe('#161 explicit room exit', () => {
    test('a host cannot leave during backoff or before resume admission; retry still ends the room', async () => {
        const view = render();
        const first = await enter(view, true);
        const { isCurrentVisit } = view.current;
        await view.current.startWebRTC();
        first.close();
        view.flush();
        await expect(view.current.leaveRoom()).rejects.toBeInstanceOf(Error);
        view.flush();
        expect(view.current).toMatchObject({ roomStatus: 'hosting', connection: 'reconnecting', isVideoOn: true });
        expect(stop).not.toHaveBeenCalled();
        expect(isCurrentVisit()).toBe(true);

        const resumed = await open(500);
        await expect(view.current.leaveRoom()).rejects.toBeInstanceOf(Error);
        expect(resumed.sent.map(p => p.type)).toEqual(['resume']);
        resumed.joined(true);
        view.flush();
        expect(view.current.connection).toBe('connected');
        await view.current.leaveRoom();
        view.flush();
        expect(resumed.sent.map(p => p.type)).toEqual(['resume', 'video', 'end']);
        expect(isCurrentVisit()).toBe(false);
        expect(stop).toHaveBeenCalledOnce();
        expect(view.current.roomStatus).toBe('idle');
        expect(vi.getTimerCount()).toBe(0);
        view.unmount();
    });

    test('an exception sending end does not discard the host or block the next attempt', async () => {
        const view = render();
        const socket = await enter(view, true);
        const { isCurrentVisit } = view.current;
        vi.spyOn(socket, 'send').mockImplementationOnce(() => { throw new Error(); });
        await expect(view.current.leaveRoom()).rejects.toBeInstanceOf(Error);
        expect(isCurrentVisit()).toBe(true);
        await view.current.leaveRoom();
        expect(socket.sent.map(p => p.type)).toEqual(['create', 'end']);
        expect(socket.readyState).toBe(3);
        view.unmount();
    });

    test('a participant can still exit while reconnecting and cancel the retry', async () => {
        const view = render();
        const first = await enter(view);
        first.close();
        await view.current.leaveRoom();
        view.flush();
        expect(view.current.roomStatus).toBe('idle');
        expect(vi.getTimerCount()).toBe(0);
        view.unmount();
    });
});

describe('#161 pending entry', () => {
    test('cancel or logout cannot abandon a sent create before admission', async () => {
        const view = render();
        const pending = view.current.createRoom();
        const socket = await open();
        expect(socket.sent.map(p => p.type)).toEqual(['create']);
        view.current.cancelEntry();
        const leaving = view.current.leaveRoom();
        socket.joined(true);
        const [created, left] = await Promise.allSettled([pending, leaving]);
        expect(created.status).toBe('fulfilled');
        expect(left.status).toBe('rejected');
        view.flush();
        expect(view.current.roomStatus).toBe('hosting');
        await view.current.leaveRoom();
        expect(socket.sent.map(p => p.type)).toEqual(['create', 'end']);
        view.unmount();
    });

    test('resume on another server without state releases the socket at the deadline', async () => {
        const view = render();
        const first = await enter(view);
        first.close();
        const second = await open(500);
        second.receive({ type: 'joined', roomId: '123456', host: false, epoch: 'new', ticket: 'opaque', seq: 0 });
        await vi.advanceTimersByTimeAsync(15_000);
        view.flush();
        expect(second.readyState).toBe(3);
        expect(view.current.connection).toBe('reconnecting');
        expect(view.current.canStartMic()).toBe(false);
        view.unmount();
        expect(vi.getTimerCount()).toBe(0);
    });

    test('a missing create reply still releases the request at the admission deadline', async () => {
        const view = render();
        const pending = view.current.createRoom();
        const socket = await open();
        const failed = expect(pending).rejects.toMatchObject({ name: 'UnavailableError' });
        await vi.advanceTimersByTimeAsync(15_000);
        await failed;
        expect(socket.readyState).toBe(3);
        expect(vi.getTimerCount()).toBe(0);
        expect(entered).not.toHaveBeenCalled();
        await enter(view, true);
        view.unmount();
    });

    test('a pending join remains cancellable without changing the idle visit', async () => {
        const view = render();
        const idle = view.current.isCurrentVisit;
        const pending = view.current.joinRoom('123456');
        const socket = await open();
        view.current.cancelEntry();
        await expect(pending).rejects.toBeInstanceOf(Error);
        socket.joined();
        view.flush();
        expect(entered).not.toHaveBeenCalled();
        expect(socket.readyState).toBe(3);
        expect(vi.getTimerCount()).toBe(0);
        expect(view.current.isCurrentVisit).toBe(idle);
        expect(idle()).toBe(true);
        view.unmount();
    });
});

test('reconnect refreshes once, backs off, skips duplicates, resets cursor only on a new epoch', async () => {
    const view = render();
    const first = await enter(view);
    first.text(5);
    first.close();
    view.flush();
    expect(view.current.connection).toBe('reconnecting');
    const second = await open(500);
    expect(second.sent).toEqual([{ type: 'resume', ticket: 'opaque', roomId: '123456', after: 5, delivery: 2 }]);
    second.receive({ type: 'error', code: 'not_found' });
    await vi.advanceTimersByTimeAsync(999);
    expect(Socket.list).toHaveLength(2);
    const third = await open(1);
    third.joined(false, 5);
    third.text(5);
    third.text(6);
    third.close();
    const fourth = await open(500);
    fourth.joined(false, 0, 'two');
    fourth.text(1);
    fourth.receive({ type: 'ended' });
    view.flush();
    expect(view.current.connection).toBe('ended');
    expect(received.mock.calls).toEqual([['5', 'en'], ['6', 'en'], ['1', 'en']]);
    expect(entered).toHaveBeenCalledOnce();
    expect(refresh.mock.calls).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
});

test.each([['not_found', 'InvalidRoomError'], ['full', 'RoomFullError'], ['unavailable', 'UnavailableError'],
    ['already_hosting', 'AlreadyHostingError'], ['limited', 'RoomLimitedError'], ['forbidden', 'ForbiddenError']])(
    'room admission failure %s is surfaced and never loops', async (code, name) => {
        const view = render();
        const pending = code === 'not_found' ? view.current.joinRoom('123456') : view.current.createRoom();
        const socket = await open();
        socket.receive({ type: 'error', code });
        await expect(pending).rejects.toMatchObject({ name });
        expect(entered).not.toHaveBeenCalled();
        expect(socket.readyState).toBe(3);
        expect(vi.getTimerCount()).toBe(0);
    });
