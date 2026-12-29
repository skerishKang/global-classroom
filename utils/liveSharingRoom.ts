import type { ErrorCode, Signal } from '../server/liveRoomProtocol';

export type RoomConnection = 'idle' | 'connected' | 'reconnecting' | 'ended';
export interface RoomState {
    type: 'state';
    restricted: boolean;
    hand: 'idle' | 'pending' | 'approved' | 'denied';
    pending: { id: string; name: string }[];
    peers: string[];
}
interface Admission {
    type: 'joined';
    roomId: string;
    host: boolean;
    ticket: string;
    epoch: string;
    seq: number;
}
type Event = Admission | RoomState | { type: 'ended' }
    | { type: 'text'; text: string; seq: number; lang: string }
    | { type: 'error'; code: ErrorCode }
    | { type: 'signal'; from: string; data: Signal };

interface Handlers {
    joined(roomId: string, host: boolean, reconnected: boolean): void;
    reconnecting(): void;
    revoked?(): void;
    ended(): void;
    text(text: string, lang: string): void;
    state(state: RoomState, host: boolean): void;
    signal(from: string, data: Signal): void;
    error(code: ErrorCode): void;
}

const errorNames: Partial<Record<ErrorCode, string>> = {
    not_found: 'InvalidRoomError', full: 'RoomFullError', limited: 'RoomLimitedError',
    already_hosting: 'AlreadyHostingError', forbidden: 'ForbiddenError',
};

function failure(code: ErrorCode = 'unavailable') {
    const error = new Error();
    error.name = errorNames[code] ?? 'UnavailableError';
    return error;
}

// One owner per visit. The ticket and cursor never leave this tab's memory.
export class LiveRoom {
    private socket?: WebSocket;
    private admitted?: Admission;
    private pending?: { resolve: (id: string) => void; reject: (error: Error) => void; createSent?: boolean };
    private retry?: ReturnType<typeof setTimeout>;
    private deadline?: ReturnType<typeof setTimeout>;
    private auth?: AbortController;
    private failures = 0;
    private disconnectedAt?: number;
    private ready = false;
    private stopped = false;
    private hasState = false;
    private allowed = false;
    private restarted = false;
    private unsent: { type: 'text'; text: string; lang: string }[] = [];
    private grant = 0;

    get textGrant() { return this.grant; }
    get canStartMic() { return this.hasState && this.allowed; }

    constructor(private readonly userRef: string | undefined, private readonly handlers: Handlers) {}

    open(roomId?: string): Promise<string> {
        return new Promise((resolve, reject) => {
            this.pending = { resolve, reject };
            void this.connect(roomId);
        });
    }

    private async connect(roomId?: string) {
        const auth = new AbortController();
        this.auth = auth;
        this.deadline = setTimeout(() => this.interrupted(), 15_000);
        try {
            const response = await fetch('/auth/me', {
                credentials: 'same-origin', cache: 'no-store', signal: auth.signal,
                headers: { accept: 'application/json' },
            });
            const body = response.ok ? await response.json() : null;
            if (auth.signal.aborted) return;
            if (!response.ok && response.status !== 401) return this.interrupted();
            // A different login in another tab must not inherit this room or its history.
            const current = body?.authenticated ? body.user?.ref : undefined;
            if (this.userRef !== current) return this.fail('forbidden');
            const url = new URL('/api/live-room', location.href);
            url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
            const socket = new WebSocket(url.href);
            this.socket = socket;
            socket.onopen = () => {
                if (this.socket !== socket) return;
                const prior = this.admitted;
                socket.send(JSON.stringify(prior
                    ? { type: 'resume', roomId: prior.roomId, ticket: prior.ticket, after: prior.seq }
                    : roomId === undefined ? { type: 'create' } : { type: 'join', roomId }));
                if (!prior && roomId === undefined && this.pending) this.pending.createSent = true;
            };
            socket.onmessage = event => {
                if (this.socket !== socket) return;
                let message: Event;
                try { message = JSON.parse(event.data); } catch { return this.fail('invalid'); }
                this.receive(message);
            };
            socket.onclose = socket.onerror = () => {
                if (this.socket === socket) this.interrupted();
            };
        } catch {
            if (!auth.signal.aborted) this.interrupted();
        }
    }

    private receive(message: Event) {
        if (message.type === 'ended') return this.fail('not_found');
        if (message.type === 'error') {
            if (this.ready) return this.handlers.error(message.code);
            // Never fall back to joining by number: it may already be a different class.
            if (this.admitted && ['not_found', 'limited', 'unavailable', 'full'].includes(message.code)) {
                return this.interrupted();
            }
            return this.fail(message.code);
        }
        if (message.type === 'joined' && !this.ready) {
            const prior = this.admitted;
            if (prior?.epoch === message.epoch) message.seq = Math.max(prior.seq, message.seq);
            this.admitted = message;
            this.ready = true;
            if (prior && prior.epoch !== message.epoch) {
                const revoke = !message.host && !this.restarted;
                this.restarted = true;
                this.unsent = [];
                if (revoke) this.handlers.revoked?.();
                if (this.stopped) return;
            }
            this.handlers.joined(message.roomId, message.host, !!prior);
            this.pending?.resolve(message.roomId);
            this.pending = undefined;
            return;
        }
        if (!this.ready || !this.admitted) return;
        switch (message.type) {
            case 'text':
                if (message.seq <= this.admitted.seq) return;
                this.admitted.seq = message.seq;
                return this.handlers.text(message.text, message.lang);
            case 'state': {
                if (!this.hasState) {
                    clearTimeout(this.deadline);
                    this.failures = 0;
                    this.disconnectedAt = undefined;
                }
                const host = this.admitted.host;
                const allowed = host || !message.restricted || message.hand === 'approved';
                const lost = this.allowed && !allowed;
                if (this.allowed !== allowed) this.grant++;
                this.hasState = true;
                this.allowed = allowed;
                if (lost && !this.restarted) this.handlers.revoked?.();
                this.restarted = false;
                if (!allowed) this.unsent = [];
                while (this.unsent.length && this.send(this.unsent[0])) this.unsent.shift();
                return this.handlers.state(message, host);
            }
            case 'signal': return this.handlers.signal(message.from, message.data);
        }
    }

    private interrupted() {
        this.release();
        this.disconnectedAt ??= Date.now();
        if (!this.admitted || Date.now() - this.disconnectedAt >= 600_000) return this.fail('unavailable');
        this.handlers.reconnecting();
        const delay = Math.min(10_000, 500 * 2 ** this.failures++);
        this.retry = setTimeout(() => void this.connect(), delay);
    }

    private fail(code: ErrorCode) {
        this.pending?.reject(failure(code));
        this.pending = undefined;
        const wasInRoom = !!this.admitted;
        this.close();
        if (wasInRoom) this.handlers.ended();
    }

    send(packet: object) {
        if (!this.ready || this.socket?.readyState !== 1) return false;
        this.socket.send(JSON.stringify(packet));
        return true;
    }

    // Only frames never handed to a socket may be retried. A resume reply alone
    // is not a grant; wait for the first authoritative state of that connection.
    sendText(grant: number, text: string, lang: string) {
        if (grant !== this.grant || !this.allowed || this.stopped || this.restarted) return;
        const packet = { type: 'text' as const, text, lang };
        if (this.hasState && this.send(packet)) return;
        if (this.unsent.length >= 30 || text.length > 4000 || [...text].length > 2000) {
            return this.handlers.error('limited');
        }
        this.unsent.push(packet);
    }

    private release() {
        this.hasState = false;
        this.ready = false;
        clearTimeout(this.deadline);
        clearTimeout(this.retry);
        this.auth?.abort();
        const socket = this.socket;
        this.socket = undefined;
        if (!socket) return;
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
        socket.close();
    }

    cancelEntry() {
        // Once create is sent, the host needs the reply to end the room.
        if (!this.admitted && !this.pending?.createSent) this.close();
    }

    close(explicit = false) {
        if (this.stopped) return;
        if (explicit && this.pending?.createSent && !this.admitted) throw failure();
        if (explicit && this.admitted) {
            const { host } = this.admitted;
            // Keep the host's ticket and retry timer until end can be sent.
            const sent = this.send({ type: host ? 'end' : 'leave' });
            if (host && !sent) throw failure();
        }
        this.stopped = true;
        this.unsent = [];
        this.release();
        this.admitted = undefined;
        this.pending?.reject(failure());
        this.pending = undefined;
    }
}
