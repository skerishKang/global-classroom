import { useState, useRef, useCallback } from 'react';
import { GoogleGenAI, Modality } from '@google/genai';
import { AudioInputMode, ConnectionStatus, Language, type TranslationMap } from '../types';
import { captureAudioInput, type CapturedAudioInput } from '../utils/inputSource';
import { classifyInterviewIssue } from '../utils/interviewIssue';
import { needsGroqKey } from '../utils/apiKey';
import { speechIssueText, type SpeechMessage, type SpeechReason } from '../utils/speechIssue';
import { float32ToInt16, arrayBufferToBase64, base64ToUint8Array, decodeAudioData, pcm16Base64ToWavBlob } from '../utils/audioUtils';
import {
    LIVE_TRANSCRIBE_MODEL,
    LIVE_VAD_SILENCE_MS,
    LIVE_AUDIO_HANDOFF_FRAMES,
    LIVE_SESSION_ROTATE_MS,
    createAudioHandoffBuffer,
    createLiveTurnTracker,
    flushLiveTranscriptTail,
    mergeLiveTranscriptChunk,
    shouldCutGroqChunk,
    startSpeechSilenceProbe,
    type LiveTailFlush,
    type SpeechSilenceProbe,
} from '../utils/liveTranscriptTurn';

type LiveFrame = { data: string; mimeType: string };

/** Issues that must not open another Live connection. */
const NO_RECONNECT_ISSUES = new Set([
    'interviewLimit',
    'interviewTrialLimit',
    'interviewKeyMissing',
    'interviewKeyRejected',
    'interviewLoginRequired',
    'interviewOwnKeyRequired',
    'interviewMemberCheckFailed',
]);

interface UseGeminiLiveProps {
    t: TranslationMap;
    langInput: Language;
    onTranscriptReceived: (text: string, isFinal: boolean) => void;
    onAudioReceived: (base64: string) => void;
    postApi: <T>(endpoint: string, body: any) => Promise<T>;
    settings: {
        recordOriginalEnabled: boolean;
        audioInputMode?: AudioInputMode;
        userApiKey?: string | null;
        userGroqApiKey?: string | null;
    };
}

export const GLOBAL_TRANSCRIBE_MODEL = LIVE_TRANSCRIBE_MODEL;
export const MAX_FALLBACK_PCM_BYTES = 2_500_000;

// #87: the chunk merge and the Live turn boundary are shared with Interview mode so
// the two transcription paths cannot drift apart again.
export { mergeLiveTranscriptChunk };

export function buildGlobalTranscribeConfig(languageCode: string) {
    return {
        responseModalities: [Modality.TEXT],
        realtimeInputConfig: {
            automaticActivityDetection: {
                silenceDurationMs: LIVE_VAD_SILENCE_MS,
            },
        },
        inputAudioTranscription: {
            languageCodes: languageCode === 'auto' ? [] : [languageCode],
            mode: 'VERBATIM',
        },
    };
}

class RecordingError extends Error {
    constructor(readonly reason: 'speechReadFailed' | 'speechNoTranscript') {
        super(reason);
    }
}

function recordingIssue(error: unknown): SpeechReason {
    if (error instanceof RecordingError) return error.reason;
    return classifyInterviewIssue(error, error instanceof TypeError ? 'connect' : 'other');
}

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new RecordingError('speechReadFailed'));
        reader.readAsDataURL(blob);
    });
}

/**
 * #191: confirmed fragments and the undecided interim caption are different things.
 * A final tail replaces the interim caption; without one, the last interim stays.
 */
function finalizeLiveTranscript(confirmed: string, interim: string, tail: string | null): string {
    if (tail) return mergeLiveTranscriptChunk(confirmed, tail);
    if (!interim) return confirmed;
    return mergeLiveTranscriptChunk(confirmed, interim);
}

export function useGeminiLive({ t, langInput, onTranscriptReceived, onAudioReceived, postApi, settings }: UseGeminiLiveProps) {
    const [status, setStatus] = useState<ConnectionStatus>(ConnectionStatus.DISCONNECTED);
    const [isMicOn, setIsMicOn] = useState(false);
    const [speechMessage, setSpeechMessage] = useState<SpeechMessage>('');
    const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
    const [isRecordingOriginal, setIsRecordingOriginal] = useState(false);

    // Audio Context Refs
    const audioContextRef = useRef<AudioContext | null>(null);
    const inputAudioContextRef = useRef<AudioContext | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    // #114: 마이크 외 입력(화면 공유 오디오/믹스)의 전체 정리를 맡는 핸들.
    const inputCaptureRef = useRef<CapturedAudioInput | null>(null);
    const processorRef = useRef<ScriptProcessorNode | null>(null);
    const sessionPromiseRef = useRef<Promise<any> | null>(null);
    const currentSourceRef = useRef<AudioBufferSourceNode | null>(null);

    // Gemini Connection Refs
    const geminiReconnectTimeoutRef = useRef<number | null>(null);
    const geminiReconnectAttemptRef = useRef(0);
    const geminiMicDesiredRef = useRef(false);
    const isGeminiConnectingRef = useRef(false);
    // Why the last attempt stopped before the Groq step. Cleared on every new start.
    const stopReasonRef = useRef<SpeechReason | ''>('');
    const geminiConnectIdRef = useRef(0);

    // #188: the Live session outlives one micro-phone press and rotates before its
    // time limit. Callbacks carry the generation of the session they belong to.
    const liveSessionRef = useRef<any>(null);
    const liveGenerationRef = useRef(0);
    const rotateTimerRef = useRef<number | null>(null);
    const handoffRef = useRef(createAudioHandoffBuffer<LiveFrame>(LIVE_AUDIO_HANDOFF_FRAMES));
    const tailFlushRef = useRef<{ id: number; generation: number; dropped: boolean; confirmed: string; latestInterim: string; flush: LiveTailFlush } | null>(null);
    const tailSeqRef = useRef(0);
    // #191: confirmed inputTranscription fragments, the latest interim hypothesis,
    // and the last partial caption shown on screen are kept apart.
    const confirmedRef = useRef('');
    const interimRef = useRef('');
    const visiblePartialRef = useRef('');
    const rotatingRef = useRef(false);
    const pendingRotationRef = useRef<'scheduled' | 'closed' | 'goAway' | null>(null);
    const lastReconnectAtRef = useRef(0);
    const replaceSessionRef = useRef<(reason: 'scheduled' | 'closed' | 'goAway') => Promise<boolean>>(async () => false);

    // Original Recording Refs
    const originalMediaRecorderRef = useRef<MediaRecorder | null>(null);
    const originalAudioChunksRef = useRef<Blob[]>([]);

    // Transcription + fallback refs
    const [turnTracker] = useState(createLiveTurnTracker);
    const currentTurnPcmChunksRef = useRef<Uint8Array[]>([]);
    const currentTurnPcmBytesRef = useRef(0);
    const browserRecognitionRef = useRef<any>(null);
    const browserRestartTimerRef = useRef<number | null>(null);
    const fallbackStreamRef = useRef<MediaStream | null>(null);
    const fallbackRecorderRef = useRef<MediaRecorder | null>(null);
    const fallbackChunksRef = useRef<Blob[]>([]);
    const fallbackCycleTimerRef = useRef<number | null>(null);
    const fallbackActiveRef = useRef(false);
    // #87: the Groq fallback cuts at a speech pause instead of a fixed clock.
    const fallbackProbeRef = useRef<SpeechSilenceProbe | null>(null);
    const fallbackCycleStartedAtRef = useRef(0);

    const cleanupAudio = useCallback(() => {
        if (browserRestartTimerRef.current) {
            window.clearTimeout(browserRestartTimerRef.current);
            browserRestartTimerRef.current = null;
        }
        try {
            browserRecognitionRef.current?.stop?.();
        } catch {
            // no-op
        }
        browserRecognitionRef.current = null;

        if (fallbackCycleTimerRef.current) {
            window.clearInterval(fallbackCycleTimerRef.current);
            fallbackCycleTimerRef.current = null;
        }
        try {
            if (fallbackRecorderRef.current?.state === 'recording') {
                fallbackRecorderRef.current.stop();
            }
        } catch {
            // no-op
        }
        fallbackRecorderRef.current = null;
        fallbackProbeRef.current?.stop();
        fallbackProbeRef.current = null;
        fallbackStreamRef.current?.getTracks().forEach(track => track.stop());
        fallbackStreamRef.current = null;
        fallbackChunksRef.current = [];
        fallbackActiveRef.current = false;
        currentTurnPcmChunksRef.current = [];
        currentTurnPcmBytesRef.current = 0;
        turnTracker.reset();
        if (rotateTimerRef.current) {
            window.clearTimeout(rotateTimerRef.current);
            rotateTimerRef.current = null;
        }
        if (tailFlushRef.current) {
            tailFlushRef.current.dropped = true;
            tailFlushRef.current = null;
        }
        handoffRef.current.reset();
        confirmedRef.current = '';
        interimRef.current = '';
        visiblePartialRef.current = '';
        const liveSession = liveSessionRef.current;
        liveSessionRef.current = null;
        if (liveSession) {
            try {
                liveSession.close?.();
            } catch {
                // already gone
            }
        }
        liveGenerationRef.current += 1;
        geminiConnectIdRef.current += 1;
        rotatingRef.current = false;
        pendingRotationRef.current = null;
        isGeminiConnectingRef.current = false;

        const pendingSession = sessionPromiseRef.current;
        sessionPromiseRef.current = null;
        if (pendingSession) {
            void pendingSession
                .then((session) => session?.close?.())
                .catch(() => { });
        }

        if (currentSourceRef.current) {
            currentSourceRef.current.stop();
            currentSourceRef.current = null;
        }
        if (processorRef.current) {
            processorRef.current.disconnect();
            processorRef.current = null;
        }
        const activeCapture = inputCaptureRef.current;
        inputCaptureRef.current = null;
        try {
            activeCapture?.stop();
        } catch {
            // no-op
        }
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(track => track.stop());
            streamRef.current = null;
        }
        if (inputAudioContextRef.current) {
            inputAudioContextRef.current.close().catch(() => { });
            inputAudioContextRef.current = null;
        }
        if (audioContextRef.current) {
            audioContextRef.current.close().catch(() => { });
            audioContextRef.current = null;
        }
        setAnalyser(null);
    }, []);

    const stopOriginalRecording = useCallback(() => {
        if (originalMediaRecorderRef.current && originalMediaRecorderRef.current.state !== 'inactive') {
            originalMediaRecorderRef.current.stop();
            originalMediaRecorderRef.current = null;
        }
        setIsRecordingOriginal(false);
    }, []);

    // #114: 화면 공유 오디오 트랙이 끊기면(사용자가 공유를 중지) 통역을 멈추고 안내한다.
    // errorMessage는 ERROR 상태에서만 렌더링되므로 상태를 ERROR로 되돌려 안내를 보이게 한다.
    const stopSessionForSystemAudioEnded = useCallback(() => {
        if (!geminiMicDesiredRef.current) return; // 이미 정리된 세션(track.stop()으로 유발된 ended 포함)
        geminiMicDesiredRef.current = false;
        setIsMicOn(false);
        setStatus(ConnectionStatus.ERROR);
        cleanupAudio();
        stopOriginalRecording();
        setSpeechMessage('speechShareEnded');
    }, [cleanupAudio, stopOriginalRecording]);

    // 사용자 제스처 시점에 오디오 컨텍스트를 깨워 자동재생 차단을 피함
    const ensureAudioContext = useCallback(async () => {
        if (!audioContextRef.current) {
            audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
        }
        const ctx = audioContextRef.current;
        if (ctx.state === 'suspended') {
            try {
                await ctx.resume();
            } catch (e) {
                console.warn('AudioContext resume 실패', e);
            }
        }
    }, []);

    const startOriginalRecording = useCallback((stream: MediaStream) => {
        if (!settings.recordOriginalEnabled) return;
        try {
            const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
            originalAudioChunksRef.current = [];
            recorder.ondataavailable = (e) => {
                if (e.data.size > 0) originalAudioChunksRef.current.push(e.data);
            };
            recorder.onstop = () => {
                const blob = new Blob(originalAudioChunksRef.current, { type: 'audio/webm' });
                console.log('Original recording saved. Size:', blob.size);
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `original_session_${Date.now()}.webm`;
                // Optional: a.click() to auto download
            };
            recorder.start();
            originalMediaRecorderRef.current = recorder;
            setIsRecordingOriginal(true);
        } catch (err) {
            console.error('Failed to start original recording:', err);
        }
    }, [settings.recordOriginalEnabled]);

    const clearTurnAudio = useCallback(() => {
        currentTurnPcmChunksRef.current = [];
        currentTurnPcmBytesRef.current = 0;
    }, []);

    const postGroqTranscribe = useCallback(async (blob: Blob) => {
        const audioDataUrl = await blobToDataUrl(blob);
        const data = await postApi<{ text?: string }>('transcribe', {
            audioDataUrl,
            language: langInput.code === 'auto' ? 'auto' : langInput.code,
        });
        if (typeof data?.text !== 'string') {
            throw new RecordingError('speechNoTranscript');
        }
        return data.text.trim();
    }, [langInput.code, postApi]);

    const startGroqFallback = useCallback(async () => {
        if (!geminiMicDesiredRef.current || fallbackActiveRef.current) return;
        if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
        if (needsGroqKey(settings)) {
            // Only this browser's own keys may be used, so the Groq step cannot run.
            // Stop here, do not retry, and say what is actually wrong.
            geminiMicDesiredRef.current = false;
            fallbackActiveRef.current = true;
            setIsMicOn(false);
            setStatus(ConnectionStatus.ERROR);
            cleanupAudio();
            stopOriginalRecording();
            setSpeechMessage(stopReasonRef.current === 'interviewKeyRejected'
                ? 'interviewKeyRejected'
                : 'interviewGroqKeyNeeded');
            return;
        }
        fallbackActiveRef.current = true;

        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    channelCount: 1,
                    echoCancellation: true,
                    noiseSuppression: true,
                },
            });
            if (!geminiMicDesiredRef.current) {
                stream.getTracks().forEach(track => track.stop());
                fallbackActiveRef.current = false;
                return;
            }

            fallbackStreamRef.current = stream;
            fallbackProbeRef.current?.stop();
            fallbackProbeRef.current = startSpeechSilenceProbe(stream);
            startOriginalRecording(stream);
            const mimeType = [
                'audio/webm;codecs=opus',
                'audio/webm',
                'audio/mp4',
            ].find(type => MediaRecorder.isTypeSupported?.(type));
            const recorder = new MediaRecorder(
                stream,
                mimeType ? { mimeType, audioBitsPerSecond: 32_000 } : { audioBitsPerSecond: 32_000 }
            );
            fallbackRecorderRef.current = recorder;
            fallbackChunksRef.current = [];
            setStatus(ConnectionStatus.CONNECTED);
            setIsMicOn(true);
            setSpeechMessage('speechRecordedActive');

            recorder.ondataavailable = (event) => {
                if (event.data.size > 0) fallbackChunksRef.current.push(event.data);
            };

            recorder.onstop = async () => {
                if (fallbackCycleTimerRef.current) {
                    window.clearInterval(fallbackCycleTimerRef.current);
                    fallbackCycleTimerRef.current = null;
                }
                fallbackProbeRef.current?.stop();
                fallbackProbeRef.current = null;

                const blob = new Blob(fallbackChunksRef.current, {
                    type: recorder.mimeType || mimeType || 'audio/webm',
                });
                fallbackChunksRef.current = [];
                fallbackRecorderRef.current = null;
                fallbackStreamRef.current?.getTracks().forEach(track => track.stop());
                fallbackStreamRef.current = null;
                fallbackActiveRef.current = false;

                if (!geminiMicDesiredRef.current || !blob.size) return;

                try {
                    const transcript = await postGroqTranscribe(blob);
                    if (transcript) onTranscriptReceived(transcript, true);
                } catch (error) {
                    setSpeechMessage(recordingIssue(error));
                }

                if (geminiMicDesiredRef.current) {
                    window.setTimeout(() => void startGroqFallback(), 100);
                }
            };

            // #87: a fixed 5500ms stop cut speech mid-sentence. Cut at a real pause
            // once a minimum window is captured, with a bounded maximum instead.
            fallbackCycleStartedAtRef.current = Date.now();
            recorder.start(250);
            fallbackCycleTimerRef.current = window.setInterval(() => {
                if (fallbackRecorderRef.current?.state !== 'recording') return;
                const now = Date.now();
                if (
                    shouldCutGroqChunk({
                        elapsedMs: now - fallbackCycleStartedAtRef.current,
                        silenceMs: fallbackProbeRef.current?.silenceMs() ?? 0,
                    })
                ) {
                    fallbackRecorderRef.current.stop();
                }
            }, 150);
        } catch (error) {
            fallbackStreamRef.current?.getTracks().forEach(track => track.stop());
            fallbackStreamRef.current = null;
            fallbackActiveRef.current = false;
            setStatus(ConnectionStatus.ERROR);
            setIsMicOn(false);
            const issue = classifyInterviewIssue(error, 'mic');
            setSpeechMessage(issue === 'interviewOther' ? 'speechMicStartFailed' : issue);
        }
    }, [onTranscriptReceived, postGroqTranscribe, startOriginalRecording, settings, cleanupAudio, stopOriginalRecording]);

    const startBrowserFallback = useCallback(() => {
        if (!geminiMicDesiredRef.current || fallbackActiveRef.current) return;
        if (typeof window === 'undefined') return;

        const SpeechRecognition =
            (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        if (!SpeechRecognition) {
            void startGroqFallback();
            return;
        }

        fallbackActiveRef.current = true;
        const runRecognition = () => {
            if (!geminiMicDesiredRef.current) return;

            const recognition = new SpeechRecognition();
            recognition.continuous = true;
            recognition.interimResults = true;
            recognition.lang = langInput.code === 'auto' ? (navigator.language || 'ko-KR') : langInput.code;
            browserRecognitionRef.current = recognition;

            recognition.onstart = () => {
                setStatus(ConnectionStatus.CONNECTED);
                setIsMicOn(true);
                setSpeechMessage('speechBrowserActive');
            };

            recognition.onresult = (event: any) => {
                let interim = '';
                for (let index = event.resultIndex; index < event.results.length; index += 1) {
                    const text = event.results[index][0]?.transcript || '';
                    if (event.results[index].isFinal) {
                        const committed = String(text).trim();
                        if (committed) onTranscriptReceived(committed, true);
                    } else {
                        interim += text;
                    }
                }
                if (interim.trim()) onTranscriptReceived(interim.trim(), false);
            };

            recognition.onerror = (event: any) => {
                const code = event?.error || 'unknown';
                browserRecognitionRef.current = null;
                if (!geminiMicDesiredRef.current) return;
                if (['network', 'service-not-allowed', 'language-not-supported'].includes(code)) {
                    recognition.onend = null;
                    try {
                        recognition.stop();
                    } catch {
                        // no-op
                    }
                    fallbackActiveRef.current = false;
                    void startGroqFallback();
                } else {
                    setSpeechMessage(code === 'no-speech' ? 'speechNoSpeech'
                        : code === 'aborted' ? 'speechRecognitionAborted'
                        : classifyInterviewIssue(event, 'mic'));
                }
            };

            recognition.onend = () => {
                browserRecognitionRef.current = null;
                if (!geminiMicDesiredRef.current || !fallbackActiveRef.current) return;
                browserRestartTimerRef.current = window.setTimeout(runRecognition, 150);
            };

            try {
                recognition.start();
            } catch {
                browserRecognitionRef.current = null;
                fallbackActiveRef.current = false;
                void startGroqFallback();
            }
        };

        runRecognition();
    }, [langInput.code, onTranscriptReceived, startGroqFallback]);

    /** Commits what is already on screen before a teardown that is not a new conversation. */
    const settlePendingSpeech = useCallback(() => {
        const waiting = tailFlushRef.current;
        tailFlushRef.current = null;
        waiting?.flush.cancel();
        const text = finalizeLiveTranscript(confirmedRef.current, interimRef.current, null).trim();
        confirmedRef.current = '';
        interimRef.current = '';
        visiblePartialRef.current = '';
        if (text) onTranscriptReceived(text, true);
    }, [onTranscriptReceived]);

    const beginFallback = useCallback((reason: SpeechReason) => {
        if (!geminiMicDesiredRef.current || fallbackActiveRef.current) return;
        settlePendingSpeech();
        stopReasonRef.current = reason;
        if ((settings.audioInputMode ?? 'mic') !== 'mic') {
            // fallback은 마이크를 다시 잡는다. 시스템 소리 입력에서는 다른 소리를
            // 전사하게 되므로 조용히 중단하고 안내한다 (#114).
            geminiMicDesiredRef.current = false;
            setIsMicOn(false);
            setStatus(ConnectionStatus.ERROR);
            cleanupAudio();
            stopOriginalRecording();
            setSpeechMessage({ reason, action: 'speechSystemStopped' });
            return;
        }
        // Suppress the Live onclose callback while we deliberately tear down
        // this session, then restore the user's mic intent for the fallback.
        geminiMicDesiredRef.current = false;
        stopOriginalRecording();
        cleanupAudio();
        isGeminiConnectingRef.current = false;
        geminiMicDesiredRef.current = true;
        setSpeechMessage({ reason, action: 'speechSwitching' });
        startBrowserFallback();
    }, [cleanupAudio, settings.audioInputMode, settlePendingSpeech, startBrowserFallback, stopOriginalRecording]);

    const recoverTurnWithGroq = useCallback(async () => {
        if (currentTurnPcmBytesRef.current <= 0) {
            beginFallback('speechNoTranscript');
            return;
        }
        if (needsGroqKey(settings)) {
            // Without a Groq key the extra Groq attempt cannot be made; keep
            // going to browser speech recognition exactly as before.
            clearTurnAudio();
            beginFallback('speechNoTranscript');
            return;
        }

        const total = currentTurnPcmBytesRef.current;
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of currentTurnPcmChunksRef.current) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
        }
        clearTurnAudio();

        try {
            const base64 = arrayBufferToBase64(merged.buffer);
            const wav = pcm16Base64ToWavBlob(base64, 16000, 1);
            const transcript = await postGroqTranscribe(wav);
            if (transcript) {
                onTranscriptReceived(transcript, true);
                return;
            }
        } catch (error) {
            const issue = recordingIssue(error);
            console.warn('Global voice recovery transcription failed', issue);
            beginFallback(issue === 'interviewOther' ? 'speechNoTranscript' : issue);
            return;
        }

        beginFallback('speechNoTranscript');
    }, [beginFallback, onTranscriptReceived, postGroqTranscribe, clearTurnAudio, settings]);

    const commitTurn = useCallback((text: string) => {
        const finalText = String(text || '').trim();
        if (!finalText) return;
        onTranscriptReceived(finalText, true);
        // The next session may already be captioning; its words stay on screen.
        if (visiblePartialRef.current) onTranscriptReceived(visiblePartialRef.current, false);
    }, [onTranscriptReceived]);

    const clearRotateTimer = useCallback(() => {
        if (rotateTimerRef.current) {
            window.clearTimeout(rotateTimerRef.current);
            rotateTimerRef.current = null;
        }
    }, []);

    const sendLiveFrame = (session: any, frame: LiveFrame): boolean => {
        try {
            if (!session || typeof session.sendRealtimeInput !== 'function') return false;
            session.sendRealtimeInput({ media: frame });
            return true;
        } catch {
            return false;
        }
    };

    /**
     * #188: drain what the outgoing session still holds and commit it once.
     * #191: confirmed fragments and the interim caption stay apart; a final tail
     * replaces the interim, while a session without one keeps the latest interim.
     */
    const flushTailFor = useCallback((session: any, pending: { confirmed: string; interim: string }, generation: number) => {
        if (tailFlushRef.current) {
            const previous = tailFlushRef.current;
            tailFlushRef.current = null;
            previous.flush.cancel();
        }
        if (!session) {
            commitTurn(finalizeLiveTranscript(pending.confirmed, pending.interim, null));
            return;
        }
        const id = tailSeqRef.current + 1;
        tailSeqRef.current = id;
        const entry: { id: number; generation: number; dropped: boolean; confirmed: string; latestInterim: string; flush: LiveTailFlush } = {
            id,
            generation,
            dropped: false,
            confirmed: pending.confirmed,
            latestInterim: pending.interim,
            flush: null as any,
        };
        entry.flush = flushLiveTranscriptTail(session, {
            setTimer: (callback: () => void, ms: number) => window.setTimeout(callback, ms) as unknown as ReturnType<typeof setTimeout>,
            clearTimer: (id: ReturnType<typeof setTimeout>) => window.clearTimeout(id as unknown as number),
            onSettled: (tail) => {
                if (entry.dropped) return;
                if (tailFlushRef.current === entry) tailFlushRef.current = null;
                commitTurn(finalizeLiveTranscript(entry.confirmed, entry.latestInterim, tail));
            },
        });
        tailFlushRef.current = entry;
    }, [commitTurn]);

    const scheduleRotation = useCallback(() => {
        clearRotateTimer();
        rotateTimerRef.current = window.setTimeout(() => {
            void replaceSessionRef.current('scheduled');
        }, LIVE_SESSION_ROTATE_MS);
    }, [clearRotateTimer]);

    const handleSessionMessage = useCallback((msg: any, generation: number) => {
        if (msg?.goAway) {
            if (generation === liveGenerationRef.current) void replaceSessionRef.current('goAway');
            return;
        }
        const content = msg?.serverContent;
        const interim = content?.interimInputTranscription?.text;
        const final = content?.inputTranscription;

        if (generation !== liveGenerationRef.current) {
            // A drained session still hands over the words it holds.
            const entry = tailFlushRef.current;
            if (entry && entry.generation === generation) {
                if (final?.text) {
                    entry.flush.accept({
                        text: String(final.text),
                        finished: Boolean(final.finished || content?.turnComplete || content?.generationComplete),
                    });
                } else if (interim) {
                    // #191: keep late interim text aside; it never joins the final tail.
                    entry.latestInterim = String(interim);
                }
            }
            return;
        }

        if (interim) {
            interimRef.current = String(interim);
            visiblePartialRef.current = interimRef.current.trim();
            onTranscriptReceived(visiblePartialRef.current, false);
        }

        if (final?.text) {
            confirmedRef.current = mergeLiveTranscriptChunk(confirmedRef.current, String(final.text));
            // The confirmed text covers the hypothesis that was on screen until now.
            interimRef.current = '';
        }
        const turn = turnTracker.receive({
            text: final?.text,
            finished: final?.finished,
            generationComplete: content?.generationComplete,
            turnComplete: content?.turnComplete,
        });
        if (turn.transcript) {
            visiblePartialRef.current = String(turn.transcript).trim();
            onTranscriptReceived(turn.transcript, false);
        }
        if (turn.commit) {
            confirmedRef.current = '';
            interimRef.current = '';
            visiblePartialRef.current = '';
            // Rows keep the order they were spoken in.
            const waiting = tailFlushRef.current;
            tailFlushRef.current = null;
            waiting?.flush.cancel();
            onTranscriptReceived(turn.commit, true);
        }
        if (turn.clearAudio) clearTurnAudio();
        if (turn.recover) void recoverTurnWithGroq();
    }, [clearTurnAudio, onTranscriptReceived, recoverTurnWithGroq, turnTracker]);

    const handleSessionFailure = useCallback((reason: unknown, generation: number) => {
        if (generation !== liveGenerationRef.current) return;
        if (!geminiMicDesiredRef.current || fallbackActiveRef.current) return;
        const issue = classifyInterviewIssue(reason);
        const speechReason: SpeechReason = issue === 'interviewOther' ? 'speechLiveClosed' : issue;
        console.log('Transcription session closed:', issue);
        if (NO_RECONNECT_ISSUES.has(issue)) {
            beginFallback(speechReason);
            return;
        }
        if (lastReconnectAtRef.current > 0 && Date.now() - lastReconnectAtRef.current < 30_000) {
            // A session that closes again right after reconnecting is not retried forever.
            beginFallback(speechReason);
            return;
        }
        void replaceSessionRef.current('closed');
    }, [beginFallback]);
    const openLiveSession = useCallback(async (generation: number): Promise<any> => {
        const tokenData = await postApi<{ token: string }>('live-token', { model: GLOBAL_TRANSCRIBE_MODEL });
        if (!tokenData?.token) throw new Error('speechTokenFailed');

        const ai = (window as any).ai_client || new GoogleGenAI({ apiKey: tokenData.token, apiVersion: 'v1alpha' });
        let resolveOpen!: (session: any) => void;
        let rejectOpen!: (error: unknown) => void;
        const opened = new Promise<any>((resolve, reject) => {
            resolveOpen = resolve;
            rejectOpen = reject;
        });
        let settled = false;
        const sessionPromise: Promise<any> = (ai as any).live.connect({
            model: GLOBAL_TRANSCRIBE_MODEL,
            config: buildGlobalTranscribeConfig(langInput.code),
            callbacks: {
                onopen: async () => {
                    try {
                        const session = await sessionPromise;
                        if (generation !== liveGenerationRef.current || !geminiMicDesiredRef.current) {
                            try {
                                session?.close?.();
                            } catch { /* gone */ }
                            if (!settled) {
                                settled = true;
                                rejectOpen(new Error('speechLiveClosed'));
                            }
                            return;
                        }
                        if (!settled) {
                            settled = true;
                            resolveOpen(session);
                        }
                    } catch (error) {
                        if (!settled) {
                            settled = true;
                            rejectOpen(error);
                        }
                    }
                },
                onmessage: async (msg: any) => {
                    handleSessionMessage(msg, generation);
                },
                onerror: (err: unknown) => {
                    if (!settled) {
                        settled = true;
                        rejectOpen(err);
                        return;
                    }
                    handleSessionFailure(err, generation);
                },
                onclose: (reason: unknown) => {
                    if (!settled) {
                        settled = true;
                        rejectOpen(reason);
                        return;
                    }
                    handleSessionFailure(reason, generation);
                },
            },
        });
        void sessionPromise.catch((error) => {
            if (!settled) {
                settled = true;
                rejectOpen(error);
            }
        });
        return opened;
    }, [handleSessionFailure, handleSessionMessage, langInput.code, postApi]);

    const replaceSession = useCallback(async (reason: 'scheduled' | 'closed' | 'goAway'): Promise<boolean> => {
        if (!geminiMicDesiredRef.current || fallbackActiveRef.current) return false;
        if (rotatingRef.current) {
            pendingRotationRef.current = reason;
            return false;
        }
        rotatingRef.current = true;
        clearRotateTimer();

        const previous = liveSessionRef.current;
        liveSessionRef.current = null;
        const pendingTranscript = { confirmed: confirmedRef.current, interim: interimRef.current };
        confirmedRef.current = '';
        interimRef.current = '';
        visiblePartialRef.current = '';
        const previousGeneration = liveGenerationRef.current;
        liveGenerationRef.current += 1;
        const connectId = geminiConnectIdRef.current;
        turnTracker.reset();
        clearTurnAudio();

        // Frames produced while the session is swapped wait in the handoff buffer.
        handoffRef.current.start();
        flushTailFor(previous, pendingTranscript, previousGeneration);

        let connected = false;
        for (let attempt = 0; attempt < 2 && !connected; attempt += 1) {
            if (!geminiMicDesiredRef.current || fallbackActiveRef.current) break;
            try {
                liveGenerationRef.current += 1;
                const generation = liveGenerationRef.current;
                const next = await openLiveSession(generation);
                if (!geminiMicDesiredRef.current || fallbackActiveRef.current || generation !== liveGenerationRef.current) {
                    try {
                        next?.close?.();
                    } catch { /* gone */ }
                    if (connectId !== geminiConnectIdRef.current) return false;
                    break;
                }
                liveSessionRef.current = next;
                for (const frame of handoffRef.current.release()) {
                    sendLiveFrame(next, frame);
                }
                if (reason !== 'scheduled') lastReconnectAtRef.current = Date.now();
                rotatingRef.current = false;
                scheduleRotation();
                connected = true;
            } catch (error) {
                if (connectId !== geminiConnectIdRef.current) return false;
                const issue = classifyInterviewIssue(error, 'connect');
                if (NO_RECONNECT_ISSUES.has(issue) || attempt === 1) {
                    handoffRef.current.reset();
                    rotatingRef.current = false;
                    pendingRotationRef.current = null;
                    beginFallback(issue === 'interviewOther' ? 'speechLiveError' : issue);
                    return false;
                }
            }
        }

        rotatingRef.current = false;
        const pending = pendingRotationRef.current;
        pendingRotationRef.current = null;
        if (!connected) {
            handoffRef.current.reset();
            if (geminiMicDesiredRef.current && !fallbackActiveRef.current) {
                beginFallback('speechLiveClosed');
            }
            return false;
        }
        if (pending && geminiMicDesiredRef.current && !fallbackActiveRef.current) {
            void replaceSessionRef.current(pending);
        }
        return true;
    }, [beginFallback, clearRotateTimer, clearTurnAudio, flushTailFor, openLiveSession, scheduleRotation, turnTracker]);

    replaceSessionRef.current = replaceSession;
    const connectToGemini = useCallback(async (opts?: { isRetry?: boolean }) => {
        let connectId = -1;
        const isCurrentAttempt = () => geminiConnectIdRef.current === connectId;
        try {
            const isRetry = opts?.isRetry === true;
            if (!isRetry) {
                setSpeechMessage('');
                stopReasonRef.current = '';
                geminiMicDesiredRef.current = true;
                geminiReconnectAttemptRef.current = 0;
            }

            if (isGeminiConnectingRef.current) return;
            isGeminiConnectingRef.current = true;

            if (geminiReconnectTimeoutRef.current) {
                window.clearTimeout(geminiReconnectTimeoutRef.current);
                geminiReconnectTimeoutRef.current = null;
            }

            cleanupAudio();
            isGeminiConnectingRef.current = true;
            connectId = geminiConnectIdRef.current;
            setStatus(ConnectionStatus.CONNECTING);
            lastReconnectAtRef.current = 0;

            const generation = liveGenerationRef.current + 1;
            liveGenerationRef.current = generation;

            const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
            inputAudioContextRef.current = inputCtx;
            await inputCtx.resume();
            if (!isCurrentAttempt()) return;

            const session = await openLiveSession(generation);
            if (!geminiMicDesiredRef.current || generation !== liveGenerationRef.current) {
                try {
                    session?.close?.();
                } catch { /* gone */ }
                if (isCurrentAttempt()) cleanupAudio();
                return;
            }
            liveSessionRef.current = session;
            console.log("Gemini Live Connected");

            const analyserNode = inputCtx.createAnalyser();
            analyserNode.fftSize = 256;
            setAnalyser(analyserNode);

            setSpeechMessage('');
            geminiReconnectAttemptRef.current = 0;
            setStatus(ConnectionStatus.CONNECTED);
            setIsMicOn(true);
            isGeminiConnectingRef.current = false;
            scheduleRotation();

            // #114: 입력 소스 선택(마이크 / 이 컴퓨터 소리 / 둘 다)에 따라 스트림을 조립한다.
            let capture: CapturedAudioInput;
            try {
                capture = await captureAudioInput(settings.audioInputMode ?? 'mic', inputCtx, {
                    onSystemTrackEnded: stopSessionForSystemAudioEnded,
                });
            } catch (captureError) {
                if (!isCurrentAttempt()) return;
                // 공유 취소·오디오 미공유·미지원 브라우저: 세션을 닫고 안내를 보인다.
                // errorMessage는 ERROR 상태에서만 렌더링하므로 ERROR로 되돌린다 (#114).
                geminiMicDesiredRef.current = false;
                setIsMicOn(false);
                setStatus(ConnectionStatus.ERROR);
                isGeminiConnectingRef.current = false;
                const issue = classifyInterviewIssue(captureError, settings.audioInputMode ?? 'mic');
                setSpeechMessage(issue === 'interviewOther' ? 'speechInputFailed' : issue);
                cleanupAudio();
                return;
            }
            if (!isCurrentAttempt()) {
                capture.stop();
                return;
            }
            streamRef.current = capture.stream;
            inputCaptureRef.current = capture;
            startOriginalRecording(capture.stream);

            const source = inputCtx.createMediaStreamSource(capture.stream);
            // 버퍼를 줄여 초기 전송 지연 최소화
            const processor = inputCtx.createScriptProcessor(1024, 1, 1);
            processorRef.current = processor;

            // 세션 예열용 무음 버퍼 전송(초기 한 조각 손실 방지)
            try {
                const warmup = new Float32Array(1600); // 100ms @16kHz
                const pcm16 = float32ToInt16(warmup);
                sendLiveFrame(liveSessionRef.current, {
                    data: arrayBufferToBase64(pcm16.buffer),
                    mimeType: 'audio/pcm;rate=16000',
                });
            } catch (e) {
                console.warn('warmup send failed', e);
            }

            processor.onaudioprocess = (e) => {
                if (!geminiMicDesiredRef.current) return;
                try {
                    const inputData = e.inputBuffer.getChannelData(0);
                    const pcm16 = float32ToInt16(inputData);
                    const pcmBytes = new Uint8Array(pcm16.buffer.slice(0));
                    if (currentTurnPcmBytesRef.current + pcmBytes.byteLength <= MAX_FALLBACK_PCM_BYTES) {
                        currentTurnPcmChunksRef.current.push(pcmBytes);
                        currentTurnPcmBytesRef.current += pcmBytes.byteLength;
                    }
                    const frame: LiveFrame = {
                        data: arrayBufferToBase64(pcm16.buffer),
                        mimeType: 'audio/pcm;rate=16000',
                    };
                    if (handoffRef.current.capturing) {
                        handoffRef.current.push(frame);
                        return;
                    }
                    const active = liveSessionRef.current;
                    if (active && !sendLiveFrame(active, frame)) {
                        console.error('Gemini session is not ready or sendRealtimeInput is unavailable');
                    }
                } catch (err) {
                    const issue = classifyInterviewIssue(err);
                    console.error('Audio send error:', issue);
                    setSpeechMessage(issue === 'interviewOther' ? 'speechSendFailed' : issue);
                    setStatus(ConnectionStatus.ERROR);
                }
            };

            source.connect(analyserNode);
            analyserNode.connect(processor);
            processor.connect(inputCtx.destination);
        } catch (err) {
            const issue = classifyInterviewIssue(err, 'connect');
            console.error('Transcription connection failed:', issue);
            if (isCurrentAttempt() && geminiMicDesiredRef.current) {
                isGeminiConnectingRef.current = false;
                if (NO_RECONNECT_ISSUES.has(issue)) {
                    setIsMicOn(false);
                    setStatus(ConnectionStatus.ERROR);
                    setSpeechMessage(issue);
                    geminiMicDesiredRef.current = false;
                    cleanupAudio();
                    return;
                }
                beginFallback(issue === 'interviewOther' ? 'speechLiveError' : issue);
            }
        }
    }, [
        beginFallback,
        cleanupAudio,
        openLiveSession,
        scheduleRotation,
        settings.audioInputMode,
        startOriginalRecording,
        stopSessionForSystemAudioEnded,
    ]);

    /** Stops the microphone now but lets the session hand over the words it still holds. */
    const stopMicrophoneImmediately = useCallback(() => {
        clearRotateTimer();
        if (processorRef.current) {
            processorRef.current.onaudioprocess = null;
            processorRef.current.disconnect();
            processorRef.current = null;
        }
        const activeCapture = inputCaptureRef.current;
        inputCaptureRef.current = null;
        try {
            activeCapture?.stop();
        } catch {
            // no-op
        }
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(track => track.stop());
            streamRef.current = null;
        }
        if (inputAudioContextRef.current) {
            inputAudioContextRef.current.close().catch(() => { });
            inputAudioContextRef.current = null;
        }
    }, [clearRotateTimer]);

    const toggleMic = useCallback(() => {
        if (status === ConnectionStatus.CONNECTED || status === ConnectionStatus.CONNECTING) {
            geminiMicDesiredRef.current = false;
            setIsMicOn(false);
            setStatus(ConnectionStatus.DISCONNECTED);
            stopMicrophoneImmediately();
            stopOriginalRecording();
            if (geminiReconnectTimeoutRef.current) {
                window.clearTimeout(geminiReconnectTimeoutRef.current);
                geminiReconnectTimeoutRef.current = null;
            }
            if (fallbackActiveRef.current) {
                cleanupAudio();
                return;
            }
            const session = liveSessionRef.current;
            liveSessionRef.current = null;
            const previousGeneration = liveGenerationRef.current;
            liveGenerationRef.current += 1;
            geminiConnectIdRef.current += 1;
            isGeminiConnectingRef.current = false;
            rotatingRef.current = false;
            pendingRotationRef.current = null;
            handoffRef.current.reset();
            turnTracker.reset();
            clearTurnAudio();
            const pending = { confirmed: confirmedRef.current, interim: interimRef.current };
            confirmedRef.current = '';
            interimRef.current = '';
            visiblePartialRef.current = '';
            flushTailFor(session, pending, previousGeneration);
        } else {
            // Turning the mic back on while the previous words are still draining:
            // settle them first so they never mix with the new turn.
            if (tailFlushRef.current) {
                const entry = tailFlushRef.current;
                tailFlushRef.current = null;
                entry.flush.cancel();
            }
            connectToGemini();
        }
    }, [status, cleanupAudio, connectToGemini, flushTailFor, stopMicrophoneImmediately, stopOriginalRecording]);

    /** Hard stop: closes everything without committing pending speech. */
    const stopMicHard = useCallback(() => {
        geminiMicDesiredRef.current = false;
        setIsMicOn(false);
        setStatus(ConnectionStatus.DISCONNECTED);
        if (geminiReconnectTimeoutRef.current) {
            window.clearTimeout(geminiReconnectTimeoutRef.current);
            geminiReconnectTimeoutRef.current = null;
        }
        cleanupAudio();
        stopOriginalRecording();
    }, [cleanupAudio, stopOriginalRecording]);

    const playPCM = useCallback(async (base64String: string): Promise<void> => {
        return new Promise(async (resolve) => {
            try {
                if (currentSourceRef.current) {
                    currentSourceRef.current.stop();
                    currentSourceRef.current = null;
                }
                if (!audioContextRef.current) {
                    audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
                }
                const ctx = audioContextRef.current;
                if (ctx.state === 'suspended') await ctx.resume();

                const arrayBuffer = base64ToUint8Array(base64String);
                const audioBuffer = await decodeAudioData(arrayBuffer, ctx, 24000);
                const source = ctx.createBufferSource();
                source.buffer = audioBuffer;
                source.connect(ctx.destination);
                currentSourceRef.current = source;
                source.onended = () => {
                    if (currentSourceRef.current === source) {
                        currentSourceRef.current = null;
                    }
                    resolve();
                };
                source.start();
            } catch (e) {
                console.error("Audio playback error", e);
                resolve();
            }
        });
    }, []);

    const stopPCM = useCallback(() => {
        if (currentSourceRef.current) {
            currentSourceRef.current.stop();
            currentSourceRef.current = null;
        }
    }, []);

    return {
        status,
        isMicOn,
        errorMessage: speechIssueText(speechMessage, t),
        analyser,
        isRecordingOriginal,
        connectToGemini,
        toggleMic,
        stopMicHard,
        cleanupAudio,
        playPCM,
        stopPCM,
        ensureAudioContext,
        setErrorMessage: setSpeechMessage
    };
}
