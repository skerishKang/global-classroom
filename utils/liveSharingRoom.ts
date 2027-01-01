import type { ErrorCode, Signal } from '../server/liveRoomProtocol';

export type RoomConnection = 'idle' | 'connected' | 'reconnecting' | 'ended';
export interface RoomState {
    type: 'state';
    grant?: string;
    received?: number;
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
type Event = Admission | RoomState | { type: 'ended' } | { type: 'ping' }
    | { type: 'text'; text: string; seq: number; lang: string }
    | { type: 'ack'; grant: string; serial: number }
    | { type: 'error'; code: ErrorCode; grant?: string; serial?: number }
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
    private outbox: { text: string; lang: string; accepted?: () => void }[] = [];
    private authority?: string;
    private received = 0;
    private receiptTimer?: ReturnType<typeof setTimeout>;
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
                    ? { type: 'resume', roomId: prior.roomId, ticket: prior.ticket, after: prior.seq, delivery: 2 }
                    : roomId === undefined ? { type: 'create', delivery: 2 }
                    : { type: 'join', roomId, delivery: this.userRef ? 2 : undefined }));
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
        // #196: the server's keepalive. Answer with a pong and change nothing else.
        if (message.type === 'ping') return this.answerPing();
        if (message.type === 'ended') return this.fail('not_found');
        if (message.type === 'error') {
            if (this.ready) {
                if (message.code === 'limited' && message.grant && message.grant === this.authority
                    && message.serial === this.received + 1 && this.outbox.length) {
                    this.clearReceipt();
                    this.receiptTimer = setTimeout(() => {
                        this.receiptTimer = undefined;
                        this.flush();
                    }, 10_000);
                }
                return this.handlers.error(message.code);
            }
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
                this.outbox = [];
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
            case 'ack':
                if (this.hasState && message.grant === this.authority && message.serial === this.received + 1) {
                    this.acknowledge(message.serial);
                    this.flush();
                }
                return;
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
                // A lock/unlock pair can be invisible in the final boolean.
                const changed = this.authority !== undefined && this.authority !== message.grant;
                const lost = this.allowed && (!allowed || (!host && changed));
                if (this.allowed !== allowed || lost) this.grant++;
                if (changed || !allowed || this.restarted) {
                    this.clearReceipt();
                    this.outbox = [];
                    this.received = 0;
                }
                this.authority = message.grant;
                this.hasState = true;
                this.allowed = allowed;
                if (lost && !this.restarted) this.handlers.revoked?.();
                this.restarted = false;
                if (message.received !== undefined && message.received > this.received) {
                    this.acknowledge(message.received);
                }
                this.flush();
                return this.handlers.state(message, host);
            }
            case 'signal': return this.handlers.signal(message.from, message.data);
        }
    }

    /** Never initiated by the browser; it only answers a ping that arrived. */
    private answerPing() {
        if (this.stopped) return;
        const socket = this.socket;
        if (!socket || socket.readyState !== 1) return;
        try {
            socket.send(JSON.stringify({ type: 'pong' }));
        } catch {
            // A socket that dies here is handled by the close handler.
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

    // Keep the head until the server acknowledges it. At most one serial
    // is in flight; a resume may confirm that head before any retransmission.
    sendText(grant: number, text: string, lang: string, accepted?: () => void) {
        if (grant !== this.grant || !this.allowed || this.stopped || this.restarted) return;
        if (this.outbox.length >= 30 || text.length > 4000 || [...text].length > 2000) {
            return this.handlers.error('limited');
        }
        if (!text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ud800-\udfff]/u.test(text)
            || lang.length > 35 || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(lang)) {
            return this.handlers.error('invalid');
        }
        this.outbox.push({ text, lang, accepted });
        this.flush();
    }

    private clearReceipt() {
        clearTimeout(this.receiptTimer);
        this.receiptTimer = undefined;
    }

    private acknowledge(serial: number) {
        if (serial !== this.received + 1 || !this.outbox.length) return;
        this.clearReceipt();
        this.received = serial;
        this.outbox.shift()?.accepted?.();
    }

    private flush() {
        if (!this.hasState || !this.allowed || this.receiptTimer !== undefined) return;
        while (this.outbox.length) {
            const { text, lang } = this.outbox[0];
            const grant = this.authority;
            const serial = grant ? this.received + 1 : undefined;
            if (!this.send({ type: 'text', text, lang, grant, serial })) return;
            if (grant) {
                this.receiptTimer = setTimeout(() => this.interrupted(), 15_000);
                return;
            }
            // An unversioned peer cannot disambiguate a lost receipt.
            this.outbox.shift()?.accepted?.();
        }
    }

    private release() {
        this.clearReceipt();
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
        this.outbox = [];
        this.release();
        this.admitted = undefined;
        this.pending?.reject(failure());
        this.pending = undefined;
    }
}
