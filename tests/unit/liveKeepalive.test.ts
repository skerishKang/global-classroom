import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createRooms } from '../../server/liveRooms';

type Rooms = ReturnType<typeof createRooms>;
type Pass = { roomId: string; id: string; ticket: string; epoch: string; seq: number; host: boolean };
const secret = randomBytes(32).toString('hex');
const services: Rooms[] = [];
let time = 0;

function start() {
  const rooms = createRooms({ secret, now: () => time });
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
  get pass() { return this.last('joined') as Pass; }
}

function open(rooms: Rooms, subject?: string) {
  const s = new Socket();
  rooms.connect(s, { subject, clientIp: 'shared', name: 'name' });
  return s;
}

function create(rooms: Rooms, subject = 'keepalive-host') {
  const s = open(rooms, subject);
  s.write({ type: 'create' });
  return s;
}

describe('#196 공유방 연결 유지 핑', () => {
  test('방에 들어온 연결은 50초마다 ping 글 메시지를 받는다', () => {
    vi.useFakeTimers();
    const rooms = start();
    const host = create(rooms);
    const guest = open(rooms);
    guest.write({ type: 'join', roomId: host.pass.roomId });
    expect(guest.out.map(f => f.type)).toEqual(['joined', 'state']);

    vi.advanceTimersByTime(49_999);
    expect(host.all('ping')).toHaveLength(0);
    expect(guest.all('ping')).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(host.all('ping')).toEqual([{ type: 'ping' }]);
    expect(guest.all('ping')).toEqual([{ type: 'ping' }]);
    vi.advanceTimersByTime(50_000);
    expect(host.all('ping')).toHaveLength(2);
    expect(guest.all('ping')).toHaveLength(2);
  });

  test('방에 들어오지 않은 연결에는 ping 을 보내지 않는다', () => {
    vi.useFakeTimers();
    const rooms = start();
    const waiting = open(rooms);
    create(rooms);
    vi.advanceTimersByTime(150_000);
    expect(waiting.all('ping')).toHaveLength(0);
    expect(waiting.out).toHaveLength(0);
  });

  test('pong 은 횟수 제한을 쓰지 않고 방 상태를 바꾸지 않는다', () => {
    vi.useFakeTimers();
    const rooms = start();
    const host = create(rooms);
    const guest = open(rooms, 'keepalive-guest');
    guest.write({ type: 'join', roomId: host.pass.roomId });
    const guestStateBefore = guest.all('state').length;
    const hostOutBefore = host.out.length;
    for (let i = 0; i < 60; i += 1) host.write({ type: 'pong' });
    for (let i = 0; i < 60; i += 1) guest.write({ type: 'pong' });
    // 60번씩 보내도 제한에 걸리지 않고 아무 응답도 생기지 않는다.
    expect(host.all('error')).toHaveLength(0);
    expect(guest.all('error')).toHaveLength(0);
    expect(host.out).toHaveLength(hostOutBefore);
    expect(guest.all('state')).toHaveLength(guestStateBefore);
    // 방 상태·순번도 그대로다: 손들기는 지금처럼 동작한다(제한도 남아 있다).
    guest.write({ type: 'raise' });
    expect(guest.all('error')).toHaveLength(0);
    expect(guest.last('state')).toMatchObject({ hand: 'pending' });
    expect(host.all('text')).toHaveLength(0);
  });

  test('잘못된 pong 은 잘못된 메시지로 거절한다', () => {
    const rooms = start();
    const host = create(rooms);
    const before = host.out.length;
    host.write({ type: 'pong', extra: 1 });
    expect(host.out).toHaveLength(before + 1);
    expect(host.out.at(-1)).toEqual({ type: 'error', code: 'invalid' });
    host.write({ type: 'pong', type2: 'x' });
    expect(host.out.at(-1)).toEqual({ type: 'error', code: 'invalid' });
  });

  test('pong 을 보내도 입장 전 60초 제한은 늘어나지 않는다', () => {
    vi.useFakeTimers();
    const rooms = start();
    const waiting = open(rooms);
    time = 59_000;
    waiting.write({ type: 'pong' });
    expect(waiting.readyState).toBe(1);
    time = 60_000;
    waiting.write({ type: 'pong' });
    expect(waiting.readyState).toBe(3);
  });

  test('pong 을 보내지 않는 옛 화면도 그대로 앉아 있다', () => {
    vi.useFakeTimers();
    const rooms = start();
    const host = create(rooms);
    const guest = open(rooms, 'keepalive-guest');
    guest.write({ type: 'join', roomId: host.pass.roomId });
    vi.advanceTimersByTime(200_000); // ping 네 번, pong 은 한 번도 없음
    expect(guest.all('ping').length).toBe(4);
    expect(guest.all('error')).toHaveLength(0);
    expect(guest.readyState).toBe(1);
    // 방은 그대로 동작한다.
    guest.write({ type: 'raise' });
    expect(guest.last('state')).toMatchObject({ hand: 'pending' });
  });

  test('방이 끝나거나 나가거나 서버가 꺼지면 ping 타이머가 남지 않는다', () => {
    vi.useFakeTimers();
    const rooms = start();
    const host = create(rooms);
    const guest = open(rooms);
    guest.write({ type: 'join', roomId: host.pass.roomId });
    vi.advanceTimersByTime(50_000);
    expect(host.all('ping')).toHaveLength(1);

    // 나가기
    guest.write({ type: 'leave' });
    const guestPings = guest.all('ping').length;
    vi.advanceTimersByTime(150_000);
    expect(guest.all('ping')).toHaveLength(guestPings);

    // 방 끝내기
    host.write({ type: 'end' });
    const hostPings = host.all('ping').length;
    vi.advanceTimersByTime(150_000);
    expect(host.all('ping')).toHaveLength(hostPings);

    // 서버 끄기
    const second = start();
    const host2 = create(second, 'keepalive-host-2');
    vi.advanceTimersByTime(50_000);
    expect(host2.all('ping')).toHaveLength(1);
    second.close();
    vi.advanceTimersByTime(150_000);
    expect(host2.all('ping')).toHaveLength(1);
  });
});
