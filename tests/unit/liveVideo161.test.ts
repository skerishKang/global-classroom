import { afterEach, expect, test, vi } from 'vitest';
import { LiveVideo } from '../../utils/liveVideo';

function media() {
    const tracks = ['video', 'audio'].map(kind => ({ kind, stop: vi.fn(), onended: null as (() => void) | null }));
    return { getTracks: () => tracks };
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const offer = { type: 'offer', sdp: 'v=0\r\noffer' };
const answer = { type: 'answer', sdp: 'v=0\r\nanswer' };
const ice = { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 };

class Peer {
    connectionState = 'new';
    onconnectionstatechange: (() => void) | null = null;
    ontrack: ((event: { streams: ReturnType<typeof media>[] }) => void) | null = null;
    onicecandidate: ((event: { candidate: RTCIceCandidateInit | null }) => void) | null = null;
    addTrack = vi.fn();
    close = vi.fn();
    createOffer = vi.fn(async () => offer);
    createAnswer = vi.fn(async () => answer);
    setLocalDescription = vi.fn(async (_data: object) => {});
    setRemoteDescription = vi.fn(async (_data: object) => {});
    addIceCandidate = vi.fn(async (_data: object) => {});
}

function setup() {
    const peers: Peer[] = [];
    vi.stubGlobal('RTCPeerConnection', class extends Peer {
        constructor() { super(); peers.push(this); }
    });
    const stream = media();
    const getUserMedia = vi.fn(async () => stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const callbacks = { send: vi.fn(), local: vi.fn(), remote: vi.fn(), failed: vi.fn() };
    return { video: new LiveVideo(callbacks), getUserMedia, stream, peers, ...callbacks };
}

afterEach(() => vi.unstubAllGlobals());

test('start, stop and restart affect only the video flag and own each capture once', async () => {
    const { video, stream, getUserMedia, local, send } = setup();
    video.sync([], true);
    await Promise.all([video.start(), video.start()]);
    await video.start();
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ video: true, audio: true });
    expect(local).toHaveBeenCalledExactlyOnceWith(stream);
    video.stop();
    video.stop();
    video.resume();
    expect(local).toHaveBeenLastCalledWith(null);
    for (const track of stream.getTracks()) expect(track.stop).toHaveBeenCalledTimes(1);

    const next = media();
    getUserMedia.mockResolvedValueOnce(next);
    await video.start();
    expect(local).toHaveBeenLastCalledWith(next);
    expect(send.mock.calls).toEqual([
        [{ type: 'video', value: true }],
        [{ type: 'video', value: false }],
        [{ type: 'video', value: true }],
    ]);
    video.stop();
    for (const track of next.getTracks()) expect(track.stop).toHaveBeenCalledTimes(1);
});

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

test('a late camera grant after cancellation is released without replacing newer media', async () => {
    const { video, stream, getUserMedia, local, send, failed } = setup();
    const delayed = deferred<ReturnType<typeof media>>();
    getUserMedia.mockReturnValueOnce(delayed.promise);
    const first = video.start();
    video.stop();
    await video.start();
    const stale = media();
    delayed.resolve(stale);
    await first;
    expect(local).toHaveBeenCalledExactlyOnceWith(stream);
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'video', value: true });
    expect(failed).not.toHaveBeenCalled();
    for (const track of stale.getTracks()) expect(track.stop).toHaveBeenCalledTimes(1);
    video.stop();
});

test('denial reports video failure without throwing or leaving; retry and device loss work', async () => {
    const { video, getUserMedia, stream, failed, send, local } = setup();
    getUserMedia.mockRejectedValueOnce(new Error());
    await video.start();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    await video.start();
    const ended = stream.getTracks()[0].onended!;
    ended();
    expect(local).toHaveBeenLastCalledWith(null);
    expect(send).toHaveBeenLastCalledWith({ type: 'video', value: false });
    for (const track of stream.getTracks()) expect(track.stop).toHaveBeenCalledTimes(1);
    const fresh = media();
    getUserMedia.mockResolvedValueOnce(fresh);
    await video.start();
    ended();
    expect(local).toHaveBeenLastCalledWith(fresh);
    video.stop();
});

test('only the active host offers once per peer and forwards only wire ICE fields', async () => {
    const { video, stream, send, peers } = setup();
    video.sync(['p'], true);
    expect(peers).toHaveLength(0);
    await video.start();
    video.sync(['p', 'p'], true);
    video.sync(['p'], true);
    await flush();
    expect(peers).toHaveLength(1);
    const [pc] = peers;
    expect(pc.addTrack.mock.calls).toEqual(stream.getTracks().map(track => [track, stream]));
    expect(pc.createOffer).toHaveBeenCalledTimes(1);
    expect(pc.setLocalDescription).toHaveBeenCalledExactlyOnceWith(offer);
    pc.onicecandidate!({ candidate: { ...ice, usernameFragment: 'omit' } });
    pc.onicecandidate!({ candidate: null });
    expect(send.mock.calls).toEqual([
        [{ type: 'video', value: true }],
        [{ type: 'signal', to: 'p', data: offer }],
        [{ type: 'signal', to: 'p', data: { type: 'ice', ...ice } }],
    ]);
    video.stop();
    expect(pc.close).toHaveBeenCalledTimes(1);
});

test('removal during offer and callbacks after reuse cannot affect the replacement or other peers', async () => {
    const { video, remote, send, peers, failed } = setup();
    await video.start();
    video.sync(['p', 'q'], true);
    const [old, other] = peers;
    const track = old.ontrack!;
    const candidate = old.onicecandidate!;
    const state = old.onconnectionstatechange!;
    video.sync(['q'], true);
    video.sync(['q', 'p'], true);
    await flush();
    expect(old.close).toHaveBeenCalledTimes(1);
    expect(old.ontrack).toBeNull();
    const fresh = peers[2];
    const one = media(), two = media();
    other.ontrack!({ streams: [one] });
    fresh.ontrack!({ streams: [two] });
    track({ streams: [media()] });
    candidate({ candidate: ice });
    old.connectionState = 'failed';
    state();
    expect(failed).not.toHaveBeenCalled();
    expect(remote).toHaveBeenLastCalledWith({ q: one, p: two });
    expect(send).toHaveBeenCalledTimes(3);
    expect(fresh.close).not.toHaveBeenCalled();
    video.sync(['q'], true);
    expect(remote).toHaveBeenLastCalledWith({ q: one });
    expect(other.close).not.toHaveBeenCalled();
    expect(fresh.close).toHaveBeenCalledTimes(1);
    video.stop();
    expect(remote).toHaveBeenLastCalledWith({});
    expect(other.close).toHaveBeenCalledTimes(1);
});

test('disconnect closes peers, resume advertises the same local media, stop releases it', async () => {
    const { video, getUserMedia, stream, local, remote, send, peers } = setup();
    await video.start();
    video.sync(['p'], false);
    const [old] = peers;
    old.ontrack!({ streams: [media()] });
    video.disconnect();
    video.disconnect();
    expect(old.close).toHaveBeenCalledTimes(1);
    expect(remote).toHaveBeenLastCalledWith({});
    expect(local).toHaveBeenCalledExactlyOnceWith(stream);
    for (const track of stream.getTracks()) expect(track.stop).not.toHaveBeenCalled();
    video.resume();
    video.sync(['p'], false);
    await flush();
    expect(peers).toHaveLength(2);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(send.mock.calls).toEqual([[{ type: 'video', value: true }], [{ type: 'video', value: true }]]);
    video.stop();
    expect(peers[1].close).toHaveBeenCalledTimes(1);
    for (const track of stream.getTracks()) expect(track.stop).toHaveBeenCalledTimes(1);
});

test('participant answers only its listed host and queues ICE until remote SDP succeeds', async () => {
    const { video, send, peers, failed } = setup();
    await video.start();
    video.sync(['h'], false);
    const [pc] = peers;
    const gate = deferred<void>();
    pc.setRemoteDescription.mockReturnValueOnce(gate.promise);
    video.signal('outside', offer);
    video.signal('outside', { type: 'ice', ...ice });
    video.signal('h', answer);
    video.signal('h', { type: 'ice', ...ice });
    video.signal('h', offer);
    video.signal('h', offer);
    const next = { candidate: 'candidate:2', sdpMid: null, sdpMLineIndex: 1 };
    video.signal('h', { type: 'ice', ...next });
    await flush();
    expect(peers).toHaveLength(1);
    expect(pc.createOffer).not.toHaveBeenCalled();
    expect(pc.setRemoteDescription).toHaveBeenCalledExactlyOnceWith(offer);
    expect(pc.addIceCandidate).not.toHaveBeenCalled();
    expect(pc.createAnswer).not.toHaveBeenCalled();
    pc.addIceCandidate.mockRejectedValueOnce(new Error());
    gate.resolve();
    await flush();
    expect(pc.setLocalDescription).toHaveBeenCalledExactlyOnceWith(answer);
    expect(send.mock.calls).toEqual([
        [{ type: 'video', value: true }],
        [{ type: 'signal', to: 'h', data: answer }],
    ]);
    const last = { ...ice, candidate: 'candidate:3', sdpMLineIndex: null };
    video.signal('h', { type: 'ice', ...last });
    await flush();
    expect(pc.addIceCandidate.mock.calls).toEqual([[ice], [next], [last]]);
    expect(failed).not.toHaveBeenCalled();
    video.stop();
});

test('a stale answer rejection after resume cannot tear down the new host exchange', async () => {
    const { video, peers, failed } = setup();
    await video.start();
    video.sync(['p'], true);
    await flush();
    const gate = deferred<void>();
    const [old] = peers;
    old.setRemoteDescription.mockReturnValueOnce(gate.promise);
    video.signal('p', { type: 'ice', ...ice });
    video.signal('p', answer);
    await flush();
    expect(old.setRemoteDescription).toHaveBeenCalledExactlyOnceWith(answer);
    video.disconnect();
    video.resume();
    video.sync(['p'], true);
    video.signal('p', answer); // no new offer has been sent yet
    await flush();
    const fresh = peers[1];
    expect(fresh.setRemoteDescription).not.toHaveBeenCalled();
    video.signal('p', offer);
    video.signal('p', { type: 'ice', ...ice });
    video.signal('p', answer);
    video.signal('p', answer);
    await flush();
    gate.reject(new Error());
    video.signal('p', answer);
    await flush();
    expect(fresh.setRemoteDescription).toHaveBeenCalledExactlyOnceWith(answer);
    expect(fresh.addIceCandidate).toHaveBeenCalledExactlyOnceWith(ice);
    expect(old.addIceCandidate).not.toHaveBeenCalled();
    expect(fresh.createAnswer).not.toHaveBeenCalled();
    expect(fresh.close).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    video.stop();
});

test('a removed participant connection cannot publish a delayed local answer', async () => {
    const { video, send, peers } = setup();
    await video.start();
    video.sync(['h'], false);
    const gate = deferred<void>();
    peers[0].setLocalDescription.mockReturnValueOnce(gate.promise);
    video.signal('h', offer);
    await flush();
    expect(peers[0].setLocalDescription).toHaveBeenCalledExactlyOnceWith(answer);
    video.sync([], false);
    video.signal('h', offer);
    video.sync(['h'], false);
    video.signal('h', offer);
    await flush();
    gate.resolve();
    await flush();
    expect(peers).toHaveLength(2);
    expect(peers[1].createAnswer).toHaveBeenCalledTimes(1);
    expect(send.mock.calls).toEqual([
        [{ type: 'video', value: true }],
        [{ type: 'signal', to: 'h', data: answer }],
    ]);
    video.stop();
});

test('a failed peer leaves local capture and the other host connections running', async () => {
    const { video, stream, peers, failed, local, remote } = setup();
    await video.start();
    video.sync(['p', 'q'], true);
    await flush();
    const [first, second] = peers;
    const incoming = media();
    second.ontrack!({ streams: [incoming] });
    first.connectionState = 'failed';
    first.onconnectionstatechange!();
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.close).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(local).toHaveBeenCalledExactlyOnceWith(stream);
    expect(remote).toHaveBeenLastCalledWith({ q: incoming });
    video.stop();
});

test('a closed transport cannot interrupt ICE, reconnect or final camera cleanup', async () => {
    const { video, stream, peers, failed, send, local } = setup();
    await video.start();
    video.sync(['p'], true);
    await flush();
    send.mockImplementation(() => { throw new Error(); });
    peers[0].onicecandidate!({ candidate: ice });
    video.disconnect();
    video.resume();
    video.stop();
    expect(failed).toHaveBeenCalled();
    expect(local).toHaveBeenLastCalledWith(null);
    for (const track of stream.getTracks()) expect(track.stop).toHaveBeenCalledTimes(1);
});
