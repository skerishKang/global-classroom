import { STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { LIVE_PATH, verifyLiveProof } from '../functions/_lib/liveProof.js';
import { upstreamOrigin } from '../functions/_lib/proxy.js';
import { createRooms } from './liveRooms';
import type { PersonaStore } from './personaKeys';

interface Options {
  secret: string;
  personaStore: Pick<PersonaStore, 'check'>;
}

type LiveSocket = Parameters<ReturnType<typeof createRooms>['connect']>[0] & {
  ping(): void;
  on(event: 'pong' | 'error', listener: () => void): void;
};

/** The normal HTTP dispatcher never handles upgrades or accepts live proofs. */
export function attachLiveUpgrade(server: Server, { secret, personaStore }: Options) {
  const rooms = createRooms({ secret });
  const wss = new WebSocketServer({
    noServer: true, perMessageDeflate: false,
    maxPayload: 65_536, maxFragments: 1024, maxBufferedChunks: 4096,
  });
  const pending = new Set<Duplex>();
  const awaitingPong = new WeakSet<LiveSocket>();
  let stopping = false;

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients as Set<LiveSocket>) {
      if (socket.readyState !== 1 || awaitingPong.has(socket) || socket.bufferedAmount > 512 * 1024) {
        socket.terminate();
        continue;
      }
      awaitingPong.add(socket);
      socket.ping();
    }
  }, 25_000);
  heartbeat.unref();

  async function upgrade(req: IncomingMessage, stream: Duplex, head: Buffer) {
    if (stopping || pending.size >= 256) return stream.destroy();
    pending.add(stream);
    const destroy = () => { stream.destroy(); };
    const deadline = setTimeout(destroy, 5_000);
    function release() {
      clearTimeout(deadline);
      pending.delete(stream);
      stream.off('error', destroy);
      stream.off('close', release);
    }
    stream.once('error', destroy);
    stream.once('close', release);
    function reject(status: number) {
      stream.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, destroy);
    }

    try {
      if (req.url !== LIVE_PATH) return reject(404);
      if (req.method !== 'GET') return reject(405);
      if (req.headers.upgrade?.toLowerCase() !== 'websocket') return reject(400);
      const origin = req.headers.origin;
      if (!origin || upstreamOrigin(origin) !== origin) return reject(403);
      const verified = await verifyLiveProof(secret, {
        method: req.method, path: req.url,
        getHeader: name => typeof req.headers[name] === 'string' ? req.headers[name] : undefined,
      });
      if (stopping || stream.destroyed) return;
      if (!verified || new URL(origin).host !== verified.clientHost) return reject(403);
      const { clientHost, ...identity } = verified;
      if (identity.role?.startsWith('persona:')) {
        const kid = identity.role.slice('persona:'.length);
        if (!identity.subject || !personaStore.check(kid, identity.subject)) return reject(403);
      }
      wss.handleUpgrade(req, stream, head, (socket: LiveSocket) => {
        release();
        // ws sends the protocol close frame itself on a malformed/oversized message.
        socket.on('error', () => {});
        socket.on('pong', () => awaitingPong.delete(socket));
        rooms.connect(socket, identity);
      });
    } catch {
      destroy();
    }
  }

  function close() {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    for (const stream of pending) stream.destroy();
    for (const socket of wss.clients as Set<LiveSocket>) socket.terminate();
    rooms.close();
    wss.close();
  }

  server.on('upgrade', upgrade);
  server.once('close', () => {
    server.off('upgrade', upgrade);
    close();
  });
  return { close };
}
