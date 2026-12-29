interface VideoCallbacks {
    send: (packet: object) => void;
    local: (stream: MediaStream | null) => void;
    remote: (streams: Record<string, MediaStream>) => void;
    failed: () => void;
}

const ICE_CONFIG: RTCConfiguration = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
    ],
};

interface Peer {
    id: string;
    host: boolean;
    pc: RTCPeerConnection;
    phase: 'offering' | 'waiting' | 'applying' | 'ready';
    ice: RTCIceCandidateInit[];
}

export class LiveVideo {
    private readonly peers = new Map<string, Peer>();
    private readonly remotes = new Map<string, MediaStream>();
    private stream: MediaStream | null = null;
    private capture?: Promise<void>;

    constructor(private readonly callbacks: VideoCallbacks) {}

    start(): Promise<void> {
        if (this.capture) return this.capture;
        // A permission prompt may outlive stop(), a room change or another start().
        const capture = this.getMedia().then(stream => {
            if (capture !== this.capture) {
                stream.getTracks().forEach(track => track.stop());
                return;
            }
            this.stream = stream;
            for (const track of stream.getTracks()) {
                track.onended = () => {
                    if (capture === this.capture) this.stop();
                };
            }
            this.callbacks.local(stream);
            this.resume();
        }).catch(() => {
            if (capture !== this.capture) return;
            this.stop();
            this.callbacks.failed();
        });
        this.capture = capture;
        return capture;
    }

    private async getMedia(): Promise<MediaStream> {
        return navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    }

    stop(): void {
        this.capture = undefined;
        this.disconnect();
        const stream = this.stream;
        if (!stream) return;
        this.stream = null;
        for (const track of stream.getTracks()) {
            track.onended = null;
            track.stop();
        }
        this.callbacks.local(null);
        this.send({ type: 'video', value: false });
    }

    private send(packet: object): void {
        try {
            this.callbacks.send(packet);
        } catch {
            // The room socket can close between the last state and this callback.
            this.callbacks.failed();
        }
    }

    resume(): void {
        if (this.stream) this.send({ type: 'video', value: true });
    }

    disconnect(): void {
        for (const peer of this.peers.values()) this.remove(peer);
    }

    sync(peers: string[], host: boolean): void {
        if (!this.stream) return;
        const active = new Set(peers);
        for (const peer of this.peers.values()) {
            if (!active.has(peer.id) || peer.host !== host) this.remove(peer);
        }
        for (const id of active) {
            if (this.peers.has(id)) continue;
            try {
                this.connect(id, host, this.stream);
            } catch {
                const peer = this.peers.get(id);
                if (peer) this.remove(peer);
                this.callbacks.failed();
            }
        }
    }

    private connect(id: string, host: boolean, stream: MediaStream): void {
        const pc = new RTCPeerConnection(ICE_CONFIG);
        const peer: Peer = { id, host, pc, phase: host ? 'offering' : 'waiting', ice: [] };
        this.peers.set(id, peer);
        pc.ontrack = ({ streams }) => {
            if (!this.current(peer) || !streams[0]) return;
            this.remotes.set(id, streams[0]);
            this.callbacks.remote(Object.fromEntries(this.remotes));
        };
        pc.onicecandidate = ({ candidate }) => {
            if (!this.current(peer) || !candidate?.candidate) return;
            const { sdpMid, sdpMLineIndex } = candidate;
            this.send({ type: 'signal', to: id, data: {
                type: 'ice', candidate: candidate.candidate, sdpMid, sdpMLineIndex,
            } });
        };
        pc.onconnectionstatechange = () => {
            if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.fail(peer);
        };
        for (const track of stream.getTracks()) pc.addTrack(track, stream);
        if (host) void this.describe(peer);
    }

    // Resuming a room can reuse an id, never the actual connection.
    private current(peer: Peer): boolean {
        return this.peers.get(peer.id) === peer;
    }

    private fail(peer: Peer): void {
        if (!this.current(peer)) return;
        this.remove(peer);
        this.callbacks.failed();
    }

    private remove({ id, pc }: Peer): void {
        this.peers.delete(id);
        pc.ontrack = null;
        pc.onicecandidate = null;
        pc.onconnectionstatechange = null;
        pc.close();
        if (this.remotes.delete(id)) this.callbacks.remote(Object.fromEntries(this.remotes));
    }

    private async describe(peer: Peer): Promise<void> {
        const { pc, id } = peer;
        try {
            const { type, sdp } = await (peer.host ? pc.createOffer() : pc.createAnswer());
            if (!this.current(peer)) return;
            await pc.setLocalDescription({ type, sdp });
            if (!this.current(peer)) return;
            if (peer.host) peer.phase = 'waiting';
            this.send({ type: 'signal', to: id, data: { type, sdp } });
        } catch {
            this.fail(peer);
        }
    }

    signal(from: string, data: any): void {
        // Only a room state update can authorize a new connection.
        const peer = this.peers.get(from);
        if (!peer || !data) return;
        if (data.type === 'ice') {
            const { candidate, sdpMid, sdpMLineIndex } = data;
            if (typeof candidate !== 'string' || !candidate) return;
            const ice = { candidate, sdpMid, sdpMLineIndex };
            if (peer.phase === 'ready') void this.addIce(peer, ice);
            else if (peer.ice.length < 128) peer.ice.push(ice);
            return;
        }
        const type = peer.host ? 'answer' : 'offer';
        if (peer.phase !== 'waiting' || data.type !== type || typeof data.sdp !== 'string') return;
        peer.phase = 'applying';
        void this.applyRemote(peer, { type, sdp: data.sdp });
    }

    private async applyRemote(peer: Peer, description: RTCSessionDescriptionInit): Promise<void> {
        try {
            await peer.pc.setRemoteDescription(description);
        } catch {
            // A rejected answer must not evict the connection awaiting the real one.
            if (!this.current(peer)) return;
            peer.phase = 'waiting';
            this.callbacks.failed();
            return;
        }
        if (!this.current(peer)) return;
        peer.phase = 'ready';
        for (const ice of peer.ice) void this.addIce(peer, ice);
        peer.ice.length = 0;
        if (!peer.host) await this.describe(peer);
    }

    private async addIce(peer: Peer, ice: RTCIceCandidateInit): Promise<void> {
        try {
            await peer.pc.addIceCandidate(ice);
        } catch {
            // An unusable candidate does not invalidate the remaining routes.
        }
    }
}
