import { afterEach, describe, expect, test, vi } from 'vitest';
import { LiveRoom } from '../../utils/liveSharingRoom';

/**
 * #196 — the browser answers the server's ping with a pong of its own and
 * changes nothing on screen or in the transcript.
 */
class FakeSocket {
  static created: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;

  constructor(url: string) {
    this.url = url;
    FakeSocket.created.push(this);
  }

  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  deliver(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

afterEach(() => {
  FakeSocket.created = [];
  vi.unstubAllGlobals();
});

function joinAsGuest() {
  vi.stubGlobal('location', new URL('http://localhost/classroom'));
  vi.stubGlobal('fetch', async () => Response.json({ authenticated: true, user: { ref: 'me' } }));
  vi.stubGlobal('WebSocket', FakeSocket as unknown as typeof WebSocket);
  const seen = { state: 0, text: 0, error: 0, ended: 0, reconnecting: 0, signal: 0 };
  const room = new LiveRoom('me', {
    joined: () => {}, reconnecting: () => { seen.reconnecting += 1; }, ended: () => { seen.ended += 1; },
    text: () => { seen.text += 1; }, state: () => { seen.state += 1; },
    signal: () => { seen.signal += 1; }, error: () => { seen.error += 1; },
  });
  const opened = room.open('123456');
  return { room, seen, opened };
}

describe('#196 브라우저는 ping 에 pong 으로만 답한다', () => {
  test('ping 을 받으면 pong 을 보내고 화면·기록에는 아무 변화가 없다', async () => {
    const { room, seen, opened } = joinAsGuest();
    await vi.waitFor(() => expect(FakeSocket.created).toHaveLength(1));
    const socket = FakeSocket.created[0];
    socket.open();
    expect(socket.sent[0]).toEqual({ type: 'join', roomId: '123456', delivery: 2 });
    socket.deliver({ type: 'joined', roomId: '123456', host: false, ticket: 'ticket', epoch: 'one', seq: 0 });
    socket.deliver({ type: 'state', restricted: false, hand: 'idle', pending: [], peers: [] });
    await opened;

    // 브라우저가 먼저 ping 을 보내지 않는다.
    const before = socket.sent.length;
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(socket.sent).toHaveLength(before);

    const stateBefore = seen.state;
    socket.deliver({ type: 'ping' });
    expect(socket.sent.slice(before)).toEqual([{ type: 'pong' }]);
    expect(seen.state).toBe(stateBefore);
    expect(seen.text).toBe(0);
    expect(seen.error).toBe(0);
    expect(seen.ended).toBe(0);
    expect(seen.reconnecting).toBe(0);
    room.close();
  });

  test('pong 뒤에도 문장과 상태는 지금처럼 동작한다', async () => {
    const { room, seen, opened } = joinAsGuest();
    await vi.waitFor(() => expect(FakeSocket.created).toHaveLength(1));
    const socket = FakeSocket.created[0];
    socket.open();
    socket.deliver({ type: 'joined', roomId: '123456', host: false, ticket: 'ticket', epoch: 'one', seq: 0 });
    socket.deliver({ type: 'state', grant: 'AAAAAAAAAAAAAAAAAAAAAA', restricted: false, hand: 'idle', pending: [], peers: [] });
    await opened;
    socket.deliver({ type: 'ping' });
    socket.deliver({ type: 'text', seq: 1, text: '안녕하세요', lang: 'ko' });
    expect(seen.text).toBe(1);
    expect(seen.state).toBe(1);
    expect(socket.sent.filter(row => row.type === 'pong')).toHaveLength(1);
    room.close();
  });
});
