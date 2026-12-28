import { useCallback, useEffect, useRef, useState } from 'react';
import { GoogleGenAI } from '@google/genai';
import { float32ToInt16, arrayBufferToBase64 } from '../utils/audioUtils';
import { userKeyOnlyHeaders } from '../utils/apiKey';
import { loadSettings } from '../utils/settingsStorage';
import { aiFetch } from '../utils/aiFetch';

export type LiveLine = { id: string; text: string; receivedAt: number };
const MODEL = 'gemini-3.5-transcribe-live';
const ROTATE_AFTER_MS = 9 * 60_000 + 20_000;

// Only fixed issue codes enter UI state, never a response body or an exception message.
export function transcribeRequestIssue({ status, headers }: Response, source: 'file' | 'live', code?: unknown) {
  if (status === 401 && code === 'user_key_rejected') return 'keyRejected';
  if (code === 'login_required') return 'login';
  if (code === 'own_key_required') return 'ownKey';
  if (code === 'member_check_failed') return 'memberCheckFailed';
  if (status === 429) {
    // A session can reach its trial limit while the device still has uses left.
    if (headers.has('x-trial-remaining')) return 'trial';
    return headers.has('retry-after') ? 'rate' : 'limit';
  }
  if (status === 401 || status === 403) return 'access';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 503) return headers.has('retry-after') ? 'busy' : 'unavailable';
  if (source === 'live') return 'liveStart';
  if (status === 413) return 'tooLarge';
  if (status === 415) return 'format';
  if (status === 400 || status === 422) return 'unreadable';
  return 'fileFailed';
}

export type TranscribeIssue = ReturnType<typeof transcribeRequestIssue>
  | 'notAudio' | 'empty' | 'connection' | 'interrupted' | 'micDenied' | 'micMissing' | 'micFailed';

export function useTranscribeRecorder(account: '1' | '2', options?: { sendUserKey?: boolean }) {
  // Read fresh at every request: the key lives in this browser's settings only.
  const sendUserKey = options?.sendUserKey === true;
  const [status, setStatus] = useState<'idle' | 'connecting' | 'recording' | 'error'>('idle');
  const [lines, setLines] = useState<LiveLine[]>([]);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<TranscribeIssue | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [sessionElapsed, setSessionElapsed] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [sessionCount, setSessionCount] = useState(0);
  const desired = useRef(false);
  const sequence = useRef(0);
  const session = useRef<any>(null);
  const stream = useRef<MediaStream | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const processor = useRef<ScriptProcessorNode | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const totalStarted = useRef(0);
  const sessionStarted = useRef(0);
  const clock = useRef<ReturnType<typeof setInterval> | null>(null);
  const rotate = useRef<ReturnType<typeof setTimeout> | null>(null);

  const releaseSession = useCallback(() => {
    sequence.current++;
    if (rotate.current) clearTimeout(rotate.current);
    rotate.current = null;
    try { session.current?.close?.(); } catch { /* best effort */ }
    session.current = null;
  }, []);

  const connect = useCallback(async () => {
    if (!desired.current) return;
    releaseSession();
    const seq = sequence.current;
    setStatus('connecting');
    try {
      const keyHeaders = sendUserKey ? userKeyOnlyHeaders(loadSettings()) : {};
      const tokenResponse = await aiFetch('/api/live-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...keyHeaders },
        body: JSON.stringify({ model: MODEL, account }),
      });
      const tokenData = await tokenResponse.json().catch(() => ({}));
      if (!desired.current || sequence.current !== seq) return;
      if (!tokenResponse.ok || !tokenData?.token) {
        setError(transcribeRequestIssue(tokenResponse, 'live', tokenData?.code));
        setStatus('error');
        return;
      }
      const ai = new GoogleGenAI({ apiKey: tokenData.token, httpOptions: { apiVersion: 'v1alpha' } });
      const live = await ai.live.connect({
        model: MODEL,
        config: {
          responseModalities: ['TEXT'],
          realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 650 } },
          inputAudioTranscription: { languageCodes: [], mode: 'VERBATIM' },
        } as any,
        callbacks: {
          onopen: () => {},
          onmessage: (message: any) => {
            if (!desired.current || sequence.current !== seq) return;
            const content = message?.serverContent;
            const intermediate = content?.interimInputTranscription?.text;
            const final = content?.inputTranscription?.text;
            if (intermediate) setInterim(String(intermediate));
            if (final && String(final).trim()) {
              setLines((prev) => [...prev, { id: `${seq}-${Date.now()}-${prev.length}`, text: String(final).trim(), receivedAt: Date.now() }]);
              setInterim('');
            }
          },
          onerror: () => { if (desired.current && sequence.current === seq) setError('interrupted'); },
          onclose: () => {
            if (desired.current && sequence.current === seq) {
              setError('interrupted');
              setStatus('error');
            }
          },
        },
      } as any);
      if (!desired.current || sequence.current !== seq) {
        live.close?.();
        return;
      }
      session.current = live;
      sessionStarted.current = Date.now();
      setSessionElapsed(0);
      setSessionCount((n) => n + 1);
      setStatus('recording');
      setError(null);
      rotate.current = setTimeout(() => { void connect(); }, ROTATE_AFTER_MS);
    } catch (err) {
      if (desired.current && sequence.current === seq) {
        const failure = err as { status?: unknown; code?: unknown } | null;
        setError(failure?.status === 429 || failure?.code === 429 ? 'limit' : 'connection');
        setStatus('error');
      }
    }
  }, [account, releaseSession, sendUserKey]);

  const stop = useCallback(() => {
    desired.current = false;
    releaseSession();
    if (clock.current) clearInterval(clock.current);
    clock.current = null;
    try { recorder.current?.stop(); } catch { /* recorder may already be stopped */ }
    recorder.current = null;
    processor.current?.disconnect();
    processor.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (ctx.current) void ctx.current.close().catch(() => {});
    ctx.current = null;
    setInterim('');
    setStatus('idle');
  }, [releaseSession]);

  const start = useCallback(async () => {
    if (desired.current) return;
    desired.current = true;
    setError(null);
    setInterim('');
    setLines([]);
    setElapsed(0);
    setSessionElapsed(0);
    setSessionCount(0);
    setRecordedBlob(null);
    chunks.current = [];
    totalStarted.current = Date.now();
    setStatus('connecting');
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (!desired.current) { media.getTracks().forEach((t) => t.stop()); return; }
      stream.current = media;
      const mediaType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
        .find((type) => MediaRecorder.isTypeSupported(type));
      const rec = new MediaRecorder(media, mediaType ? { mimeType: mediaType } : undefined);
      recorder.current = rec;
      rec.ondataavailable = (event) => { if (event.data.size) chunks.current.push(event.data); };
      rec.onstop = () => { if (chunks.current.length) setRecordedBlob(new Blob(chunks.current, { type: rec.mimeType || 'audio/webm' })); };
      rec.start(1000);
      const audioCtx = new AudioContext({ sampleRate: 16000 });
      ctx.current = audioCtx;
      await audioCtx.resume();
      const source = audioCtx.createMediaStreamSource(media);
      const work = audioCtx.createScriptProcessor(2048, 1, 1);
      processor.current = work;
      work.onaudioprocess = (ev) => {
        if (!desired.current || !session.current) return;
        const pcm = float32ToInt16(ev.inputBuffer.getChannelData(0));
        try { session.current.sendRealtimeInput({ media: { data: arrayBufferToBase64(pcm.buffer), mimeType: 'audio/pcm;rate=16000' } }); }
        catch { /* live session owns connection status */ }
      };
      source.connect(work);
      work.connect(audioCtx.destination);
      clock.current = setInterval(() => {
        setElapsed(Math.floor((Date.now() - totalStarted.current) / 1000));
        if (sessionStarted.current) setSessionElapsed(Math.floor((Date.now() - sessionStarted.current) / 1000));
      }, 1000);
      await connect();
    } catch (err) {
      const name = (err as { name?: unknown } | null)?.name;
      setError(name === 'NotAllowedError' || name === 'SecurityError' ? 'micDenied'
        : name === 'NotFoundError' ? 'micMissing' : 'micFailed');
      stop();
      setStatus('error');
    }
  }, [connect, stop]);

  useEffect(() => () => stop(), [stop]);
  return { start, stop, status, lines, setLines, interim, error, elapsed, sessionElapsed, sessionCount, recordedBlob };
}
