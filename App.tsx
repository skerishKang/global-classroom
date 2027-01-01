import React, { useState, useEffect, useRef, useCallback, useLayoutEffect, useMemo } from 'react';
import { clearSessions } from './utils/localStorage';
import { loadSettings, persistSettings } from './utils/settingsStorage';
import { loadAnswerAutoExpand, saveAnswerAutoExpand } from './utils/answerAutoExpand';
import { getCachedAudioBase64, setCachedAudioBase64, clearCachedAudio } from './utils/idbAudioCache';
import {
  backupToDrive,
  exportToDocs,
  listDriveSessions,
  restoreDriveSession,
  listCourses,
  createCourseWork
} from './utils/googleWorkspace';
import { downloadTranscriptLocally } from './utils/fileExport';
import { Language, ConnectionStatus, VoiceOption, ConversationItem, ConversationSession, VisionResult, GlossaryEntry } from './types';
import {
  SUPPORTED_LANGUAGES,
  MODEL_VISION,
  MODEL_TTS,
  DEFAULT_TRANSLATION_MODEL,
  TRANSLATIONS,
  VOICE_OPTIONS,
  GOOGLE_CLIENT_ID,
  GOOGLE_SCOPES,
  UI_LANG_KEY,
  readUiLanguage,
  applyUiLanguage,
  HISTORY_RENDER_STEP
} from './constants';
import { decodeAudioData, base64ToUint8Array, arrayBufferToBase64 } from './utils/audioUtils';
import { MAX_ANSWER_CONTEXT_TURNS, resolveAnswerLanguage } from './utils/interviewAnswer';
import { retry } from './utils/retry';
import Visualizer from './components/Visualizer';
import CameraView from './components/CameraView';
import { ConversationConfirmation } from './components/ConversationConfirmation';
import InterviewImageInput from './components/InterviewImageInput';
import AdminPanelModal from './components/AdminPanelModal';
import NotebookLMGuide from './components/NotebookLMGuide';
import LoginModal from './components/LoginModal';
import HistoryModal from './components/HistoryModal';
import SettingsModal from './components/SettingsModal';
import ClassroomModal from './components/ClassroomModal';
import ExportResultSurface from './components/ExportResultSurface';
import VisionNotificationModal from './components/VisionNotificationModal';
import SummaryModal, { type SummaryModalStatus } from './components/SummaryModal';
import { apiUsageLimit } from './utils/speechIssue';
import { hasAnyApiKey } from './utils/apiKey';
import { summaryConversationKey } from './utils/summaryFormat';
import { appendVisionRowToSession, buildVisionRow } from './utils/visionRow';
import { decideAfterEdit, RetranslateGate } from './utils/editRetranslate';
import { cleanSessionTitle } from './utils/sessionRename';
import { isBlankSession, visibleSessions } from './utils/emptySessions';
import { takePendingRoom } from './utils/pendingRoom';
import { useSessionMetadata } from './hooks/useSessionMetadata';
import AppHeader from './components/AppHeader';
import TranscribePage from './components/TranscribePage';
import LanguageSelector from './components/LanguageSelector';
import ConversationList from './components/ConversationList';
import BottomControls from './components/BottomControls';
import VisionToastSystem from './components/VisionToastSystem';
import ToastSystem from './components/ToastSystem';
import LiveSharingModal from './components/LiveSharingModal';


import { useAuth } from './hooks/useAuth';
import { useMembership } from './hooks/useMembership';
import { useConversationHistory, type MergeUndo } from './hooks/useConversationHistory';
import { useGeminiLive } from './hooks/useGeminiLive';
import { useInterviewLive, type LiveTranslationUpdate } from './hooks/useInterviewLive';
import { reportInterviewIssue, type InterviewIssue } from './utils/interviewIssue';
import { useExport } from './hooks/useExport';
import { useVision } from './hooks/useVision';
import { useAudioPlayer } from './hooks/useAudioPlayer';
import { useStorage } from './hooks/useStorage';
import { useTranslationService } from './hooks/useTranslationService';
import { useToast } from './hooks/useToast';
import { useLiveSharing } from './hooks/useLiveSharing';
import { AppSettings, VisionNotification, TranslationVariant } from './types';
import {
  detectSourceLanguageHeuristic,
  formatTargetBadge,
  getTargetsForSource,
  normalizeInterviewTargets,
  normalizeLanguageCode,
  parsePairRules,
  pickActiveTarget,
  pickInitialActiveTarget,
  type InterviewLanguagePolicy,
} from './utils/interviewLanguageRouting';

import {
  MicIcon,
  MicOffIcon,
  CameraIcon,
  ArrowRightIcon,
  SpeakerIcon,
  PlayAllIcon,
  GlobeIcon,
  ExportIcon,
  BellIcon,
  DocsIcon,
  DriveIcon,
  ClassroomIcon,
  NotebookLMIcon,
  GoogleLogo,
  CopyIcon,
  SparklesIcon
} from './components/Icons';

const INTERVIEW_FINAL_TRANSLATION_GRACE_MS = 900;

export default function App() {
  const pathname = typeof window === 'undefined' ? '/' : window.location.pathname;
  if (pathname === '/transcribe') return <TranscribePage />;
  const interviewModeRequested = pathname === '/interview' ||
    (pathname === '/' && new URLSearchParams(window.location.search).get('mode') === 'interview');
  return <ClassroomApp interviewMode={interviewModeRequested} />;
}

function ClassroomApp({ interviewMode }: { interviewMode: boolean }) {
  // --- UI Translation State ---
  const [langInput, setLangInput] = useState<Language>(SUPPORTED_LANGUAGES[0]); // Default: Auto
  // Interview mode never defaults to Vietnamese: its output is a target set
  // ({ko, en} by default) and the detected source is excluded from it.
  const [langOutput, setLangOutput] = useState<Language>(() => (
    interviewMode
      ? (SUPPORTED_LANGUAGES.find(l => l.code === 'en') || SUPPORTED_LANGUAGES[1])
      : (SUPPORTED_LANGUAGES.find(l => l.code === 'vi') || SUPPORTED_LANGUAGES[1])
  ));
  const [isAutoPlay, setIsAutoPlay] = useState(false);
  // #126: general-mode auto-scroll follow defaults ON (isScrollLocked=false).
  // The bottom button remains the explicit master switch: locked = never
  // follow; unlocked + user scrolls up = temporarily paused.
  const [isScrollLocked, setIsScrollLocked] = useState(false);
  // #152: whether the visible text-input row is open (BottomControls owns the
  // persisted state; the app mirrors it only to pad the conversation list).
  const [isTextInputOpen, setIsTextInputOpen] = useState(false);
  // #130: interview focus mode (UI-hide only, never persisted; starts off).
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState<VoiceOption>(VOICE_OPTIONS[0]);

  // --- UI Display State ---
  const [confirmation, setConfirmation] = useState<'new' | 'clear' | 'logout' | null>(null);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [isInterviewImageOpen, setIsInterviewImageOpen] = useState(false);
  const interviewImageSubmitRef = useRef<((text: string, kind?: 'text' | 'image') => void) | null>(null);
  const [isAdminPanelOpen, setIsAdminPanelOpen] = useState(false);

  // --- Custom Hooks ---
  const {
    user,
    accessToken,
    isAdmin,
    isAuthReady,
    isLoginModalOpen,
    setIsLoginModalOpen,
    isProfileMenuOpen,
    setIsProfileMenuOpen,
    authNoticeCode,
    startLogin,
    requestLogin,
    connectGoogle,
    handleLogout,
  } = useAuth(() => enqueueToast(t.dialogs.googlePreparing, 'info'));
  const { membership, refreshIfStale, refreshNow, checked: membershipChecked } = useMembership({ authReady: isAuthReady, user });

  const { toasts, enqueueToast, dismissToast } = useToast();

  // #194: an empty conversation is kept while the microphone is live.
  const speakingRef = useRef(false);
  const {
    history,
    setHistory,
    historyRenderLimit,
    setHistoryRenderLimit,
    sessions,
    setSessions,
    currentSessionId,
    setCurrentSessionId,
    isSessionsReady,
    isOutputOnly,
    setIsOutputOnly,
    handleMergeWithAbove,
    handleMergeWithBelow,
    handleUndoMerge,
    handleSplitItem,
    handleSaveEdit,
    handleClearSessions,
    loadSession,
    deleteSession,
    renameConversation,
    handleNewConversation
  } = useConversationHistory({
    // Surface local-history write failures as an error toast (#39).
    // The callback only runs after a failed save, by which point `uiLangCode`
    // (declared below) is initialized.
    onSaveFailure: (reason) => {
      const message = reason === 'quota' ? t.screen.storageFull : t.screen.storageFailed;
      enqueueToast(message, 'error');
    },
    isSpeaking: () => speakingRef.current,
  });

  // #194: the conversation that is open right now (for rows that arrive late).
  const currentSessionIdRef = useRef(currentSessionId);
  currentSessionIdRef.current = currentSessionId;

  // --- UI Settings ---
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());

  const [uiLangCode, setUiLangCode] = useState<string>(readUiLanguage);
  useLayoutEffect(() => applyUiLanguage(uiLangCode), [uiLangCode]);


  const [interviewGlossaryText, setInterviewGlossaryText] = useState<string>(() => {
    try {
      return localStorage.getItem('global-classroom-interview-glossary-v1') || '';
    } catch {
      return '';
    }
  });

  const interviewGlossary = useMemo<GlossaryEntry[]>(() => (
    interviewGlossaryText
      .split(/\r?\n/)
      .map((line) => {
        const parts = line.split(/\s*(?:=>|→|=)\s*/, 2);
        return parts.length === 2
          ? { source: parts[0].trim(), target: parts[1].trim() }
          : null;
      })
      .filter((entry): entry is GlossaryEntry => Boolean(entry?.source && entry?.target))
      .slice(0, 100)
  ), [interviewGlossaryText]);

  const interviewGlossaryTerms = useMemo(
    () => Array.from(new Set(interviewGlossary.flatMap((entry) => [entry.source, entry.target]))),
    [interviewGlossary],
  );

  useEffect(() => {
    try {
      localStorage.setItem('global-classroom-interview-glossary-v1', interviewGlossaryText);
    } catch {
      // localStorage may be unavailable in privacy modes.
    }
  }, [interviewGlossaryText]);

  const [interviewPairRulesText, setInterviewPairRulesText] = useState<string>(() => {
    try {
      return localStorage.getItem('global-classroom-interview-pair-rules-v1') || '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('global-classroom-interview-pair-rules-v1', interviewPairRulesText);
    } catch {
      // localStorage may be unavailable in privacy modes.
    }
  }, [interviewPairRulesText]);

  // --- Suggested-answer auto-expand (#126): persisted locally, default off ---
  const [answerAutoExpand, setAnswerAutoExpand] = useState<boolean>(() => loadAnswerAutoExpand());
  const handleAnswerAutoExpandChange = useCallback((value: boolean) => {
    setAnswerAutoExpand(value);
    saveAnswerAutoExpand(value);
  }, []);

  // --- Interview language policy: one selected target set, source excluded ---
  const interviewTargets = useMemo<string[]>(() => normalizeInterviewTargets(
    Array.isArray(settings.interviewTargets)
      ? settings.interviewTargets.filter((code): code is string => typeof code === 'string')
      : []
  ), [settings.interviewTargets]);

  const interviewPairRules = useMemo(
    () => parsePairRules(interviewPairRulesText),
    [interviewPairRulesText]
  );

  const interviewPolicy = useMemo<InterviewLanguagePolicy>(
    () => ({ targets: interviewTargets, pairRules: interviewPairRules }),
    [interviewTargets, interviewPairRules]
  );

  const handleInterviewTargetsChange = useCallback((next: string[]) => {
    // Interview mode needs at least two targets so either side of a detected
    // conversation still has somewhere to translate.
    setSettings((prev) => ({
      ...prev,
      interviewTargets: normalizeInterviewTargets(next),
    }));
  }, []);

  // --- UI Language Sync removed at user request ---

  // --- Translation Helpers ---
  const t = TRANSLATIONS[uiLangCode] || TRANSLATIONS['ko'];
  // The refused-key notice is shown once per burst of failing requests.
  const keyNoticeRef = useRef('');
  const blockedNoticeRef = useRef('');
  const settingsFocusRef = useRef(0);
  const [settingsFocusRequest, setSettingsFocusRequest] = useState(0);

  /** What the tier gate would refuse right now (only when the gate is on). */
  const gateBlockedReason = (): 'login' | 'ownkey' | null => {
    if (!membership.gate) return null;
    if (!membership.signedIn) return 'login';
    if (membership.access === 'own_key') {
      const hasKey = hasAnyApiKey(settings);
      if (!hasKey) return 'ownkey';
    }
    return null;
  };

  const showBlockedNotice = (reason: 'login' | 'ownkey' | 'tiercheck') => {
    const text = reason === 'login' ? t.dialogs.tierLoginRequired
      : reason === 'ownkey' ? t.dialogs.tierOwnKeyRequired : t.dialogs.tierCheckFailed;
    refreshNow();
    if (blockedNoticeRef.current === reason) return;
    blockedNoticeRef.current = reason;
    const action = reason === 'login'
      ? { label: t.loginModalTitle, onClick: () => startLogin() }
      : reason === 'ownkey'
        ? { label: t.dialogs.settingsOpen, onClick: () => { settingsFocusRef.current += 1; setSettingsFocusRequest(settingsFocusRef.current); setIsSettingsModalOpen(true); } }
        : undefined;
    enqueueToast(text, 'warning', 6000, action);
    window.setTimeout(() => { if (blockedNoticeRef.current === reason) blockedNoticeRef.current = ''; }, 6000);
  };

  // --- Custom Service: Translation & API ---
  const {
    postApi,
    translateText,
    translateSentence,
    translateToTargets,
    generateInterviewAnswer,
    translateAnswerToTarget
  } = useTranslationService({
    settings,
    history,
    setHistory,
    isAutoPlay,
    playTTS: (text, id, target) => playTTS(text, id, false, target),
    MODEL_TRANSLATE: settings.translationModel || DEFAULT_TRANSLATION_MODEL,
    onQuotaExhausted: limit => {
      if (limit === 'key') {
        // One refused key usually fails several requests at once; show it once.
        if (keyNoticeRef.current === t.screen.speechUserKeyRejected) return;
        keyNoticeRef.current = t.screen.speechUserKeyRejected;
        enqueueToast(t.screen.speechUserKeyRejected, 'warning', 6000);
        window.setTimeout(() => { keyNoticeRef.current = ''; }, 6000);
        return;
      }
      if (limit === 'login' || limit === 'ownkey' || limit === 'tiercheck') {
        showBlockedNotice(limit);
        return;
      }
      enqueueToast(limit === 'trial' ? t.screen.speechTranslationTrialLimit : t.screen.speechUsageLimit, 'warning', 6000);
    }
  });

  // #84: initialise metadata after Interview Live so its requests can be
  // suspended while the microphone is connecting or streaming.

  // --- Live Sharing ---
  const [received, setReceived] = useState<{ id: string; text: string; lang: string }[]>([]);
  const [readBlocked, setReadBlocked] = useState(false);
  const onLiveMessageReceived = useCallback((text: string, lang: string) => {
    const id = crypto.randomUUID();
    setHistory(prev => [...prev, {
      id, original: text, translated: '', receivedLive: true, isTranslating: false, timestamp: Date.now(),
    }]);
    setReceived(prev => [...prev, { id, text, lang }]);
  }, [setHistory]);

  // Stop through the normal drain. The old callbacks keep this object, not
  // the next speaker's permission, even if approval arrives before a render.
  const [speechId, setSpeechId] = useState(0);
  const [hardStopId, setHardStopId] = useState(0);
  const speechOwner = useMemo(() => ({
    currentSessionId,
    hardStopId,
  }), [currentSessionId, hardStopId]);
  const currentOwner = useRef<typeof speechOwner | null>(speechOwner);
  useLayoutEffect(() => {
    currentOwner.current = speechOwner;
    return () => {
      currentOwner.current = null;
    };
  }, [speechOwner]);

  const speech = useMemo(() => ({
    owner: speechOwner,
    revoked: false,
    partial: '',
    saved: '',
    settled: false,
    separateDrain: false,
  }), [speechId, speechOwner]);
  const {
    roomId,
    isHost,
    roomStatus,
    micRestricted,
    handRaiseStatus,
    pendingHandRaises,
    createRoom,
    joinRoom,
    isCurrentVisit,
    canStartMic,
    broadcastMessage,
    leaveRoom,
    toggleMicRestriction,
    raiseHand,
    lowerHand,
    approveHandRaise,
    denyHandRaise,
    localStream,
    remoteStreams,
    isVideoOn,
    startWebRTC,
    stopWebRTC,
    connection,
    cancelEntry,
  } = useLiveSharing({
    user,
    onMessageReceived: onLiveMessageReceived,
    onMicRevoked: () => {
      speech.revoked = true;
      // The browser fallback has no live analyser or separate tail callback.
      speech.separateDrain = stopping && Boolean(analyser);
    },
    onEntered: () => {
      setSpeechId((id: number) => id + 1);
      // An already running recognizer still belongs to the previous visit.
      if (isMicOn || status === ConnectionStatus.CONNECTING) stopMicHard();
      // Switching sessions avoids erasing the previous one through auto-save.
      if (history.length) handleNewConversation();
      setCurrentTurnText('');
      setEditingItemId(null);
      setReadBlocked(false);
      setReceived([]);
    },
    onIssue: issue => enqueueToast(issue === 'video' ? t.screen.shareVideoFailed
      : issue === 'limited' ? t.screen.shareLimited : t.screen.shareActionFailed, 'warning'),
  });

  // Show originals immediately. Wait for the existing tier check before
  // sending even a language-detection request for an incoming sentence.
  const liveBlock = !user ? 'login' : gateBlockedReason();
  const liveReadBlock = user && !membership.confirmed ? 'tiercheck' : liveBlock;
  const readNotice = readBlocked ? liveReadBlock : null;
  useEffect(() => {
    if (!received.length) return;
    if (roomStatus === 'idle') {
      setReceived([]);
      return;
    }
    if (user && !membershipChecked) return;
    setReceived([]);
    setReadBlocked(!!liveReadBlock);
    if (liveReadBlock) return;
    const ids = new Set(received.map(item => item.id));
    setHistory(prev => prev.map(item => ids.has(item.id) ? { ...item, isTranslating: true } : item));
    for (const { text, id, lang } of received) {
      const source = SUPPORTED_LANGUAGES.find(l => l.code === lang) || SUPPORTED_LANGUAGES[1];
      void translateText(text, id, source, langOutput);
    }
  }, [received, roomStatus, user, membershipChecked, liveReadBlock, langOutput, setHistory, translateText]);

  const leaveAndLogout = async () => {
    try {
      await leaveRoom();
      await handleLogout();
    } catch {
      // Keep the host signed in so the room can reconnect and be ended again.
      enqueueToast(t.screen.shareActionFailed, 'warning');
    }
  };

  // The browser recognizer may stop without a final event. Preserve its
  // caption using the same original-only protection as received room rows.
  const drainingSpeech = useRef<typeof speech | null>(null);
  const savePrivateTail = useCallback((text: string, turn: 'tail' | 'recovery' = 'tail') => {
    if (!text.trim()) return;
    const id = speech.saved;
    if (id && turn === 'tail') {
      setHistory((rows: ConversationItem[]) => rows.map(row =>
        row.id === id ? { ...row, original: text } : row
      ));
      return;
    }
    const item: ConversationItem = {
      id: crypto.randomUUID(),
      original: text,
      translated: '',
      isTranslating: false,
      receivedLive: true,
      timestamp: Date.now(),
    };
    if (turn === 'tail') speech.saved = item.id;
    setHistory((rows: ConversationItem[]) => {
      const index = turn === 'recovery' && id
        ? rows.findIndex(row => row.id === id)
        : -1;
      if (index < 0) return [...rows, item];
      return [...rows.slice(0, index), item, ...rows.slice(index)];
    });
  }, [speech, setHistory]);

  // Until the server accepts a student's final, keep it original-only. A
  // hidden restriction or an ended visit must not trigger a translation later.
  const recordFinal = useCallback((text: string) => {
    const student = roomStatus === 'joined' && !!user;
    const id = crypto.randomUUID();
    const item: ConversationItem = {
      id, original: text, translated: '', isTranslating: !student,
      ...(student && { receivedLive: true }),
      timestamp: Date.now(),
    };
    setHistory((prev: ConversationItem[]) => [...prev, item]);
    if (!student) {
      translateText(text, id, langInput, langOutput);
      if (roomStatus === 'hosting') broadcastMessage(text, langInput.code);
      return;
    }
    if (micRestricted && handRaiseStatus !== 'approved') return;
    broadcastMessage(text, langInput.code, () => {
      if (!isCurrentVisit() || currentOwner.current !== speechOwner) return;
      setHistory((prev: ConversationItem[]) => prev.map(row => row.id === id
        ? { ...row, receivedLive: false, isTranslating: true } : row));
      translateText(text, id, langInput, langOutput);
    });
  }, [roomStatus, user, setHistory, translateText, langInput, langOutput, broadcastMessage,
    micRestricted, handRaiseStatus, isCurrentVisit, speechOwner]);

  // Gemini Props Helpers
  // Only the stop callback captures the revoked render. A recovery already
  // in flight still calls the callback from when the mic was active.
  const draining = speech.revoked;
  const onTranscriptReceived = useCallback((text: string, isFinal: boolean) => {
    if (!isCurrentVisit() || speech.owner !== currentOwner.current) return;
    if (speech.revoked) {
      if (!isFinal) return;
      if (speech.separateDrain && !draining) {
        savePrivateTail(text, 'recovery');
      } else if (!speech.settled) {
        speech.settled = true;
        savePrivateTail(text);
      }
      return;
    }
    speech.partial = isFinal ? '' : text;
    if (isFinal) {
      // The finalized row becomes the source of truth; never leave the previous
      // interim caption rendered beside it.
      setCurrentTurnText('');
      recordFinal(text);
    } else {
      setCurrentTurnText(text);
    }
  }, [
    isCurrentVisit, speech, draining, savePrivateTail, recordFinal,
  ]);

  const onAudioReceived = useCallback((base64: string) => {
    // Gemini Live handles internal playback now
  }, []);

  const {
    status,
    isMicOn,
    errorMessage,
    analyser,
    isRecordingOriginal,
    connectToGemini,
    toggleMic,
    stopMicHard,
    cleanupAudio,
    playPCM,
    stopPCM,
    ensureAudioContext,
    setErrorMessage
  } = useGeminiLive({
    t,
    langInput,
    onTranscriptReceived,
    onAudioReceived,
    postApi,
    settings
  });

  const [currentTurnText, setCurrentTurnText] = useState('');
  const stopConversationMic = useCallback(() => {
    // Invalidate both the active mic and any older drain before stopping.
    currentOwner.current = null;
    drainingSpeech.current = null;
    setHardStopId((id: number) => id + 1);
    setCurrentTurnText('');
    stopMicHard();
  }, [stopMicHard]);

  // --- Custom Service: Audio & TTS ---
  const {
    playTTS,
    stopTTS,
    playAll,
    handleDownloadSessionAudio
  } = useAudioPlayer({
    history,
    setHistory,
    selectedVoice,
    settings,
    postApi,
    playPCM,
    stopPCM,
    MODEL_TTS,
    notify: enqueueToast,
    t,
    outputLanguageCode: langOutput.code,
  });
  // Leaving the screen stops anything being read aloud.
  useEffect(() => () => { stopTTS(); stopMicHard(); }, [stopTTS, stopMicHard]);

  // 자동 읽기 토글 시 오디오 컨텍스트를 즉시 깨워서 브라우저 자동재생 차단을 회피
  const handleToggleAutoPlay = useCallback(async () => {
    try {
      await ensureAudioContext();
    } catch (e) {
      console.warn('ensureAudioContext 실패', e);
    }
    setIsAutoPlay(prev => !prev);
  }, [ensureAudioContext]);

  const {
    exportMenuMode,
    setExportMenuMode,
    isExporting,
    isClassroomModalOpen,
    setIsClassroomModalOpen,
    isNotebookLMGuideOpen,
    setIsNotebookLMGuideOpen,
    courses,
    isLoadingCourses,
    exportResult,
    setExportResult,
    handleExport,
    handleSubmitCourseWork
  } = useExport({
    accessToken: user ? accessToken : null,
    history,
    selectedVoice,
    uiLangCode,
    t,
    enqueueToast,
    settings,
    // #194: only a name the user chose rides along; an automatic title does not.
    sessionTitle: (() => {
      const current = sessions.find(session => session.id === currentSessionId);
      return current?.titleUserSet ? current.title : undefined;
    })(),
  });

  // --- Custom Service: Vision & Storage ---
  const {
    visionNotifications,
    setVisionNotifications,
    activeVisionNotificationId,
    setActiveVisionNotificationId,
    visionToastIds,
    handleVisionCaptured,
    openVisionNotification,
    dismissVisionToast
  } = useVision({
    postApi, langInput, langOutput, MODEL_VISION, interviewMode, sessionId: currentSessionId,
    onExtractedText: (text) => interviewImageSubmitRef.current?.(text, 'image'),
    // #194: the reading becomes a row in the conversation it was taken in.
    onVisionRow: ({ sessionId, notificationId, result }) => {
      const row = buildVisionRow(result, notificationId);
      if (!row || !sessionId) return;
      if (sessionId === currentSessionIdRef.current) {
        setHistory(prev => [...prev, row]);
      } else {
        // A conversation deleted in the meantime is not recreated.
        setSessions(prev => appendVisionRowToSession(prev, sessionId, row));
      }
    },
  });

  const {
    driveSessions,
    isLoadingDriveSessions,
    selectedDriveSessionId,
    setSelectedDriveSessionId,
    isRestoringDriveSession,
    driveRestoreMessage,
    setDriveRestoreMessage,
    isHistoryModalOpen,
    setIsHistoryModalOpen,
    selectedLocalSessionId,
    setSelectedLocalSessionId,
    handleOpenHistory,
    handleRestoreFromDrive
  } = useStorage({
    t,
    accessToken,
    setHistory: (restored: React.SetStateAction<ConversationItem[]>) => {
      stopConversationMic();
      setHistory(restored);
    },
    setCurrentSessionId,
    enqueueToast,
  });

  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  // Every way of opening the settings window asks the gate again when stale.
  useEffect(() => { if (isSettingsModalOpen) refreshIfStale(); }, [isSettingsModalOpen, refreshIfStale]);
  const [isNotificationMenuOpen, setIsNotificationMenuOpen] = useState(false);
  const [isSummaryModalOpen, setIsSummaryModalOpen] = useState(false);
  const [isLiveModalOpen, setIsLiveModalOpen] = useState(false);
  const [liveJoinPrefill, setLiveJoinPrefill] = useState('');
  // #151: the summary is cached in memory only, keyed by conversation content,
  // session identity and UI language. The open window stays bound to the key of
  // the conversation it was requested for: history moving on while it is open
  // never re-requests and never resets the view, and a late answer for that
  // bound key is still shown instead of being thrown away.
  const [summaryView, setSummaryView] = useState<{
    key: string;
    status: SummaryModalStatus;
    text: string;
    errorMessage: string;
  } | null>(null);
  const summaryCacheRef = useRef<{ key: string; text: string } | null>(null);
  const summaryInFlightRef = useRef<{ key: string; seq: number } | null>(null);
  const summarySeqRef = useRef(0);

  const stopping = status === ConnectionStatus.CONNECTED || status === ConnectionStatus.CONNECTING;
  // A processing error can change the status while the device is still live.
  const lastStop = useRef(toggleMic);
  useLayoutEffect(() => {
    if (stopping) lastStop.current = toggleMic;
    if (!speech.revoked || speech.owner !== currentOwner.current) return;
    drainingSpeech.current = speech;
    if (stopping || isMicOn) {
      if (!speech.settled) savePrivateTail(speech.partial);
      setCurrentTurnText('');
      lastStop.current();
      enqueueToast(t.screen.shareMicRevoked, 'info');
    }
    setSpeechId((id: number) => id + 1);
  });

  // Reconnecting or failing to send an end request does not end the visit.
  const wasInRoom = useRef(false);
  useLayoutEffect(() => {
    const inRoom = roomStatus !== 'idle';
    if (wasInRoom.current && !inRoom) {
      stopMicHard();
      setSpeechId((id: number) => id + 1);
      setCurrentTurnText('');
    }
    wasInRoom.current = inRoom;
  }, [roomStatus, stopMicHard]);

  const [interviewLivePreview, setInterviewLivePreview] = useState('');
  const [interviewLiveError, setInterviewLiveError] = useState<InterviewIssue | ''>('');
  const [interviewLiveWarning, setInterviewLiveWarning] = useState<InterviewIssue | ''>('');
  const historyRef = useRef<HTMLDivElement>(null);
  const pendingHistoryExpandRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null);
  const langInputRef = useRef(langInput);
  const langOutputRef = useRef(langOutput);
  const isLangAutoRef = useRef(false);
  const interviewLivePreviewRef = useRef('');
  // The translation currently displayed for the utterance in progress.
  const interviewActiveTargetRef = useRef<string>('');
  // Live translation is keyed by the utterance it belongs to, so a delayed
  // completion can only ever land on the row that produced it.
  const interviewUtteranceIdRef = useRef<string | null>(null);
  const interviewRowIdsRef = useRef<Set<string>>(new Set());
  const interviewPreviewByUtteranceRef = useRef<Map<string, Map<string, string>>>(new Map());
  const interviewFinalByUtteranceRef = useRef<Map<string, Map<string, string>>>(new Map());
  // Per-utterance routing: which selected targets this utterance may produce.
  // The detected source language is removed from the selected set.
  const interviewTargetsByUtteranceRef = useRef<Map<string, readonly string[]>>(new Map());
  const interviewPolicyRef = useRef(interviewPolicy);
  interviewPolicyRef.current = interviewPolicy;
  // The target the user last picked manually (#63): new utterances default to
  // it while it is still a selected target and not the source language.
  const preferredInterviewTargetRef = useRef<string>('');
  // Bounded recent interview context for the answer assist (#62): a few
  // finalized interviewer utterances, oldest first.
  const recentInterviewUtterancesRef = useRef<string[]>([]);

  const interviewEnglish = SUPPORTED_LANGUAGES.find((language) => language.code === 'en') || SUPPORTED_LANGUAGES[1];
  const interviewAuto = SUPPORTED_LANGUAGES.find((language) => language.code === 'auto') || SUPPORTED_LANGUAGES[0];

  useEffect(() => {
    if (!interviewMode) return;
    setLangInput(interviewAuto);
    setLangOutput(interviewEnglish);
    setIsOutputOnly(false);
    setIsScrollLocked(false);
    setIsFocusMode(false);
    setCurrentTurnText('');
    setInterviewLivePreview('');
    interviewLivePreviewRef.current = '';
    interviewUtteranceIdRef.current = null;
    interviewRowIdsRef.current = new Set();
    interviewPreviewByUtteranceRef.current = new Map();
    interviewFinalByUtteranceRef.current = new Map();
    interviewTargetsByUtteranceRef.current = new Map();
    interviewActiveTargetRef.current = '';
    setInterviewLiveError('');
    setInterviewLiveWarning('');
  }, [interviewMode, interviewAuto, interviewEnglish]);

  // #130: desktop Esc exits focus mode (never while a modal owns Esc first).
  useEffect(() => {
    if (!interviewMode || !isFocusMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (isSettingsModalOpen || isHistoryModalOpen || isSummaryModalOpen || isLiveModalOpen || isCameraOpen) return;
      setIsFocusMode(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [interviewMode, isFocusMode, isSettingsModalOpen, isHistoryModalOpen, isSummaryModalOpen, isLiveModalOpen, isCameraOpen]);

  const onInterviewUtteranceStart = useCallback((utteranceId: string) => {
    interviewUtteranceIdRef.current = utteranceId;
    // The source language is unknown until the first transcript arrives, so
    // every selected target may produce until then.
    interviewTargetsByUtteranceRef.current.set(utteranceId, interviewPolicyRef.current.targets);
    interviewActiveTargetRef.current = pickInitialActiveTarget('', interviewPolicyRef.current.targets, preferredInterviewTargetRef.current);
    interviewLivePreviewRef.current = '';
    setInterviewLivePreview('');
  }, []);

  const onInterviewFinalTranscript = useCallback((
    text: string,
    utteranceId: string,
    detectedLanguageCode?: string,
    speakerHint?: 'me' | 'counterpart'
  ) => {
    const normalized = text.trim();
    if (!normalized) return;

    // Real language identity: the transcriber's language code when it provides
    // one, the script heuristic otherwise. Region tags are canonicalized to the
    // base language (ko-KR -> ko) before the policy compares anything.
    const sourceLanguage = normalizeLanguageCode(
      detectedLanguageCode && detectedLanguageCode !== 'auto'
        ? detectedLanguageCode
        : detectSourceLanguageHeuristic(normalized)
    );
    const allowedTargets = getTargetsForSource(sourceLanguage, interviewPolicyRef.current);
    const activeTarget = pickInitialActiveTarget(sourceLanguage, allowedTargets, preferredInterviewTargetRef.current);

    const settled = interviewFinalByUtteranceRef.current.get(utteranceId);
    const previewed = interviewPreviewByUtteranceRef.current.get(utteranceId);
    interviewPreviewByUtteranceRef.current.delete(utteranceId);

    const translations: Record<string, TranslationVariant> = {};
    for (const target of allowedTargets) {
      const liveText = settled?.get(target) || previewed?.get(target) || '';
      if (liveText) {
        translations[target] = { text: liveText, kind: 'live', stale: false, updatedAt: Date.now() };
      }
    }

    // Live Translate is a low-latency preview, not the final-translation
    // authority. Only a completed Live target suppresses the normal translate
    // fallback; an interim preview can stay visible while the missing final is
    // resolved through /api/translate.
    const missingFinalTargetsAtBoundary = allowedTargets.filter((target) => !settled?.get(target)?.trim());

    // Snapshot earlier turns before the current one joins the context.
    const recentContext = recentInterviewUtterancesRef.current.slice(-MAX_ANSWER_CONTEXT_TURNS);
    recentInterviewUtterancesRef.current.push(normalized);
    if (recentInterviewUtterancesRef.current.length > MAX_ANSWER_CONTEXT_TURNS * 2) {
      recentInterviewUtterancesRef.current.splice(
        0,
        recentInterviewUtterancesRef.current.length - MAX_ANSWER_CONTEXT_TURNS * 2,
      );
    }

    const newItem: ConversationItem = {
      id: utteranceId || crypto.randomUUID(),
      original: normalized,
      originalRaw: normalized,
      translated: (activeTarget && translations[activeTarget]?.text) || '',
      isTranslating: missingFinalTargetsAtBoundary.length > 0,
      sourceKind: 'voice',
      speakerHint,
      sourceLanguage,
      translations,
      activeTarget: activeTarget || '',
      translationKind: 'live',
      translationStale: false,
      timestamp: Date.now(),
    };

setHistory((prev) => [...prev, newItem]);
    interviewRowIdsRef.current.add(newItem.id);
    interviewTargetsByUtteranceRef.current.delete(utteranceId);

    // #70: the suggested answer follows the finalized transcript/source
    // language so it is immediately speakable. Its translation is generated
    // automatically into this row's active question-translation target.
    const answerLanguage = resolveAnswerLanguage(activeTarget, interviewPolicyRef.current.targets, sourceLanguage);
    const answerLanguageName = SUPPORTED_LANGUAGES.find((language) => language.code === answerLanguage)?.name || answerLanguage;
    void generateInterviewAnswer(normalized, newItem.id, recentContext, answerLanguage, {
      answerLanguageName,
      sourceLanguage,
      answerTranslationTarget: activeTarget,
    });

    if (missingFinalTargetsAtBoundary.length > 0) {
      // Keep an entry present only while this row is inside the final grace
      // window. This lets late Live finals suppress fallback without allowing
      // very-late callbacks to recreate per-utterance bookkeeping indefinitely.
      if (!interviewFinalByUtteranceRef.current.has(utteranceId)) {
        interviewFinalByUtteranceRef.current.set(utteranceId, new Map());
      }
      window.setTimeout(() => {
        if (!interviewRowIdsRef.current.has(newItem.id)) {
          interviewFinalByUtteranceRef.current.delete(utteranceId);
          return;
        }

        const latestSettled = interviewFinalByUtteranceRef.current.get(utteranceId);
        const missingFinalTargets = allowedTargets.filter((target) => !latestSettled?.get(target)?.trim());
        interviewFinalByUtteranceRef.current.delete(utteranceId);

        if (missingFinalTargets.length === 0) {
          setHistory((prev) => prev.map((item) =>
            item.id === newItem.id ? { ...item, isTranslating: false } : item
          ));
          return;
        }

        const sourceLang = SUPPORTED_LANGUAGES.find((language) => language.code === sourceLanguage) || interviewAuto;
        const finalPolicy: InterviewLanguagePolicy = {
          targets: missingFinalTargets,
          pairRules: interviewPolicyRef.current.pairRules,
        };
        void translateToTargets(
          normalized,
          newItem.id,
          sourceLang,
          finalPolicy,
          interviewGlossary,
          sourceLanguage,
          preferredInterviewTargetRef.current,
        );
      }, INTERVIEW_FINAL_TRANSLATION_GRACE_MS);
    } else {
      interviewFinalByUtteranceRef.current.delete(utteranceId);
    }

    setCurrentTurnText('');
  }, [interviewAuto, interviewGlossary, setHistory, translateToTargets, generateInterviewAnswer]);

  const onInterviewInterimTranscript = useCallback((text: string) => {
    const sourceLanguage = detectSourceLanguageHeuristic(text);
    const allowedTargets = getTargetsForSource(sourceLanguage, interviewPolicyRef.current);
    const nextActiveTarget = pickInitialActiveTarget(sourceLanguage, allowedTargets, preferredInterviewTargetRef.current);
    if (nextActiveTarget !== interviewActiveTargetRef.current) {
      // A language switch starts a different translation stream; drop the
      // previews that belong to the abandoned target.
      interviewLivePreviewRef.current = '';
      interviewPreviewByUtteranceRef.current = new Map();
      setInterviewLivePreview('');
    }
    interviewActiveTargetRef.current = nextActiveTarget;
    const utteranceId = interviewUtteranceIdRef.current;
    if (utteranceId) {
      interviewTargetsByUtteranceRef.current.set(utteranceId, allowedTargets);
    }
    setCurrentTurnText(text);
  }, []);

  const onInterviewLiveTranslation = useCallback(({ utteranceId, target, text, isFinal }: LiveTranslationUpdate) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    if (isFinal) {
      const rowAlreadyExists = interviewRowIdsRef.current.has(utteranceId);
      const finalGracePending = interviewFinalByUtteranceRef.current.has(utteranceId);
      if (!rowAlreadyExists || finalGracePending) {
        const settled = interviewFinalByUtteranceRef.current.get(utteranceId) || new Map<string, string>();
        settled.set(target, trimmed);
        interviewFinalByUtteranceRef.current.set(utteranceId, settled);
      }
    }

    // The row already exists: the translation of a frozen utterance may keep
    // streaming in, and it can only ever touch its own row.
    if (interviewRowIdsRef.current.has(utteranceId)) {
      setHistory((prev) => prev.map((item) => {
        if (item.id !== utteranceId || item.translationKind !== 'live') return item;
        // The source language never becomes a translation of itself.
        if (item.sourceLanguage && target === item.sourceLanguage) return item;
        const translations: Record<string, TranslationVariant> = {
          ...(item.translations || {}),
          [target]: { text: trimmed, kind: 'live', stale: false, updatedAt: Date.now() },
        };
        const activeTarget = pickActiveTarget(Object.keys(translations), item.activeTarget);
        return {
          ...item,
          translations,
          activeTarget,
          translated: (activeTarget && translations[activeTarget]?.text) || item.translated,
          translationStale: false,
        };
      }));
      return;
    }

    // Before the row exists the utterance's routed targets decide what lands.
    const allowedTargets = interviewTargetsByUtteranceRef.current.get(utteranceId);
    if (allowedTargets && !allowedTargets.includes(target)) return;

    if (isFinal) {
      // The translation may settle before its transcript row is created.
      if (utteranceId === interviewUtteranceIdRef.current && target === interviewActiveTargetRef.current) {
        interviewLivePreviewRef.current = '';
        setInterviewLivePreview('');
      }
      return;
    }

    if (utteranceId !== interviewUtteranceIdRef.current) return;
    const previews = interviewPreviewByUtteranceRef.current.get(utteranceId) || new Map<string, string>();
    previews.set(target, trimmed);
    interviewPreviewByUtteranceRef.current.set(utteranceId, previews);
    if (target !== interviewActiveTargetRef.current) return;
    interviewLivePreviewRef.current = trimmed;
    setInterviewLivePreview(trimmed);
  }, [setHistory]);

  const {
    status: interviewLiveStatus,
    start: startInterviewLive,
    stop: stopInterviewLive,
  } = useInterviewLive({
    onInterimTranscript: onInterviewInterimTranscript,
    onFinalTranscript: onInterviewFinalTranscript,
    onUtteranceStart: onInterviewUtteranceStart,
    onLiveTranslation: onInterviewLiveTranslation,
    translationTargets: interviewTargets,
    glossaryTerms: interviewGlossaryTerms,
    // Fallback transcribers (browser/Groq) report no language code; reuse the
    // text path's detector so voice routing uses one authoritative source.
    detectLanguage: async (text: string) => {
      try {
        const detected = await postApi<{ code?: string }>('detect-language', { text });
        return typeof detected?.code === 'string' ? detected.code : undefined;
      } catch (detectionError) {
        reportInterviewIssue(detectionError);
        return undefined;
      }
    },
    onWarning: (_context, issue) => {
      if (issue) setInterviewLiveWarning(issue);
    },
    onFatalError: setInterviewLiveError,
    // #116: classroom 설정과 같은 음성 입력 소스를 면접 모드도 공유한다.
    audioInputMode: settings.audioInputMode,
    apiKeySettings: settings,
  });

  const { metadataActiveId, metadataErrors, metadataDone, metadataTotal } = useSessionMetadata({
    sessions,
    setSessions,
    currentSessionId,
    isSessionsReady,
    postApi,
    suspended: (roomStatus !== 'idle' && !!liveBlock) || interviewMode && (interviewLiveStatus === 'connecting' || interviewLiveStatus === 'live'),
  });

  useEffect(() => {
    if (interviewMode && interviewLiveWarning) enqueueToast(t.dialogs[interviewLiveWarning], 'warning');
  }, [interviewMode, interviewLiveWarning, enqueueToast, t]);

  const interviewConnectionStatus =
    interviewLiveStatus === 'connecting'
      ? ConnectionStatus.CONNECTING
      : interviewLiveStatus === 'live'
        ? ConnectionStatus.CONNECTED
        : interviewLiveStatus === 'error'
          ? ConnectionStatus.ERROR
          : ConnectionStatus.DISCONNECTED;

  const toggleInterviewMic = useCallback(() => {
    if (interviewLiveStatus !== 'live' && interviewLiveStatus !== 'connecting') {
      const blocked = gateBlockedReason();
      if (blocked) { showBlockedNotice(blocked); return; }
    }
    if (interviewLiveStatus === 'live' || interviewLiveStatus === 'connecting') {
      stopInterviewLive();
      // Mic stop invalidates every pending utterance: outstanding translation
      // callbacks must not repopulate a conversation the user just cleared.
      interviewUtteranceIdRef.current = null;
      interviewRowIdsRef.current = new Set();
      interviewPreviewByUtteranceRef.current = new Map();
      interviewFinalByUtteranceRef.current = new Map();
      interviewTargetsByUtteranceRef.current = new Map();
      interviewActiveTargetRef.current = '';
      interviewLivePreviewRef.current = '';
      setCurrentTurnText('');
      setInterviewLivePreview('');
      return;
    }

    // A failed session still owns the start guard. Release it before a user retry.
    if (interviewLiveStatus === 'error') stopInterviewLive();
    setInterviewLiveError('');
    setInterviewLiveWarning('');
    void startInterviewLive().catch((liveError) => {
      setInterviewLiveError(reportInterviewIssue(liveError));
    });
  }, [interviewLiveStatus, startInterviewLive, stopInterviewLive]);

  useEffect(() => {
    if (!interviewMode) {
      stopInterviewLive();
    }
  }, [interviewMode, stopInterviewLive]);

  const effectiveStatus = interviewMode ? interviewConnectionStatus : isMicOn ? ConnectionStatus.CONNECTED : status;
  const effectiveIsMicOn = interviewMode ? interviewLiveStatus === 'live' : isMicOn;
  // #194: while the microphone is running, a blank conversation is never dropped.
  speakingRef.current = effectiveIsMicOn || effectiveStatus === ConnectionStatus.CONNECTING;
  const effectiveAnalyser = interviewMode ? null : analyser;
  const effectiveToggleMic = interviewMode ? toggleInterviewMic : isMicOn && !stopping ? lastStop.current : toggleMic;
  const effectiveConnect = interviewMode ? toggleInterviewMic : connectToGemini;
  const gatedToggleMic = useCallback(() => {
    if (!effectiveIsMicOn && effectiveStatus !== ConnectionStatus.CONNECTING && effectiveStatus !== ConnectionStatus.CONNECTED) {
      if (!interviewMode && !canStartMic()) return;
      const blocked = gateBlockedReason();
      if (blocked) { showBlockedNotice(blocked); return; }
    }
    effectiveToggleMic();
    // Starting settles any outstanding normal drain synchronously. Late
    // browser-recognition events must no longer replace that private row.
    if (drainingSpeech.current) drainingSpeech.current.settled = true;
  }, [effectiveIsMicOn, effectiveStatus, effectiveToggleMic, interviewMode, canStartMic, membership, settings, t]);
  const gatedConnect = useCallback(() => {
    if (!interviewMode && !canStartMic()) return;
    const blocked = gateBlockedReason();
    if (blocked) { showBlockedNotice(blocked); return; }
    void effectiveConnect();
    if (drainingSpeech.current) drainingSpeech.current.settled = true;
  }, [effectiveConnect, interviewMode, canStartMic, membership, settings, t]);
  const gatedCamera = useCallback((open: boolean) => {
    if (open) {
      const blocked = gateBlockedReason();
      if (blocked) { showBlockedNotice(blocked); return; }
    }
    setIsCameraOpen(open);
  }, [membership, settings, t]);
  const issueText = (issue: InterviewIssue | ''): string => {
    if (!issue) return '';
    if (issue === 'interviewLoginRequired') return t.dialogs.tierLoginRequired;
    if (issue === 'interviewOwnKeyRequired') return t.dialogs.tierOwnKeyRequired;
    if (issue === 'interviewMemberCheckFailed') return t.dialogs.tierCheckFailed;
    return t.dialogs[issue];
  };
  const effectiveErrorMessage = interviewMode ? issueText(interviewLiveError) : errorMessage;

  const handleInterviewTextSubmit = useCallback((text: string, kind: 'text' | 'image' = 'text') => {
    const normalized = text.trim();
    if (!normalized) return;
    // #78: typed/pasted Interview turns must use the same answer pipeline as
    // finalized speech. The previous text path only translated, so no answer
    // request (or accordion) could ever appear for an entered question.
    const sourceLanguage = detectSourceLanguageHeuristic(normalized);
    const allowedTargets = getTargetsForSource(sourceLanguage, interviewPolicyRef.current);
    const activeTarget = pickInitialActiveTarget(
      sourceLanguage, allowedTargets, preferredInterviewTargetRef.current,
    );
    const recentContext = recentInterviewUtterancesRef.current.slice(-MAX_ANSWER_CONTEXT_TURNS);
    recentInterviewUtterancesRef.current.push(normalized);
    if (recentInterviewUtterancesRef.current.length > MAX_ANSWER_CONTEXT_TURNS * 2) {
      recentInterviewUtterancesRef.current.splice(
        0, recentInterviewUtterancesRef.current.length - MAX_ANSWER_CONTEXT_TURNS * 2,
      );
    }

    const newItem: ConversationItem = {
      id: crypto.randomUUID(),
      original: normalized,
      originalRaw: normalized,
      translated: '',
      isTranslating: allowedTargets.length > 0,
      sourceKind: kind,
      sourceLanguage,
      activeTarget: activeTarget || '',
      translationKind: 'manual',
      translationStale: false,
      timestamp: Date.now(),
    };
    setHistory((prev) => [...prev, newItem]);

    // Translation and answer generation run independently and stay bound to
    // this row. Hidden/collapsed answers continue processing and caching.
    void translateToTargets(
      normalized, newItem.id, interviewAuto, interviewPolicyRef.current,
      interviewGlossary, sourceLanguage, preferredInterviewTargetRef.current,
    );
    const answerLanguage = resolveAnswerLanguage(
      activeTarget, interviewPolicyRef.current.targets, sourceLanguage,
    );
    const answerLanguageName = SUPPORTED_LANGUAGES.find(
      (language) => language.code === answerLanguage,
    )?.name || answerLanguage;
    void generateInterviewAnswer(normalized, newItem.id, recentContext, answerLanguage, {
      answerLanguageName,
      sourceLanguage,
      answerTranslationTarget: activeTarget,
    });
  }, [interviewAuto, interviewGlossary, setHistory, translateToTargets, generateInterviewAnswer]);
  interviewImageSubmitRef.current = handleInterviewTextSubmit;

  const handleInterviewRetranslate = useCallback((item: ConversationItem) => {
    setHistory((prev) => prev.map((entry) =>
      entry.id === item.id
        ? { ...entry, isTranslating: true }
        : entry
    ));
    const sourceLanguage = item.sourceLanguage
      ? (SUPPORTED_LANGUAGES.find((language) => language.code === item.sourceLanguage) || interviewAuto)
      : interviewAuto;
    const activeTarget = item.activeTarget && item.translations?.[item.activeTarget]
      ? item.activeTarget
      : '';
    const retranslatePolicy = activeTarget
      ? { ...interviewPolicyRef.current, targets: [activeTarget] }
      : interviewPolicyRef.current;
    void translateToTargets(
      item.original,
      item.id,
      sourceLanguage,
      retranslatePolicy,
      interviewGlossary,
      item.sourceLanguage,
      preferredInterviewTargetRef.current
    );
  }, [interviewAuto, interviewGlossary, setHistory, translateToTargets]);

  const handleInterviewSelectTarget = useCallback((itemId: string, target: string) => {
    // A manual tab selection becomes the preferred default for future rows (#63).
    preferredInterviewTargetRef.current = target;
    setHistory((prev) => prev.map((item) => {
      if (item.id !== itemId) return item;
      const variant = item.translations?.[target];
      if (!variant) return item;
      return {
        ...item,
        activeTarget: target,
        translated: variant.text,
        translationKind: variant.kind || 'manual',
        translationStale: Boolean(variant.stale),
        updatedAt: Date.now(),
      };
    }));
    void translateAnswerToTarget(itemId, target);
  }, [setHistory, translateAnswerToTarget]);

  // --- Editing State ---
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editingField, setEditingField] = useState<'original' | 'translated' | 'both'>('both');
  const [editOriginalText, setEditOriginalText] = useState('');
  const [editTranslatedText, setEditTranslatedText] = useState('');

  const startEditing = useCallback((item: ConversationItem, field: 'original' | 'translated' | 'both' = 'both') => {
    setEditingItemId(item.id);
    setEditingField(field);
    setEditOriginalText(item.original);
    setEditTranslatedText(item.translated);
  }, []);

  // #194: only the newest retranslation of a row may write its translation.
  const retranslateGate = useRef(new RetranslateGate());

  const retranslateRow = useCallback(async (id: string, text: string) => {
    if (!text.trim()) return;
    const blocked = gateBlockedReason();
    if (blocked) {
      // No permission: ask nothing, keep the old translation and show the existing notice.
      showBlockedNotice(blocked);
      return;
    }
    const version = retranslateGate.current.begin(id);
    // The answer belongs to the conversation it was asked in, even after moving to another one.
    const sessionId = currentSessionIdRef.current;
    const updateRow = (change: (item: ConversationItem) => ConversationItem) => {
      const apply = (items: ConversationItem[]) => items.map(item => item.id === id ? change(item) : item);
      if (sessionId === currentSessionIdRef.current) setHistory(apply);
      else setSessions(prev => prev.map(session => session.id === sessionId ? { ...session, items: apply(session.items || []) } : session));
    };
    updateRow(item => ({ ...item, isTranslating: true }));
    try {
      const result = await translateSentence(text, langInput, langOutput);
      if (!retranslateGate.current.isCurrent(id, version)) return;
      updateRow(item => ({
        ...item,
        translated: result.text,
        activeTarget: result.targetCode,
        isTranslating: false,
        translationStale: false,
        translationKind: 'live',
        translationManual: false,
      }));
    } catch (error) {
      if (!retranslateGate.current.isCurrent(id, version)) return;
      const limit = apiUsageLimit(error);
      if (limit === 'login' || limit === 'ownkey' || limit === 'tiercheck') showBlockedNotice(limit);
      else if (limit) enqueueToast(limit === 'trial' ? t.screen.speechTranslationTrialLimit : t.screen.speechUsageLimit, 'warning', 6000);
      // The old translation and the marker stay, so [retranslate] is still offered.
      updateRow(item => ({ ...item, isTranslating: false }));
    } finally {
      retranslateGate.current.finish(id, version);
    }
  }, [enqueueToast, gateBlockedReason, langInput, langOutput, setHistory, setSessions, showBlockedNotice, t, translateSentence]);

  const handleClassroomRetranslate = useCallback((item: ConversationItem) => {
    void retranslateRow(item.id, item.original);
  }, [retranslateRow]);

  const handleSaveEditAction = useCallback((id: string) => {
    const before = history.find(item => item.id === id);
    // Interview rows keep their own save and retranslation rules.
    const decision = before && !interviewMode
      ? decideAfterEdit({
        originalBefore: before.original,
        translatedBefore: before.translated,
        originalAfter: editOriginalText,
        translatedAfter: editTranslatedText,
        translationManual: before.translationManual,
      })
      : 'none';
    // A save that changed the row wins over an answer that is still on its way.
    const overtaken = !interviewMode && before
      && (before.original !== editOriginalText || before.translated !== editTranslatedText)
      && retranslateGate.current.cancel(id);
    handleSaveEdit(id, editOriginalText, editTranslatedText, !interviewMode);
    if (overtaken) setHistory(prev => prev.map(item => item.id === id ? { ...item, isTranslating: false } : item));
    setEditingItemId(null);
    setEditingField('both');
    // Nothing changed → no request. A hand-written translation keeps the marker and
    // the [retranslate] button instead of being replaced.
    if (decision === 'auto') void retranslateRow(id, editOriginalText);
  }, [editOriginalText, editTranslatedText, handleSaveEdit, history, interviewMode, retranslateRow, setHistory]);

  // #154: copy announces success/failure in the app's own toast, and a merge offers
  // an inline "되돌리기" that only ever touches the conversation it happened in.
  const copyToClipboard = (text: string) => {
    const done = () => {
      if (!interviewMode) enqueueToast(t.cardCopyDone, 'success');
    };
    const failed = (err?: unknown) => {
      if (err) console.error('Failed to copy text: ', err);
      if (!interviewMode) enqueueToast(t.cardCopyFailed, 'error');
    };
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        failed();
        return;
      }
      navigator.clipboard.writeText(text).then(done).catch(failed);
    } catch (err) {
      failed(err);
    }
  };

  const liveForUndoRef = useRef({ sessionId: currentSessionId, history, editingItemId });
  liveForUndoRef.current = { sessionId: currentSessionId, history, editingItemId };
  const finishMerge = useCallback((result: MergeUndo | null) => {
    if (!result) return;
    // Merging copies the first row. If only the second came from a room, carry
    // its protection forward too, using the same replacement for undo.
    const protect = !result.merged.receivedLive && result.items[1].receivedLive;
    const undo = protect ? { ...result, merged: { ...result.merged, receivedLive: true } } : result;
    if (protect) setHistory((rows: ConversationItem[]) => rows.map(row => row === result.merged ? undo.merged : row));
    if (interviewMode) return;
    enqueueToast(t.cardMerged, 'success', 8000, {
      label: t.cardUndo,
      onClick: () => {
        const live = liveForUndoRef.current;
        if (live.sessionId !== undo.sessionId) {
          enqueueToast(t.cardUndoUnavailable, 'info');
          return;
        }
        if (live.editingItemId === undo.merged.id || !live.history.includes(undo.merged)) {
          enqueueToast(t.cardUndoChanged, 'info');
          return;
        }
        handleUndoMerge(undo);
      },
    });
  }, [enqueueToast, handleUndoMerge, interviewMode, setHistory, t]);
  const mergeWithAboveAndNotify = useCallback((id: string) => {
    finishMerge(handleMergeWithAbove(id));
  }, [handleMergeWithAbove, finishMerge]);
  const mergeWithBelowAndNotify = useCallback((id: string) => {
    finishMerge(handleMergeWithBelow(id));
  }, [handleMergeWithBelow, finishMerge]);

  const handleSwapLanguages = useCallback(() => {
    const prevInput = langInputRef.current;
    const prevOutput = langOutputRef.current;

    // If input is 'auto', we swap output to input, but what becomes output?
    // User probably wants to reverse the current flow.
    // If input was 'auto', and output was 'ko', swapping means input='ko' and output='en' (fallback)
    // or just swap them directly if input isn't 'auto'.
    if (prevInput.code === 'auto') {
      setLangInput(prevOutput);
      const fallbackTo = prevOutput.code === 'ko' ? SUPPORTED_LANGUAGES.find(l => l.code === 'en')! : SUPPORTED_LANGUAGES.find(l => l.code === 'ko')!;
      setLangOutput(fallbackTo);
    } else {
      setLangInput(prevOutput);
      setLangOutput(prevInput);
    }
  }, []);

  const profileMenuRef = useRef<HTMLDivElement>(null);
  const notificationMenuRef = useRef<HTMLDivElement>(null);

  const unreadVisionCount = visionNotifications.filter((n) => !n.isRead).length;

  const handleLoadMoreHistory = () => {
    const nextLimit = Math.min(historyRenderLimit + HISTORY_RENDER_STEP, history.length);
    if (nextLimit === historyRenderLimit) return;
    if (historyRef.current) {
      pendingHistoryExpandRef.current = {
        prevScrollHeight: historyRef.current.scrollHeight,
        prevScrollTop: historyRef.current.scrollTop,
      };
    }
    setHistoryRenderLimit(nextLimit);
  };

  const handleNewConversationAction = useCallback(() => {
    stopTTS();
    // #194: a blank conversation is not replaced by another blank one; it keeps being used.
    const open = sessions.find(session => session.id === currentSessionId);
    if (history.length === 0 && (!open || isBlankSession(open))) {
      stopConversationMic();
      return;
    }
    if (history.length === 0) {
      stopConversationMic();
      handleNewConversation();
      return;
    }

    setConfirmation('new');
  }, [currentSessionId, history, handleNewConversation, sessions, stopConversationMic, stopTTS]);

  const acceptConfirmation = () => {
    setConfirmation(null);
    if (confirmation === 'logout') {
      void leaveAndLogout();
      return;
    }
    if (confirmation === 'clear') {
      stopConversationMic();
      void clearCachedAudio();
      handleClearSessions();
      return;
    }
    if (confirmation !== 'new') return;

    stopConversationMic();
    stopTTS();
    // The saving logic is already handled by the auto-sync in useConversationHistory
    handleNewConversation();
    setLangInput(SUPPORTED_LANGUAGES[0]); // Reset to Auto
    // Interview mode keeps its automatic selected-target routing, so a new
    // conversation must never reset the output to one fixed language.
    setLangOutput(interviewMode
      ? (SUPPORTED_LANGUAGES.find(l => l.code === 'en') || SUPPORTED_LANGUAGES[1])
      : (SUPPORTED_LANGUAGES.find(l => l.code === 'vi') || SUPPORTED_LANGUAGES[1]));
    enqueueToast(t.interviewUi.started, 'success');
  };

  const startSummaryRequest = (key: string, force = false) => {
    if (!force) {
      const cached = summaryCacheRef.current;
      if (cached && cached.key === key) {
        setSummaryView({ key, status: 'success', text: cached.text, errorMessage: '' });
        return;
      }
      const inFlight = summaryInFlightRef.current;
      if (inFlight && inFlight.key === key) {
        setSummaryView((prev) => (prev && prev.key === key && prev.status === 'loading'
          ? prev
          : { key, status: 'loading', text: '', errorMessage: '' }));
        return;
      }
    }

    const seq = summarySeqRef.current + 1;
    summarySeqRef.current = seq;
    summaryInFlightRef.current = { key, seq };
    const historyText = history.map(h => `${h.original}\n${h.translated}`).join('\n\n');
    const lang = uiLangCode;
    setSummaryView({ key, status: 'loading', text: '', errorMessage: '' });

    void (async () => {
      try {
        const data = await postApi<{ summary: string }>('summarize', { history: historyText, lang });
        const text = typeof data?.summary === 'string' ? data.summary.trim() : '';
        if (!text) throw new Error('empty summary');
        if (summarySeqRef.current !== seq) return;
        summaryCacheRef.current = { key, text };
        // Shown only while the window is still bound to this conversation: a
        // late answer arrives after the conversation moved on, and that is fine.
        setSummaryView((prev) => (prev && prev.key === key
          ? { key, status: 'success', text, errorMessage: '' }
          : prev));
      } catch (e) {
        if (summarySeqRef.current !== seq) return;
        const limit = apiUsageLimit(e);
        const errorMessage = limit === 'trial' ? t.dialogs.interviewTrialLimit
          : limit === 'rate' ? t.screen.speechUsageLimit
            : limit === 'login' ? t.dialogs.tierLoginRequired
              : limit === 'ownkey' ? t.dialogs.tierOwnKeyRequired
                : limit === 'tiercheck' ? t.dialogs.tierCheckFailed : '';
        setSummaryView((prev) => (prev && prev.key === key
          ? { key, status: 'error', text: '', errorMessage }
          : prev));
      } finally {
        if (summaryInFlightRef.current?.seq === seq) summaryInFlightRef.current = null;
      }
    })();
  };

  const handleSummarize = () => {
    if (history.length < 2) {
      enqueueToast(t.dialogs.summaryTooShort, 'info');
      return;
    }
    setIsSummaryModalOpen(true);
    startSummaryRequest(summaryConversationKey(currentSessionId, uiLangCode, history));
  };

  // "다시 요약" and "다시 시도" always summarize the conversation as it is the
  // moment the button is pressed.
  const handleRegenerateSummary = () => {
    startSummaryRequest(summaryConversationKey(currentSessionId, uiLangCode, history), true);
  };

  const handleOpenSettingsAction = () => {
    setIsProfileMenuOpen(false);
    refreshIfStale();
    setIsSettingsModalOpen(true);
  };

  const handleClearLocalSessionsAction = () => {
    setConfirmation('clear');
  };

  const handleLoadSessionFromLocal = () => {
    if (!selectedLocalSessionId) return;
    const target = sessions.find(s => s.id === selectedLocalSessionId);
    if (target) {
      stopConversationMic();
      loadSession(target);
      setIsHistoryModalOpen(false);
    }
  };

  useEffect(() => {
    langInputRef.current = langInput;
  }, [langInput]);

  useEffect(() => {
    langOutputRef.current = langOutput;
  }, [langOutput]);

  // UI Effects
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target as Node)) {
        setIsProfileMenuOpen(false);
      }
      if (notificationMenuRef.current && !notificationMenuRef.current.contains(event.target as Node)) {
        setIsNotificationMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [setIsProfileMenuOpen, setIsNotificationMenuOpen, profileMenuRef, notificationMenuRef]);

  // Personal API keys are credentials: persist to this browser's localStorage
  // only. Never write or read them via a remote user profile (#32).
  useEffect(() => {
    try {
      persistSettings(settings);
    } catch { }
  }, [settings]);

  useEffect(() => {
    if (!isAdmin) {
      setIsAdminPanelOpen(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    setHistoryRenderLimit(200);
  }, [currentSessionId, setHistoryRenderLimit]);

  // #126: scroll-follow for BOTH modes lives in ConversationList via
  // useScrollFollow (pause on scroll-up, resume within 64px of the bottom,
  // "Latest" button). General mode's master switch is `!isScrollLocked`
  // (default on); interview mode always follows. The previous unconditional
  // jump-to-bottom effect is removed because it fought the reading position.

  useLayoutEffect(() => {
    if (!pendingHistoryExpandRef.current || !historyRef.current) return;
    const { prevScrollHeight, prevScrollTop } = pendingHistoryExpandRef.current;
    pendingHistoryExpandRef.current = null;
    const delta = historyRef.current.scrollHeight - prevScrollHeight;
    historyRef.current.scrollTop = prevScrollTop + delta;
  }, [historyRenderLimit]);

  // #130: focus mode hides header/service tabs/tools + language card by
  // unmounting them (UI-hide only; no Fullscreen API). Conversation list,
  // bottom controls, and the interview composer stay mounted.
  const interviewChromeHidden = interviewMode && isFocusMode;
  const inlineNotice = interviewMode && !history.length && !isLoginModalOpen && !isHistoryModalOpen && !isCameraOpen;
  const notices = (
    <ToastSystem
      inline={inlineNotice}
      closeLabel={t.summaryClose}
      toasts={toasts}
      onDismiss={dismissToast}
      cardInset={interviewMode || !history.length ? undefined : isTextInputOpen ? 'input' : 'controls'}
    />
  );

  return (
    <div className="flex flex-col h-screen h-[100dvh] bg-slate-50 font-sans text-gray-900 overflow-hidden">
      {!interviewChromeHidden && (
      <AppHeader
        user={user}
        accessToken={accessToken}
        isAdmin={isAdmin}
        handleLogout={async () => {
          if (isHost) setConfirmation('logout');
          else await leaveAndLogout();
        }}
        isProfileMenuOpen={isProfileMenuOpen}
        setIsProfileMenuOpen={setIsProfileMenuOpen}
        setIsHistoryModalOpen={(open: boolean) => { if (open) stopTTS(); setIsHistoryModalOpen(open); }}
        setIsSettingsModalOpen={setIsSettingsModalOpen}
        setIsAdminPanelOpen={setIsAdminPanelOpen}
        requestLogin={requestLogin}
        setIsLiveModalOpen={(open: boolean) => {
          // #194: a room number kept across sign-in is offered once when the window opens.
          if (open) setLiveJoinPrefill(takePendingRoom() ?? '');
          setIsLiveModalOpen(open);
        }}
        roomStatus={roomStatus}
        selectedVoice={selectedVoice}
        setSelectedVoice={setSelectedVoice}
        isOutputOnly={isOutputOnly}
        setIsOutputOnly={setIsOutputOnly}
        uiLangCode={uiLangCode}
        setUiLangCode={code => {
          setUiLangCode(code);
          try {
            localStorage.setItem(UI_LANG_KEY, code);
          } catch {
            // The current screen still works when storage is disabled.
          }
        }}
        exportMenu={{ mode: exportMenuMode, setMode: setExportMenuMode, onExport: handleExport }}
        handleSummarize={handleSummarize}
        onNewConversation={handleNewConversationAction}
        interviewMode={interviewMode}
        profileMenuRef={profileMenuRef}
        onToggleInterviewMode={() => {
          const url = new URL(window.location.href);
          if (interviewMode) url.searchParams.delete('mode');
          else url.searchParams.set('mode', 'interview');
          window.location.href = url.toString();
        }}
        t={t}
      />
      )}


      {!isLiveModalOpen && (connection === 'reconnecting' || connection === 'ended') && (
        <div role="status" data-testid="live-status" className="shrink-0 bg-indigo-50 px-4 py-2 text-center text-sm font-bold text-indigo-900">
          {connection === 'ended' ? t.screen.shareEnded : t.screen.shareReconnecting}
        </div>
      )}
      {connection === 'connected' && readNotice && (
        <div data-testid="live-read-notice" role="status" className="flex shrink-0 items-center gap-3 bg-indigo-50 px-4 py-2 text-sm text-indigo-950">
          <span className="min-w-0 flex-1 break-keep wrap-anywhere">
            {readNotice === 'login' ? t.screen.shareReadLogin
              : readNotice === 'ownkey' ? t.screen.shareReadKey : t.dialogs.tierCheckFailed}
          </span>
          <button className="min-h-11 max-w-1/3 rounded-xl bg-indigo-700 px-3 py-2 font-bold text-white wrap-anywhere"
            onClick={readNotice === 'login' ? requestLogin : readNotice === 'tiercheck' ? refreshNow : () => {
              settingsFocusRef.current += 1;
              setSettingsFocusRequest(settingsFocusRef.current);
              setIsSettingsModalOpen(true);
            }}>
            {readNotice === 'login' ? t.loginModalTitle : readNotice === 'tiercheck' ? t.retry : t.dialogs.settingsOpen}
          </button>
        </div>
      )}

      <VisionToastSystem
        toastIds={visionToastIds}
        notifications={visionNotifications}
        onOpen={openVisionNotification}
        onDismiss={dismissVisionToast}
        t={t}
      />

      {!interviewChromeHidden && (
      <LanguageSelector
        langInput={langInput}
        setLangInput={setLangInput}
        langOutput={langOutput}
        setLangOutput={setLangOutput}
        t={t}
        onLanguageManualSelect={() => { isLangAutoRef.current = false; }}
        onSwapLanguages={handleSwapLanguages}
        uiLangCode={uiLangCode}
        interviewMode={interviewMode}
        interviewTargetBadge={formatTargetBadge(interviewTargets)}
      />
      )}

      <ConversationList
        interviewNotice={inlineNotice ? notices : null}
        key={`list_${currentSessionId}`}
        analyser={effectiveAnalyser}
        isMicOn={effectiveIsMicOn}
        history={history}
        currentTurnText={currentTurnText}
        isOutputOnly={isOutputOnly}
        historyRef={historyRef}
        t={interviewMode && interviewLiveError ? { ...t, connectionError: t.interviewUi.error } : t}
        status={effectiveStatus}
        errorMessage={effectiveErrorMessage}
        connectToGemini={gatedConnect}
        currentTurnTranslation={interviewMode ? interviewLivePreview : ''}
        interviewMode={interviewMode}
        editingItemId={editingItemId}
        editingField={editingField}
        setEditingItemId={setEditingItemId}
        editOriginalText={editOriginalText}
        setEditOriginalText={setEditOriginalText}
        editTranslatedText={editTranslatedText}
        setEditTranslatedText={setEditTranslatedText}
        startEditing={startEditing}
        handleSaveEdit={handleSaveEditAction}
        handleMergeWithAbove={mergeWithAboveAndNotify}
        handleMergeWithBelow={mergeWithBelowAndNotify}
        handleSplitItem={handleSplitItem}
        copyToClipboard={copyToClipboard}
        playTTS={(text: string, id: string) => { void playTTS(text, id, true); }}
        stopTTS={stopTTS}
        uiLangCode={uiLangCode}
        onRetranslate={interviewMode ? handleInterviewRetranslate : handleClassroomRetranslate}
        onOpenVision={openVisionNotification}
        onSubmitText={interviewMode ? handleInterviewTextSubmit : undefined}
        onSelectTranslationTarget={interviewMode ? handleInterviewSelectTarget : undefined}
        autoScrollEnabled={!isScrollLocked}
        answerAutoExpand={answerAutoExpand}
        onAnswerAutoExpandChange={handleAnswerAutoExpandChange}
        // #152 follow-up: the interview screen keeps its own composer and never
        // carries the classroom text-row padding.
        extraBottomInset={isTextInputOpen && !interviewMode}
        focusMode={interviewMode && isFocusMode}
        onToggleFocusMode={() => setIsFocusMode((prev) => !prev)}
      />

      <BottomControls
        key={`controls_${currentSessionId}`}
        isAutoPlay={isAutoPlay}
        setIsAutoPlay={setIsAutoPlay}
        isScrollLocked={interviewMode ? true : isScrollLocked}
        setIsScrollLocked={setIsScrollLocked}
        interviewMode={interviewMode}
        status={effectiveStatus}
        toggleMic={gatedToggleMic}
        playAll={playAll}
        stopTTS={stopTTS}
        setIsCameraOpen={gatedCamera}
        onOpenInterviewImage={() => setIsInterviewImageOpen(true)}
        t={t}
        micRestricted={micRestricted}
        handRaiseStatus={handRaiseStatus}
        isHost={isHost}
        uiLangCode={uiLangCode}
        onTextSubmit={interviewMode ? undefined : recordFinal}
        onTextInputOpenChange={setIsTextInputOpen}
      />

      <InterviewImageInput
        isOpen={interviewMode && isInterviewImageOpen}
        onClose={() => setIsInterviewImageOpen(false)}
        onImage={async (blob) => { await handleVisionCaptured({ blob }); }}
        onCamera={() => {
          const blocked = gateBlockedReason();
          if (blocked) { showBlockedNotice(blocked); return; }
          setIsCameraOpen(true);
        }}
        uiLangCode={uiLangCode}
      />

      <CameraView
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onCaptured={handleVisionCaptured}
        onError={message => enqueueToast(message, 'error')}
        t={t}
      />

      <VisionNotificationModal
        notificationId={activeVisionNotificationId}
        notifications={visionNotifications}
        onClose={() => setActiveVisionNotificationId(null)}
        t={t}
      />

      {/* --- LOGIN MODAL --- */}
      <SummaryModal
        isOpen={isSummaryModalOpen}
        onClose={() => setIsSummaryModalOpen(false)}
        status={summaryView?.status ?? 'loading'}
        summaryText={summaryView?.status === 'success' ? summaryView.text : ''}
        errorMessage={summaryView?.errorMessage ?? ''}
        onRetry={handleRegenerateSummary}
        onRegenerate={handleRegenerateSummary}
        t={t}
        enqueueToast={enqueueToast}
      />

      <LoginModal
        isOpen={isLoginModalOpen}
        onClose={() => setIsLoginModalOpen(false)}
        t={t}
        user={user}
        startLogin={startLogin}
        connectGoogle={connectGoogle}
        authNoticeCode={authNoticeCode}
      />

      <HistoryModal
        uiLangCode={uiLangCode}
        isOpen={isHistoryModalOpen}
        onClose={() => setIsHistoryModalOpen(false)}
        t={t}
        accessToken={accessToken}
        driveSessions={driveSessions}
        isLoadingDriveSessions={isLoadingDriveSessions}
        selectedDriveSessionId={selectedDriveSessionId}
        setSelectedDriveSessionId={setSelectedDriveSessionId}
        isRestoringDriveSession={isRestoringDriveSession}
        driveRestoreMessage={driveRestoreMessage}
        handleRestoreFromDrive={handleRestoreFromDrive}
        sessions={visibleSessions(sessions)}
        onRenameSession={(id: string, name: string) => {
          const title = cleanSessionTitle(name);
          if (!title) return;
          renameConversation(id, title);
        }}
        metadataActiveId={metadataActiveId}
        metadataErrors={metadataErrors}
        metadataDone={metadataDone}
        metadataTotal={metadataTotal}
        selectedLocalSessionId={selectedLocalSessionId}
        setSelectedLocalSessionId={setSelectedLocalSessionId}
        handleLoadSessionFromLocal={handleLoadSessionFromLocal}
        handleClearLocalSessions={handleClearLocalSessionsAction}
        handleDownloadSessionAudio={(s) => handleDownloadSessionAudio(s.items, s.title)}
      />

      <SettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => setIsSettingsModalOpen(false)}
        membership={membership}
        focusKeyRequest={settingsFocusRequest}
        onFocusKeyHandled={() => setSettingsFocusRequest(0)}
        settings={settings}
        setSettings={setSettings}
        t={t}
        interviewMode={interviewMode}
        interviewGlossaryText={interviewGlossaryText}
        onInterviewGlossaryChange={setInterviewGlossaryText}
        interviewTargets={interviewTargets}
        onInterviewTargetsChange={handleInterviewTargetsChange}
        interviewPairRulesText={interviewPairRulesText}
        onInterviewPairRulesChange={setInterviewPairRulesText}
        answerAutoExpand={answerAutoExpand}
        onAnswerAutoExpandChange={handleAnswerAutoExpandChange}
        accountId={user?.accountId}
        startLogin={startLogin}
      />

      <ClassroomModal
        isOpen={isClassroomModalOpen}
        onClose={() => setIsClassroomModalOpen(false)}
        t={t}
        courses={courses}
        isLoadingCourses={isLoadingCourses}
        isExporting={isExporting}
        onSubmit={handleSubmitCourseWork}
      />

      <AdminPanelModal
        isOpen={isAdminPanelOpen && isAdmin}
        onClose={() => setIsAdminPanelOpen(false)}
        user={user}
        accessToken={accessToken}
        sessionsCount={sessions.length}
        historyCount={history.length}
      />

      <NotebookLMGuide
        t={t}
        isOpen={isNotebookLMGuideOpen}
        onClose={() => setIsNotebookLMGuideOpen(false)}
      />

      <ExportResultSurface
        result={exportResult}
        onClose={() => setExportResult(null)}
        onReconnect={() => {
          setExportResult(null);
          connectGoogle();
        }}
        t={t}
      />

      <LiveSharingModal
        t={t}
        uiLangCode={uiLangCode}
        signedIn={Boolean(user?.uid)}
        requestLogin={requestLogin}
        loginLabel={t.loginModalTitle}
        loginRequired={t.interviewUi.loginRequired}
        closeLabel={t.summaryClose}
        title={t.header.live}
        isOpen={isLiveModalOpen}
        prefillJoinId={liveJoinPrefill}
        onClose={() => { cancelEntry(); setIsLiveModalOpen(false); setLiveJoinPrefill(''); }}
        connection={connection}
        roomId={roomId}
        roomStatus={roomStatus}
        onJoin={joinRoom}
        onCreate={createRoom}
        onLeave={leaveRoom}
        micRestricted={micRestricted}
        handRaiseStatus={handRaiseStatus}
        pendingHandRaises={pendingHandRaises}
        localStream={localStream}
        remoteStreams={remoteStreams}
        isVideoOn={isVideoOn}
        onStartVideo={startWebRTC}
        onStopVideo={stopWebRTC}
        onToggleMicRestriction={toggleMicRestriction}
        onRaiseHand={raiseHand}
        onLowerHand={lowerHand}
        onApproveHandRaise={approveHandRaise}
        onDenyHandRaise={denyHandRaise}
      />

      {!inlineNotice && notices}
      {confirmation && (
        <ConversationConfirmation
          action={confirmation}
          t={t}
          onCancel={() => setConfirmation(null)}
          onAccept={acceptConfirmation}
        />
      )}

    </div >
  );
}

