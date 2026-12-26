import React, { useEffect, useMemo, useRef, useState } from 'react';
import { TRANSLATIONS, readUiLanguage } from '../constants';
import ServiceNav from './ServiceNav';
import ServiceBrand from './ServiceBrand';
import { useTranscribeRecorder } from '../hooks/useTranscribeRecorder';
import { fetchPadiemUser } from '../utils/padiemSession';

type TranscriptLine = { speaker: string; text: string; start: number | null; end: number | null };
type ApiWord = TranscriptLine;
const DAILY_LIMIT_REFERENCE = 25;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const AUDIO_EXTENSIONS = /\.(mp3|wav|webm|m4a)$/i;
const UNKNOWN_SPEAKER = '말한 사람 모름';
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
function fileProblem(file: File): string {
  if (!isAudioFile(file)) return '소리 파일이 아닙니다. MP3, WAV, WebM, M4A 파일을 골라 주세요.';
  if (!file.size) return '파일이 비어 있습니다. 소리가 담긴 파일을 골라 주세요.';
  if (file.size > MAX_FILE_BYTES) return '파일이 너무 큽니다. 4MB 이하의 소리 파일을 골라 주세요.';
  return '';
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
  const [t] = useState(() => TRANSLATIONS[readUiLanguage()]);
  const [account, setAccount] = useState<'1' | '2'>('1');
  const [accountAvailability, setAccountAvailability] = useState({ '1': true, '2': false });
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [accountStatusError, setAccountStatusError] = useState('');
  // #153: administrator status comes from the server answer (/auth/me). Until that
  // answer arrives, or if it fails, the account controls stay hidden.
  const [adminChecked, setAdminChecked] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const live = useTranscribeRecorder(account);
  const [tab, setTab] = useState<'live' | 'file'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [sourceUrl, setSourceUrl] = useState('');
  const [processing, setProcessing] = useState(false);
  const [requestFailed, setRequestFailed] = useState(false);
  const [error, setError] = useState('');
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [fullText, setFullText] = useState('');
  const [rawWords, setRawWords] = useState<ApiWord[]>([]);
  const [attempts, setAttempts] = useState(() => Number(localStorage.getItem(counterKey('1')) || 0));
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showAdmin = adminChecked && isAdmin;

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
  const statusLabel = processing ? '처리 중'
    : live.status === 'connecting' ? '연결 중'
      : live.status === 'recording' ? '녹음 중'
        : live.status === 'error' || (tab === 'file' && requestFailed) ? '오류'
          : '준비됨';
  const statusTone = statusLabel === '오류'
    ? 'border-red-200 bg-red-50 text-red-700'
    : statusLabel === '녹음 중'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : 'border-indigo-100 bg-indigo-50 text-indigo-700';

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
    setError('');
  }

  function openFilePicker() {
    if (processing) return;
    fileInputRef.current?.click();
  }

  async function transcribeFile(audio: File | Blob) {
    if (!audio.size || audio.size > MAX_FILE_BYTES) {
      setError(!audio.size ? '파일이 비어 있습니다. 소리가 담긴 파일을 골라 주세요.' : '파일이 너무 큽니다. 4MB 이하의 소리 파일을 골라 주세요.');
      return;
    }
    setProcessing(true);
    setRequestFailed(false);
    setError('');
    setLines([]);
    setRawWords([]);
    setFullText('');
    const form = new FormData();
    form.append('audio', audio, audio instanceof File ? audio.name : 'recording.webm');
    form.append('account', account);
    // This is a browser-local request counter, NOT the service's authoritative quota.
    const updated = Number(localStorage.getItem(counterKey(account)) || 0) + 1;
    localStorage.setItem(counterKey(account), String(updated));
    setAttempts(updated);
    try {
      const response = await fetch('/api/transcribe-file', { method: 'POST', body: form });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `받아쓰기 요청 실패 (HTTP ${response.status})`);
      const text = String(result.text || '').trim();
      const words = Array.isArray(result.words) ? result.words as ApiWord[] : [];
      setFullText(text);
      setRawWords(words);
      setLines(words.length ? groupWords(words) : text ? [{ speaker: UNKNOWN_SPEAKER, text, start: null, end: null }] : []);
      setTab('file');
    } catch (e) {
      setRequestFailed(true);
      setError(e instanceof Error ? e.message : '파일 받아쓰기에 실패했습니다.');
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
          <ServiceBrand title={t.header.transcribe} subtitle={t === TRANSLATIONS.ko ? '실시간 AI 음성 기록' : t.subtitle} />
          <span data-testid="transcribe-status" role="status"
            className={`rounded-full border px-3 py-1.5 text-xs font-bold ${statusTone}`}>
            {statusLabel}
          </span>
        </div>
        <div className="pb-2 lg:w-fit"><ServiceNav active="transcribe" labels={t.header} /></div>
        {showAdmin && (
          <>
            <div className="flex flex-wrap items-center gap-2 pb-1" role="group" aria-label="받아쓰기 계정 선택">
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
            {accountStatusError && <p role="status" className="text-xs text-amber-700">{accountStatusError}</p>}
          </>
        )}
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="mb-5">
          <h1 className="break-keep text-2xl font-bold">AI 받아쓰기</h1>
          <p className="mt-1 break-keep text-sm text-slate-600">실시간 받아쓰기 또는 MP3 파일 받아쓰기 · 내용 고치기 · 결과 저장</p>
        </div>
        <div className={`mb-5 grid grid-cols-1 gap-3 ${showAdmin ? 'sm:grid-cols-2' : ''}`}>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-semibold text-slate-600">녹음 시간</div>
            <div className="mt-1 text-xl font-bold tabular-nums">{fmt(live.sessionElapsed)} / 10:00</div>
            <div className="mt-1 text-xs text-slate-600">누적 녹음 {fmt(live.elapsed)}</div>
          </div>
          {showAdmin && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-600">오늘 파일 받아쓰기 시도 · 이 브라우저 기록</div>
              <div className="mt-1 text-xl font-bold tabular-nums">{attempts} / {DAILY_LIMIT_REFERENCE}회</div>
              <div className="mt-1 text-xs text-slate-600">{remaining}회 참고 잔여 · 실제 한도가 아닌 이 브라우저 기록</div>
            </div>
          )}
        </div>

        <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="받아쓰기 입력 방식">
          <button type="button" role="tab" aria-selected={tab === 'live'} onClick={() => setTab('live')}
            className={`inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-full px-5 text-sm font-bold shadow-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 ${tab === 'live' ? 'bg-indigo-600 text-white hover:bg-indigo-700' : 'bg-white text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'}`}>실시간 받아쓰기</button>
          <button type="button" role="tab" aria-selected={tab === 'file'} onClick={() => setTab('file')}
            className={`inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-full px-5 text-sm font-bold shadow-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 ${tab === 'file' ? 'bg-indigo-600 text-white hover:bg-indigo-700' : 'bg-white text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'}`}>파일 받아쓰기</button>
        </div>

        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          {tab === 'live' ? (
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={() => live.status === 'idle' ? void live.start() : live.stop()}
                  disabled={live.status === 'connecting' || !accountAvailability[account]}
                  className={primaryButtonClass}>
                  {live.status === 'recording' || live.status === 'error' ? '녹음 종료 및 저장' : live.status === 'connecting' ? '연결 중…' : '받아쓰기 시작'}
                </button>
                {live.recordedBlob && <button type="button" className={secondaryButtonClass} onClick={() => { const url = URL.createObjectURL(live.recordedBlob!); const a = document.createElement('a'); a.href = url; a.download = 'transcribe-recording.webm'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }}>녹음 파일 저장</button>}
                {live.recordedBlob && <button type="button" className={secondaryButtonClass} onClick={() => void transcribeFile(live.recordedBlob!)} disabled={processing}>말한 사람·시간까지 나누기</button>}
              </div>
              <p className="mt-3 break-keep text-xs text-slate-600">실시간 받아쓰기에는 말한 사람과 시간이 표시되지 않습니다. 녹음을 저장한 뒤 "말한 사람·시간까지 나누기"를 누르면 함께 표시됩니다.</p>
              {live.error && <p className="mt-2 text-sm text-red-700" role="alert">{live.error}</p>}
              {live.interim && <p className="mt-3 rounded-lg bg-indigo-50 p-3 text-sm text-indigo-800">{live.interim}</p>}
            </div>
          ) : (
            <div data-testid="transcribe-file-panel"
              onDragOver={(e) => { e.preventDefault(); if (!processing) setDragOver(true); }}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); }}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); if (processing) return; pickFile(e.dataTransfer?.files?.[0] || null); }}>
              <input ref={fileInputRef} type="file" accept=".mp3,.wav,.webm,.m4a,audio/*"
                aria-label="받아쓰기할 소리 파일 고르기" disabled={processing}
                onChange={(e) => { pickFile(e.target.files?.[0] || null); e.target.value = ''; }}
                className="sr-only" data-testid="transcribe-file-input" />
              {!file ? (
                <button type="button" data-testid="transcribe-dropzone" onClick={openFilePicker} disabled={processing}
                  className={`block w-full rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 ${dragOver ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300 bg-slate-50 hover:border-indigo-400 hover:bg-indigo-50'}`}>
                  <span className="block break-keep text-sm font-bold text-slate-800">여기를 눌러 소리 파일을 고르거나, 파일을 여기로 끌어다 놓으세요</span>
                  <span className="mt-1 block break-keep text-xs text-slate-600">MP3, WAV, WebM, M4A · 4MB 이하</span>
                  <span className={`${secondaryButtonClass} mt-3`}>파일 고르기</span>
                </button>
              ) : (
                <div data-testid="selected-file" className={`flex flex-wrap items-center gap-3 rounded-2xl border p-4 ${dragOver ? 'border-indigo-400 bg-indigo-50' : 'border-indigo-200 bg-indigo-50/60'}`}>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-bold text-slate-900" data-testid="selected-file-name" title={file.name}>{file.name}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{fmtSize(file.size)}</p>
                  </div>
                  <button type="button" onClick={openFilePicker} disabled={processing} className={secondaryButtonClass}>다른 파일 고르기</button>
                </div>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button type="button" disabled={!file || processing || !accountAvailability[account]} onClick={() => file && void transcribeFile(file)}
                  className={primaryButtonClass}>
                  받아쓰기 시작
                </button>
                {processing && (
                  <span role="status" data-testid="transcribe-processing" className="inline-flex items-center gap-2 break-keep text-sm font-bold text-indigo-800">
                    <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" aria-hidden="true"></span>
                    받아 적는 중입니다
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
          {error && <p role="alert" className="mt-3 break-keep text-sm font-medium text-red-700">{error}</p>}
        </section>

        <section className="mt-5 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold">받아쓰기 결과 {exportLines.length ? `(${exportLines.length}구간)` : ''}</h2>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={!exportLines.length} className={exportButtonClass}
                onClick={() => download('transcript-timed.txt', exportTimed)}>시간 넣은 글</button>
              <button type="button" disabled={!exportLines.length} className={exportButtonClass}
                onClick={() => download('transcript-draft.md', exportLines.map(l => `**${l.speaker}:** ${l.text}`).join('\n\n'), 'text/markdown')}>말한 사람별 글</button>
              {showAdmin && (
                <button type="button" disabled={!exportLines.length} className={exportButtonClass}
                  onClick={() => download('transcript.json', exportJson, 'application/json')}>JSON</button>
              )}
            </div>
          </div>
          {!exportLines.length && <p className="break-keep rounded-lg bg-slate-50 p-5 text-sm text-slate-600">마이크로 받아쓰기를 시작하거나 파일을 올리면 결과가 표시됩니다.</p>}
          {tab === 'live' && exportLines.map((line, index) => (
            <div key={live.lines[index]?.id || index} className="mb-3 rounded-lg border border-slate-100 p-3">
              <span className="text-xs font-bold text-indigo-700">{line.speaker}</span>
              <textarea className="mt-1 block min-h-16 w-full rounded-md border p-2 text-sm" aria-label={`실시간 받아쓰기 ${index + 1}`}
                value={line.text} onChange={(event) => live.setLines((prev) => prev.map((item, i) => i === index ? { ...item, text: event.target.value } : item))} />
            </div>
          ))}
          {tab === 'file' && lines.map((line, index) => (
            <div key={index} className="mb-3 rounded-lg border border-slate-100 p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <button type="button" className={segmentPlayButtonClass}
                  disabled={line.start === null || !sourceUrl} onClick={() => { if (audioRef.current && line.start !== null) { audioRef.current.currentTime = line.start; void audioRef.current.play(); } }}>
                  {fmt(line.start)} – {fmt(line.end)} ▶
                </button>
                <input aria-label={`말한 사람 ${index + 1}`} value={line.speaker}
                  onChange={(e) => setLines((prev) => prev.map((item, i) => i === index ? { ...item, speaker: e.target.value } : item))}
                  className="min-h-11 w-40 max-w-full rounded-full border border-slate-200 px-3 text-xs font-bold sm:min-h-9" />
              </div>
              <textarea aria-label={`받아쓰기 구간 ${index + 1}`} value={line.text}
                onChange={(e) => setLines((prev) => prev.map((item, i) => i === index ? { ...item, text: e.target.value } : item))}
                className="block min-h-16 w-full rounded-md border p-2 text-sm" />
            </div>
          ))}
          <p className="mt-3 break-keep text-xs text-slate-600">AI가 받아 적은 글이라 틀린 곳이 있을 수 있습니다. 중요한 내용은 소리를 들으며 확인하세요.</p>
        </section>
      </main>
    </div>
  );
}