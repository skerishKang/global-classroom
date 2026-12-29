import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import WebSocket from 'ws';
import { afterEach, expect, test, vi } from 'vitest';
import { signLiveProof } from '../../functions/_lib/liveProof.js';
import { attachLiveUpgrade } from '../../server/liveUpgrade';
import { LiveRoom } from '../../utils/liveSharingRoom';

// Real upgrade, two recipients and the production sender. Only the fault
// boundary and the local session refresh are under test control.
const cleanup: (() => void)[] = [];
afterEach(() => {
    for (const close of cleanup.splice(0).reverse()) close();
    vi.unstubAllGlobals();
});

const until = (predicate: () => boolean) => vi.waitFor(() => expect(predicate()).toBe(true), {
    interval: 10, timeout: 3000,
});

async function classroom() {
    const secret = randomBytes(32).toString('hex');
    const server = createServer();
    const live = attachLiveUpgrade(server, { secret, personaStore: { check: () => false } });
    cleanup.push(() => {
        live.close();
        server.close();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No listener');
    const clientHost = `127.0.0.1:${address.port}`;
    const origin = `http://${clientHost}`;
    const headers = async (member: boolean) => ({ origin, ...await signLiveProof(secret, {
        clientHost, clientIp: '127.0.0.1',
        subject: member ? `sub_${randomBytes(12).toString('hex')}` : undefined,
    }) });
    async function observe(member: boolean, roomId?: string) {
        const socket = new WebSocket(`ws://${clientHost}/api/live-room`, { headers: await headers(member) });
        cleanup.push(() => socket.terminate());
        const frames: Record<string, any>[] = [];
        const send = (cmd: object) => socket.send(JSON.stringify(cmd));
        socket.on('message', (raw: Buffer) => frames.push(JSON.parse(raw.toString())));
        await once(socket, 'open');
        send(roomId ? { type: 'join', roomId } : { type: 'create' });
        await until(() => frames.some(f => f.type === 'state'));
        return {
            roomId: frames[0].roomId as string, send, frames,
            state: () => frames.filter(f => f.type === 'state').at(-1)!,
            rows: () => frames.filter(f => f.type === 'text').map(f => [f.seq, f.text]),
        };
    }
    const host = await observe(true);
    const guest = await observe(false, host.roomId);
    const credentials = await headers(true);
    const wires: WebSocket[] = [];
    const sent: Record<string, any>[] = [];
    const replies: Record<string, any>[] = [];
    let dropBefore = false;
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal('location', new URL(origin));
    vi.stubGlobal('fetch', async () => {
        if (wires.length) await gate;
        return Response.json({ authenticated: true, user: { ref: 'student' } });
    });
    vi.stubGlobal('WebSocket', function dial(url: string) {
        const socket = new WebSocket(url, { headers: credentials });
        wires.push(socket);
        socket.on('message', (raw: Buffer) => replies.push(JSON.parse(raw.toString())));
        const send = socket.send.bind(socket);
        socket.send = (data: string) => {
            const cmd = JSON.parse(data);
            if (cmd.type === 'text') sent.push(cmd);
            if (dropBefore && cmd.text === 'two') {
                dropBefore = false;
                socket.terminate();
                return;
            }
            send(data);
        };
        return socket;
    });
    let states = 0;
    let retries = 0;
    let revoked = 0;
    let ended = 0;
    const client = new LiveRoom('student', {
        state: () => states++, reconnecting: () => retries++, ended: () => ended++, revoked: () => revoked++,
        joined() {}, signal() {}, text() {}, error() {},
    });
    cleanup.push(() => {
        client.close();
        release?.();
        for (const wire of wires) wire.terminate();
    });
    await client.open(host.roomId);
    await until(() => states === 1);
    const restrict = async (value: boolean) => {
        host.send({ type: 'restrict', value });
        await until(() => host.state().restricted === value);
    };
    const resume = async () => {
        const before = states;
        release!();
        await until(() => states > before || ended > 0 || retries > 1);
    };
    return {
        host, guest, client, restrict, resume, replies, sent, wires,
        dropNext: () => { dropBefore = true; },
        offline: () => until(() => retries === 1),
        status: () => ({ retries, ended, revoked }),
        say: (text: string) => client.sendText(client.textGrant, text, 'en'),
    };
}

for (const cut of ['before receipt', 'after receipt before acknowledgement']) {
    test(`one ordered delivery across a cut ${cut}`, async () => {
        const r = await classroom();
        r.say('one');
        await until(() => r.guest.rows().length === 1);
        await until(() => r.replies.some(f => f.type === 'ack' && f.serial === 1));
        if (cut === 'before receipt') r.dropNext();
        else r.wires[0].pause();
        r.say('two');
        if (cut !== 'before receipt') {
            await until(() => r.guest.rows().length === 2);
            r.wires[0].terminate();
        }
        await r.offline();
        r.say('three');
        await r.resume();
        r.say('four');
        await until(() => r.guest.rows().some(row => row[1] === 'four'));
        const expected = [[1, 'one'], [2, 'two'], [3, 'three'], [4, 'four']];
        expect(r.guest.rows()).toEqual(expected);
        expect(r.host.rows()).toEqual(expected);
        expect(r.sent.map(f => f.serial)).toEqual(cut === 'before receipt' ? [1, 2, 2, 3, 4] : [1, 2, 3, 4]);
        expect(r.status()).toEqual({ retries: 1, ended: 0, revoked: 0 });
    });
}

test('a replay gets its receipt again without a second broadcast or a sequence gap', async () => {
    const r = await classroom();
    r.say('same');
    await until(() => r.host.rows().length === 1);
    const original = r.sent[0];
    r.client.send(original);
    r.say('same');
    await until(() => r.guest.rows().length >= 2);
    const expected = [[1, 'same'], [2, 'same']];
    expect(r.host.rows()).toEqual(expected);
    expect(r.guest.rows()).toEqual(expected);
    await until(() => r.replies.filter(f => f.type === 'ack').length === 3);
    expect(r.replies.filter(f => f.type === 'ack').map(f => f.serial)).toEqual([1, 1, 2]);
    expect(r.guest.frames.some(f => f.type === 'ack' || f.grant)).toBe(false);
});

test('the server rejects a stale grant after unlock, even for the next valid serial', async () => {
    const r = await classroom();
    r.say('first');
    await until(() => r.host.rows().length === 1);
    const stale = { ...r.sent[0], text: 'must stay private', serial: 2 };
    await r.restrict(true);
    await until(() => !r.client.canStartMic);
    r.client.send(stale);
    await r.restrict(false);
    await until(() => r.client.canStartMic);
    r.client.send(stale);
    r.say('new');
    await until(() => r.host.rows().some(row => row[1] === 'new'));
    expect(r.replies.filter(f => f.type === 'error').map(f => f.code)).toEqual(['forbidden', 'forbidden']);
    expect(r.host.rows()).toEqual([[1, 'first'], [2, 'new']]);
});

test('a restriction lifted before resume invalidates old and offline speech', async () => {
    const r = await classroom();
    const old = r.client.textGrant;
    r.wires[0].terminate();
    await r.offline();
    await r.restrict(true);
    r.say('private');
    await r.restrict(false);
    await r.resume();
    r.client.sendText(old, 'stale callback', 'en');
    r.say('fresh');
    await until(() => r.guest.rows().some(row => row[1] === 'fresh'));
    expect(r.sent.map(f => f.text)).toEqual(['fresh']);
    expect(r.guest.rows()).toEqual([[1, 'fresh']]);
    expect(r.host.rows()).toEqual(r.guest.rows());
    expect(r.status().revoked).toBe(1);
});

test('a lost grant clears both an unacknowledged head and the offline tail', async () => {
    const r = await classroom();
    const accepted = vi.fn();
    r.dropNext();
    r.client.sendText(r.client.textGrant, 'two', 'en', accepted);
    await r.offline();
    await r.restrict(true);
    r.client.sendText(r.client.textGrant, 'three', 'en', accepted);
    await r.restrict(false);
    await r.resume();
    r.say('four');
    await until(() => r.guest.rows().some(row => row[1] === 'four'));
    expect(r.sent.map(f => f.text)).toEqual(['two', 'four']);
    expect(r.guest.rows()).toEqual([[1, 'four']]);
    expect(r.host.rows()).toEqual(r.guest.rows());
    expect(accepted).not.toHaveBeenCalled();
});

test('continuous approval survives a real disconnect and releases only queued finals', async () => {
    const r = await classroom();
    await r.restrict(true);
    await until(() => !r.client.canStartMic);
    r.client.send({ type: 'raise' });
    await until(() => r.host.state().pending.length === 1);
    r.host.send({ type: 'approve', id: r.host.state().pending[0].id });
    await until(() => r.client.canStartMic);
    const grant = r.client.textGrant;
    r.wires[0].terminate();
    await r.offline();
    r.say('during');
    await r.resume();
    expect(r.client.canStartMic).toBe(true);
    expect(r.client.textGrant).toBe(grant);
    r.say('after');
    await until(() => r.guest.rows().length >= 2);
    expect(r.guest.rows()).toEqual([[1, 'during'], [2, 'after']]);
    expect(r.host.rows()).toEqual(r.guest.rows());
});

test('a retired visit ends on first resume instead of waiting for host recovery', async () => {
    const r = await classroom();
    r.wires[0].terminate();
    await r.offline();
    r.host.send({ type: 'end' });
    await until(() => r.guest.frames.some(f => f.type === 'ended'));
    r.say('never release');
    await r.resume();
    expect(r.status()).toEqual({ retries: 1, ended: 1, revoked: 0 });
    expect(r.client.canStartMic).toBe(false);
    expect(r.sent).toEqual([]);
});
