import { useState, useEffect, useRef, useCallback } from 'react';
import { ConversationItem, ConversationSession } from '../types';
import {
    loadSessions,
    saveSessions,
    pruneSessionsForRetention,
    createSaveFailureGate,
    SaveFailureGate,
    SaveSessionsFailureReason,
} from '../utils/localStorage';
import { HISTORY_RENDER_STEP } from '../constants';
import { DEFAULT_SESSION_TITLE, sessionPreviewTitle } from '../utils/sessionMetadata';
import { renameSession as renameSessionTitle, sessionTitleAfterSave } from '../utils/sessionRename';
import { isBlankSession, pruneBlankSessions } from '../utils/emptySessions';

interface UseConversationHistoryProps {
    // Called when persisting sessions fails so the app can surface it (#39).
    onSaveFailure?: (reason: SaveSessionsFailureReason) => void;
    /** #194: while the microphone is running an empty conversation is never dropped. */
    isSpeaking?: () => boolean;
}

/** #154: what one merge replaced, so the "되돌리기" action can put both cards back. */
export interface MergeUndo {
    sessionId: string;
    merged: ConversationItem;
    items: [ConversationItem, ConversationItem];
}

export function useConversationHistory({ onSaveFailure, isSpeaking }: UseConversationHistoryProps = {}) {
    const [history, setHistory] = useState<ConversationItem[]>([]);
    const [historyRenderLimit, setHistoryRenderLimit] = useState<number>(HISTORY_RENDER_STEP);
    const [sessions, setSessions] = useState<ConversationSession[]>([]);
    const [currentSessionId, setCurrentSessionId] = useState<string>('');
    const currentSessionIdRef = useRef(currentSessionId);
    currentSessionIdRef.current = currentSessionId;
    const [isSessionsReady, setIsSessionsReady] = useState(false);
    const [isOutputOnly, setIsOutputOnly] = useState(false);
    const hydratedHistoryRef = useRef<ConversationItem[] | null>(null);
    // Keep rapid transcription/translation/answer updates off the synchronous
    // localStorage write path; flush on page hide or hook teardown (#87).
    const pendingSessionsSaveRef = useRef<ConversationSession[] | null>(null);
    const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const historyUpdatedForSaveRef = useRef(false);
    const lastPersistedSessionIdRef = useRef('');
    // Latest-callback ref: the app may pass an inline arrow, and the save
    // effect must not re-run (and re-save) just because its identity changed.
    const onSaveFailureRef = useRef(onSaveFailure);
    const saveFailureGateRef = useRef<SaveFailureGate | null>(null);
    if (!saveFailureGateRef.current) {
        saveFailureGateRef.current = createSaveFailureGate();
    }

    const hydrateSession = useCallback((session: ConversationSession) => {
        const items = [...(session.items || [])];
        hydratedHistoryRef.current = items;
        setCurrentSessionId(session.id);
        setHistory(items);
    }, []);

    // 1. Load sessions on mount
    useEffect(() => {
        try {
            const loaded = loadSessions();
            if (loaded.length === 0) {
                const now = Date.now();
                const initial: ConversationSession = {
                    id: `local_${now}`,
                    createdAt: now,
                    updatedAt: now,
                    items: [],
                    title: DEFAULT_SESSION_TITLE,
                };
                setSessions([initial]);
                hydrateSession(initial);
            } else {
                const latest = loaded.reduce((acc, cur) => {
                    const a = typeof acc.updatedAt === 'number' ? acc.updatedAt : acc.createdAt;
                    const b = typeof cur.updatedAt === 'number' ? cur.updatedAt : cur.createdAt;
                    return b > a ? cur : acc;
                }, loaded[0]);

                setSessions(loaded);
                hydrateSession(latest);
            }
        } catch (e) {
            console.error('Failed to load local sessions', e);
            const now = Date.now();
            const initial: ConversationSession = {
                id: `local_${now}`,
                createdAt: now,
                updatedAt: now,
                items: [],
                title: DEFAULT_SESSION_TITLE,
            };
            setSessions([initial]);
            hydrateSession(initial);
        } finally {
            setIsSessionsReady(true);
        }
    }, [hydrateSession]);

    // 2. Auto-sync history to sessions and save to localStorage
    useEffect(() => {
        if (!isSessionsReady || !currentSessionId) return;
        // Skip only the restored array: a first line can arrive in the same render.
        const hydrated = hydratedHistoryRef.current;
        hydratedHistoryRef.current = null;
        if (history === hydrated) return;

        const now = Date.now();
        const titleCandidate = history.length > 0
            ? sessionPreviewTitle({ title: DEFAULT_SESSION_TITLE, items: history })
            : undefined;

        // Identify high-frequency transcript/translation updates so only these
        // are debounced. Session creation/deletion remains immediate.
        historyUpdatedForSaveRef.current = true;
        setSessions((prev) => {
            const idx = prev.findIndex((s) => s.id === currentSessionId);
            if (idx >= 0) {
                const prevSession = prev[idx];
                // A name the user typed is kept; a preview only fills an unnamed one.
                const nextTitle = sessionTitleAfterSave(prevSession, titleCandidate, DEFAULT_SESSION_TITLE);
                const nextSession: ConversationSession = {
                    ...prevSession,
                    updatedAt: now,
                    items: history,
                    title: nextTitle,
                };
                const next = prev.slice();
                next[idx] = nextSession;
                return next;
            }

            const nextTitle = titleCandidate || DEFAULT_SESSION_TITLE;
            const newSession: ConversationSession = {
                id: currentSessionId,
                createdAt: now,
                updatedAt: now,
                items: history,
                title: nextTitle,
            };
            return [newSession, ...prev];
        });
    }, [history, currentSessionId, isSessionsReady]);

    // Track the latest failure callback without re-triggering saves.
    useEffect(() => {
        onSaveFailureRef.current = onSaveFailure;
    }, [onSaveFailure]);

    const flushSessionsSave = useCallback(() => {
        if (saveTimerRef.current !== null) {
            clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
        }
        const snapshot = pendingSessionsSaveRef.current;
        pendingSessionsSaveRef.current = null;
        if (!snapshot) return;
        const result = saveSessions(snapshot);
        if (result.ok === false) {
            console.error('Failed to persist conversation sessions', result.reason);
            if (saveFailureGateRef.current?.shouldNotify(result.reason)) {
                onSaveFailureRef.current?.(result.reason);
            }
        }
    }, []);

    // Always flush pending transcripts when the tab is backgrounded/closed.
    // Register once, not once per history change.
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') flushSessionsSave();
        };
        window.addEventListener('pagehide', flushSessionsSave);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.removeEventListener('pagehide', flushSessionsSave);
            document.removeEventListener('visibilitychange', onVisibility);
            flushSessionsSave();
        };
    }, [flushSessionsSave]);

    useEffect(() => {
        if (!isSessionsReady) return;

        const pruned = pruneSessionsForRetention(sessions, currentSessionId);
        if (pruned !== sessions) {
            setSessions(prev => pruneSessionsForRetention(prev, currentSessionId));
            return;
        }
        // #194: blank conversations are not kept around; the open one and a
        // running microphone are the only exceptions.
        const trimmed = pruneBlankSessions(sessions, currentSessionId, isSpeaking?.() ?? false);
        if (trimmed !== sessions) {
            setSessions(prev => pruneBlankSessions(prev, currentSessionIdRef.current, isSpeaking?.() ?? false));
            return;
        }

        // Synchronous JSON.stringify + localStorage writes can delay main-thread
        // UI and Live audio delivery as a session grows. Coalesce fast updates.
        // Explicit session switching/creating still saves immediately (#39).
        pendingSessionsSaveRef.current = sessions;
        const shouldDebounce = historyUpdatedForSaveRef.current &&
            lastPersistedSessionIdRef.current === currentSessionId;
        historyUpdatedForSaveRef.current = false;
        lastPersistedSessionIdRef.current = currentSessionId;

        if (saveTimerRef.current !== null) {
            clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
        }
        if (shouldDebounce) {
            saveTimerRef.current = setTimeout(flushSessionsSave, 750);
        } else {
            flushSessionsSave();
        }
    }, [sessions, isSessionsReady, currentSessionId, flushSessionsSave]);

    // 3. Methods
    const handleNewConversation = useCallback(() => {
        const now = Date.now();
        const newSession: ConversationSession = {
            id: `local_${now}`,
            createdAt: now,
            updatedAt: now,
            items: [],
            title: DEFAULT_SESSION_TITLE,
        };
        // Leaving a blank conversation takes it off the list (#194).
        setSessions(prev => [newSession, ...prev.filter(session => !isBlankSession(session))]);
        hydrateSession(newSession);
        setHistoryRenderLimit(HISTORY_RENDER_STEP);
    }, [hydrateSession]);

    const mergePair = useCallback((firstIndex: number): MergeUndo | null => {
        const first = history[firstIndex];
        const second = history[firstIndex + 1];
        if (!first || !second) return null;
        const merged: ConversationItem = {
            ...first,
            original: (first.original + ' ' + second.original).trim(),
            translated: ((first.translated || '') + ' ' + (second.translated || '')).trim(),
            updatedAt: Date.now(),
        };
        setHistory(prev => {
            const idx = prev.indexOf(first);
            if (idx < 0 || prev[idx + 1] !== second) return prev;
            const next = [...prev];
            next.splice(idx, 2, merged);
            return next;
        });
        return { sessionId: currentSessionId, merged, items: [first, second] };
    }, [history, currentSessionId]);

    const handleMergeWithAbove = useCallback((id: string) => {
        return mergePair(history.findIndex(item => item.id === id) - 1);
    }, [history, mergePair]);

    const handleMergeWithBelow = useCallback((id: string) => {
        return mergePair(history.findIndex(item => item.id === id));
    }, [history, mergePair]);

    const handleUndoMerge = useCallback((undo: MergeUndo) => {
        if (undo.sessionId !== currentSessionIdRef.current) return;
        setHistory(prev => {
            // Recheck the exact merged row in the updater. An edit or another
            // merge can reuse its id, but must never be replaced by this undo.
            const idx = prev.indexOf(undo.merged);
            if (idx === -1) return prev;
            const next = [...prev];
            next.splice(idx, 1, ...undo.items);
            return next;
        });
    }, []);

    const handleSplitItem = useCallback((id: string, originalSplitIdx: number, translatedSplitIdx: number) => {
        setHistory(prev => {
            const idx = prev.findIndex(item => item.id === id);
            if (idx === -1) return prev;
            const current = prev[idx];

            const item1: ConversationItem = {
                ...current,
                id: crypto.randomUUID(),
                original: current.original.substring(0, originalSplitIdx).trim(),
                translated: current.translated.substring(0, translatedSplitIdx).trim(),
                updatedAt: Date.now(),
            };
            const item2: ConversationItem = {
                ...current,
                id: crypto.randomUUID(),
                original: current.original.substring(originalSplitIdx).trim(),
                translated: current.translated.substring(translatedSplitIdx).trim(),
                updatedAt: Date.now(),
            };

            const next = [...prev];
            next.splice(idx, 1, item1, item2);
            return next;
        });
    }, []);

    const loadSession = useCallback((session: ConversationSession) => {
        // #194: any other blank conversation is dropped when moving away from it.
        setSessions(prev => prev.filter(item => item.id === session.id || !isBlankSession(item)));
        hydrateSession(session);
        setHistoryRenderLimit(HISTORY_RENDER_STEP);
    }, [hydrateSession]);

    /** #194: a name the user typed is kept as is and does not reorder the list. */
    const renameConversation = useCallback((id: string, value: string) => {
        setSessions(prev => renameSessionTitle(prev, id, value));
    }, []);

    const handleSaveEdit = useCallback((id: string, original: string, translated: string, offerRetranslate = false) => {
        setHistory(prev => prev.map(item => {
            if (item.id !== id) return item;
            const sourceChanged = original !== item.original;
            const translationChanged = translated !== item.translated;
            // Classroom keeps the marker when both sides changed, so [retranslate] stays on offer.
            const staleAfter = (stale?: boolean) => translationChanged
                ? offerRetranslate && sourceChanged
                : (sourceChanged ? true : stale);
            // Keep the displayed variant of a multi-target row in sync with the
            // active translation the user just edited.
            const variantTarget = item.activeTarget;
            const activeVariant = item.translations && variantTarget
                ? item.translations[variantTarget]
                : undefined;
            const translations = activeVariant
                ? {
                    ...item.translations,
                    [variantTarget as string]: {
                        ...activeVariant,
                        text: translated,
                        kind: translationChanged ? 'manual' : activeVariant.kind,
                        stale: staleAfter(activeVariant.stale),
                        updatedAt: Date.now(),
                    },
                }
                : item.translations;
            return {
                ...item,
                original,
                translated,
                translations,
                translationStale: staleAfter(item.translationStale),
                translationKind: translationChanged ? 'manual' : item.translationKind,
                // A hand-written translation is never replaced automatically (#194).
                translationManual: translationChanged ? true : item.translationManual,
                updatedAt: Date.now(),
            };
        }));
    }, []);

    const handleClearSessions = useCallback(() => {
        const now = Date.now();
        const initial: ConversationSession = {
            id: `local_${now}`,
            createdAt: now,
            updatedAt: now,
            items: [],
            title: DEFAULT_SESSION_TITLE,
        };
        setSessions([initial]);
        hydrateSession(initial);
    }, [hydrateSession]);

    const deleteSession = useCallback((id: string) => {
        setSessions(prev => {
            const next = prev.filter(s => s.id !== id);
            if (next.length === 0) {
                const now = Date.now();
                const initial: ConversationSession = {
                    id: `local_${now}`,
                    createdAt: now,
                    updatedAt: now,
                    items: [],
                    title: DEFAULT_SESSION_TITLE,
                };
                return [initial];
            }
            return next;
        });
        if (currentSessionId === id) {
            setSessions(prev => {
                hydrateSession(prev[0]);
                return prev;
            });
        }
    }, [currentSessionId, hydrateSession]);

    return {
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
        handleNewConversation,
        handleMergeWithAbove,
        handleMergeWithBelow,
        handleUndoMerge,
        handleSplitItem,
        handleSaveEdit,
        handleClearSessions,
        loadSession,
        deleteSession,
        renameConversation
    };
}
