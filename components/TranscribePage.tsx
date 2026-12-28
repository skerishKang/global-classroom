import React, { useEffect, useMemo, useRef, useState } from 'react';
import { TRANSLATIONS, UI_LANGUAGES, UI_LANG_KEY, applyUiLanguage, readUiLanguage } from '../constants';
import LanguageChoice from './LanguageChoice';
import ServiceNav from './ServiceNav';
import ServiceBrand from './ServiceBrand';
import { transcribeRequestIssue, useTranscribeRecorder, type TranscribeIssue } from '../hooks/useTranscribeRecorder';
import { fetchPadiemUser, toAppUser } from '../utils/padiemSession';
import { padiemLoginUrl } from '../utils/padiemSession';
import { resolveApiKey, userKeyOnlyHeaders } from '../utils/apiKey';
import { loadSettings } from '../utils/settingsStorage';
import { useMembership } from '../hooks/useMembership';
import { aiFetch } from '../utils/aiFetch';

type TranscriptLine = { speaker: string; text: string; start: number | null; end: number | null };
type ApiWord = TranscriptLine;
const DAILY_LIMIT_REFERENCE = 25;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const AUDIO_EXTENSIONS = /\.(mp3|wav|webm|m4a)$/i;
// Speaker labels in downloads must not change with the display language.
const UNKNOWN_SPEAKER = '말한 사람 모름';
const UNIDENTIFIED_SPEAKER = '미확인';
const LIVE_SPEAKER = '실시간';

const fmt = (seconds: number | null) => {
  if (seconds === null || !Number.isFinite(seconds)) return '--:--';
  const n = Math.max(0, seconds);
  return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(Math.floor(n % 60)).padStart(2, '0')}.${Math.floor((n % 1) * 10)}`;
};

const fmtSize = (bytes: number) => (
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`
);

const isAudioFile = (file: File) => file.type.startsWith('audio/') || AUDIO_EXTENSIONS.test(file.name);

/** #153: checked as soon as a file is chosen or dropped, before anything is sent. */
function fileProblem(file: File): TranscribeIssue | null {
  if (!isAudioFile(file)) return 'notAudio';
  if (!file.size) return 'empty';
  if (file.size > MAX_FILE_BYTES) return 'tooLarge';
  return null;
}

const quotaDay = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const counterKey = (account: '1' | '2') => `padiem-transcribe-attempts-${account}-${quotaDay()}`;

function groupWords(words: ApiWord[]): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const word of words) {
    const speaker = word.speaker || UNKNOWN_SPEAKER;
    const previous = lines[lines.length - 1];
    const adjacent = previous && previous.speaker === speaker
      && previous.end !== null && word.start !== null
      && word.start - previous.end < 1.7 && previous.text.length < 115;
    if (adjacent) {
      previous.text += ` ${word.text}`;
      previous.end = word.end;
    } else {
      lines.push({ speaker, text: word.text, start: word.start, end: word.end });
    }
  }
  return lines;
}

function download(name: string, content: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function TranscribePage() {
  const [uiLangCode, setUiLangCode] = useState(readUiLanguage);
  const t = TRANSLATIONS[uiLangCode];
  useEffect(() => { applyUiLanguage(uiLangCode); }, [uiLangCode]);

  function changeLanguage(code: string) {
    setUiLangCode(code);
    try { localStorage.setItem(UI_LANG_KEY, code); } catch { /* Keep the in-memory choice. */ }
  }

  const [account, setAccount] = useState<'1' | '2'>('1');
  const [accountAvailability, setAccountAvailability] = useState({ '1': true, '2': false });
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [accountStatusError, setAccountStatusError] = useState('');
  // #153: administrator status comes from the server answer (/auth/me). Until that
  // answer arrives, or if it fails, the account controls stay hidden.
  const [adminChecked, setAdminChecked] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  // A server-confirmed administrator keeps choosing a server account; everyone
  // else sends a personal or class key from this browser's settings when they
  // have one, read fresh for every request.
  const live = useTranscribeRecorder(account, { sendUserKey: !isAdmin });
  const [auth, setAuth] = useState<{ ready: boolean; user: ReturnType<typeof toAppUser> | null }>({ ready: false, user: null });
  useEffect(() => {
    let cancelled = false;
    fetchPadiemUser()
      .then((result) => { if (!cancelled) setAuth({ ready: true, user: result.status === 'signed-in' ? toAppUser(result.user) : null }); })
      .catch(() => { if (!cancelled) setAuth({ ready: true, user: null }); });
    return () => { cancelled = true; };
  }, []);
  const { membership, refreshNow } = useMembership({ authReady: auth.ready, user: auth.user });
  const [tab, setTab] = useState<'live' | 'file'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [sourceUrl, setSourceUrl] = useState('');
  const [processing, setProcessing] = useState(false);
  const [requestFailed, setRequestFailed] = useState(false);
  const [error, setError] = useState<TranscribeIssue | null>(null);
  const [editedSpeakers, setEditedSpeakers] = useState<ReadonlySet<number>>(() => new Set());
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [fullText, setFullText] = useState('');
  const [rawWords, setRawWords] = useState<ApiWord[]>([]);
  const [attempts, setAttempts] = useState(() => Number(localStorage.getItem(counterKey('1')) || 0));
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showAdmin = adminChecked && isAdmin;
  const hasUserKey = !isAdmin && resolveApiKey(loadSettings()) !== '';
  const accountUsable = accountAvailability[account] || hasUserKey;
  const issueText: Record<TranscribeIssue, string> = {
    notAudio: t.screen.dictNotAudio,
    empty: t.screen.dictEmptyFile,
    tooLarge: t.screen.dictTooLarge,
    format: t.screen.dictFormat,
    unreadable: t.screen.dictUnreadable,
    fileFailed: t.screen.dictFileFailed,
    trial: t.screen.dictTrial,
    rate: t.screen.dictRate,
    limit: t.screen.dictLimit,
    access: t.screen.dictAccess,
    keyRejected: t.screen.dictKeyRejected,
    login: t.screen.dictLoginRequired,
    ownKey: t.screen.dictOwnKeyRequired,
    memberCheckFailed: t.screen.dictMemberCheckFailed,
    timeout: t.screen.dictTimeout,
    busy: t.screen.dictBusy,
    unavailable: t.screen.dictUnavailable,
    connection: t.screen.dictConnection,
    liveStart: t.screen.dictLiveStartFailed,
    interrupted: t.screen.dictInterrupted,
    micDenied: t.screen.dictMicDenied,
    micMissing: t.screen.dictMicMissing,
    micFailed: t.screen.dictMicFailed,
  };

  function speakerLabel(speaker: string, index: number) {
    if (editedSpeakers.has(index)) return speaker;
    if (speaker === UNKNOWN_SPEAKER) return t.screen.dictUnknown;
    if (speaker === UNIDENTIFIED_SPEAKER) return t.screen.dictUnidentified;
    return speaker;
  }

  useEffect(() => {
    let cancelled = false;
    fetchPadiemUser()
      .then((result) => {
        if (cancelled) return;
        setIsAdmin(result.status === 'signed-in' && result.user.isAdmin === true);
        setAdminChecked(true);
      })
      .catch(() => {
        if (cancelled) return;
        setIsAdmin(false);
        setAdminChecked(true);
      });
    return () => { cancelled = true; };
  }, []);

  async function refreshAccounts() {
    setAccountsLoading(true);
    setAccountStatusError('');
    try {
      const response = await fetch('/api/transcribe-accounts', { cache: 'no-store' });
      if (!response.ok) throw new Error('계정 상태를 확인할 수 없습니다.');
      const result = await response.json();
      const available = { '1': result.accounts?.['1'] === true, '2': result.accounts?.['2'] === true };
      setAccountAvailability(available);
      setAccount((previous) => available[previous] ? previous : '1');
    } catch {
      // Fail closed for account 2 when the server cannot verify its configuration.
      setAccountAvailability({ '1': true, '2': false });
      setAccount('1');
      setAccountStatusError('계정 설정을 확인할 수 없어 계정 2를 사용할 수 없습니다.');
    } finally {
      setAccountsLoading(false);
    }
  }

  useEffect(() => { void refreshAccounts(); }, []);
  useEffect(() => { setAttempts(Number(localStorage.getItem(counterKey(account)) || 0)); }, [account]);
  const accountChangeBlocked = live.status !== 'idle' || processing;

  useEffect(() => {
    const source = tab === 'live' ? live.recordedBlob : file;
    if (!source) { setSourceUrl(''); return; }
    const url = URL.createObjectURL(source);
    setSourceUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file, live.recordedBlob, tab]);

  useEffect(() => {
    if (live.status !== 'recording' && live.status !== 'connecting') return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [live.status]);

  const displayedLines = useMemo(() => tab === 'live'
    ? live.lines.map((line) => ({ speaker: LIVE_SPEAKER, text: line.text, start: null, end: null }))
    : lines, [tab, live.lines, lines]);
  const remaining = Math.max(0, DAILY_LIMIT_REFERENCE - attempts);

  // #153: one plain status word in the header for what the page is actually doing.
  const status = processing ? 'processing' : live.status !== 'idle' ? live.status
    : tab === 'file' && requestFailed ? 'error' : 'ready';
  const statusLabel = {
    processing: t.screen.dictProcessing,
    connecting: t.screen.dictConnecting,
    recording: t.screen.dictRecording,
    error: t.screen.dictError,
    ready: t.screen.dictReady,
  }[status];
  const statusTone = status === 'error'
    ? 'border-red-200 bg-red-50 text-red-700'
    : status === 'recording'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : 'border-indigo-100 bg-indigo-50 text-indigo-700';

  /** The tier gate would refuse a transcription right now. */
  function gateProblem(): 'login' | 'ownKey' | null {
    if (!membership.gate) return null;
    if (!membership.signedIn) return 'login';
    const hasKey = !isAdmin && resolveApiKey(loadSettings()) !== '';
    if (membership.access === 'own_key' && !hasKey) return 'ownKey';
    return null;
  }

  function pickFile(candidate: File | null) {
    if (processing || !candidate) return;
    const problem = fileProblem(candidate);
    if (problem) {
      setFile(null);
      setRequestFailed(false);
      setError(problem);
      return;
    }
    setFile(candidate);
    setRequestFailed(false);
    setError(null);
  }

  function openFilePicker() {
    if (processing) return;
    fileInputRef.current?.click();
  }

  async function transcribeFile(audio: File | Blob) {
    if (!audio.size || audio.size > MAX_FILE_BYTES) {
      setError(!audio.size ? 'empty' : 'tooLarge');
      return;
    }
    setProcessing(true);
    setRequestFailed(false);
    setError(null);
    setLines([]);
    setEditedSpeakers(new Set());
    setRawWords([]);
    setFullText('');
    const form = new FormData();
    form.append('audio', audio, audio instanceof File ? audio.name : 'recording.webm');
    form.append('account', account);
    // FormData sets its own boundary, so no Content-Type is added here.
    const keyHeaders = isAdmin ? {} : userKeyOnlyHeaders(loadSettings());
    // This is a browser-local request counter, NOT the service's authoritative quota.
    const updated = Number(localStorage.getItem(counterKey(account)) || 0) + 1;
    localStorage.setItem(counterKey(account), String(updated));
    setAttempts(updated);
    try {
      const response = await aiFetch('/api/transcribe-file', { method: 'POST', headers: keyHeaders, body: form });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        setRequestFailed(true);
        setError(transcribeRequestIssue(response, 'file', (result as { code?: unknown })?.code));
        return;
      }
      const text = String(result?.text || '').trim();
      const words = Array.isArray(result?.words) ? result.words as ApiWord[] : [];
      if (!text && !words.length) {
        setRequestFailed(true);
        setError('fileFailed');
        return;
      }
      setFullText(text);
      setRawWords(words);
      setLines(words.length ? groupWords(words) : text ? [{ speaker: UNKNOWN_SPEAKER, text, start: null, end: null }] : []);
      setTab('file');
    } catch {
      setRequestFailed(true);
      setError('connection');
    } finally {
      setProcessing(false);
    }
  }

  const exportLines = displayedLines;
  const exportTranscript = exportLines.map((line) => `${line.speaker}: ${line.text}`).join('\n\n');
  const exportTimed = exportLines.map((line) =>
    `[${fmt(line.start)} - ${fmt(line.end)}] ${line.speaker}: ${line.text}`).join('\n');
  const exportJson = JSON.stringify({
    source: 'padiem-transcribe',
    timestampPrecision: rawWords.length ? 'word offsets, model output (review required)' : 'not available',
    words: rawWords, editedLines: exportLines, text: fullText,
  }, null, 2);

  const primaryButtonClass = 'inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-full bg-indigo-600 px-5 text-sm font-bold text-white shadow-sm transition-all duration-150 hover:bg-indigo-700 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-indigo-600 disabled:hover:shadow-sm';
  const secondaryButtonClass = 'inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-full border border-indigo-200 bg-white px-4 text-sm font-bold text-indigo-700 transition-all duration-150 hover:border-indigo-300 hover:bg-indigo-50 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-indigo-200 disabled:hover:bg-white';
  const exportButtonClass = 'inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-full border border-indigo-200 bg-white px-4 text-xs font-bold text-indigo-700 transition-all duration-150 hover:border-indigo-300 hover:bg-indigo-50 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-indigo-200 disabled:hover:bg-white';
  const segmentPlayButtonClass = 'inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-full bg-indigo-50 px-3 text-xs font-bold text-indigo-800 tabular-nums transition-colors duration-150 hover:bg-indigo-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-indigo-50';
  const accountButtonClass = 'min-h-11 rounded-full border px-3 text-xs font-bold transition-colors lg:min-h-9 focus-visible:ring-2 focus-visible:ring-indigo-500';

  return (
    <div className="flex h-screen h-[100dvh] flex-col overflow-hidden bg-slate-50 text-slate-900">
      <header className="bg-white/80 backdrop-blur-md px-3 py-1.5 shadow-sm z-40 border-b border-gray-100 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
          <ServiceBrand title={t.header.transcribe} subtitle={t.screen.dictSubtitle} />
          <div className="flex items-center gap-2">
            <LanguageChoice label={t.header.uiLanguage} value={uiLangCode} options={UI_LANGUAGES}
              mobileName={uiLangCode.toUpperCase()} onChange={language => changeLanguage(language.code)} />
            <span data-testid="transcribe-status" role="status"
              className={`rounded-full border px-3 py-1.5 text-xs font-bold ${statusTone}`}>
              {statusLabel}
            </span>
          </div>
        </div>
        <div className="pb-2 lg:w-fit"><ServiceNav active="transcribe" labels={t.header} /></div>
        {showAdmin && (
          <>
            <div lang="ko" dir="ltr" className="flex flex-wrap items-center gap-2 pb-1" role="group" aria-label="받아쓰기 계정 선택">
              <span className="text-xs font-bold text-gray-600">받아쓰기 계정</span>
              {(['1', '2'] as const).map((id) => (
                <button key={id} type="button" aria-pressed={account === id}
                  onClick={() => setAccount(id)}
                  disabled={!accountAvailability[id] || accountChangeBlocked}
                  title={!accountAvailability[id] ? '키가 등록되지 않았습니다' : accountChangeBlocked ? '작업 중에는 계정을 바꿀 수 없습니다.' : '계정 선택'}
                  className={`${accountButtonClass} ${account === id
                    ? 'border-indigo-600 bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-45'
                    : 'border-gray-200 bg-white text-gray-600 hover:border-indigo-300 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-white'}`}>
                  계정 {id}{!accountAvailability[id] ? ' · 미연결' : account === id ? ' · 사용 중' : ''}
                </button>
              ))}
              <button type="button" onClick={() => void refreshAccounts()} disabled={accountsLoading || accountChangeBlocked}
                className={`${accountButtonClass} border-gray-200 bg-white text-gray-600 hover:border-indigo-300 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-45`}>
                {accountsLoading ? '확인 중…' : '연결 상태 확인'}
              </button>
              <span className="text-xs text-gray-600">
                {!accountAvailability['2'] ? '계정 2는 키를 등록한 후 사용할 수 있습니다.' : '키 등록 확인됨 · 실제 사용 가능 여부는 요청 시 확인'}
              </span>
            </div>
            {accountStatusError && <p lang="ko" dir="ltr" role="status" className="text-xs text-amber-700">{accountStatusError}</p>}
          </>
        )}
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 overflow-y-auto px-4 py-6 [overflow-wrap:anywhere] sm:px-6">
        <div className="mb-5">
          <h1 className="break-keep text-2xl font-bold">{t.screen.dictTitle}</h1>
          <p className="mt-1 break-keep text-sm text-slate-600">{t.screen.dictIntro}</p>
        </div>
        <div className={`mb-5 grid grid-cols-1 gap-3 ${showAdmin ? 'sm:grid-cols-2' : ''}`}>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-semibold text-slate-600">{t.screen.dictDuration}</div>
            <div dir="ltr" className="mt-1 text-xl font-bold tabular-nums">{fmt(live.sessionElapsed)} / 10:00</div>
            <div className="mt-1 text-xs text-slate-600">{t.screen.dictElapsed.replace('{time}', fmt(live.elapsed))}</div>
          </div>
          {showAdmin && (
            <div lang="ko" dir="ltr" className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-600">오늘 파일 받아쓰기 시도 · 이 브라우저 기록</div>
              <div className="mt-1 text-xl font-bold tabular-nums">{attempts} / {DAILY_LIMIT_REFERENCE}회</div>
              <div className="mt-1 text-xs text-slate-600">{remaining}회 참고 잔여 · 실제 한도가 아닌 이 브라우저 기록</div>
            </div>
          )}
        </div>

        <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label={t.screen.dictInput}>
          <button type="button" role="tab" aria-selected={tab === 'live'} onClick={() => setTab('live')}
            className={`inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-full px-5 text-sm font-bold shadow-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 ${tab === 'live' ? 'bg-indigo-600 text-white hover:bg-indigo-700' : 'bg-white text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'}`}>{t.screen.dictLiveTab}</button>
          <button type="button" role="tab" aria-selected={tab === 'file'} onClick={() => setTab('file')}
            className={`inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-full px-5 text-sm font-bold shadow-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 ${tab === 'file' ? 'bg-indigo-600 text-white hover:bg-indigo-700' : 'bg-white text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'}`}>{t.screen.dictFileTab}</button>
        </div>

        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          {tab === 'live' ? (
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={() => {
                  if (live.status === 'idle') {
                    const blocked = gateProblem();
                    if (blocked) { refreshNow(); setError(blocked); return; }
                  }
                  if (live.status === 'idle') void live.start(); else live.stop();
                }}
                  disabled={live.status === 'connecting' || !accountUsable}
                  className={primaryButtonClass}>
                  {live.status === 'recording' || live.status === 'error' ? t.screen.dictStop : live.status === 'connecting' ? `${t.screen.dictConnecting}…` : t.screen.dictStart}
                </button>
                {live.recordedBlob && <button type="button" className={secondaryButtonClass} onClick={() => { const url = URL.createObjectURL(live.recordedBlob!); const a = document.createElement('a'); a.href = url; a.download = 'transcribe-recording.webm'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }}>{t.screen.dictSaveRecording}</button>}
                {live.recordedBlob && <button type="button" className={secondaryButtonClass} onClick={() => void transcribeFile(live.recordedBlob!)} disabled={processing}>{t.screen.dictSplit}</button>}
              </div>
              <p className="mt-3 break-keep text-xs text-slate-600">{t.screen.dictLiveHint.replace('{action}', t.screen.dictSplit)}</p>
              {live.error && <p className="mt-2 break-keep text-sm text-red-700" role="alert">{issueText[live.error]}</p>}
              {live.interim && <p dir="auto" className="mt-3 rounded-lg bg-indigo-50 p-3 text-sm text-indigo-800">{live.interim}</p>}
            </div>
          ) : (
            <div data-testid="transcribe-file-panel"
              onDragOver={(e) => { e.preventDefault(); if (!processing) setDragOver(true); }}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); }}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); if (processing) return; pickFile(e.dataTransfer?.files?.[0] || null); }}>
              <input ref={fileInputRef} type="file" accept=".mp3,.wav,.webm,.m4a,audio/*"
                aria-label={t.screen.dictChooseAudio} disabled={processing}
                onChange={(e) => { pickFile(e.target.files?.[0] || null); e.target.value = ''; }}
                className="sr-only" data-testid="transcribe-file-input" />
              {!file ? (
                <button type="button" data-testid="transcribe-dropzone" onClick={openFilePicker} disabled={processing}
                  className={`block w-full rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 ${dragOver ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300 bg-slate-50 hover:border-indigo-400 hover:bg-indigo-50'}`}>
                  <span className="block break-keep text-sm font-bold text-slate-800">{t.screen.dictDrop}</span>
                  <span className="mt-1 block break-keep text-xs text-slate-600">{t.screen.dictFormats}</span>
                  <span className={`${secondaryButtonClass} mt-3`}>{t.screen.dictChoose}</span>
                </button>
              ) : (
                <div data-testid="selected-file" className={`flex flex-wrap items-center gap-3 rounded-2xl border p-4 ${dragOver ? 'border-indigo-400 bg-indigo-50' : 'border-indigo-200 bg-indigo-50/60'}`}>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-bold text-slate-900" data-testid="selected-file-name" dir="auto" title={file.name}>{file.name}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{fmtSize(file.size)}</p>
                  </div>
                  <button type="button" onClick={openFilePicker} disabled={processing} className={secondaryButtonClass}>{t.screen.dictReplace}</button>
                </div>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button type="button" disabled={!file || processing || !accountUsable} onClick={() => {
                  const blocked = gateProblem();
                  if (blocked) { refreshNow(); setError(blocked); return; }
                  if (file) void transcribeFile(file);
                }}
                  className={primaryButtonClass}>
                  {t.screen.dictStart}
                </button>
                {processing && (
                  <span role="status" data-testid="transcribe-processing" className="inline-flex items-center gap-2 break-keep text-sm font-bold text-indigo-800">
                    <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" aria-hidden="true"></span>
                    {t.screen.dictProgress}
                  </span>
                )}
              </div>
            </div>
          )}
          {sourceUrl && (
            <div className="mt-4">
              <audio ref={audioRef} src={sourceUrl} controls className="w-full" />
            </div>
          )}
          {!showAdmin && !accountsLoading && !accountUsable && (
            <p role="status" className="mt-3 break-keep text-sm text-amber-700">{t.screen.dictUnavailable}</p>
          )}
          {error && (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <p role="alert" className="break-keep text-sm font-medium text-red-700">{issueText[error]}</p>
              {error === 'login' && (
                <a href={padiemLoginUrl('/transcribe')}
                  className="inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-full bg-indigo-600 px-4 text-sm font-bold text-white shadow-sm hover:bg-indigo-700">
                  {t.loginModalTitle}
                </a>
              )}
            </div>
          )}
        </section>

        <section className="mt-5 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold">{t.screen.dictResults} {exportLines.length ? t.screen.dictSegmentCount.replace('{count}', String(exportLines.length)) : ''}</h2>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={!exportLines.length} className={exportButtonClass}
                onClick={() => download('transcript-timed.txt', exportTimed)}>{t.screen.dictTimed}</button>
              <button type="button" disabled={!exportLines.length} className={exportButtonClass}
                onClick={() => download('transcript-draft.md', exportLines.map(l => `**${l.speaker}:** ${l.text}`).join('\n\n'), 'text/markdown')}>{t.screen.dictBySpeaker}</button>
              {showAdmin && (
                <button type="button" disabled={!exportLines.length} className={exportButtonClass}
                  onClick={() => download('transcript.json', exportJson, 'application/json')}>JSON</button>
              )}
            </div>
          </div>
          {!exportLines.length && <p className="break-keep rounded-lg bg-slate-50 p-5 text-sm text-slate-600">{t.screen.dictEmptyResults}</p>}
          {tab === 'live' && exportLines.map((line, index) => (
            <div key={live.lines[index]?.id || index} className="mb-3 rounded-lg border border-slate-100 p-3">
              <span className="text-xs font-bold text-indigo-700">{t.screen.dictLiveSpeaker}</span>
              <textarea className="mt-1 block min-h-16 w-full rounded-md border p-2 text-sm" dir="auto" aria-label={t.screen.dictLiveLine.replace('{count}', String(index + 1))}
                value={line.text} onChange={(event) => live.setLines((prev) => prev.map((item, i) => i === index ? { ...item, text: event.target.value } : item))} />
            </div>
          ))}
          {tab === 'file' && lines.map((line, index) => (
            <div key={index} className="mb-3 rounded-lg border border-slate-100 p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <button type="button" dir="ltr" className={segmentPlayButtonClass}
                  disabled={line.start === null || !sourceUrl} onClick={() => { if (audioRef.current && line.start !== null) { audioRef.current.currentTime = line.start; void audioRef.current.play(); } }}>
                  {fmt(line.start)} – {fmt(line.end)} ▶
                </button>
                <input dir="auto" aria-label={t.screen.dictSpeaker.replace('{count}', String(index + 1))} value={speakerLabel(line.speaker, index)}
                  onChange={(e) => {
                    const speaker = e.target.value;
                    setEditedSpeakers(prev => new Set(prev).add(index));
                    setLines(prev => prev.map((item, i) => i === index ? { ...item, speaker } : item));
                  }}
                  className="min-h-11 w-40 max-w-full rounded-full border border-slate-200 px-3 text-xs font-bold sm:min-h-9" />
              </div>
              <textarea dir="auto" aria-label={t.screen.dictSegment.replace('{count}', String(index + 1))} value={line.text}
                onChange={(e) => setLines((prev) => prev.map((item, i) => i === index ? { ...item, text: e.target.value } : item))}
                className="block min-h-16 w-full rounded-md border p-2 text-sm" />
            </div>
          ))}
          <p className="mt-3 break-keep text-xs text-slate-600">{t.screen.dictReview}</p>
        </section>
      </main>
    </div>
  );
}
