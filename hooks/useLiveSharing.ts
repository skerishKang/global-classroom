import { useCallback, useEffect, useRef, useState } from 'react';
import { LiveRoom, type RoomConnection, type RoomState } from '../utils/liveSharingRoom';
import { LiveVideo } from '../utils/liveVideo';

export type HandRaiseStatus = RoomState['hand'];
interface UseLiveSharingProps {
    user: { uid: string } | null;
    onMessageReceived: (text: string, langCode: string) => void;
    onEntered?: () => void;
    onMicRevoked?: () => void;
    onIssue?: (issue: 'video' | 'limited' | 'action') => void;
}

const initial = {
    roomId: null as string | null,
    roomStatus: 'idle' as 'idle' | 'hosting' | 'joined',
    connection: 'idle' as RoomConnection,
    isHost: false,
    micRestricted: false,
    handRaiseStatus: 'idle' as HandRaiseStatus,
    pendingHandRaises: [] as { studentUid: string; displayName: string }[],
};

export function useLiveSharing(props: UseLiveSharingProps) {
    const latest = useRef(props);
    latest.current = props;
    const [room, setRoom] = useState(initial);
    const [localStream, setLocal] = useState<MediaStream | null>(null);
    const [remoteStreams, setRemote] = useState<Record<string, MediaStream>>({});
    const active = useRef<{ client: LiveRoom; video: LiveVideo } | null>(null);
    const uid = props.user?.uid;

    // A pending entry is still outside the room. Only admission and exit change
    // the transcript owner; invalidate it synchronously, before the next render.
    const [visit, setVisit] = useState<{ uid?: string; client?: LiveRoom }>({ uid });
    const currentVisit = useRef<typeof visit | null>(visit);
    const startVisit = useCallback((client?: LiveRoom) => {
        const next = { uid, client };
        currentVisit.current = next;
        setVisit(next);
    }, [uid]);
    const isCurrentVisit = useCallback(() =>
        currentVisit.current === visit && latest.current.user?.uid === visit.uid, [visit]);

    const dispose = useCallback((explicit: boolean) => {
        const session = active.current;
        session?.client.close(explicit);
        active.current = null;
        if (currentVisit.current?.client) startVisit();
        session?.video.stop();
    }, [startVisit]);

    useEffect(() => {
        if (!currentVisit.current) startVisit();
        setRoom(initial);
        return () => {
            currentVisit.current = null;
            dispose(false);
        };
    }, [dispose, startVisit]);

    const enter = useCallback((roomId?: string) => {
        dispose(false);
        setRoom(initial);
        const video = new LiveVideo({
            send: packet => client.send(packet),
            local: setLocal,
            remote: setRemote,
            failed: () => latest.current.onIssue?.('video'),
        });
        let resumeVideo = false;
        const client = new LiveRoom(uid, {
            joined(id, host, reconnected) {
                if (!reconnected) {
                    startVisit(client);
                    latest.current.onEntered?.();
                }
                setRoom({ ...initial, roomId: id, isHost: host,
                    roomStatus: host ? 'hosting' : 'joined', connection: 'connected' });
                resumeVideo = reconnected;
            },
            revoked() {
                // Release both tracks and invalidate an outstanding permission prompt.
                // Only a new user action may acquire audio after a revocation.
                video.stop();
                latest.current.onMicRevoked?.();
            },
            reconnecting() {
                video.disconnect();
                setRoom(prev => ({ ...prev, connection: 'reconnecting', pendingHandRaises: [] }));
            },
            ended() {
                dispose(false);
                setRoom({ ...initial, connection: 'ended' });
            },
            text: (text, lang) => latest.current.onMessageReceived(text, lang),
            state(state, host) {
                setRoom(prev => ({ ...prev, micRestricted: state.restricted, handRaiseStatus: state.hand,
                    pendingHandRaises: state.pending.map(({ id, name }) => ({ studentUid: id, displayName: name })) }));
                if (resumeVideo && client.canStartMic) video.resume();
                resumeVideo = false;
                video.sync(state.peers, host);
            },
            signal: (from, data) => video.signal(from, data),
            error: code => latest.current.onIssue?.(code === 'limited' ? 'limited' : 'action'),
        });
        active.current = { client, video };
        return client.open(roomId);
    }, [dispose, uid, startVisit]);

    const send = useCallback(async (packet: object) => {
        if (!active.current?.client.send(packet)) throw new Error();
    }, []);

    const grant = visit.client?.textGrant;
    return {
        ...room, localStream, remoteStreams, isVideoOn: !!localStream,
        createRoom: () => enter(),
        joinRoom: async (id: string) => { await enter(id); },
        leaveRoom: async () => {
            dispose(true);
            setRoom(initial);
        },
        cancelEntry: () => active.current?.client.cancelEntry(),
        isCurrentVisit,
        canStartMic: useCallback(() => isCurrentVisit() && (!visit.client ||
            (!!visit.uid && visit.client.canStartMic && grant === visit.client.textGrant)), [grant, isCurrentVisit, visit]),
        broadcastMessage: useCallback((text: string, lang: string, accepted?: () => void) => {
            if (!isCurrentVisit() || !visit.uid || !visit.client || grant === undefined || !text.trim()) return;
            visit.client.sendText(grant, text, lang, accepted);
        }, [grant, isCurrentVisit, visit]),
        toggleMicRestriction: (value: boolean) => send({ type: 'restrict', value }),
        raiseHand: () => send({ type: 'raise' }),
        lowerHand: () => send({ type: 'lower' }),
        approveHandRaise: (id: string) => send({ type: 'approve', id }),
        denyHandRaise: (id: string) => send({ type: 'deny', id }),
        startWebRTC: async () => {
            const session = active.current;
            if (session && session.client === visit.client && visit.uid && isCurrentVisit() && session.client.canStartMic) {
                await session.video.start();
            }
        },
        stopWebRTC: () => active.current?.video.stop(),
    };
}
