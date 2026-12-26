import React, { useState } from 'react';
import type { TranslationMap } from '../types';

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
    onStopVideo
}: LiveSharingModalProps) => {
    const [joinId, setJoinId] = useState('');
    const [isBusy, setIsBusy] = useState(false);
    const errors = {
        create: t.screen.shareCreateFailed,
        join: t.screen.shareJoinFailed,
        invalidRoom: t.screen.shareInvalidRoom,
        action: t.screen.shareActionFailed,
        video: t.screen.shareVideoFailed,
    };
    const [error, setError] = useState<keyof typeof errors | null>(null);
    const [isCameraFront, setIsCameraFront] = useState(true);

    const [needsLogin, setNeedsLogin] = useState(false);

    if (!isOpen) return null;

    const remoteCount = isVideoOn ? Object.keys(remoteStreams).length : 0;

    const close = () => {
        setNeedsLogin(false);
        onClose();
    };

    // Guest room entry is supported. Only guard actions that need a member ID.
    const memberAction = (action: () => void) => () => {
        if (signedIn) return action();
        setError(null);
        setNeedsLogin(true);
    };

    const roomAction = (action: () => void | Promise<void>, failure: 'action' | 'video' = 'action') => async () => {
        setError(null);
        try {
            await action();
        } catch {
            setError(failure);
        }
    };

    const handleCreate = async () => {
        setIsBusy(true);
        setError(null);
        try {
            await onCreate();
        } catch {
            setError('create');
        } finally {
            setIsBusy(false);
        }
    };

    const handleJoin = async () => {
        if (!joinId.trim()) return;
        setNeedsLogin(false);
        setIsBusy(true);
        setError(null);
        try {
            await onJoin(joinId.trim());
            close();
        } catch (err) {
            setError(err instanceof Error && err.name === 'InvalidRoomError' ? 'invalidRoom' : 'join');
        } finally {
            setIsBusy(false);
        }
    };

    return (
        <div lang={uiLangCode} dir={uiLangCode === 'ar' ? 'rtl' : 'ltr'} className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200 text-start [overflow-wrap:anywhere]">
            <div className="bg-white rounded-3xl w-full max-w-sm max-h-full overflow-y-auto shadow-2xl animate-in zoom-in-95 duration-200">
                <div className="p-6">
                    <div className="flex justify-between items-center mb-6">
                        <h2 className="text-xl font-black text-gray-900 flex items-center gap-2">
                            <span className="text-2xl">📡</span> {title}
                        </h2>
                        <button onClick={close} aria-label={closeLabel} className="shrink-0 text-gray-600 hover:text-gray-900 p-1">
                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                        </button>
                    </div>

                    {needsLogin && !signedIn && (
                        <div data-testid="login-required" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-indigo-50 p-3 text-sm font-bold text-indigo-900">
                            <span role="alert">{loginRequired}</span>
                            <button type="button" onClick={requestLogin} className="min-h-11 rounded-xl bg-indigo-700 px-4 text-white hover:bg-indigo-800">
                                {loginLabel}
                            </button>
                        </div>
                    )}
                    {error && (
                        <div role="alert" className="mb-4 p-3 bg-red-50 text-red-700 text-xs font-bold rounded-xl border border-red-100">
                            ⚠️ {errors[error]}
                        </div>
                    )}

                    {roomStatus === 'idle' ? (
                        <div className="space-y-6">
                            <div className="p-4 bg-indigo-50 rounded-2xl border border-indigo-100">
                                <p className="text-sm font-bold text-indigo-900 mb-2">{t.screen.shareTeacherTitle}</p>
                                <p className="text-xs text-indigo-700 leading-relaxed mb-4">
                                    {t.screen.shareCreateHelp}
                                </p>
                                <button
                                    onClick={memberAction(handleCreate)}
                                    disabled={isBusy}
                                    className="w-full bg-indigo-600 text-white font-black py-3 rounded-xl shadow-lg shadow-indigo-200 hover:bg-indigo-700 active:scale-95 transition-all text-sm disabled:opacity-50"
                                >
                                    {isBusy ? t.screen.shareCreating : t.screen.shareCreate}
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
                                        dir={joinId ? 'ltr' : 'auto'}
                                        aria-label={t.screen.shareRoomPlaceholder}
                                        placeholder={t.screen.shareRoomPlaceholder}
                                        value={joinId}
                                        onChange={(e) => setJoinId(e.target.value)}
                                        className="min-w-0 grow basis-40 bg-white border border-emerald-200 rounded-xl px-2 py-3 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500 text-center tracking-[0.2em] placeholder:tracking-normal"
                                        maxLength={6}
                                    />
                                    <button
                                        onClick={handleJoin}
                                        disabled={isBusy || joinId.length < 6}
                                        className="min-h-11 grow bg-emerald-700 text-white font-black px-4 rounded-xl shadow-lg shadow-emerald-200 hover:bg-emerald-800 active:scale-95 transition-all text-sm disabled:opacity-50"
                                    >
                                        {t.screen.shareJoin}
                                    </button>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className="text-center py-4">
                            <div className="w-16 h-16 bg-indigo-100 rounded-full flex items-center justify-center mx-auto mb-3 animate-pulse">
                                <span className="text-3xl">{roomStatus === 'hosting' ? '👑' : '👂'}</span>
                            </div>
                            <h3 className="text-base font-black text-gray-900 mb-0.5">
                                {roomStatus === 'hosting' ? t.screen.shareHosting : t.screen.shareWatching}
                            </h3>
                            <p className="text-sm font-bold text-indigo-600 mb-4">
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
                                            className={`w-12 h-6 shrink-0 rounded-full transition-colors relative ${micRestricted ? 'bg-red-500' : 'bg-gray-300'}`}
                                        >
                                            <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${micRestricted ? 'start-7' : 'start-1'}`} />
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
                                                            {/* Localize the stored fallback without changing the shared record. */}
                                                            {req.displayName && req.displayName !== 'Guest' ? req.displayName : t.screen.shareGuest}
                                                        </bdi>
                                                        <div className="flex flex-wrap gap-1.5">
                                                            <button
                                                                onClick={roomAction(() => onApproveHandRaise(req.studentUid))}
                                                                className="px-2 py-1 bg-indigo-600 text-white text-xs font-black rounded-md hover:bg-indigo-700"
                                                            >
                                                                {t.screen.shareApprove}
                                                            </button>
                                                            <button
                                                                onClick={roomAction(() => onDenyHandRaise(req.studentUid))}
                                                                className="px-2 py-1 bg-white text-gray-600 text-xs font-bold rounded-md border border-gray-200"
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

                                            {handRaiseStatus === 'idle' || handRaiseStatus === 'denied' ? (
                                                <button
                                                    onClick={memberAction(roomAction(onRaiseHand))}
                                                    className="w-full bg-orange-700 text-white font-black py-2.5 rounded-xl shadow-lg shadow-orange-100 hover:bg-orange-800 active:scale-95 transition-all text-xs"
                                                >
                                                    ✋ {t.screen.shareRaiseHand}
                                                </button>
                                            ) : handRaiseStatus === 'pending' ? (
                                                <div className="flex gap-2">
                                                    <div className="flex-1 bg-gray-200 text-gray-700 font-bold py-2.5 rounded-xl text-xs flex items-center justify-center gap-2">
                                                        <div className="w-2 h-2 bg-gray-400 rounded-full animate-pulse" />
                                                        {t.screen.shareWaitingApproval}
                                                    </div>
                                                    <button
                                                        onClick={memberAction(roomAction(onLowerHand))}
                                                        className="px-4 bg-white text-gray-600 font-bold rounded-xl border border-gray-200 text-xs"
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
                                        <div className="flex items-center gap-2">
                                            <div className={`w-2 h-2 rounded-full ${remoteCount > 0 ? 'bg-emerald-500 animate-pulse' : 'bg-orange-400'}`} />
                                            <span className="text-xs font-bold text-gray-600">
                                                {remoteCount > 0
                                                    ? t.screen.shareConnected.replace('{count}', String(remoteCount))
                                                    : t.screen.shareWaiting}
                                            </span>
                                        </div>
                                        <span className="text-xs text-gray-600">{t.screen.shareExpand}</span>
                                    </div>

                                    <div className={`grid gap-2 ${remoteCount === 0 ? 'grid-cols-1' : 'grid-cols-2'}`}>
                                        {/* Local video */}
                                        {localStream && (
                                            <div
                                                className="relative bg-black rounded-2xl overflow-hidden aspect-video border-2 border-indigo-500 shadow-xl cursor-pointer hover:ring-4 hover:ring-indigo-300 transition-all group"
                                                onClick={(e) => {
                                                    const video = e.currentTarget.querySelector('video');
                                                    if (video && video.requestFullscreen) video.requestFullscreen();
                                                }}
                                            >
                                                <video
                                                    autoPlay
                                                    muted
                                                    playsInline
                                                    ref={(v) => { if (v) v.srcObject = localStream; }}
                                                    className={`w-full h-full object-cover ${isCameraFront ? 'scale-x-[-1]' : ''}`}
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
                                                className="relative bg-black rounded-2xl overflow-hidden aspect-video border border-gray-200 shadow-xl cursor-pointer hover:ring-4 hover:ring-emerald-300 transition-all group"
                                                onClick={(e) => {
                                                    const video = e.currentTarget.querySelector('video');
                                                    if (video && video.requestFullscreen) video.requestFullscreen();
                                                }}
                                            >
                                                <video
                                                    autoPlay
                                                    playsInline
                                                    ref={(v) => { if (v) v.srcObject = stream; }}
                                                    className="w-full h-full object-cover"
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
                                            <div className="relative bg-gray-100 rounded-2xl overflow-hidden aspect-video border border-dashed border-gray-300 flex items-center justify-center">
                                                <div className="text-center">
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
                                        onClick={memberAction(roomAction(onStartVideo, 'video'))}
                                        className="col-span-2 bg-indigo-600 text-white font-black py-3.5 rounded-2xl shadow-lg shadow-indigo-100 hover:bg-indigo-700 active:scale-95 transition-all text-sm flex items-center justify-center gap-2"
                                    >
                                        <span className="text-xl">📹</span> {t.screen.shareStartVideo}
                                    </button>
                                ) : (
                                    <>
                                        <button
                                            onClick={roomAction(onStopVideo)}
                                            className="bg-red-500 text-white font-black py-3 rounded-2xl shadow-lg shadow-red-100 hover:bg-red-600 active:scale-95 transition-all text-sm"
                                        >
                                            {t.screen.shareStopVideo}
                                        </button>
                                        <button
                                            onClick={() => setIsCameraFront(!isCameraFront)}
                                            className="bg-gray-100 text-gray-600 font-black py-3 rounded-2xl hover:bg-gray-200 active:scale-95 transition-all text-sm"
                                        >
                                            {t.screen.shareMirrorCamera}
                                        </button>
                                    </>
                                )}
                            </div>

                            <button
                                onClick={roomAction(() => {
                                    setNeedsLogin(false);
                                    return onLeave();
                                })}
                                className="w-full bg-gray-50 text-gray-500 font-bold py-3 rounded-2xl hover:bg-gray-100 active:scale-95 transition-all text-xs"
                            >
                                {roomStatus === 'hosting' ? t.screen.shareEnd : t.screen.shareLeave}
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default LiveSharingModal;
