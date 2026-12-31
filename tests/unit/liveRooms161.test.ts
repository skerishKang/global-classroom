import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createRooms } from '../../server/liveRooms';
import { createLimits } from '../../server/liveRoomLimits';

type Rooms = ReturnType<typeof createRooms>;
type Pass = { roomId: string; id: string; ticket: string; epoch: string; seq: number; host: boolean };
const minute = 60_000;
const lifetime = 12 * 60 * minute;
const secret = randomBytes(32).toString('hex');
const services: Rooms[] = [];
let time = 0;

function start(generateCode?: () => string, key = secret) {
  const rooms = createRooms({ secret: key, now: () => time, generateCode });
  services.push(rooms);
  return rooms;
}

afterEach(() => {
  for (const rooms of services.splice(0)) rooms.close();
  time = 0;
  vi.useRealTimers();
});

class Socket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  out: Record<string, unknown>[] = [];

  send(data: string) { this.out.push(JSON.parse(data)); }
  terminate() { this.readyState = 3; this.emit('close'); }
  write(data: unknown) { this.emit('message', Buffer.from(JSON.stringify(data)), false); }
  all(type: string) { return this.out.filter(row => row.type === type); }
  last(type: string) { return this.all(type).at(-1); }
  get pass() {
    const joined = this.last('joined');
    if (!joined) throw new Error('missing joined');
    return joined as Pass;
  }
  error(code: string) { expect(this.out.at(-1)).toEqual({ type: 'error', code }); }
  reject(data: unknown, code = 'forbidden') {
    const count = this.out.length;
    this.write(data);
    expect(this.out.length).toBe(count + 1);
    this.error(code);
  }
  join({ roomId }: Pick<Pass, 'roomId'>) { this.write({ type: 'join', roomId }); return this; }
  resume({ roomId, ticket }: Pass, after = 0) { this.write({ type: 'resume', roomId, ticket, after }); return this; }
  say(text = 'x') { this.write({ type: 'text', text, lang: 'ko-KR' }); }
  video(value = true) { this.write({ type: 'video', value }); }
}

function open(rooms: Rooms, subject?: string, name?: string, clientIp = 'shared') {
  const s = new Socket();
  rooms.connect(s, { subject, clientIp, name, role: 'admin' });
  return s;
}

function create(rooms: Rooms, subject = 'private-host') {
  const s = open(rooms, subject);
  s.write({ type: 'create' });
  return s;
}

const initial = { type: 'state', restricted: false, hand: 'idle', pending: [], peers: [] };

describe('room membership', () => {
  test('uses server identity, not role, and sends only opaque handles; guests can listen', () => {
    const rooms = start();
    const guest = open(rooms);
    guest.reject({ type: 'create' });
    const host = create(rooms);
    expect(host.out.map(frame => frame.type)).toEqual(['joined', 'state']);
    expect(Object.keys(host.pass).sort()).toEqual(['epoch', 'host', 'id', 'roomId', 'seq', 'ticket', 'type']);
    expect(host.pass.host).toBe(true);
    expect(host.pass.roomId).toMatch(/^\d{6}$/);
    expect(host.last('state')).toEqual(initial);
    guest.join(host.pass);
    expect(guest.pass.host).toBe(false);
    expect(guest.pass.seq).toBe(0);
    expect(guest.last('state')).toEqual(initial);
    host.say();
    expect(guest.last('text')).toEqual({ type: 'text', text: 'x', lang: 'ko-KR', from: host.pass.id, seq: 1 });
    expect(host.all('text')).toHaveLength(0);
    expect(JSON.stringify([guest.out, host.out]).includes('private-host')).toBe(false);
    for (const type of ['raise', 'lower', 'end']) guest.reject({ type });
    guest.reject({ type: 'text', text: 'x', lang: 'ko' });
    guest.reject({ type: 'video', value: true });
    guest.reject({ type: 'restrict', value: true });
    guest.reject({ type: 'approve', id: host.pass.id });
    guest.reject({ type: 'deny', id: host.pass.id });
    guest.reject({ type: 'signal', to: host.pass.id, data: { type: 'answer', sdp: 'v=0' } });
    guest.write({ type: 'leave' });
    host.say();
    expect(guest.all('text')).toHaveLength(1);
  });
});

describe('wire validation', () => {
  test('rejects invalid JSON, bytes, shape, extra fields, and unsafe cursors without joining', () => {
    const s = open(start(), 'x');
    for (const [raw, binary] of [['{', false], [Buffer.from('{}'), true], [Buffer.from([255]), false],
      [' '.repeat(65_536) + '{"type":"create"}', false], [[], false]]) {
      const count = s.out.length;
      s.emit('message', raw, binary);
      expect(s.out.length).toBe(count + 1);
      s.error('invalid');
    }
    const resume = { type: 'resume', roomId: '012345', ticket: 'x', after: 0 };
    for (const bad of [null, [], 42, false, 'create', {}, { type: [] }, { type: 'unknown' },
      { type: 'create', host: true }, { type: 'join', roomId: 123456 }, { type: 'join', roomId: 'xxxxxx' },
      { type: 'join', roomId: '12345' }, { type: 'join', roomId: '1234567' }, { ...resume, ticket: {} },
      { ...resume, ticket: 'x'.repeat(1025) }, { ...resume, roomId: null }, { ...resume, after: -1 },
      { ...resume, after: 1.5 }, { ...resume, after: Number.MAX_SAFE_INTEGER + 1 }, { ...resume, after: '1' }]) {
      s.reject(bad, 'invalid');
    }
    s.reject({ type: 'raise' });
    s.emit('message', '{"type":"create"}', false);
    expect(s.pass.host).toBe(true);
  });

  test('counts Unicode scalar values; rejects malformed text and control commands', () => {
    const rooms = start();
    const h = create(rooms);
    const s = open(rooms, 'member').join(h.pass);
    const text = { type: 'text', text: 'x', lang: 'zh-Hant-TW' };
    for (const bad of [{ ...text, text: [] }, { ...text, text: '\t  ' }, { ...text, text: '\ud800' },
      { ...text, text: '\udc00' }, { ...text, text: 'A\0' }, { ...text, text: '😀'.repeat(2001) },
      { ...text, lang: 1 }, { ...text, lang: 'x y' }, { ...text, lang: 'x'.repeat(99) }, { ...text, from: h.pass.id },
      { type: 'video', value: 'yes' }, { type: 'restrict', value: 1 }, { type: 'approve', id: {} },
      { type: 'deny', id: 'x'.repeat(1000) }, ...['leave', 'end', 'raise', 'lower'].map(type => ({ type, id: h.pass.id }))]) {
      s.reject(bad, 'invalid');
    }
    expect(h.all('text')).toHaveLength(0);
    s.write({ ...text, text: '😀'.repeat(2000) });
    expect(h.all('text')).toHaveLength(1);
    expect(h.last('text')?.text === '😀'.repeat(2000)).toBe(true);
    s.reject({ type: 'join', roomId: h.pass.roomId });
    s.reject({ type: 'create' });
    s.reject({ type: 'resume', roomId: s.pass.roomId, ticket: s.pass.ticket, after: 0 });
  });

  test('validates the whole signal payload, not just its discriminator', () => {
    const rooms = start();
    const host = create(rooms);
    const s = open(rooms, 'member').join(host.pass);
    host.video(); s.video();
    const ice = { type: 'ice', candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 };
    for (const data of [null, [], 4, { type: 'bye' }, { type: 'answer', sdp: 3 }, { type: 'offer', sdp: '' },
      { type: 'answer', sdp: 'a'.repeat(49_153) }, { type: 'answer', sdp: 'x', extra: 'x' },
      { ...ice, candidate: {} }, { ...ice, candidate: 'x'.repeat(4097) }, { ...ice, sdpMid: [] },
      { ...ice, sdpMid: 'x'.repeat(257) }, { ...ice, sdpMLineIndex: -1 }, { ...ice, sdpMLineIndex: 65536 },
      { ...ice, sdpMLineIndex: 1.5 }, { ...ice, sdpMid: undefined }, { ...ice, from: 'x' }]) {
      s.reject({ type: 'signal', to: host.pass.id, data }, 'invalid');
    }
    s.reject({ type: 'signal', to: [host.pass.id], data: ice }, 'invalid');
    expect(host.all('signal')).toHaveLength(0);
    s.write({ type: 'signal', to: host.pass.id, data: { ...ice, sdpMid: null, sdpMLineIndex: null } });
    expect(host.all('signal')).toHaveLength(1);
  });
});

describe('moderation and video', () => {
  test('only the host can moderate; approvals apply to one hand and reset on policy changes', () => {
    const rooms = start();
    const h = create(rooms);
    const a = open(rooms, 'member-one', 'Label').join(h.pass);
    const b = open(rooms, 'member-two').join(h.pass);
    const approve = { type: 'approve', id: a.pass.id };
    const restrict = { type: 'restrict', value: true };
    const say = { type: 'text', text: 'x', lang: 'en' };
    a.reject(restrict); a.reject(approve); a.reject({ ...approve, type: 'deny' }); a.reject({ type: 'end' });
    h.reject({ type: 'raise' }); h.reject({ type: 'lower' }); h.reject(approve);
    h.write(restrict);
    a.reject(say);
    h.say();
    expect(a.all('text')).toHaveLength(1);
    a.write({ type: 'raise' });
    expect(h.last('state')?.pending).toEqual([{ id: a.pass.id, name: 'Label' }]);
    expect(a.last('state')).toEqual({ ...initial, restricted: true, hand: 'pending' });
    expect(b.last('state')).toEqual({ ...initial, restricted: true });
    expect(JSON.stringify([a.out, b.out]).includes('Label')).toBe(false);
    a.reject(say);
    h.write({ ...approve, type: 'deny' });
    expect(a.last('state')?.hand).toBe('denied');
    a.reject(say);
    a.write({ type: 'raise' });
    h.write(approve);
    expect(h.last('state')?.pending).toEqual([]);
    expect(a.last('state')?.hand).toBe('approved');
    b.reject(say);
    a.say();
    expect(h.all('text')).toHaveLength(1);
    a.write({ type: 'lower' }); a.reject(say);
    a.write({ type: 'raise' }); h.write(approve);
    h.write({ ...restrict, value: false });
    b.say();
    expect(h.all('text')).toHaveLength(2);
    h.write(restrict);
    a.reject(say);
    expect(JSON.stringify(h.out).includes('member-one')).toBe(false);
  });

  test('does not use the subject as a display name; ignores missing or blank authentication', () => {
    const rooms = start();
    const h = create(rooms);
    open(rooms, '   ').reject({ type: 'create' });
    const a = open(rooms, 'hidden-actor', 'hidden-actor').join(h.pass);
    const b = open(rooms, 'hidden-other', ' '.repeat(300) + '\n').join(h.pass);
    a.write({ type: 'raise' }); b.write({ type: 'raise' });
    expect(JSON.stringify(h.out).includes('hidden-')).toBe(false);
    const pending = h.last('state')?.pending as { name: string }[];
    expect(pending.length).toBe(2);
    expect(pending.every(entry => entry.name.length > 0 && entry.name.length <= 80)).toBe(true);
    a.terminate();
    expect(h.last('state')?.pending).toHaveLength(1);
  });

  test('routes SDP and ICE only between enabled opposite peers in one room; host makes offers', () => {
    const rooms = start();
    const h = create(rooms);
    const other = create(rooms, 'private-other');
    const a = open(rooms, 'a').join(h.pass);
    const b = open(rooms, 'b').join(h.pass);
    const offer = { type: 'signal', to: a.pass.id, data: { type: 'offer', sdp: 'v=0\r\n' } };
    const answer = { type: 'signal', to: h.pass.id, data: { type: 'answer', sdp: 'v=0\r\n' } };
    h.reject(offer);
    h.video(); other.video(); h.reject(offer);
    a.video(); b.video();
    expect(h.last('state')?.peers).toEqual([a.pass.id, b.pass.id]);
    expect(a.last('state')?.peers).toEqual([h.pass.id]);
    b.reject(offer); other.reject(offer); h.reject({ ...answer, to: a.pass.id }); a.reject({ ...offer, to: h.pass.id });
    h.write(offer); a.write(answer);
    expect(a.all('signal')).toEqual([{ type: 'signal', from: h.pass.id, data: offer.data }]);
    expect(h.all('signal')).toEqual([{ type: 'signal', from: a.pass.id, data: answer.data }]);
    expect(b.all('signal')).toHaveLength(0);
    h.write({ type: 'restrict', value: true });
    expect(h.last('state')?.peers).toEqual([]);
    a.reject(answer);
    a.write({ type: 'raise' }); h.write({ type: 'approve', id: a.pass.id });
    expect(h.last('state')?.peers).toEqual([a.pass.id]);
    h.video(false);
    expect(a.last('state')?.peers).toEqual([]);
    a.reject(answer); h.reject(offer);
    h.video(); a.terminate();
    expect(h.last('state')?.peers).toEqual([]);
  });
});

describe('recovery and replay', () => {
  test('verifies subject, role, room, first cursor, signature and exact expiry without serializing the subject', () => {
    const rooms = start();
    const h = create(rooms);
    h.say();
    const s = open(rooms, 'member-one').join(h.pass);
    const guest = open(rooms).join(h.pass);
    const [body, tag] = s.pass.ticket.split('.');
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    expect(JSON.stringify(claims).includes('member-one')).toBe(false);
    expect(Object.keys(claims).sort()).toEqual(['epoch', 'expires', 'first', 'host', 'id', 'instance', 'roomId']);
    expect(claims.first).toBe(1);
    expect(claims.expires).toBe(lifetime);
    expect(tag).toHaveLength(43);
    for (const change of [{ host: true }, { first: 0 }, { expires: lifetime + 1 }, { instance: h.pass.id },
      { id: h.pass.id }, { epoch: h.pass.id }]) {
      const content = Buffer.from(JSON.stringify({ ...claims, ...change })).toString('base64url');
      open(rooms, 'member-one').resume({ ...s.pass, ticket: `${content}.${tag}` }).error('invalid_ticket');
    }
    for (const ticket of [body, `${body}.`, `${body}.${tag}=`, `.${tag}`, `${body}.${tag}.`, `${body}.${tag.slice(1)}`]) {
      open(rooms, 'member-one').resume({ ...s.pass, ticket }).error('invalid_ticket');
    }
    open(rooms, 'member-one').resume({ ...s.pass, roomId: '000000' }).error('invalid_ticket');
    open(rooms).resume(h.pass).error('invalid_ticket');
    open(rooms, 'not-host').resume(h.pass).error('invalid_ticket');
    open(rooms, 'other').resume(s.pass).error('invalid_ticket');
    open(rooms, 'member-one').resume(guest.pass).error('invalid_ticket');
    open(start(undefined, randomBytes(32).toString('hex')), 'private-host').resume(h.pass).error('invalid_ticket');
    rooms.close();
    time = lifetime - 1;
    const restored = open(start(), 'private-host').resume(h.pass);
    expect(restored.pass.host).toBe(true);
    time++;
    open(start(), 'private-host').resume(h.pass).error('invalid_ticket');
    open(start(), 'private-host').resume(restored.pass).error('invalid_ticket');
    open(start(), 'member-one').resume(s.pass).error('invalid_ticket');
  });

  test('clamps cursors to first join and current seq; skips own rows, ignores superseded socket callbacks', () => {
    const rooms = start();
    const h = create(rooms);
    h.say();
    const a = open(rooms, 'member').join(h.pass);
    const g = open(rooms).join(h.pass);
    expect(a.pass.seq).toBe(1);
    a.say(); h.say(); a.say(); h.say();
    const replacement = open(rooms, 'member').resume(a.pass);
    expect(replacement.pass.id).toBe(a.pass.id);
    expect(replacement.pass.seq).toBe(1);
    expect(replacement.out.map(row => row.type)).toEqual(['joined', 'state', 'text', 'text']);
    expect(replacement.all('text').map(row => row.seq)).toEqual([3, 5]);
    a.say(); a.emit('close');
    expect(h.all('text')).toHaveLength(2);
    replacement.say();
    expect(h.all('text')).toHaveLength(3);
    const again = open(rooms, 'member').resume(replacement.pass, 3);
    expect(again.pass.seq).toBe(3);
    expect(again.all('text').map(row => row.seq)).toEqual([5]);
    const high = open(rooms, 'member').resume(again.pass, Number.MAX_SAFE_INTEGER);
    expect(high.pass.seq).toBe(6);
    expect(high.all('text')).toHaveLength(0);
    const rejoined = open(rooms).resume(g.pass);
    expect(rejoined.pass.host).toBe(false);
    expect(rejoined.all('text').map(row => row.seq)).toEqual([2, 3, 4, 5, 6]);
    rejoined.reject({ type: 'raise' });
    const host = open(rooms, 'private-host').resume(h.pass);
    h.write({ type: 'end' }); h.emit('close');
    expect(host.all('text').map(row => row.seq)).toEqual([2, 4, 6]);
    time += 11 * minute;
    host.say();
    expect(high.last('text')?.seq).toBe(7);
    expect(high.all('ended')).toHaveLength(0);
  });

  test('retains exactly 200 rows, never shares history on a new join', () => {
    const rooms = start();
    const h = create(rooms);
    const s = open(rooms, 'member').join(h.pass);
    s.terminate();
    for (let i = 0; i < 205; i++) { h.say(); time += 1000; }
    const late = open(rooms).join(h.pass);
    expect(late.pass.seq).toBe(205);
    expect(late.all('text')).toHaveLength(0);
    const resumed = open(rooms, 'member').resume(s.pass);
    expect(resumed.all('text').map(row => row.seq)).toEqual(Array.from({ length: 200 }, (_, i) => i + 6));
    expect(resumed.pass.seq).toBe(5);
  });

  test('server restart changes epoch, restores restricted, and requires matching host proof before student retry', () => {
    const old = start();
    const h = create(old);
    const s = open(old, 'member').join(h.pass);
    h.say(); h.say();
    old.close();
    expect(h.all('ended')).toHaveLength(0);
    expect(s.all('ended')).toHaveLength(0);
    const rooms = start();
    const waiting = open(rooms, 'member').resume(s.pass, 2);
    waiting.error('not_found');
    open(rooms).join(h.pass).error('not_found');
    const restored = open(rooms, 'private-host').resume(h.pass, 2);
    expect(restored.pass.roomId).toBe(h.pass.roomId);
    expect(restored.pass.epoch).not.toBe(h.pass.epoch);
    expect(restored.pass.seq).toBe(0);
    expect(restored.last('state')?.restricted).toBe(true);
    restored.say();
    waiting.resume(s.pass, 2);
    expect(waiting.pass.epoch).toBe(restored.pass.epoch);
    expect(waiting.pass.seq).toBe(1);
    expect(waiting.all('text')).toHaveLength(0);
    waiting.reject({ type: 'text', text: 'x', lang: 'en' });
    restored.say();
    expect(waiting.all('text').map(row => row.seq)).toEqual([2]);
    const again = open(rooms, 'member').resume(waiting.pass);
    expect(again.all('text').map(row => row.seq)).toEqual([2]);
    const other = start(() => h.pass.roomId);
    const different = create(other, 'unrelated');
    different.say();
    open(other, 'member').resume(s.pass).error('invalid_ticket');
    open(other, 'private-host').resume(h.pass).error('invalid_ticket');
    expect(different.all('ended')).toHaveLength(0);
  });
});

describe('receipt ownership', () => {
  const resume = (rooms: Rooms, who: string, pass: Pass) => {
    const socket = open(rooms, who);
    socket.write({ type: 'resume', roomId: pass.roomId, ticket: pass.ticket, after: 0, delivery: 2 });
    return socket;
  };

  test('a ticket from before restart cannot inherit another visit’s new approval', () => {
    const old = start();
    const h = open(old, 'host');
    h.write({ type: 'create', delivery: 2 });
    const join = { type: 'join', roomId: h.pass.roomId, delivery: 2 };
    const student = open(old, 'student');
    student.write(join);
    old.close();
    const rooms = start();
    resume(rooms, 'student', student.pass).error('not_found');
    const host = resume(rooms, 'host', h.pass);
    expect(host.last('state')?.restricted).toBe(true);
    const active = open(rooms, 'student');
    active.write(join);
    active.write({ type: 'raise' });
    host.write({ type: 'approve', id: active.pass.id });
    expect(active.last('state')?.hand).toBe('approved');
    resume(rooms, 'student', student.pass).error('invalid_ticket');
    expect(active.readyState).toBe(1);
    expect(active.all('ended')).toHaveLength(0);
  });

  test('late joins and resumed tickets expire with the room after a sweep', () => {
    vi.useFakeTimers();
    const rooms = start();
    const host = create(rooms);
    time = 60 * minute;
    const guest = open(rooms).join(host.pass);
    const student = open(rooms, 'student');
    student.write({ type: 'join', roomId: host.pass.roomId, delivery: 2 });

    time = lifetime - 1;
    student.terminate();
    const back = resume(rooms, 'student', student.pass);
    expect(back.pass.id).toBe(student.pass.id);
    back.terminate();

    time = lifetime;
    vi.advanceTimersByTime(15_000);
    expect(guest.all('ended')).toHaveLength(1);
    resume(rooms, 'student', student.pass).error('invalid_ticket');
    resume(rooms, 'student', back.pass).error('invalid_ticket');
    open(rooms).resume(guest.pass).error('invalid_ticket');
  });

  test('receipt numbers and grants are checked before advancing the room cursor', () => {
    const rooms = start();
    const h = create(rooms);
    const s = open(rooms, 'member');
    s.write({ type: 'join', roomId: h.pass.roomId, delivery: 2 });
    const grant = s.last('state')?.grant;
    expect(grant).toMatch(/^[a-zA-Z0-9_-]{22}$/);
    const message = { type: 'text', text: 'same', lang: 'en', grant, serial: 1 };
    for (const serial of [0, -1, 1.5, '1', 2, Number.MAX_SAFE_INTEGER + 1]) {
      s.reject({ ...message, serial }, 'invalid');
    }
    s.reject({ ...message, grant: '' }, 'invalid');
    s.reject({ type: 'text', text: 'untracked', lang: 'en' });
    s.write(message);
    s.terminate();
    const back = resume(rooms, 'member', s.pass);
    expect(back.last('state')?.received).toBe(1);
    back.write(message);
    back.write({ ...message, serial: 2 });
    expect(back.all('ack')).toEqual([{ type: 'ack', grant, serial: 1 }, { type: 'ack', grant, serial: 2 }]);
    expect(h.all('text').map(row => row.seq)).toEqual([1, 2]);
    expect(JSON.stringify(h.out)).not.toContain(grant);
  });
});

describe('room lifecycle', () => {
  test('host reconnects within grace; exact cutoff is terminal even before the next sweep', () => {
    const rooms = start();
    const h = create(rooms);
    const s = open(rooms).join(h.pass);
    h.terminate();
    create(rooms).error('already_hosting');
    time += 10 * minute - 1;
    const restored = open(rooms, 'private-host').resume(h.pass);
    expect(restored.pass.epoch).toBe(h.pass.epoch);
    restored.terminate();
    time += 10 * minute;
    open(rooms, 'private-host').resume(h.pass).error('not_found');
    expect(s.all('ended')).toEqual([{ type: 'ended' }]);
    open(rooms).join(h.pass).error('not_found');
    expect(create(rooms).pass.host).toBe(true);
  });

  test.each(['end', 'leave'])('host %s releases membership and cannot revive the room in this process', type => {
    const rooms = start();
    const h = create(rooms);
    const s = open(rooms, 'member').join(h.pass);
    h.write({ type });
    expect(s.all('ended')).toEqual([{ type: 'ended' }]);
    open(rooms, 'private-host').resume(h.pass).error('not_found');
    open(rooms, 'member').resume(s.pass).error('not_found');
    expect(create(rooms).pass.host).toBe(true);
  });

  test('reclaims unattended rooms and cancels the timer on shutdown', () => {
    vi.useFakeTimers();
    const before = vi.getTimerCount();
    const rooms = start();
    const h = create(rooms);
    const s = open(rooms).join(h.pass);
    h.terminate();
    time += 10 * minute;
    vi.advanceTimersByTime(10 * minute);
    expect(s.all('ended')).toHaveLength(1);
    rooms.close();
    expect(vi.getTimerCount()).toBe(before);
    expect(open(rooms).readyState).toBe(3);
  });
});

describe('limits and cleanup', () => {
  test('reserves a disconnected host slot, admits 99 other people on a shared IP, and releases departing seats', () => {
    const rooms = start();
    const h = create(rooms);
    const first = open(rooms, 'first').join(h.pass);
    h.terminate();
    for (let i = 0; i < 98; i++) expect(open(rooms).join(h.pass).pass.host).toBe(false);
    const waiting = open(rooms);
    waiting.join(h.pass).error('full');
    const restored = open(rooms, 'private-host').resume(h.pass);
    const again = open(rooms, 'first').resume(first.pass);
    expect(again.pass.id).toBe(first.pass.id);
    waiting.join(h.pass).error('full');
    again.write({ type: 'leave' });
    waiting.join(h.pass);
    restored.say();
    expect(waiting.all('text')).toHaveLength(1);
    open(rooms).join(h.pass).error('full');
  });

  test('limits failed guesses across sockets, never counts successes or signed retries against a shared IP', () => {
    const rooms = start();
    const h = create(rooms);
    const member = open(rooms, 'member').join(h.pass);
    for (let i = 0; i < 20; i++) open(rooms).join({ roomId: '000000' }).error('not_found');
    open(rooms).join({ roomId: '000000' }).error('limited');
    expect(open(rooms, 'member').resume(member.pass).pass.host).toBe(false);
    open(rooms, undefined, undefined, 'another').join({ roomId: '000000' }).error('not_found');
    time += minute;
    expect(open(rooms).join(h.pass).pass.host).toBe(false);
    const next = start();
    const retry = open(next, 'member');
    for (let i = 0; i < 21; i++) retry.resume(member.pass).error('not_found');
    open(next).join({ roomId: '000000' }).error('not_found');
  });

  test('limits text, controls, and signaling per account, without resetting on reconnect or charging a neighbor', () => {
    const rooms = start();
    const h = create(rooms);
    const s = open(rooms, 'member').join(h.pass);
    const b = open(rooms, 'neighbor').join(h.pass);
    for (let i = 0; i < 30; i++) s.say();
    expect(h.all('text')).toHaveLength(30);
    const resumed = open(rooms, 'member').resume(s.pass);
    resumed.say(); resumed.error('limited');
    b.say();
    expect(h.all('text')).toHaveLength(31);
    for (let i = 0; i < 30; i++) resumed.video(i === 29);
    resumed.video(); resumed.error('limited');
    h.video();
    const data = { type: 'ice', candidate: 'candidate:1', sdpMid: null, sdpMLineIndex: 0 };
    const signal = { type: 'signal', to: h.pass.id, data };
    for (let i = 0; i < 120; i++) resumed.write(signal);
    expect(h.all('signal')).toHaveLength(120);
    resumed.reject(signal, 'limited');
    time += 10_000;
    resumed.say(); resumed.write(signal);
    expect(h.all('text')).toHaveLength(32);
    expect(h.all('signal')).toHaveLength(121);
  });

  test('keeps one room per account, including recovery attempts and same-user joins', () => {
    const saved = create(start());
    const rooms = start(() => saved.pass.roomId === '123456' ? '654321' : '123456');
    const h = create(rooms);
    create(rooms).error('already_hosting');
    open(rooms, 'private-host').resume(saved.pass).error('already_hosting');
    open(rooms, 'private-host').join(h.pass).error('already_hosting');
    const s = open(rooms, 'member').join(h.pass);
    create(rooms, 'member').error('already_hosting');
    const same = open(rooms, 'member').join(h.pass);
    s.say(); s.emit('close'); same.say();
    expect(h.all('text')).toHaveLength(1);
    expect(same.pass.id).toBe(s.pass.id);
  });

  test('bounds random allocation retries, never replaces a collision and isolates recycled codes', () => {
    const generate = vi.fn(() => '123456');
    const rooms = start(generate);
    const h = create(rooms);
    const s = open(rooms).join(h.pass);
    generate.mockClear();
    create(rooms, 'other').error('unavailable');
    expect(generate).toHaveBeenCalledTimes(10);
    h.say(); expect(s.all('text')).toHaveLength(1);
    generate.mockReturnValueOnce('123456').mockReturnValueOnce('no').mockReturnValueOnce('654321');
    expect(create(rooms, 'other').pass.roomId).toBe('654321');
    h.write({ type: 'end' });
    const newRoom = create(rooms);
    expect(newRoom.pass.roomId).toBe(h.pass.roomId);
    expect(newRoom.pass.id).not.toBe(h.pass.id);
    open(rooms).resume(s.pass).error('invalid_ticket');
    open(rooms, 'private-host').resume(h.pass).error('invalid_ticket');
    newRoom.write({ type: 'end' });
    open(rooms, 'private-host').resume(h.pass).error('not_found');
  });

  test('limits rapid room churn and unsolicited frames, and reaps idle connections', () => {
    vi.useFakeTimers();
    const rooms = start();
    for (let i = 0; i < 6; i++) create(rooms).write({ type: 'end' });
    create(rooms).error('limited');
    const idle = open(rooms);
    const spam = open(rooms);
    for (let i = 0; i < 250; i++) spam.write(null);
    expect(spam.readyState).toBe(3);
    time += minute;
    vi.advanceTimersByTime(minute);
    expect(idle.readyState).toBe(3);
    expect(create(rooms).pass.host).toBe(true);
  });

  test('isolates slow or broken recipients, including failures during state updates', () => {
    const rooms = start();
    const h = create(rooms);
    const ok = open(rooms, 'ok').join(h.pass);
    const slow = open(rooms, 'slow').join(h.pass);
    const broken = open(rooms).join(h.pass);
    slow.bufferedAmount = 1024 * 1024;
    broken.send = () => { throw new Error('closed'); };
    h.say();
    expect([slow.readyState, broken.readyState]).toEqual([3, 3]);
    expect(ok.all('text')).toHaveLength(1);
    const stalled = open(rooms, 'stalled').join(h.pass);
    stalled.video(); ok.video(); h.video();
    stalled.bufferedAmount = 1024 * 1024;
    h.write({ type: 'restrict', value: true });
    expect(stalled.readyState).toBe(3);
    expect(h.last('state')?.peers).toEqual([]);
    h.say();
    expect(ok.all('text')).toHaveLength(2);
    expect(h.readyState).toBe(1);
  });

  test('bounds live rooms and simultaneous sockets, and frees capacity on end and disconnect', () => {
    let i = 100000;
    const rooms = start(() => String(i++));
    const first = create(rooms);
    for (let n = 1; n < 128; n++) expect(create(rooms, String(n)).pass.host).toBe(true);
    create(rooms, 'excess').error('unavailable');
    first.write({ type: 'end' });
    expect(create(rooms, 'excess').pass.host).toBe(true);
    const more = start();
    const sockets = Array.from({ length: 4096 }, () => open(more));
    expect(open(more).readyState).toBe(3);
    sockets[0].terminate();
    expect(open(more).readyState).toBe(1);
  });
});

describe('resource boundaries', () => {
  test('refuses unkeyed issuance and expires a live room at its original deadline', () => {
    expect(() => start(undefined, '')).toThrow();
    const rooms = start();
    const host = create(rooms);
    const listener = open(rooms).join(host.pass);
    time = lifetime - 1;
    host.say();
    expect(listener.all('text')).toHaveLength(1);
    time++;
    host.say();
    expect(listener.all('ended')).toHaveLength(1);
    expect(listener.all('text')).toHaveLength(1);
    expect(create(rooms).pass.host).toBe(true);
  });

  test('host has a bounded fan-out budget and can still end after hitting its limits', () => {
    const rooms = start();
    const h = create(rooms);
    const s = open(rooms, 'member').join(h.pass);
    s.video();
    for (let i = 0; i < 120; i++) h.video();
    h.video(); h.error('limited');
    const signal = { type: 'signal', to: s.pass.id, data: { type: 'offer', sdp: 'v=0' } };
    for (let i = 0; i < 1200; i++) h.write(signal);
    expect(s.all('signal')).toHaveLength(1200);
    h.reject(signal, 'limited');
    h.write({ type: 'end' });
    expect(s.all('ended')).toHaveLength(1);
  });

  test('limits admission attempts by account, not by socket or shared address', () => {
    const rooms = start();
    const host = create(rooms);
    for (let i = 0; i < 30; i++) expect(open(rooms, 'member').join(host.pass).pass.host).toBe(false);
    open(rooms, 'member').join(host.pass).error('limited');
    expect(open(rooms, 'other').join(host.pass).pass.host).toBe(false);
    time += 10_000;
    expect(open(rooms, 'member').join(host.pass).pass.host).toBe(false);
  });

  test('does not evict an unexpired terminal marker under churn; expires old markers when safe', () => {
    const rooms = start(() => '123456');
    const host = create(rooms);
    host.write({ type: 'end' });
    for (let i = 1; i < 16_384; i++) {
      const next = create(rooms, String(i));
      if (!next.pass.host) throw new Error('capacity reached early');
      next.write({ type: 'end' });
    }
    create(rooms, 'excess').error('unavailable');
    open(rooms, 'private-host').resume(host.pass).error('not_found');
    time = lifetime;
    expect(create(rooms).pass.host).toBe(true);
  }, 20_000);

  test('fails closed at counter capacity, then reclaims expired windows and clears live ones on shutdown', () => {
    const limits = createLimits(() => time);
    for (let i = 0; i < 32_768; i++) limits.miss(String(i));
    expect(limits.miss('new')).toBe(false);
    expect(limits.canGuess('new')).toBe(false);
    time += minute;
    limits.sweep();
    expect(limits.miss('new')).toBe(true);
    for (let i = 1; i < 20; i++) limits.miss('new');
    expect(limits.canGuess('new')).toBe(false);
    limits.clear();
    expect(limits.canGuess('new')).toBe(true);
  });

  test('an expired idle socket cannot enter between sweeps; signed waiting retries stay alive', () => {
    vi.useFakeTimers();
    const saved = start();
    const h = create(saved);
    const s = open(saved, 'member').join(h.pass);
    saved.close();
    const rooms = start();
    const idle = open(rooms);
    const waiting = open(rooms, 'member');
    time += minute - 1;
    waiting.resume(s.pass).error('not_found');
    time++;
    idle.write({ type: 'create' });
    expect(idle.readyState).toBe(3);
    vi.advanceTimersByTime(minute);
    open(rooms, 'private-host').resume(h.pass);
    waiting.resume(s.pass);
    expect(waiting.pass.host).toBe(false);
  });
});

test('guest churn does not amplify unchanged states; dropping a slow host removes stale peers from the final state', () => {
  const rooms = start();
  const host = create(rooms);
  const s = open(rooms, 'member').join(host.pass);
  host.video(); s.video();
  const before = s.all('state').length;
  for (let i = 0; i < 10; i++) open(rooms).join(host.pass).terminate();
  expect(s.all('state')).toHaveLength(before);
  host.bufferedAmount = 512 * 1024 + 1;
  s.write({ type: 'raise' });
  expect(host.readyState).toBe(3);
  expect(s.last('state')?.peers).toEqual([]);
  expect(s.readyState).toBe(1);
});
