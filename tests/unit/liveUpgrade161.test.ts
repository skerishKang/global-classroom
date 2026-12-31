import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request as httpRequest, type IncomingMessage } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { COOKIE_SESSION, EMPTY_PROFILE, seal, SESSION_PURPOSE } from '../../functions/_auth/session';
import { sessionIdentity } from '../../functions/_auth/subject';
import { LIVE_PROOF_HEADERS, signLiveProof, verifyLiveProof } from '../../functions/_lib/liveProof.js';
import { PROOF_HEADERS, signProof, verifyProof } from '../../functions/_lib/proof.js';
import { onRequest } from '../../functions/api/live-room.js';
import { createApp } from '../../server/app';
import { attachLiveUpgrade } from '../../server/liveUpgrade';
import * as engine from '../../server/liveRooms';
import { openPersonaKeys } from '../../server/personaKeys';

const secret = randomBytes(32).toString('hex');
const subject = `sub_${randomBytes(12).toString('hex')}`;
const display = '테스트';
const clientIp = '127.0.0.1';
const clientHost = 'localhost';
const origin = `https://${clientHost}`;
const path = '/api/live-room';
const base = { clientIp, clientHost };
const env = { GC_SESSION_KEY: randomBytes(32).toString('base64url'), GC_PROXY_SECRET: secret };

async function cookie(name = display, sub = subject, kid?: string) {
  const now = Math.floor(Date.now() / 1000);
  const value = await seal(env.GC_SESSION_KEY, SESSION_PURPOSE, {
    ...EMPTY_PROFILE, v: 1, sub, name, email: `private@${clientHost}`, sid: 'test', iat: now, exp: now + 60,
    ...(kid ? { persona: { kid } } : {}),
  });
  return `${COOKIE_SESSION}=${value}`;
}

describe('live identity isolation', () => {
  test('a display name is opt-in; the default identity projection is unchanged', async () => {
    const request = new Request(origin + path, { headers: { cookie: await cookie() } });
    expect(Object.keys((await sessionIdentity(request, env))!)).toEqual(['subject']);
    expect(Object.keys((await sessionIdentity(request, env, { includeName: false }))!)).toEqual(['subject']);
    const identity = await sessionIdentity(request, env, { includeName: true });
    expect(identity?.name === display).toBe(true);
    expect(Object.keys(identity!).sort()).toEqual(['name', 'subject']);
  });

  test('email, account identifiers, account numbers and controls never become display names', async () => {
    for (const name of [`id@${clientHost}`, `id＠${clientHost}`, subject, '123-45-67890', '１２３４５６', 'a\nb']) {
      const request = new Request(origin + path, { headers: { cookie: await cookie(name) } });
      const identity = await sessionIdentity(request, env, { includeName: true });
      expect(Object.keys(identity!)).toEqual(['subject']);
    }
  });

  test('legacy v1–v3 retain the exact signed bytes and verification behavior', async () => {
    const now = Date.now();
    const method = 'GET';
    const legacyPath = '/api/transcribe-accounts';
    for (const [version, fields] of [[1, []], [2, [subject]], [3, [subject, 'admin']]] as const) {
      const proof = await signProof(secret, {
        ...base, method, path: legacyPath, now, subject: fields[0], role: fields[1],
      });
      const bytes = [`gc-proxy-v${version}`, now, method, legacyPath, clientIp, clientHost, ...fields].join('\n');
      expect(proof[PROOF_HEADERS.signature] === createHmac('sha256', secret).update(bytes).digest('hex')).toBe(true);
      const identity = await verifyProof(secret, { method, path: legacyPath, getHeader: key => proof[key], now });
      expect(identity !== null && identity.subject === fields[0] && identity.role === fields[1]).toBe(true);
    }
  });
});

function verify(headers: Record<string, string>) {
  return verifyLiveProof(secret, { method: 'GET', path, getHeader: key => headers[key] });
}

describe('live proof', () => {
  test('signs the display name and does not share a domain with ordinary requests', async () => {
    const headers = await signLiveProof(secret, { ...base, subject, role: 'admin', name: display });
    const identity = await verify(headers);
    expect(identity?.name === display && identity?.role === 'admin' && identity?.subject === subject).toBe(true);
    const ordinary = await verifyProof(secret, { method: 'GET', path, getHeader: key => headers[key] });
    expect(ordinary === null).toBe(true);
    expect((await verify({ ...headers, [LIVE_PROOF_HEADERS.name]: 'other' })) === null).toBe(true);
    const unsafe = await signLiveProof(secret, { ...base, subject, name: subject });
    expect(Object.hasOwn(unsafe, LIVE_PROOF_HEADERS.name)).toBe(false);
  });

  test('never signs mismatched roles, accountless names, or a privileged subject without a key', async () => {
    for (const fields of [{ role: 'admin' }, { name: display }, { subject: 'sub_persona_test' },
      { subject, role: 'persona:pk_0000000000000000' }, { subject: 'sub_persona_test', role: 'admin' }]) {
      await expect(signLiveProof(secret, { ...base, ...fields })).rejects.toThrow(TypeError);
    }
  });
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const requestHeaders = { origin, upgrade: 'websocket', 'cf-connecting-ip': clientIp };
const proxyEnv = { ...env, GC_API_ORIGIN: 'http://127.0.0.1:9000' };

describe('fixed Pages upgrade', () => {
  test('rejects unrelated paths, methods, ordinary fetches, missing or non-exact Origin before forwarding', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'));
    for (const [target, method, headers, status] of [
      [path + '/', 'GET', requestHeaders, 404], [path, 'POST', requestHeaders, 405],
      [path, 'GET', { origin }, 426], [path, 'GET', { upgrade: 'websocket' }, 403],
      [path, 'GET', { ...requestHeaders, origin: origin + '/' }, 403],
      [path, 'GET', { ...requestHeaders, origin: 'http://' + clientHost }, 403],
    ] as const) {
      const request = new Request(origin + target, { method, headers });
      expect((await onRequest({ request, env: proxyEnv })).status).toBe(status);
    }
    const request = new Request(origin + path, { headers: requestHeaders });
    for (const bad of ['http://invalid.test', origin + '/other', origin + '?x=1', 'https://user@localhost']) {
      expect((await onRequest({ request, env: { ...env, GC_API_ORIGIN: bad } })).status).toBe(503);
    }
    expect(fetcher.mock.calls.length).toBe(0);
  });

  test('does not expose redirects, unexpected upstream responses, or connection errors', async () => {
    const request = new Request(origin + path, { headers: requestHeaders });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.redirect(origin))
      .mockResolvedValueOnce(new Response('unexpected')).mockRejectedValue(new Error('offline'));
    for (let index = 0; index < 3; index++) {
      const result = await onRequest({ request, env: proxyEnv });
      expect(result.status).toBe(502);
      expect(result.headers.has('location')).toBe(false);
      expect((await result.text()).includes('unexpected')).toBe(false);
    }
  });
});

const legacyPath = '/api/transcribe-accounts';

async function start() {
  const db = new DatabaseSync(':memory:');
  const personaStore = openPersonaKeys(db);
  const server = createServer(createApp({
    secret, ready: () => true,
    endpoints: new Map([[legacyPath, { run: async () => ({ status: 200, headers: {}, body: 'ok' }) }]]),
  }));
  const factory = vi.spyOn(engine, 'createRooms');
  const live = attachLiveUpgrade(server, { secret, personaStore });
  const rooms = factory.mock.results[0].value as ReturnType<typeof engine.createRooms>;
  const connect = vi.spyOn(rooms, 'connect');
  const sockets = new Set<InstanceType<typeof WebSocket>>();
  cleanup = async () => {
    live.close();
    for (const socket of sockets) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  };
  server.listen(0, clientIp);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing loopback listener');
  const api = `http://${clientIp}:${address.port}`;
  const url = `ws://${clientIp}:${address.port}`;

  function dial(headers: Record<string, string>, route = path, autoPong = true) {
    const socket = new WebSocket(url + route, { headers, autoPong, handshakeTimeout: 2500 });
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    return new Promise<{ socket: typeof socket; status: number }>((resolve, reject) => {
      let status = 0;
      socket.on('error', reject);
      socket.once('upgrade', (response: IncomingMessage) => { status = response.statusCode!; });
      socket.once('open', () => resolve({ socket, status }));
      socket.once('unexpected-response', (_request: unknown, response: IncomingMessage) => {
        response.resume();
        resolve({ socket, status: response.statusCode! });
        socket.terminate();
      });
    });
  }
  return { api, dial, live, connect, personaStore, server };
}

describe('real loopback upgrades', () => {
  test('sealed sessions reach the room engine, guest headers cannot impersonate a member, revocation blocks reconnect', async () => {
    const { api, dial, connect, personaStore } = await start();
    const { summary } = personaStore.issue('fixture', display);
    const spoof = await signLiveProof(secret, { ...base, subject, role: 'admin', name: display });
    // Only replace the edge fetch transport: use a real HTTP upgrade and the
    // actual status code. Node fetch cannot represent a WebSocket response.
    let forward: RequestInit;
    let target: string;
    let upstream: Awaited<ReturnType<typeof dial>>;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      target = String(input);
      forward = init!;
      upstream = await dial(Object.fromEntries(new Headers(init?.headers)));
      return upstream as unknown as Response;
    });
    const cases = [
      { token: '', sub: undefined, role: undefined },
      { token: await cookie(), sub: subject, role: undefined },
      { token: await cookie(), sub: subject, role: 'admin' },
      { token: await cookie(display, summary.subject, summary.id), sub: summary.subject, role: `persona:${summary.id}` },
    ];
    for (const { token, sub, role } of cases) {
      const request = new Request(origin + path + '?ignored=1', { headers: {
        ...requestHeaders, ...spoof, cookie: token, authorization: 'ignored', 'x-forwarded-for': 'ignored',
        'x-user-api-key': 'ignored', 'x-gc-name': 'ignored', 'x-gc-client-ip': 'ignored',
      } });
      const response = await onRequest({ request, env: {
        ...env, GC_API_ORIGIN: api, GC_ADMIN_SUBS: role === 'admin' ? subject : '',
      } });
      expect(response.status).toBe(101);
      expect(response === (upstream! as unknown as Response)).toBe(true);
      expect(target!).toBe(api + path);
      expect(forward!.method).toBe('GET');
      expect(forward!.redirect).toBe('manual');
      expect(new Headers(forward!.headers).get('upgrade')).toBe('websocket');
      const allowed = new Set(['origin', 'upgrade', ...Object.values(LIVE_PROOF_HEADERS)]);
      expect([...new Headers(forward!.headers).keys()].every(k => allowed.has(k))).toBe(true);
      const identity = connect.mock.lastCall![1];
      expect(identity.clientIp === clientIp && identity.subject === sub && identity.role === role).toBe(true);
      expect(identity.name === (sub ? display : undefined)).toBe(true);
      if (!role) {
        const frame = once(upstream!.socket, 'message');
        upstream!.socket.send(JSON.stringify({ type: 'create' }));
        const result = JSON.parse(String((await frame)[0]));
        expect(sub ? result.type === 'joined' && result.host : result.code === 'forbidden').toBe(true);
      }
    }
    expect(personaStore.revoke(summary.id)).toBe(true);
    expect((await dial(Object.fromEntries(new Headers(forward!.headers)))).status).toBe(403);
    expect(connect.mock.calls.length).toBe(cases.length);
  });

  test('rejects missing, expired, swapped, forged, cross-origin and v1–v3 proofs before upgrade', async () => {
    const { dial, connect } = await start();
    const headers = await signLiveProof(secret, { ...base, subject, name: display });
    const signed = { ...headers, origin };
    for (const invalid of [
      { origin }, headers, { ...signed, origin: origin + '/' }, { ...signed, origin: 'https://other.test' },
      { ...signed, [PROOF_HEADERS.clientIp]: '127.0.0.2' }, { ...signed, [PROOF_HEADERS.subject]: 'sub_other' },
      { ...signed, [PROOF_HEADERS.role]: 'admin' }, { ...signed, [LIVE_PROOF_HEADERS.name]: 'changed' },
      { origin, ...await signLiveProof(secret, { ...base, now: Date.now() - 90_000 }) },
      { origin, ...await signLiveProof(secret, { ...base, now: Date.now() + 90_000 }) },
      { origin, ...await signLiveProof(randomBytes(32).toString('hex'), base) },
    ]) expect((await dial(invalid)).status).toBe(403);
    for (const fields of [{}, { subject }, { subject, role: 'admin' }]) {
      const proof = await signProof(secret, { ...base, ...fields, method: 'GET', path });
      expect((await dial({ ...proof, origin })).status).toBe(403);
    }
    expect((await dial(signed, legacyPath)).status).toBe(404);
    expect((await dial(signed, path + '?x')).status).toBe(404);
    expect(connect.mock.calls.length).toBe(0);
  });

  test('a signed GET cannot be used to upgrade a POST or another protocol', async () => {
    const { api, connect } = await start();
    const proof = await signLiveProof(secret, base);
    for (const [method, upgrade, status] of [['POST', 'websocket', 405], ['GET', 'other', 400]] as const) {
      const req = httpRequest(api + path, { method, headers: {
        origin, ...proof, upgrade, connection: 'Upgrade', 'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'),
      } });
      const result = once(req, 'response');
      req.end();
      const [response] = await result;
      response.resume();
      expect(response.statusCode).toBe(status);
    }
    expect(connect.mock.calls.length).toBe(0);
  });

  test('local health and old HTTP routes remain available; a live proof never authorizes HTTP', async () => {
    const { api } = await start();
    expect(await (await fetch(api + '/healthz')).json()).toEqual({ ok: true });
    const headers = await signLiveProof(secret, { ...base, subject });
    expect((await fetch(api + path, { headers })).status).toBe(403);
    expect((await fetch(api + legacyPath, { headers })).status).toBe(403);
    for (const fields of [{}, { subject }, { subject, role: 'admin' }]) {
      const legacy = await signProof(secret, { ...base, ...fields, method: 'GET', path: legacyPath });
      expect((await fetch(api + legacyPath, { headers: legacy })).status).toBe(200);
    }
  });

  test('oversized messages close just that client with 1009', async () => {
    const { dial } = await start();
    const { socket } = await dial({ origin, ...await signLiveProof(secret, base) });
    const closed = once(socket, 'close');
    socket.send('x'.repeat(65_537));
    expect((await closed)[0]).toBe(1009);
  });

  test('a 25s heartbeat drops unresponsive or congested clients and retains responsive ones', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { dial, live, connect } = await start();
    const headers = { origin, ...await signLiveProof(secret, base) };
    const quiet = (await dial(headers, path, false)).socket;
    const awake = (await dial(headers)).socket;
    const congested = (await dial(headers)).socket;
    Object.defineProperty(connect.mock.calls[2][0], 'bufferedAmount', { value: 1024 * 1024 });
    const ping = once(quiet, 'ping');
    const pong = once(connect.mock.calls[1][0] as unknown as NodeJS.EventEmitter, 'pong');
    const dropped = once(congested, 'close');
    vi.advanceTimersByTime(25_000);
    await Promise.all([ping, pong, dropped]);
    const gone = once(quiet, 'close');
    vi.advanceTimersByTime(25_000);
    await gone;
    expect(awake.readyState).toBe(WebSocket.OPEN);
    live.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('shutdown closes active and pending upgrades without waiting for proof verification', async () => {
    const { live, dial, connect, server } = await start();
    const headers = { origin, ...await signLiveProof(secret, { ...base, subject }) };
    const { socket } = await dial(headers);
    const joined = once(socket, 'message');
    socket.send(JSON.stringify({ type: 'create' }));
    expect(JSON.parse(String((await joined)[0])).type).toBe('joined');
    let ended = false;
    socket.on('message', (data: Buffer) => { if (JSON.parse(String(data)).type === 'ended') ended = true; });
    const closed = once(socket, 'close');
    let release!: (ok: boolean) => void;
    const verifying = new Promise<void>(started => {
      vi.spyOn(crypto.subtle, 'verify').mockImplementationOnce(() => new Promise<boolean>(resolve => {
        release = resolve;
        started();
      }));
    });
    const incoming = once(server, 'upgrade');
    const pending = dial(headers).catch(() => null);
    await verifying;
    const [, stream] = await incoming;
    live.close();
    expect(stream.destroyed).toBe(true);
    await closed;
    expect(ended).toBe(false);
    expect((await pending)?.status === 101).toBe(false);
    release(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(connect.mock.calls.length).toBe(1);
    await new Promise<void>(resolve => server.close(() => resolve()));
    expect(server.listenerCount('upgrade')).toBe(0);
  });
});
