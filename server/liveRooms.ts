import { randomInt } from 'node:crypto';
import { createLimits } from './liveRoomLimits';
import { isCode, parseCommand, type Command, type ErrorCode } from './liveRoomProtocol';
import { createTickets, handle, LIFETIME, type Pass } from './liveRoomTickets';

interface Options {
  secret: string | Buffer;
  now?: () => number;
  generateCode?: () => string;
}

interface Socket {
  readyState: number;
  bufferedAmount: number;
  send(data: string): void;
  terminate(): void;
  close?(): void;
  on(event: 'message', fn: (raw: unknown, binary: boolean) => void): void;
  on(event: 'close', fn: () => void): void;
}

interface Identity {
  clientIp: string;
  subject?: string;
  role?: string;
  name?: string;
}

interface Client {
  socket: Socket;
  clientIp: string;
  subject?: string;
  name: string;
  seat?: Seat;
  idleUntil: number;
  resetAt: number;
  frames: number;
  /** #196: the 50 second text ping of a seated connection. */
  keepalive?: ReturnType<typeof setInterval>;
}

/** An ordinary text frame keeps the path in the middle awake; control pings did not. */
const PING_INTERVAL_MS = 50_000;

interface Delivery {
  visit: string;
  grant: string;
  received: number;
  allowed: boolean;
}

interface Paused {
  delivery: Delivery;
  approved: boolean;
  lock: number;
  until: number;
}

interface Seat {
  room: Room;
  client: Client;
  id: string;
  host: boolean;
  hand: 'idle' | 'pending' | 'approved' | 'denied';
  video: boolean;
  lastState?: string;
  delivery?: Delivery;
}

type Row = { seq: number; from: string; wire: string };

interface Room {
  owner: string;
  graceUntil: number;
  publishing?: boolean;
  roomId: string;
  instance: string;
  epoch: string;
  expires: number;
  restricted: boolean;
  members: Map<string, Seat>;
  paused: Map<string, Paused>;
  lock: number;
  seq: number;
  rows: Row[];
}

export function createRooms({ secret, now = Date.now, generateCode = () => String(randomInt(100000, 1000000)) }: Options) {
  const tickets = createTickets(secret);
  const limits = createLimits(now);
  const rooms = new Map<string, Room>();
  const accounts = new Map<string, Room>();
  // Keep terminal decisions until even the original host proof is unusable.
  const retired = new Map<string, number>();
  const clients = new Set<Client>();
  let closed = false;

  function stopKeepalive(client: Client) {
    if (!client.keepalive) return;
    clearInterval(client.keepalive);
    client.keepalive = undefined;
  }

  function startKeepalive(client: Client) {
    if (client.keepalive) return;
    const timer = setInterval(() => {
      // Only a connection that still sits in a room is pinged.
      if (!clients.has(client) || !client.seat) return stopKeepalive(client);
      send(client, { type: 'ping' });
    }, PING_INTERVAL_MS);
    timer.unref?.();
    client.keepalive = timer;
  }

  function detach(client: Client, leaving = false) {
    stopKeepalive(client);
    if (!clients.delete(client) || !client.seat) return;
    const seat = client.seat;
    const { room, id } = seat;
    client.seat = undefined;
    // A queued close from a superseded connection cannot remove its replacement.
    if (room.members.get(id) !== seat) return;
    room.members.delete(id);
    // Disconnected senders do not occupy a seat. Retain only the receipt
    // cursor and permission, never a socket, media stream or pending text.
    if (seat.delivery && !leaving && rooms.get(room.roomId) === room) {
      room.paused.set(id, {
        delivery: seat.delivery, approved: seat.hand === 'approved',
        lock: room.lock, until: now() + 600_000,
      });
    }
    if (seat.host) room.graceUntil = now() + 10 * 60_000;
    else if (client.subject) accounts.delete(client.subject);
    if (rooms.get(room.roomId) === room) publish(room);
  }

  function drop(client: Client, leaving = false) {
    detach(client, leaving);
    client.socket.terminate();
  }

  function finish(client: Client) {
    send(client, { type: 'ended' });
    if (!clients.has(client)) return;
    detach(client);
    if (client.socket.close) client.socket.close();
    else client.socket.terminate();
  }

  function end(room: Room) {
    rooms.delete(room.roomId);
    accounts.delete(room.owner);
    retired.set(room.instance, room.expires);
    for (const seat of room.members.values()) finish(seat.client);
    room.rows.length = 0;
  }

  function active(room?: Room) {
    if (room && (room.expires <= now() || room.graceUntil <= now())) {
      end(room);
      return;
    }
    return room;
  }

  function sweep() {
    limits.sweep();
    for (const client of clients) if (!client.seat && client.idleUntil <= now()) drop(client);
    for (const room of rooms.values()) {
      if (!active(room)) continue;
      for (const [id, saved] of room.paused) if (saved.until <= now()) room.paused.delete(id);
    }
    for (const [id, expires] of retired) if (expires <= now()) retired.delete(id);
  }
  const timer = setInterval(sweep, 15_000);
  timer.unref();

  function send(client: Client, frame: object | string) {
    const { socket } = client;
    if (!clients.has(client)) return;
    if (socket.readyState !== 1 || socket.bufferedAmount > 512 * 1024) return drop(client);
    try { socket.send(typeof frame === 'string' ? frame : JSON.stringify(frame)); } catch { drop(client); }
  }

  function error(client: Client, code: ErrorCode) {
    send(client, { type: 'error', code });
  }

  function allowed(seat: Seat) {
    return seat.host || !seat.room.restricted || seat.hand === 'approved';
  }

  // A failed send may detach a member during broadcast. Recompute the
  // snapshot without recursing or leaving stale peer IDs on later recipients.
  function publish(room: Room) {
    if (room.publishing) return;
    room.publishing = true;
    try {
      let size: number;
      do {
        size = room.members.size;
        broadcastState(room);
      } while (size !== room.members.size);
    } finally { room.publishing = false; }
  }

  function broadcastState(room: Room) {
    const seats = [...room.members.values()];
    const pending = seats.filter(s => s.hand === 'pending').map(s => ({ id: s.id, name: s.client.name }));
    const online = seats.filter(s => s.video && allowed(s));
    const participants = online.filter(s => !s.host).map(s => s.id);
    const hosts = online.filter(s => s.host).map(s => s.id);
    for (const seat of seats) {
      const delivery = seat.delivery;
      if (delivery && delivery.allowed !== allowed(seat)) {
        delivery.allowed = allowed(seat);
        delivery.grant = handle();
        delivery.received = 0;
        if (!delivery.allowed) seat.video = false;
      }
      const peers = seat.video && allowed(seat) ? (seat.host ? participants : hosts) : [];
      const state = JSON.stringify({ type: 'state', hand: seat.hand, restricted: room.restricted,
        pending: seat.host ? pending : [], peers,
        grant: delivery?.grant, received: delivery?.received });
      if (seat.lastState === state) continue;
      seat.lastState = state;
      send(seat.client, state);
    }
  }

  function admit(client: Client, room: Room, host: boolean, pass?: Pass, after = 0, reliable = false) {
    const { subject } = client;
    if (subject && host !== (room.owner === subject)) return error(client, 'already_hosting');
    if (subject && active(accounts.get(subject)) && accounts.get(subject) !== room) {
      return error(client, 'already_hosting');
    }
    const id = pass?.id ?? tickets.memberId(room.instance, subject);
    const previous = room.members.get(id);
    const reserved = room.graceUntil === Infinity ? 0 : 1;
    if (!host && !previous && room.members.size + reserved >= 100) return error(client, 'full');
    const seat: Seat = { room, client, id, host, hand: pass && previous ? previous.hand : 'idle', video: false };
    const saved = room.paused.get(id);
    if (reliable && subject) {
      // A new join may reuse the account's opaque id, never its approval or
      // receipt cursor. A resume must match this exact signed visit.
      // The first reply following a restart can itself be lost. Even an
      // older ticket must match any visit that is already present here.
      if (pass && !pass.visit) return error(client, 'invalid_ticket');
      if (pass && (previous || saved || pass.epoch === room.epoch)) {
        const delivery = previous?.delivery ?? saved?.delivery;
        if (!delivery || delivery.visit !== pass.visit || (saved && saved.until <= now())) {
          return error(client, 'invalid_ticket');
        }
        if (previous || host || saved?.lock === room.lock) {
          seat.delivery = delivery;
          if (saved?.approved && room.restricted) seat.hand = 'approved';
        }
      }
      if (!previous && !saved && room.paused.size + room.members.size >= 4096) return error(client, 'full');
      seat.delivery ??= { visit: pass?.visit ?? handle(), grant: handle(), received: 0, allowed: allowed(seat) };
    } else if (pass && (pass.visit || previous?.delivery || saved)) {
      return error(client, 'invalid_ticket');
    }
    room.paused.delete(id);
    client.seat = seat;
    room.members.set(id, seat);
    startKeepalive(client);
    if (subject) accounts.set(subject, room);
    if (host) room.graceUntil = Infinity;
    if (previous) finish(previous.client);

    // Across a restart the numeric sequence is unrelated. A pass for the
    // restored instance permits admission, never access to pre-admission rows.
    const { roomId, epoch, instance } = room;
    const first = pass?.epoch === epoch ? pass.first : room.seq;
    const seq = Math.max(first, room.seq - room.rows.length, Math.min(after, room.seq));
    const expires = pass ? Math.min(pass.expires, room.expires) : room.expires;
    const ticket = tickets.issue({ roomId, epoch, instance, id, host, first, expires, visit: seat.delivery?.visit }, subject);
    send(client, { type: 'joined', roomId, epoch, id, host, seq, ticket });
    publish(room);
    for (const row of room.rows) if (row.seq > seq && row.from !== id) send(client, row.wire);
  }

  function allocateCode() {
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = generateCode();
      if (isCode(code) && !active(rooms.get(code))) return code;
    }
  }

  function start(client: Client, reliable: boolean, recovery?: Pass) {
    const owner = client.subject;
    if (!owner) return error(client, 'forbidden');
    if (active(accounts.get(owner))) return error(client, 'already_hosting');
    // Reserve space for every live room's terminal marker before admitting it.
    if (rooms.size >= 128 || rooms.size + retired.size >= 16_384) sweep();
    if (rooms.size >= 128 || rooms.size + retired.size >= 16_384) return error(client, 'unavailable');
    const roomId = recovery?.roomId ?? allocateCode();
    if (!roomId) return error(client, 'unavailable');
    const room: Room = {
      roomId, owner, instance: recovery?.instance ?? handle(), epoch: handle(),
      expires: recovery?.expires ?? now() + LIFETIME, graceUntil: Infinity,
      restricted: !!recovery, members: new Map(), paused: new Map(), lock: 0, seq: 0, rows: [],
    };
    rooms.set(roomId, room);
    admit(client, room, true, recovery, 0, reliable);
  }

  function enter(client: Client, cmd: Command) {
    if (cmd.type === 'create') return start(client, cmd.delivery === 2);
    if (cmd.type === 'join') {
      if (!limits.canGuess(client.clientIp)) return error(client, 'limited');
      const room = active(rooms.get(cmd.roomId));
      if (!room) return error(client, limits.miss(client.clientIp) ? 'not_found' : 'limited');
      return admit(client, room, false, undefined, 0, cmd.delivery === 2);
    }
    if (cmd.type !== 'resume') return error(client, 'forbidden');
    const pass = tickets.verify(cmd.ticket, client.subject, cmd.roomId, now());
    if (!pass) return error(client, 'invalid_ticket');
    const room = active(rooms.get(cmd.roomId));
    if (!room) {
      if (retired.has(pass.instance)) {
        return cmd.delivery === 2 ? finish(client) : error(client, 'not_found');
      }
      if (!pass.host) {
        // A verified student may be waiting for the host to restore this instance.
        client.idleUntil = now() + 60_000;
        return error(client, 'not_found');
      }
      if (!!pass.visit !== (cmd.delivery === 2)) return error(client, 'invalid_ticket');
      return start(client, cmd.delivery === 2, pass);
    }
    if (room.instance !== pass.instance) return error(client, 'invalid_ticket');
    return admit(client, room, pass.host, pass, cmd.after, cmd.delivery === 2);
  }

  function dispatch(client: Client, cmd: Command) {
    if (client.subject && !limits.allow(client.subject, cmd.type, !!client.seat?.host)) {
      if (cmd.type === 'text' && cmd.serial) {
        return send(client, { type: 'error', code: 'limited', grant: cmd.grant, serial: cmd.serial });
      }
      return error(client, 'limited');
    }
    if (!client.seat) return enter(client, cmd);
    if (cmd.type === 'leave') return client.seat.host ? end(client.seat.room) : drop(client, true);
    if (!client.subject) return error(client, 'forbidden');
    const { room, id, host } = client.seat;
    switch (cmd.type) {
      case 'end':
        return host ? end(room) : error(client, 'forbidden');
      case 'restrict':
        if (!host) return error(client, 'forbidden');
        if (room.restricted !== cmd.value) {
          // Every transition into restricted mode cancels every student
          // approval, including those temporarily absent from members.
          if (cmd.value) room.lock++;
          room.restricted = cmd.value;
          for (const seat of room.members.values()) seat.hand = 'idle';
        }
        return publish(room);
      case 'raise': case 'lower':
        if (host) return error(client, 'forbidden');
        client.seat.hand = cmd.type === 'raise' ? 'pending' : 'idle';
        return publish(room);
      case 'approve': case 'deny': {
        const student = room.members.get(cmd.id);
        if (!host || !student || student.host || student.hand !== 'pending') return error(client, 'forbidden');
        student.hand = cmd.type === 'approve' ? 'approved' : 'denied';
        return publish(room);
      }
      case 'text': {
        const delivery = client.seat.delivery;
        if (!allowed(client.seat) || cmd.grant !== delivery?.grant) return error(client, 'forbidden');
        if (delivery) {
          if (!cmd.serial || cmd.serial > delivery.received + 1) return error(client, 'invalid');
          if (cmd.serial <= delivery.received) {
            return send(client, { type: 'ack', grant: delivery.grant, serial: cmd.serial });
          }
          delivery.received = cmd.serial;
        }
        const seq = ++room.seq;
        const wire = JSON.stringify({ type: 'text', text: cmd.text, lang: cmd.lang, seq, from: id });
        room.rows.push({ seq, from: id, wire });
        if (room.rows.length > 200) room.rows.shift();
        for (const other of room.members.values()) if (other.id !== id) send(other.client, wire);
        if (delivery) send(client, { type: 'ack', grant: delivery.grant, serial: cmd.serial });
        return;
      }
      case 'video':
        if (cmd.value && client.seat.delivery && !allowed(client.seat)) return error(client, 'forbidden');
        client.seat.video = cmd.value;
        return publish(room);
      case 'signal': {
        const target = room.members.get(cmd.to);
        if (!target?.video || !client.seat.video || target.host === host || !allowed(target) || !allowed(client.seat)
          || (cmd.data.type === 'offer' && !host) || (cmd.data.type === 'answer' && host)) {
          return error(client, 'forbidden');
        }
        return send(target.client, { type: 'signal', from: id, data: cmd.data });
      }
      default: return error(client, 'forbidden');
    }
  }

  function connect(socket: Socket, identity: Identity) {
    if (closed || clients.size >= 4096) return socket.terminate();
    const { clientIp } = identity;
    const subject = typeof identity.subject === 'string' && identity.subject.trim() && identity.subject.length <= 512
      ? identity.subject : undefined;
    const label = typeof identity.name === 'string' ? identity.name.slice(0, 80).replace(/[\p{Cc}\p{Cs}]/gu, '').trim() : '';
    const name = !label || (subject && label.includes(subject)) ? 'Student' : label;
    const client: Client = { socket, clientIp, subject, name, idleUntil: now() + 60_000, resetAt: 0, frames: 0 };
    clients.add(client);
    socket.on('close', () => detach(client));
    socket.on('message', (raw, binary) => {
      if (!clients.has(client)) return;
      if (!client.seat && client.idleUntil <= now()) return drop(client);
      if (client.seat && !active(client.seat.room)) return;
      if (client.resetAt <= now()) {
        client.resetAt = now() + 10_000;
        client.frames = 0;
      }
      // Bound malformed frames too. Host signaling fans out to up to 99 peers.
      if (++client.frames > (client.seat?.host ? 1600 : 240)) return drop(client);
      const cmd = parseCommand(raw, binary);
      if (!cmd) return error(client, 'invalid');
      // The keepalive answer: no rate limit, no room state, no sequence change.
      if (cmd.type === 'pong') return;
      dispatch(client, cmd);
    });
  }

  function close() {
    closed = true;
    clearInterval(timer);
    rooms.clear();
    retired.clear();
    accounts.clear();
    limits.clear();
    for (const client of clients) drop(client);
  }

  return { connect, close };
}
