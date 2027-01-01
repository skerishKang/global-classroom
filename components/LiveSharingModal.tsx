import React, { useState } from 'react';
import type { TranslationMap } from '../types';
import { rememberPendingRoom } from '../utils/pendingRoom';

type LiveSharingModalProps = {
    t: TranslationMap;
    uiLangCode: string;
    title: string;
    signedIn: boolean;
    requestLogin: () => void;
    loginLabel: string;
    loginRequired: string;
    closeLabel: string;
    isOpen: boolean;
    onClose: () => void;
    roomId: string | null;
    roomStatus: 'idle' | 'hosting' | 'joined';
    connection: 'idle' | 'connected' | 'reconnecting' | 'ended';
    onJoin: (roomId: string) => Promise<void>;
    onCreate: () => Promise<string | null | void>;
    onLeave: () => Promise<void>;
    micRestricted: boolean;
    handRaiseStatus: 'idle' | 'pending' | 'approved' | 'denied';
    pendingHandRaises: { studentUid: string; displayName: string }[];
    onToggleMicRestriction: (restricted: boolean) => Promise<void>;
    onRaiseHand: () => Promise<void>;
    onLowerHand: () => Promise<void>;
    onApproveHandRaise: (uid: string) => Promise<void>;
    onDenyHandRaise: (uid: string) => Promise<void>;
    localStream: MediaStream | null;
    remoteStreams: Record<string, MediaStream>;
    isVideoOn: boolean;
    onStartVideo: () => Promise<void>;
    onStopVideo: () => void | Promise<void>;
    /** #194: room number to show after coming back from sign-in (used once). */
    prefillJoinId?: string;
};

type ScreenKey = keyof TranslationMap['screen'];
const roomErrors = new Map<string, ScreenKey>([
    ['InvalidRoomError', 'shareInvalidRoom'],
    ['RoomFullError', 'shareFull'],
    ['RoomLimitedError', 'shareLimited'],
    ['AlreadyHostingError', 'shareAlreadyHosting'],
    ['UnavailableError', 'shareUnavailable'],
    ['ForbiddenError', 'shareForbidden'],
]);

const revealNotice = (node: HTMLDivElement | null) => {
    node?.scrollIntoView({ block: 'nearest' });
};

const LiveSharingModal = ({
    t,
    uiLangCode,
    title,
    signedIn,
    requestLogin,
    loginLabel,
    loginRequired,
    closeLabel,
    isOpen,
    onClose,
    roomId,
    roomStatus,
    connection,
    onJoin,
    onCreate,
    onLeave,
    micRestricted,
    handRaiseStatus,
    pendingHandRaises,
    onToggleMicRestriction,
    onRaiseHand,
    onLowerHand,
    onApproveHandRaise,
    onDenyHandRaise,
    localStream,
    remoteStreams,
    isVideoOn,
    onStartVideo,
    onStopVideo,
    prefillJoinId
}: LiveSharingModalProps) => {
    // null until the field is touched, so the prefilled number can also be erased.
    const [joinId, setJoinId] = useState<string | null>(null);
    const [pendingEntry, setPendingEntry] = useState<'create' | 'join' | null>(null);
    const [notice, setNotice] = useState<{ scope: string; key: ScreenKey | 'login' } | null>(null);
    const [isCameraFront, setIsCameraFront] = useState(true);

    if (!isOpen) return null;

    const reconnecting = connection === 'reconnecting';
    const inRoom = connection === 'connected' && roomStatus !== 'idle';
    const remoteCount = isVideoOn ? Object.keys(remoteStreams).length : 0;
    // #194: after signing in, the room number typed before is shown once.
    const effectiveJoinId = joinId ?? prefillJoinId ?? '';
    const isBusy = pendingEntry !== null;
    const creating = pendingEntry === 'create';
    // Do not carry a room's errors or login prompt over to the next room.
    const scope = inRoom ? `room:${roomId}` : reconnecting ? 'reconnecting' : 'entry';
    const message = notice?.scope === scope ? notice.key : null;

    // Localize stored fallback names without changing the shared record.
    const handRaiseName = (displayName: string) => {
        if (displayName === 'Student') return t.screen.shareParticipant;
        if (!displayName || displayName === 'Guest') return t.screen.shareGuest;
        return displayName;
    };

    const close = () => {
        if (creating) return;
        setNotice(null);
        onClose();
    };

    // Guest room entry is supported. Only guard actions that need a member ID.
    const memberAction = (action: () => Promise<void>) => () => {
        if (signedIn) return action();
        setNotice({ scope, key: 'login' });
    };

    const roomAction = (action: () => void | Promise<void>, fallback: ScreenKey = 'shareActionFailed') => async () => {
        setNotice(null);
        try {
            await action();
        } catch (err) {
            const name = err instanceof Error ? err.name : '';
            setNotice({ scope, key: roomErrors.get(name) ?? fallback });
        }
    };

    const enter = (mode: 'create' | 'join') => roomAction(async () => {
        if (isBusy) return;
        if (mode === 'join' && !/^[0-9]{6}$/.test(effectiveJoinId)) {
            setNotice({ scope, key: 'shareInvalidRoom' });
            return;
        }
        setPendingEntry(mode);
        try {
            if (mode === 'create') {
                await onCreate();
            } else {
                await onJoin(effectiveJoinId);
                setJoinId(null);
                close();
            }
        } finally {
            setPendingEntry(null);
        }
    }, mode === 'create' ? 'shareCreateFailed' : 'shareJoinFailed');

    const expandVideo = ({ currentTarget }: { currentTarget: HTMLElement }) => {
        const video = currentTarget.querySelector('video');
        if (video?.requestFullscreen) return roomAction(() => video.requestFullscreen())();
    };

    const stopVideo = (
        <button
            data-testid="live-stop-video"
            onClick={roomAction(onStopVideo)}
            className="min-h-11 w-full bg-red-700 text-white font-black px-2 py-3 rounded-2xl shadow-lg shadow-red-100 hover:bg-red-800 active:scale-95 transition-all text-sm"
        >
            {t.screen.shareStopVideo}
        </button>
    );
    const leaveRoom = (
        <button
            data-testid="live-leave"
            onClick={roomAction(onLeave)}
            className="min-h-11 w-full bg-gray-50 text-gray-700 font-bold py-3 rounded-2xl hover:bg-gray-100 active:scale-95 transition-all text-sm"
        >
            {roomStatus === 'hosting' ? t.screen.shareEnd : t.screen.shareLeave}
        </button>
    );

    return (
        <div className="fixed inset-0 z-[100] flex h-dvh items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
            <div
                lang={uiLangCode} dir={uiLangCode === 'ar' ? 'rtl' : 'ltr'}
                role="dialog" aria-modal="true" aria-label={title} data-testid="live-sharing-modal"
                className={`min-w-0 w-full ${inRoom && isVideoOn ? 'max-w-lg' : 'max-w-sm'} max-h-full overflow-y-auto overscroll-contain text-start [overflow-wrap:anywhere] bg-white rounded-3xl shadow-2xl animate-in zoom-in-95 duration-200`}
            >
                <div className="p-4 sm:p-6">
                    <div className="flex justify-between items-center gap-2 mb-3">
                        <h2 className="min-w-0 text-xl font-black text-gray-900 flex items-center gap-2">
                            <span className="text-2xl">📡</span> {title}
                        </h2>
                        <button onClick={close} disabled={creating} aria-label={closeLabel}
                            className="shrink-0 text-gray-600 hover:text-gray-900 p-2.5 disabled:opacity-50 disabled:cursor-not-allowed">
                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                        </button>
                    </div>

                    {connection === 'ended' && (
                        <div ref={revealNotice} role="status" data-testid="live-ended" className="mb-4 rounded-xl bg-gray-100 p-3 text-sm font-bold text-gray-800">
                            {t.screen.shareEnded}
                        </div>
                    )}
                    {message === 'login' && !signedIn && (
                        <div ref={revealNotice} data-testid="login-required" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-indigo-50 p-3 text-sm font-bold text-indigo-900">
                            <span role="alert">{loginRequired}</span>
                            <button type="button" onClick={requestLogin} className="min-h-11 rounded-xl bg-indigo-700 px-4 text-white hover:bg-indigo-800">
                                {loginLabel}
                            </button>
                        </div>
                    )}
                    {message && message !== 'login' && (
                        <div ref={revealNotice} role="alert" data-testid="live-error" className="mb-4 p-3 bg-red-50 text-red-700 text-sm font-bold rounded-xl border border-red-100">
                            ⚠️ {t.screen[message]}
                        </div>
                    )}

                    {reconnecting ? (
                        <div className="space-y-3">
                            <div ref={revealNotice} role="status" data-testid="live-reconnecting" className="rounded-xl bg-amber-50 p-3 text-sm font-bold text-amber-900">
                                {t.screen.shareReconnecting}
                            </div>
                            {isVideoOn && stopVideo}
                            {roomStatus === 'joined' && leaveRoom}
                        </div>
                    ) : !inRoom ? (
                        <div className="space-y-6">
                            <div className="p-4 bg-indigo-50 rounded-2xl border border-indigo-100">
                                <p className="text-sm font-bold text-indigo-900 mb-2">{t.screen.shareTeacherTitle}</p>
                                <p className="text-xs text-indigo-700 leading-relaxed mb-4">
                                    {t.screen.shareCreateHelp}
                                </p>
                                <button
                                    data-testid="live-create"
                                    onClick={memberAction(enter('create'))}
                                    disabled={isBusy}
                                    className="w-full bg-indigo-600 text-white font-black py-3 rounded-xl shadow-lg shadow-indigo-200 hover:bg-indigo-700 active:scale-95 transition-all text-sm disabled:opacity-50"
                                >
                                    {creating ? t.screen.shareCreating : t.screen.shareCreate}
                                </button>
                            </div>

                            <div className="relative">
                                <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 border-t border-gray-100"></div>
                                <span className="relative block w-fit mx-auto px-4 bg-white text-xs font-bold text-gray-600">{t.screen.shareOr}</span>
                            </div>

                            <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-100">
                                <p className="text-sm font-bold text-emerald-900 mb-2">{t.screen.shareStudentTitle}</p>
                                <div className="flex flex-wrap gap-2">
                                    <input
                                        id="room-id-input"
                                        name="roomId"
                                        type="tel"
                                        inputMode="numeric"
                                        disabled={isBusy}
                                        dir={effectiveJoinId ? 'ltr' : 'auto'}
                                        aria-label={t.screen.shareRoomPlaceholder}
                                        placeholder={t.screen.shareRoomPlaceholder}
                                        value={effectiveJoinId}
                                        onChange={(e) => {
                                            setJoinId(e.target.value);
                                            setNotice(null);
                                        }}
                                        className="min-w-0 grow basis-40 bg-white border border-emerald-200 rounded-xl px-2 py-3 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500 text-center tracking-[0.2em] placeholder:tracking-normal"
                                        maxLength={6}
                                    />
                                    <button
                                        data-testid="live-join"
                                        onClick={enter('join')}
                                        aria-busy={pendingEntry === 'join'}
                                        disabled={isBusy || effectiveJoinId.length !== 6}
                                        className="min-h-11 grow bg-emerald-700 text-white font-black px-4 rounded-xl shadow-lg shadow-emerald-200 hover:bg-emerald-800 active:scale-95 transition-all text-sm disabled:opacity-50"
                                    >
                                        {t.screen.shareJoin}
                                    </button>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className="text-center">
                            <div className="w-12 h-12 bg-indigo-100 rounded-full flex items-center justify-center mx-auto mb-2">
                                <span className="text-3xl">{roomStatus === 'hosting' ? '👑' : '👂'}</span>
                            </div>
                            <h3 className="text-base font-black text-gray-900 mb-0.5">
                                {roomStatus === 'hosting' ? t.screen.shareHosting : t.screen.shareWatching}
                            </h3>
                            <p data-testid="live-room-code" className="text-sm font-bold text-indigo-700 mb-4">
                                {t.screen.shareRoomCode} <bdi dir="ltr">{roomId}</bdi>
                            </p>

                            {/* Host Controls */}
                            {roomStatus === 'hosting' && (
                                <div className="space-y-4 mb-6 text-start">
                                    <div className="flex items-center justify-between gap-3 p-3 bg-gray-50 rounded-xl border border-gray-100">
                                        <div>
                                            <p className="text-xs font-black text-gray-800">{t.screen.shareRestrictMic}</p>
                                            <p className="text-xs text-gray-600">{t.screen.shareRestrictMicHint}</p>
                                        </div>
                                        <button
                                            role="switch"
                                            aria-checked={micRestricted}
                                            aria-label={t.screen.shareRestrictMic}
                                            onClick={roomAction(() => onToggleMicRestriction(!micRestricted))}
                                            className="h-11 w-12 shrink-0"
                                        >
                                            <span className={`relative block h-6 rounded-full transition-colors ${micRestricted ? 'bg-red-500' : 'bg-gray-300'}`}>
                                                <span className={`absolute top-1 w-4 h-4 bg-white rounded-full ${micRestricted ? 'start-7' : 'start-1'}`} />
                                            </span>
                                        </button>
                                    </div>

                                    {pendingHandRaises.length > 0 && (
                                        <div className="border-t pt-4">
                                            <p className="text-xs font-black text-gray-800 mb-2 flex items-center gap-1.5">
                                                <span>✋</span> {t.screen.shareRequests.replace('{count}', String(pendingHandRaises.length))}
                                            </p>
                                            <div className="space-y-2 max-h-40 overflow-y-auto pe-1">
                                                {pendingHandRaises.map(req => (
                                                    <div key={req.studentUid} className="flex flex-wrap items-center justify-between gap-2 p-2 bg-indigo-50 rounded-lg border border-indigo-100">
                                                        <bdi dir="auto" className="text-xs font-bold text-indigo-900">
                                                            {handRaiseName(req.displayName)}
                                                        </bdi>
                                                        <div className="flex flex-wrap gap-1.5">
                                                            <button
                                                                onClick={roomAction(() => onApproveHandRaise(req.studentUid))}
                                                                className="min-h-11 px-3 py-1 bg-indigo-600 text-white text-xs font-black rounded-md hover:bg-indigo-700"
                                                            >
                                                                {t.screen.shareApprove}
                                                            </button>
                                                            <button
                                                                onClick={roomAction(() => onDenyHandRaise(req.studentUid))}
                                                                className="min-h-11 px-3 py-1 bg-white text-gray-600 text-xs font-bold rounded-md border border-gray-200"
                                                            >
                                                                {t.screen.shareDeny}
                                                            </button>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Student Status/Actions */}
                            {roomStatus === 'joined' && (
                                <div className="space-y-4 mb-6">
                                    {micRestricted ? (
                                        <div className="p-4 bg-orange-50 rounded-2xl border border-orange-100 text-start">
                                            <p className="text-xs font-black text-orange-900 mb-1 flex items-center gap-1.5">
                                                <span>🔒</span> {t.screen.shareMicRestricted}
                                            </p>
                                            <p className="text-xs text-orange-800 leading-relaxed mb-3">
                                                {t.screen.shareMicRestrictedHint}
                                            </p>

                                            {!signedIn ? (
                                                <div className="space-y-2">
                                                    <p className="text-xs font-bold text-orange-900">{t.screen.shareGuestLoginPrompt}</p>
                                                    <button
                                                        type="button"
                                                        data-testid="live-guest-login"
                                                        onClick={() => {
                                                            if (roomId) rememberPendingRoom(roomId);
                                                            requestLogin();
                                                        }}
                                                        className="min-h-11 w-full rounded-xl bg-indigo-700 py-2.5 text-xs font-black text-white hover:bg-indigo-800 active:scale-95 transition-all"
                                                    >
                                                        {loginLabel}
                                                    </button>
                                                </div>
                                            ) : handRaiseStatus === 'idle' || handRaiseStatus === 'denied' ? (
                                                <button
                                                    data-testid="live-raise"
                                                    onClick={memberAction(roomAction(onRaiseHand))}
                                                    className="min-h-11 w-full bg-orange-700 text-white font-black py-2.5 rounded-xl shadow-lg shadow-orange-100 hover:bg-orange-800 active:scale-95 transition-all text-xs"
                                                >
                                                    ✋ {t.screen.shareRaiseHand}
                                                </button>
                                            ) : handRaiseStatus === 'pending' ? (
                                                <div className="flex flex-wrap gap-2">
                                                    <div className="grow basis-32 bg-gray-200 text-gray-700 font-bold py-2.5 rounded-xl text-xs flex items-center justify-center gap-2">
                                                        <div className="w-2 h-2 bg-gray-400 rounded-full animate-pulse" />
                                                        {t.screen.shareWaitingApproval}
                                                    </div>
                                                    <button
                                                        onClick={memberAction(roomAction(onLowerHand))}
                                                        className="min-h-11 px-4 bg-white text-gray-600 font-bold rounded-xl border border-gray-200 text-xs"
                                                    >
                                                        {t.screen.shareCancel}
                                                    </button>
                                                </div>
                                            ) : (
                                                <div className="bg-emerald-700 text-white font-black py-2.5 rounded-xl text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-100 animate-bounce duration-1000">
                                                    <span>✅</span> {t.screen.shareApproved}
                                                </div>
                                            )}
                                        </div>
                                    ) : (
                                        <div className="bg-emerald-50 rounded-2xl p-4 text-xs text-emerald-700 font-bold leading-relaxed border border-emerald-100">
                                            🔓 {t.screen.shareMicAllowed}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* --- Video Grid (WebRTC) --- */}
                            {isVideoOn && (
                                <div className="mb-6">
                                    {/* Connection status */}
                                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                                        <div className="flex min-w-0 items-center gap-2">
                                            <div className={`shrink-0 w-2 h-2 rounded-full ${remoteCount > 0 ? 'bg-emerald-500 animate-pulse' : 'bg-orange-400'}`} />
                                            <span className="text-xs font-bold text-gray-600">
                                                {remoteCount > 0
                                                    ? t.screen.shareConnected.replace('{count}', String(remoteCount))
                                                    : t.screen.shareWaiting}
                                            </span>
                                        </div>
                                        <span className="text-xs text-gray-600">{t.screen.shareExpand}</span>
                                    </div>

                                    <div className="grid grid-cols-2 gap-2">
                                        {/* Local video */}
                                        {localStream && (
                                            <div
                                                className="relative min-w-0 w-full bg-black rounded-2xl overflow-hidden aspect-[4/3] sm:aspect-video border-2 border-indigo-500 shadow-xl cursor-pointer hover:ring-4 hover:ring-indigo-300 transition-all group"
                                                onClick={expandVideo}
                                            >
                                                <video
                                                    autoPlay
                                                    muted
                                                    playsInline
                                                    data-testid="live-local-video"
                                                    ref={(v) => { if (v && v.srcObject !== localStream) v.srcObject = localStream; }}
                                                    className={`absolute inset-0 w-full h-full object-contain ${isCameraFront ? 'scale-x-[-1]' : ''}`}
                                                />
                                                <div className="absolute top-2 start-2 max-w-[calc(100%-1rem)] bg-black/60 text-white text-xs font-bold px-2 py-1 rounded-lg backdrop-blur-md border border-white/20 flex items-center gap-1.5">
                                                    <div className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-pulse" />
                                                    {t.screen.shareMe}
                                                </div>
                                                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                                                    <span className="text-white text-xs font-bold bg-black/50 px-3 py-1.5 rounded-full">🔍 {t.screen.shareFullscreen}</span>
                                                </div>
                                            </div>
                                        )}
                                        {/* Remote Videos */}
                                        {Object.entries(remoteStreams).map(([uid, stream]) => (
                                            <div
                                                key={uid}
                                                className="relative min-w-0 w-full bg-black rounded-2xl overflow-hidden aspect-[4/3] sm:aspect-video border border-gray-200 shadow-xl cursor-pointer hover:ring-4 hover:ring-emerald-300 transition-all group"
                                                onClick={expandVideo}
                                            >
                                                <video
                                                    autoPlay
                                                    playsInline
                                                    data-testid="live-remote-video"
                                                    ref={(v) => { if (v && v.srcObject !== stream) v.srcObject = stream; }}
                                                    className="absolute inset-0 w-full h-full object-contain"
                                                />
                                                <div className="absolute top-2 start-2 max-w-[calc(100%-1rem)] bg-black/60 text-white text-xs font-bold px-2 py-1 rounded-lg backdrop-blur-md border border-white/20 flex items-center gap-1.5">
                                                    <div className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-pulse" />
                                                    {roomStatus === 'hosting' ? t.screen.shareParticipant : t.screen.shareInstructor}
                                                </div>
                                                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                                                    <span className="text-white text-xs font-bold bg-black/50 px-3 py-1.5 rounded-full">🔍 {t.screen.shareFullscreen}</span>
                                                </div>
                                            </div>
                                        ))}
                                        {/* Waiting for a remote stream */}
                                        {remoteCount === 0 && localStream && (
                                            <div className="min-w-0 bg-gray-100 rounded-2xl p-2 border border-dashed border-gray-300 flex items-center justify-center">
                                                <div className="min-w-0 text-center">
                                                    <div className="text-2xl mb-1">👤</div>
                                                    <p className="text-xs text-gray-600 font-bold">{t.screen.shareWaitingForOthers}</p>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}

                            <div className="grid grid-cols-2 gap-2 mb-4">
                                {!isVideoOn ? (
                                    <button
                                        data-testid="live-start-video"
                                        disabled={signedIn && roomStatus === 'joined' && micRestricted && handRaiseStatus !== 'approved'}
                                        onClick={memberAction(roomAction(onStartVideo, 'shareVideoFailed'))}
                                        className="col-span-2 bg-indigo-600 text-white font-black py-3.5 rounded-2xl shadow-lg shadow-indigo-100 hover:bg-indigo-700 active:scale-95 transition-all text-sm flex items-center justify-center gap-2"
                                    >
                                        <span className="text-xl">📹</span> {t.screen.shareStartVideo}
                                    </button>
                                ) : (
                                    <>
                                        {stopVideo}
                                        <button
                                            onClick={() => setIsCameraFront(!isCameraFront)}
                                            className="bg-gray-100 text-gray-600 font-black py-3 rounded-2xl hover:bg-gray-200 active:scale-95 transition-all text-sm"
                                        >
                                            {t.screen.shareMirrorCamera}
                                        </button>
                                    </>
                                )}
                            </div>

                            {leaveRoom}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default LiveSharingModal;
