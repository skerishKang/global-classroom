import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Visualizer from './Visualizer';
import { CopyIcon } from './Icons';
import { ConversationItem, TranslationMap, ConnectionStatus } from '../types';
import { displayTranslation, TRANSLATION_ERROR } from '../utils/speechIssue';
import { isAnswerTranslationFresh } from '../utils/interviewAnswer';
import { interviewState } from '../utils/interviewStatus';
import { useScrollFollow } from '../hooks/useScrollFollow';

interface ConversationListProps {
    analyser: any;
    isMicOn: boolean;
    history: ConversationItem[];
    currentTurnText: string;
    currentTurnTranslation?: string;
    interviewMode?: boolean;
    interviewNotice?: React.ReactNode;
    isOutputOnly: boolean;
    historyRef: React.RefObject<HTMLDivElement>;
    t: TranslationMap;
    status: ConnectionStatus;
    errorMessage: string;
    connectToGemini: () => void;
    editingItemId: string | null;
    editingField: 'original' | 'translated' | 'both';
    setEditingItemId: (v: string | null) => void;
    editOriginalText: string;
    setEditOriginalText: (v: string) => void;
    editTranslatedText: string;
    setEditTranslatedText: (v: string) => void;
    handleSaveEdit: (id: string) => void;
    handleMergeWithAbove: (id: string) => void;
    handleMergeWithBelow: (id: string) => void;
    handleSplitItem: (id: string, index: number) => void;
    copyToClipboard: (text: string) => void;
    playTTS: (text: string, id: string) => void;
    stopTTS: () => void;
    startEditing: (item: ConversationItem, field?: 'original' | 'translated' | 'both') => void;
    uiLangCode: string;
    onRetranslate?: (item: ConversationItem) => void;
    /** #194: reopen the chalkboard result a picture row came from. */
    onOpenVision?: (notificationId: string) => void;
    onSubmitText?: (text: string) => void;
    onSelectTranslationTarget?: (itemId: string, target: string) => void;
    /** General-mode master auto-scroll switch (#126). Ignored in interview mode. */
    autoScrollEnabled?: boolean;
    /** Expand suggested answers as soon as they are ready (#126). Default false. */
    answerAutoExpand?: boolean;
    /** #152: the bottom text row is open — pad the list so the last card clears it. */
    extraBottomInset?: boolean;
    /** Shared with the settings toggle: one stored value, always in sync (#128). */
    onAnswerAutoExpandChange?: (value: boolean) => void;
    /** Interview focus mode (#130): hides the auto-expand bar, grows the list. */
    focusMode?: boolean;
    onToggleFocusMode?: () => void;
}

const ConversationList: React.FC<ConversationListProps> = ({
    analyser,
    isMicOn,
    history,
    currentTurnText,
    currentTurnTranslation = '',
    interviewMode = false,
    interviewNotice,
    isOutputOnly,
    historyRef,
    t,
    status,
    errorMessage,
    connectToGemini,
    editingItemId,
    editingField,
    setEditingItemId,
    editOriginalText,
    setEditOriginalText,
    editTranslatedText,
    setEditTranslatedText,
    handleSaveEdit,
    handleMergeWithAbove,
    handleMergeWithBelow,
    handleSplitItem,
    copyToClipboard,
    playTTS,
    stopTTS,
    startEditing,
    uiLangCode,
    onRetranslate,
    onOpenVision,
    onSubmitText,
    onSelectTranslationTarget,
    autoScrollEnabled = false,
    answerAutoExpand = false,
    onAnswerAutoExpandChange,
    extraBottomInset = false,
    focusMode = false,
    onToggleFocusMode,
}) => {
    const [interviewDraft, setInterviewDraft] = useState('');
    const [expandedAnswerIds, setExpandedAnswerIds] = useState<Set<string>>(() => new Set());
    // Manual collapses made while auto-expand is on (#126).
    const [collapsedAnswerIds, setCollapsedAnswerIds] = useState<Set<string>>(() => new Set());
    const [pendingNewRows, setPendingNewRows] = useState(0);
    const previousHistoryLengthRef = useRef(history.length);
    // Keep the React tree bounded during long interviews. All rows stay in
    // history/storage; this only limits the DOM rendered in Interview mode.
    const INTERVIEW_PAGE_SIZE = 60;
    const [olderRowCount, setOlderRowCount] = useState(0);
    const [pausedHistoryEnd, setPausedHistoryEnd] = useState<number | null>(null);
    const prependAnchorRef = useRef<{ height: number; top: number } | null>(null);
    const visibleEnd = interviewMode && pausedHistoryEnd !== null && history.length > INTERVIEW_PAGE_SIZE
        ? Math.min(pausedHistoryEnd, history.length)
        : history.length;
    const visibleStart = interviewMode ? Math.max(0, visibleEnd - INTERVIEW_PAGE_SIZE - olderRowCount) : 0;
    const visibleHistory = interviewMode ? history.slice(visibleStart, visibleEnd) : history;
    // Reserve one inset for the controls and a card notice. Stacking a second
    // spacer here used to scroll the first line of a short conversation away.
    const hasClassroomCards = !interviewMode && history.length > 0;
    const empty = !history.length && !currentTurnText && !currentTurnTranslation;
    const emptyClassroom = !interviewMode && empty;
    const emptyInterview = interviewMode && empty;
    const showEmptyState = empty && !(interviewMode && (status === ConnectionStatus.ERROR || status === ConnectionStatus.CONNECTING));
    const phase = interviewState(status, isMicOn);
    const labels = t.interviewUi;
    const guidePadding = extraBottomInset ? 'pb-[calc(16rem+env(safe-area-inset-bottom,0px))]' : 'pb-[calc(11rem+env(safe-area-inset-bottom,0px))]';
    const bottomPadding = hasClassroomCards
        ? (extraBottomInset ? 'pb-[calc(20rem+env(safe-area-inset-bottom,0px))]' : 'pb-[calc(15rem+env(safe-area-inset-bottom,0px))]')
        : (extraBottomInset ? 'pb-[14.5rem]' : 'pb-40 md:pb-24');

    // Scroll-follow shared by both modes (#126): general mode reuses the
    // interview pause-on-scroll-up / resume-near-bottom behaviour instead of
    // copying it. The master switch only applies outside interview mode.
    const followEnabled = interviewMode || autoScrollEnabled;
    const {
        isFollowingLatest,
        followingRef: followingLatestRef,
        lastScrollTopRef,
        setFollowing: setFollowingLatest,
        handleWheel: handleHistoryWheel,
        handleScroll: handleHistoryScroll,
        scrollToLatest,
    } = useScrollFollow({
        containerRef: historyRef,
        enabled: followEnabled,
        onFollowChange: (following) => {
            if (following) {
                setPendingNewRows(0);
            }
            if (!interviewMode) return;
            if (following) {
                setPausedHistoryEnd(null);
                setOlderRowCount(0);
            } else if (history.length > INTERVIEW_PAGE_SIZE) {
                // New finals remain saved but do not displace rows being read.
                setPausedHistoryEnd(history.length);
            }
        },
    });

    const showEarlierRows = () => {
        const container = historyRef.current;
        if (container) {
            prependAnchorRef.current = { height: container.scrollHeight, top: container.scrollTop };
        }
        setFollowingLatest(false);
        setOlderRowCount((count) => count + INTERVIEW_PAGE_SIZE);
    };

    useLayoutEffect(() => {
        const anchor = prependAnchorRef.current;
        if (!anchor) return;
        prependAnchorRef.current = null;
        const container = historyRef.current;
        if (!container) return;
        container.scrollTop = anchor.top + container.scrollHeight - anchor.height;
        lastScrollTopRef.current = container.scrollTop;
    }, [olderRowCount, historyRef]);

    useEffect(() => {
        const previousLength = previousHistoryLengthRef.current;
        previousHistoryLengthRef.current = history.length;
        if (history.length <= previousLength) return;

        const addedRows = history.length - previousLength;
        if (!followingLatestRef.current) {
            setPendingNewRows((count) => count + addedRows);
        }
    }, [history.length]);

    useEffect(() => {
        const hasConversationContent = history.length > 0 || Boolean(currentTurnText) || Boolean(currentTurnTranslation);
        if (!followEnabled || !followingLatestRef.current || !hasConversationContent) return;
        const frame = window.requestAnimationFrame(() => {
            // A wheel/touch user action can pause following AFTER the frame
            // was scheduled but BEFORE it runs. Never steal that scroll back.
            if (!followingLatestRef.current) return;
            const container = historyRef.current;
            if (!container) return;
            container.scrollTop = container.scrollHeight;
            lastScrollTopRef.current = container.scrollTop;
            setPendingNewRows(0);
        });
        return () => window.cancelAnimationFrame(frame);
        // Expanded/collapsed answer height changes (#126) must keep a
        // following pane pinned to the bottom, and never move a paused one.
        // focusMode (#130) changes pane height only: a following pane re-pins
        // to the bottom, a paused pane keeps its reading position.
    }, [history, currentTurnText, currentTurnTranslation, historyRef, followEnabled, pausedHistoryEnd, olderRowCount, expandedAnswerIds, collapsedAnswerIds, answerAutoExpand, focusMode]);

    // Toggling the general-mode master switch back on resumes following at
    // the latest content (#126). Interview mode has no master switch.
    const previousFollowEnabledRef = useRef(followEnabled);
    useEffect(() => {
        const wasEnabled = previousFollowEnabledRef.current;
        previousFollowEnabledRef.current = followEnabled;
        if (!followEnabled || wasEnabled || interviewMode) return;
        setFollowingLatest(true);
    }, [followEnabled, interviewMode, setFollowingLatest]);

    // #154: one card menu open at a time. Placement is measured against the pane
    // and the fixed footer so bottom cards open upward instead of being covered.
    const [openMenuId, setOpenMenuId] = useState<string | null>(null);
    const [menuPlacement, setMenuPlacement] = useState<'down' | 'up'>('down');
    const menuRef = useRef<HTMLDivElement | null>(null);
    const menuButtonRef = useRef<HTMLButtonElement | null>(null);
    const menuRowRef = useRef<HTMLDivElement | null>(null);
    const closeMenu = () => {
        setOpenMenuId(null);
        setMenuPlacement('down');
    };

    useEffect(() => {
        if (!openMenuId) return;
        const onPointerDown = (event: Event) => {
            const target = event.target as Node | null;
            if (!target) return;
            // Removing the menu restores scrollTop. Keep the pressed trigger in
            // place until its click can switch the open card in one update.
            if (target instanceof Element && target.closest('button[aria-haspopup="menu"]') && historyRef.current?.contains(target)) return;
            if (menuRef.current?.contains(target) || menuButtonRef.current?.contains(target)) return;
            setOpenMenuId(null);
            setMenuPlacement('down');
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            setOpenMenuId(null);
            setMenuPlacement('down');
            menuButtonRef.current?.focus();
        };
        document.addEventListener('mousedown', onPointerDown, true);
        document.addEventListener('touchstart', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
            document.removeEventListener('mousedown', onPointerDown, true);
            document.removeEventListener('touchstart', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown, true);
        };
    }, [openMenuId, historyRef]);

    useLayoutEffect(() => {
        if (!openMenuId) return;
        const menu = menuRef.current;
        const button = menuButtonRef.current;
        const row = menuRowRef.current;
        const pane = historyRef.current;
        if (!menu || !button || !row || !pane) return;
        const paneRect = pane.getBoundingClientRect();
        const footer = document.querySelector('div.fixed.bottom-0');
        const footerTop = footer ? footer.getBoundingClientRect().top : window.innerHeight;
        // The microphone rises above the bar when the input row is closed.
        const limitBottom = Math.min(footerTop - (extraBottomInset ? 0 : 40), paneRect.bottom);
        const buttonRect = button.getBoundingClientRect();
        const menuHeight = menu.getBoundingClientRect().height;
        const spaceBelow = limitBottom - buttonRect.bottom;
        const spaceAbove = buttonRect.top - paneRect.top;
        const next = spaceBelow < menuHeight + 8 && spaceAbove >= menuHeight + 8 ? 'up' : 'down';
        if (next !== menuPlacement) {
            setMenuPlacement(next);
            return;
        }
        // Reserve the measured space so the menu never masks either sentence.
        // When opening upward, keep the button under the user's finger.
        const gap = menuHeight + 8;
        const padding = next === 'up' ? 'paddingTop' : 'paddingBottom';
        const oldTop = pane.scrollTop;
        const card = row.closest('[data-testid="conversation-card"]');
        const sibling = card?.nextElementSibling;
        const keepNextVisible = sibling && sibling.getBoundingClientRect().bottom <= limitBottom;
        row.style[padding] = `${gap}px`;
        if (next === 'up') {
            pane.scrollTop += gap;
        } else if (card && keepNextVisible) {
            // Keep the next visible card's buttons clear of the microphone.
            const spare = card.getBoundingClientRect().top - paneRect.top - 4;
            const overflow = sibling.getBoundingClientRect().bottom - limitBottom;
            pane.scrollTop += Math.max(0, Math.min(spare, overflow));
        }
        const menuTop = pane.scrollTop;
        const first = menu.querySelector<HTMLElement>('[role="menuitem"]');
        if (first && !menu.contains(document.activeElement)) first.focus({ preventScroll: true });
        return () => {
            // A merge may already have clamped the scroll position. Subtracting
            // the menu offset again would look like an intentional scroll up.
            const stayedAtMenu = pane.scrollTop === menuTop;
            row.style[padding] = '';
            if (stayedAtMenu && menuTop !== oldTop) pane.scrollTop = oldTop;
        };
    }, [openMenuId, menuPlacement, historyRef, extraBottomInset, uiLangCode]);

    const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const items: HTMLElement[] = Array.from(event.currentTarget.querySelectorAll('[role="menuitem"]'));
        if (!items.length) return;
        event.preventDefault();
        event.stopPropagation();
        const current = items.indexOf(document.activeElement as HTMLElement);
        let nextIndex = current;
        if (event.key === 'ArrowDown') nextIndex = (current + 1) % items.length;
        else if (event.key === 'ArrowUp') nextIndex = (current - 1 + items.length) % items.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = items.length - 1;
        items[nextIndex < 0 ? 0 : nextIndex].focus();
    };

    const toggleAnswerRow = (itemId: string) => {
        // With auto-expand on, rows start expanded and the toggle records a
        // manual collapse instead (#126); per-row toggling works either way.
        if (answerAutoExpand) {
            setCollapsedAnswerIds((current) => {
                const next = new Set(current);
                if (next.has(itemId)) next.delete(itemId);
                else next.add(itemId);
                return next;
            });
            return;
        }
        setExpandedAnswerIds((current) => {
            const next = new Set(current);
            if (next.has(itemId)) next.delete(itemId);
            else next.add(itemId);
            return next;
        });
    };

    const submitInterviewDraft = () => {
        if (!onSubmitText || !interviewDraft.trim()) return;
        onSubmitText(interviewDraft);
        setInterviewDraft('');
    };

    const focusLabel = focusMode ? t.screen.cardExitFocus : t.screen.cardEnterFocus;
    const latestLabel = pendingNewRows > 0
        ? t.screen.cardNewLatest.replace('{count}', String(pendingNewRows))
        : t.screen.cardLatest;

    return (
        <div lang={uiLangCode} dir={uiLangCode === 'ar' ? 'rtl' : 'ltr'} className="flex-1 min-w-0 overflow-hidden relative bg-slate-50 flex flex-col">
            {/* Show the visualizer only while the microphone is on. */}
            {analyser && isMicOn && (
                <div className="absolute top-0 inset-x-0 h-32 opacity-30 pointer-events-none z-0">
                    <Visualizer analyser={analyser} isActive={isMicOn} color="#6366f1" />
                </div>
            )}

            {/* Answer auto-expand switch (#128): same stored value as the
                settings toggle, placed above the list so it is always visible
                (including on narrow mobile widths). */}
            {interviewMode && !focusMode && onAnswerAutoExpandChange && (
                <div className="relative z-20 flex shrink-0 items-center gap-2 border-b border-indigo-100 bg-indigo-50/80 px-2 py-1.5 sm:px-4 sm:py-2">
                    <span
                        data-testid="interview-status"
                        role="status"
                        aria-live="polite"
                        aria-atomic="true"
                        className={`max-w-[42%] shrink-0 rounded-xl px-2 py-1 text-center text-xs font-bold [overflow-wrap:anywhere] ${
                            phase === 'error' ? 'bg-red-100 text-red-900'
                                : phase === 'listening' ? 'bg-emerald-100 text-emerald-900'
                                    : 'bg-white text-indigo-900'
                        }`}
                    >
                        {labels[phase]}
                    </span>
                    <span className="min-w-0 flex-1 text-end text-xs font-bold text-indigo-900 [overflow-wrap:anywhere]">
                        {t.answerAutoExpand}
                    </span>
                    <button
                        type="button"
                        data-testid="answer-autoexpand-inline-toggle"
                        aria-label={t.answerAutoExpand}
                        aria-pressed={answerAutoExpand}
                        onClick={() => onAnswerAutoExpandChange(!answerAutoExpand)}
                        className={`inline-flex min-h-10 min-w-16 max-w-[34%] wrap-anywhere shrink-0 items-center justify-center rounded-full border px-3 py-1.5 text-xs font-black uppercase shadow-sm transition-all active:scale-95 ${answerAutoExpand
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-indigo-200 bg-white text-indigo-700'}`}
                    >
                        {answerAutoExpand ? t.dialogs.settingsOn : t.dialogs.settingsOff}
                    </button>
                </div>
            )}

            {/* Scrollable Content */}
            <div
                ref={historyRef}
                onScroll={handleHistoryScroll}
                onWheelCapture={(event) => handleHistoryWheel(event.deltaY)}
                data-testid="conversation-scroll"
                tabIndex={emptyClassroom ? 0 : undefined}
                data-following-latest={String(isFollowingLatest)}
                style={{ overflowAnchor: 'none', scrollBehavior: 'auto' }}
                className={`flex-1 overflow-y-auto wrap-anywhere z-10 relative ${emptyInterview ? 'px-3 py-2' : `p-4 ${emptyClassroom ? guidePadding : bottomPadding}`}`}
            >
                {!showEmptyState && interviewNotice}
                {showEmptyState && (
                    // Reserve space for the floating controls only inside the guide.
                    // The conversation viewport must keep its height when the first row arrives.
                    <div
                        data-testid={interviewMode ? 'interview-empty-scroll' : undefined}
                        tabIndex={interviewMode ? 0 : undefined}
                        className={`flex flex-col items-center text-gray-600 text-center ${interviewMode
                            ? 'absolute inset-x-0 top-0 bottom-64 overflow-y-auto px-3 py-1 [&>*]:shrink-0'
                            : 'pt-1 min-[390px]:pt-3 sm:pt-8'}`}
                    >
                        {interviewNotice}
                        {!(isMicOn || status === ConnectionStatus.CONNECTED) ? (
                            interviewMode ? (
                                <>
                                    <div
                                        className="pointer-events-none select-none mb-1 min-[390px]:mb-2 flex flex-col items-center"
                                    >
                                        <div data-testid="interview-empty-visual" aria-hidden="true" className="relative flex items-center gap-5 md:gap-7 rounded-[28px] border border-indigo-100 bg-gradient-to-br from-indigo-50 via-white to-violet-50 px-5 py-1 min-[390px]:py-2 shadow-sm">
                                            <div className="flex size-10 min-[390px]:size-12 sm:size-14 items-center justify-center rounded-full bg-white text-indigo-500 shadow-sm ring-1 ring-indigo-100">
                                                <svg viewBox="0 0 24 24" className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="1.8">
                                                    <circle cx="12" cy="8" r="3.2" />
                                                    <path d="M5.5 19c.8-4 3-6 6.5-6s5.7 2 6.5 6" strokeLinecap="round" />
                                                </svg>
                                            </div>
                                            <div className="flex items-end gap-1 text-indigo-500">
                                                {[10, 18, 28, 20, 34, 24, 14].map((height, index) => (
                                                    <span
                                                        key={index}
                                                        className="w-1.5 rounded-full bg-current opacity-80"
                                                        style={{ height }}
                                                    />
                                                ))}
                                            </div>
                                            <div className="flex size-10 min-[390px]:size-12 sm:size-14 items-center justify-center rounded-full bg-white text-violet-500 shadow-sm ring-1 ring-violet-100">
                                                <svg viewBox="0 0 24 24" className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="1.8">
                                                    <circle cx="12" cy="8" r="3.2" />
                                                    <path d="M5.5 19c.8-4 3-6 6.5-6s5.7 2 6.5 6" strokeLinecap="round" />
                                                </svg>
                                            </div>
                                        </div>
                                        <p className="mt-1 min-[390px]:mt-2 text-xs font-bold tracking-wide text-indigo-700">
                                            {labels.description}
                                        </p>
                                    </div>
                                    <div data-testid="interview-guide" className="w-full max-w-xl space-y-2 rounded-2xl border border-indigo-100 bg-white/90 p-3 text-start text-xs text-gray-600 shadow-sm">
                                        <div className="text-sm font-bold text-indigo-700">{labels.guideTitle}</div>
                                        <ul className="list-disc space-y-1 ps-4 leading-snug">
                                            <li>{labels.auto}</li>
                                            <li>{labels.mixed}</li>
                                            <li>{labels.live}</li>
                                            <li>{labels.preserve}</li>
                                        </ul>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <p className="mb-1 sm:mb-2 whitespace-pre-wrap text-sm font-semibold leading-snug sm:leading-relaxed max-w-md text-gray-600">{t.emptyHint}</p>
                                    <div data-testid="quick-guide" className="mt-2 sm:mt-4 w-full max-w-xl text-start space-y-2 text-xs text-gray-600 bg-white/80 border border-gray-200 rounded-2xl p-4 shadow-sm">
                                        <div className="font-bold text-gray-700 text-sm">{t.guideTitle}</div>
                                        <ul className="list-disc list-outside ps-5 space-y-1 mt-1 leading-snug sm:leading-relaxed">
                                            <li>{t.guideMic}</li>
                                            <li>{t.guideDrive}</li>
                                            <li>{t.guideVision}</li>
                                            <li>{t.guideAuto}</li>
                                        </ul>
                                        <div className="rounded-xl border border-gray-100 bg-gray-50 px-3 py-2">
                                            <div className="hidden lg:block">
                                                <div className="font-bold text-gray-700">{t.shortcutTitle}</div>
                                                <div className="mt-1 text-gray-600">{t.header.keyboard}</div>
                                            </div>
                                            <div className="lg:hidden">
                                                <div className="font-bold text-gray-700">{t.mobileTipTitle}</div>
                                                <div className="mt-1 text-gray-600">{t.mobileTipDesc}</div>
                                            </div>
                                        </div>
                                    </div>
                                </>
                            )
                        ) : interviewMode ? (
                            <p className="mt-8 text-sm font-bold text-indigo-700">{labels.speak}</p>
                        ) : (
                            <div className="mt-8 animate-pulse flex flex-col items-center">
                                <p className="text-sm font-bold text-indigo-600">{t.screen.cardReady}</p>
                                <p className="text-xs text-gray-600 mt-2">{t.screen.cardSpeakNow}</p>
                            </div>
                        )}
                    </div>
                )}

                <div className="flex flex-col gap-4">
                    {(status === ConnectionStatus.CONNECTING || status === ConnectionStatus.ERROR) && (
                        <div
                            role={status === ConnectionStatus.ERROR ? 'alert' : 'status'}
                            className={`px-4 py-3 rounded-xl border shadow-sm flex items-start justify-between gap-3 ${status === ConnectionStatus.ERROR
                                ? 'bg-red-50 border-red-200'
                                : 'bg-indigo-50 border-indigo-100'
                                }`}
                        >
                            <div className="min-w-0 flex-1">
                                <div
                                    className={`text-xs font-bold flex items-center gap-2 ${status === ConnectionStatus.ERROR ? 'text-red-700' : 'text-indigo-700'
                                        }`}
                                >
                                    {status === ConnectionStatus.CONNECTING && (
                                        <div className="w-4 h-4 border-2 border-indigo-300 border-t-indigo-700 rounded-full animate-spin" />
                                    )}
                                    <span>
                                        {status === ConnectionStatus.CONNECTING ? t.connecting : t.connectionError}
                                    </span>
                                </div>
                                {status === ConnectionStatus.ERROR && !!errorMessage && (
                                    <div className="mt-1 text-xs text-red-700 break-keep wrap-anywhere">{errorMessage}</div>
                                )}
                            </div>
                            {status === ConnectionStatus.ERROR && (
                                <button
                                    onClick={() => {
                                        connectToGemini();
                                    }}
                                    className="shrink-0 px-3 py-1.5 rounded-full bg-red-600 text-white text-xs font-bold hover:bg-red-700 transition-colors"
                                >
                                    {t.retry}
                                </button>
                            )}
                        </div>
                    )}

                    {interviewMode && visibleStart > 0 && (
                        <button
                            type="button"
                            data-testid="interview-show-earlier"
                            onClick={showEarlierRows}
                            className="self-center rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
                        >
                            {t.screen.cardEarlier.replace('{count}', String(Math.min(INTERVIEW_PAGE_SIZE, visibleStart)))}
                        </button>
                    )}
                    {visibleHistory.map((item, itemIndex) => {
                        const isEditing = editingItemId === item.id;
                        const isEditingOriginal = isEditing && editingField === 'original';
                        const isEditingTranslated = isEditing && editingField === 'translated';
                        const translationTargets = Object.keys(item.translations || {});
                        const hasTranslation = Boolean(item.translated?.trim());
                        const showOriginal = !isOutputOnly || (item.receivedLive &&
                            (!hasTranslation || item.isTranslating || item.translated === TRANSLATION_ERROR));

                        if (!interviewMode) {
                            // #154: general classroom card. Actions live in one row at the bottom
                            // of the translation box (never floating over the text).
                            const isFirstCard = itemIndex === 0;
                            const isLastCard = itemIndex === visibleHistory.length - 1;
                            const menuOpen = openMenuId === item.id;
                            const hasMenu = hasTranslation || !isFirstCard || !isLastCard;
                            const actionButton = 'inline-flex wrap-anywhere [&>svg]:shrink-0 min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 items-center justify-center gap-1 rounded-full px-1.5 sm:px-2 text-xs font-bold transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1';
                            const quietAction = `${actionButton} text-gray-600 hover:bg-indigo-50 hover:text-indigo-700`;
                            const menuItemClass = 'flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-start wrap-anywhere text-xs font-bold text-gray-700 transition-colors hover:bg-indigo-50 hover:text-indigo-700 focus-visible:bg-indigo-50 focus-visible:text-indigo-700 focus-visible:outline-none sm:min-h-9';
                            return (
                                <div key={item.id} data-testid="conversation-card" className="relative">
                                    {isEditing ? (
                                        <div className="relative z-30 rounded-xl border-2 border-indigo-500 bg-white p-3 shadow-xl animate-in fade-in zoom-in duration-200">
                                            <div className="space-y-3">
                                                <div className="space-y-1.5">
                                                    <label className="block text-xs font-black text-indigo-700">{t.cardEditOriginal}</label>
                                                    <textarea
                                                        dir="auto"
                                                        value={editOriginalText}
                                                        onChange={(e) => setEditOriginalText(e.target.value)}
                                                        aria-label={t.cardEditOriginal}
                                                        className="min-h-[80px] w-full resize-none rounded-lg border-none bg-gray-50 p-3 text-sm focus:ring-2 focus:ring-indigo-500"
                                                    />
                                                </div>
                                                <div className="space-y-1.5">
                                                    <label className="block text-xs font-black text-indigo-700">{t.cardEditTranslation}</label>
                                                    <textarea
                                                        dir="auto"
                                                        value={editTranslatedText}
                                                        onChange={(e) => setEditTranslatedText(e.target.value)}
                                                        aria-label={t.cardEditTranslation}
                                                        className="min-h-[80px] w-full resize-none rounded-lg border-none bg-gray-50 p-3 text-sm font-medium text-indigo-900 focus:ring-2 focus:ring-indigo-500"
                                                    />
                                                </div>
                                            </div>
                                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const words = editOriginalText.trim().split(/\s+/);
                                                        if (words.length > 1) handleSplitItem(item.id, Math.floor(words.length / 2));
                                                    }}
                                                    className="inline-flex min-h-11 sm:min-h-9 items-center rounded-full border border-orange-100 bg-orange-50 px-3 text-xs font-black text-orange-700 transition-all hover:bg-orange-100"
                                                >
                                                    {t.cardSplitHere}
                                                </button>
                                                <div className="flex gap-2">
                                                    <button type="button" onClick={() => setEditingItemId(null)} className="inline-flex min-h-11 sm:min-h-9 items-center rounded-full bg-gray-100 px-4 text-xs font-bold text-gray-700 transition-all hover:bg-gray-200 active:scale-95">{t.cardCancel}</button>
                                                    <button type="button" onClick={() => handleSaveEdit(item.id)} className="inline-flex min-h-11 sm:min-h-9 items-center rounded-full bg-indigo-600 px-4 text-xs font-bold text-white transition-all hover:bg-indigo-700 hover:shadow-md active:scale-95">{t.cardSave}</button>
                                                </div>
                                            </div>
                                        </div>
                                    ) : (
                                        <>
                                            {item.sourceKind === 'image' && (
                                                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                                                    <span data-testid="card-board-badge" className="inline-block w-fit rounded-full bg-emerald-100 px-2 py-1 text-xs font-bold text-emerald-800">
                                                        {t.screen.cardVisionBoard}
                                                    </span>
                                                    {item.visionNotificationId && onOpenVision && (
                                                        <button
                                                            type="button"
                                                            data-testid="card-vision-open"
                                                            onClick={(event) => { event.stopPropagation(); onOpenVision(item.visionNotificationId as string); }}
                                                            className="min-h-11 min-w-11 rounded-full border border-emerald-200 bg-white px-3 py-1 text-xs font-black text-emerald-800 transition hover:bg-emerald-50 active:scale-95 sm:min-h-9"
                                                        >
                                                            {t.screen.cardVisionOpen}
                                                        </button>
                                                    )}
                                                </div>
                                            )}
                                            {showOriginal && (
                                                <div data-testid="card-original" dir="auto" className="wrap-anywhere rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm leading-relaxed text-gray-800 shadow-sm md:px-4 md:py-2.5 md:text-base">
                                                    {item.original}
                                                </div>
                                            )}
                                            <div
                                                data-testid="card-translation"
                                                className={`${showOriginal ? 'mt-1' : ''} rounded-xl border px-3 py-2 text-sm leading-relaxed transition-all md:px-4 md:py-2.5 md:text-base ${item.isTranslating ? 'border-gray-100 bg-gray-50' : 'border-indigo-100 bg-indigo-50/50 shadow-sm'}`}
                                            >
                                                {item.isTranslating ? (
                                                    <div role="status" aria-label={t.screen.cardTranslating} className="flex h-6 items-center gap-1" data-testid="card-translating">
                                                        <div className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400"></div>
                                                        <div className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400 delay-75"></div>
                                                        <div className="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400 delay-150"></div>
                                                    </div>
                                                ) : (
                                                    <>
                                                        {item.translationStale && (
                                                            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                                                                <span className="inline-block w-fit rounded-full bg-amber-100 px-2 py-1 text-xs font-bold text-amber-800">
                                                                    {t.screen.cardSourceEdited}
                                                                </span>
                                                                {onRetranslate && (
                                                                    <button
                                                                        type="button"
                                                                        data-testid="card-retranslate"
                                                                        onClick={(event) => { event.stopPropagation(); onRetranslate(item); }}
                                                                        className="min-h-11 min-w-11 rounded-full border border-amber-200 bg-white px-3 py-1 text-xs font-black text-amber-800 transition hover:bg-amber-50 active:scale-95 sm:min-h-9"
                                                                    >
                                                                        {t.screen.cardRetranslate}
                                                                    </button>
                                                                )}
                                                            </div>
                                                        )}
                                                        {hasTranslation && (
                                                            <span data-testid="card-translated-text" dir="auto" className="block wrap-anywhere whitespace-pre-wrap font-medium text-indigo-900">
                                                                {displayTranslation(item.translated, t)}
                                                            </span>
                                                        )}
                                                        <div ref={menuOpen ? menuRowRef : undefined} className={`${hasTranslation ? 'mt-1.5' : ''} flex items-center justify-end gap-0.5 sm:gap-1`} data-testid="card-actions">
                                                            {hasTranslation && (
                                                                <button
                                                                    type="button"
                                                                    data-testid="card-play"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        if (item.ttsStatus === 'playing') stopTTS();
                                                                        else playTTS(item.translated, item.id);
                                                                    }}
                                                                    className={`${actionButton} border border-indigo-500 bg-white text-indigo-700 hover:bg-indigo-50`}
                                                                    aria-label={item.ttsStatus === 'playing' ? t.cardStop : t.cardPlay}
                                                                    aria-busy={item.ttsStatus === 'loading'}
                                                                >
                                                                    {item.ttsStatus === 'loading' ? (
                                                                        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-indigo-300 border-t-indigo-600" aria-hidden="true" />
                                                                    ) : item.ttsStatus === 'playing' ? (
                                                                        <svg className="h-3.5 w-3.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" /></svg>
                                                                    ) : item.ttsStatus === 'error' ? (
                                                                        <svg className="h-4 w-4 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                                                    ) : (
                                                                        <svg className="h-3.5 w-3.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                                                                    )}
                                                                    <span>{item.ttsStatus === 'playing' ? t.cardStop : t.cardPlay}</span>
                                                                </button>
                                                            )}
                                                            {hasTranslation && (
                                                                <button
                                                                    type="button"
                                                                    data-testid="card-copy"
                                                                    onClick={(e) => { e.stopPropagation(); copyToClipboard(item.translated); }}
                                                                    className={quietAction}
                                                                >
                                                                    <CopyIcon />
                                                                    <span>{t.cardCopy}</span>
                                                                </button>
                                                            )}
                                                            <button
                                                                type="button"
                                                                data-testid="card-edit"
                                                                onClick={(e) => { e.stopPropagation(); startEditing(item); }}
                                                                className={quietAction}
                                                            >
                                                                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                                                                <span>{t.cardEdit}</span>
                                                            </button>
                                                            {hasMenu && (
                                                                <div className="relative">
                                                                    <button
                                                                        type="button"
                                                                        data-testid="card-more"
                                                                        ref={menuOpen ? menuButtonRef : undefined}
                                                                        aria-haspopup="menu"
                                                                        aria-expanded={menuOpen}
                                                                        aria-controls={menuOpen ? `card-menu-${item.id}` : undefined}
                                                                        aria-label={t.cardMore}
                                                                        onMouseDown={event => {
                                                                            // Moving focus on press would close the old menu on blur.
                                                                            if (openMenuId && !menuOpen) event.preventDefault();
                                                                        }}
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            if (menuOpen) {
                                                                                closeMenu();
                                                                            } else {
                                                                                setMenuPlacement('down');
                                                                                setOpenMenuId(item.id);
                                                                            }
                                                                        }}
                                                                        className={quietAction}
                                                                    >
                                                                        <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
                                                                        <span className="hidden sm:inline">{t.cardMore}</span>
                                                                    </button>
                                                                    {menuOpen && (
                                                                        <div
                                                                            ref={menuRef}
                                                                            id={`card-menu-${item.id}`}
                                                                            role="menu"
                                                                            aria-label={t.cardMore}
                                                                            data-testid="card-menu"
                                                                            data-placement={menuPlacement}
                                                                            onKeyDown={handleMenuKeyDown}
                                                                            onBlur={(event) => {
                                                                                const next = event.relatedTarget;
                                                                                if (next !== menuButtonRef.current && !event.currentTarget.contains(next)) closeMenu();
                                                                            }}
                                                                            className={`absolute end-0 z-40 w-max min-w-[10.5rem] max-w-[calc(100vw-4rem)] rounded-xl border border-gray-200 bg-white p-1 shadow-xl ${menuPlacement === 'up' ? 'bottom-full mb-1' : 'top-full mt-1'}`}
                                                                        >
                                                                            {hasTranslation && (
                                                                                <button
                                                                                    type="button"
                                                                                    role="menuitem"
                                                                                    data-testid="menu-copy-both"
                                                                                    onClick={() => {
                                                                                        menuButtonRef.current?.focus();
                                                                                        closeMenu();
                                                                                        copyToClipboard(`${item.original}\n${item.translated}`);
                                                                                    }}
                                                                                    className={menuItemClass}
                                                                                >
                                                                                    <CopyIcon />
                                                                                    <span className="min-w-0 break-keep wrap-anywhere">{t.cardCopyBoth}</span>
                                                                                </button>
                                                                            )}
                                                                            {!isFirstCard && (
                                                                                <button
                                                                                    type="button"
                                                                                    role="menuitem"
                                                                                    data-testid="menu-merge-above"
                                                                                    onClick={() => { closeMenu(); handleMergeWithAbove(item.id); }}
                                                                                    className={menuItemClass}
                                                                                >
                                                                                    <svg className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" /></svg>
                                                                                    <span className="min-w-0 break-keep wrap-anywhere">{t.cardMergeAbove}</span>
                                                                                </button>
                                                                            )}
                                                                            {!isLastCard && (
                                                                                <button
                                                                                    type="button"
                                                                                    role="menuitem"
                                                                                    data-testid="menu-merge-below"
                                                                                    onClick={() => { closeMenu(); handleMergeWithBelow(item.id); }}
                                                                                    className={menuItemClass}
                                                                                >
                                                                                    <svg className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                                                                                    <span className="min-w-0 break-keep wrap-anywhere">{t.cardMergeBelow}</span>
                                                                                </button>
                                                                            )}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </>
                                                )}
                                            </div>
                                        </>
                                    )}
                                </div>
                            );
                        }

                        if (interviewMode && !isOutputOnly) {
                            const sourceEditLabel = item.sourceKind === 'voice'
                                ? labels.editTranscript
                                : t.screen.cardEditSource;
                            const translationEditLabel = t.screen.cardEditTranslated;
                            const answerTranslationFresh = isAnswerTranslationFresh(
                                item,
                                item.suggestedAnswer,
                                item.activeTarget,
                            );
                            const hasAnswerAssist = item.answerStatus === 'loading'
                                || item.answerStatus === 'ready'
                                || item.answerStatus === 'error';
                            const answerExpanded = answerAutoExpand
                                ? !collapsedAnswerIds.has(item.id)
                                : expandedAnswerIds.has(item.id);
                            const showAnswerRow = answerExpanded && hasAnswerAssist;
                            const answerToggleLabel = item.answerStatus === 'loading'
                                ? t.screen.cardPreparingAnswer
                                : answerExpanded
                                    ? t.screen.cardHideAnswer
                                    : t.screen.cardShowAnswer;

                            return (
                                <div key={item.id} data-testid="interview-row" data-source-kind={item.sourceKind || ''} data-speaker={item.speakerHint || ''} className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 items-stretch">
                                    <div
                                        data-testid="transcript-cell"
                                        className="relative min-w-0 rounded-xl border border-slate-200 bg-slate-50/80 p-4 text-sm leading-relaxed text-slate-900 shadow-sm md:text-base"
                                    >
                                        <div className="mb-2 flex flex-wrap items-center gap-2 pe-9 text-xs font-black uppercase tracking-wide text-slate-600">
                                            <span>
                                                {item.sourceKind === 'image'
                                                    ? t.screen.cardFromImage
                                                    : labels.transcript}
                                                {item.sourceLanguage && <> · <bdi dir="auto">{item.sourceLanguage}</bdi></>}
                                            </span>
                                            {item.speakerHint && (
                                                <span
                                                    data-testid="speaker-badge"
                                                    className={`rounded-full px-2 py-0.5 text-xs font-black normal-case tracking-normal ${
                                                        item.speakerHint === 'me'
                                                            ? 'bg-indigo-100 text-indigo-700'
                                                            : 'bg-emerald-100 text-emerald-700'
                                                    }`}
                                                >
                                                    {item.speakerHint === 'me'
                                                        ? t.screen.cardMe
                                                        : t.screen.cardCounterpart}
                                                </span>
                                            )}
                                        </div>
                                        {isEditingOriginal ? (
                                            <div className="flex flex-col gap-3">
                                                <textarea
                                                    dir="auto"
                                                    autoFocus
                                                    value={editOriginalText}
                                                    onChange={(event) => setEditOriginalText(event.target.value)}
                                                    className="min-h-[120px] w-full flex-1 resize-y rounded-lg border border-slate-200 bg-white p-3 text-base leading-relaxed text-slate-950 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                                    aria-label={sourceEditLabel}
                                                />
                                                <div className="flex justify-end gap-2">
                                                    <button type="button" onClick={() => setEditingItemId(null)} className="rounded-full bg-gray-100 px-4 py-2 text-xs font-bold text-gray-600 hover:bg-gray-200">{t.cardCancel}</button>
                                                    <button type="button" onClick={() => handleSaveEdit(item.id)} className="rounded-full bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700">{t.cardSave}</button>
                                                </div>
                                            </div>
                                        ) : (
                                            <>
                                                <div dir="auto" className="whitespace-pre-wrap">{item.original}</div>
                                                {!item.isTranslating && (
                                                    <button
                                                        type="button"
                                                        onClick={(event) => { event.stopPropagation(); startEditing(item, 'original'); }}
                                                        className="absolute end-2 top-2 rounded-lg border border-slate-200 bg-white/95 p-1.5 text-slate-500 shadow-sm transition hover:border-indigo-600 hover:bg-indigo-600 hover:text-white"
                                                        title={sourceEditLabel}
                                                        aria-label={sourceEditLabel}
                                                    >
                                                        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                                                    </button>
                                                )}
                                            </>
                                        )}
                                    </div>

                                    <div
                                        data-testid="question-translation-cell"
                                        className={'relative min-w-0 rounded-xl border p-4 text-sm leading-relaxed text-sky-950 shadow-sm transition-all md:text-base ' + (item.isTranslating ? 'border-sky-100 bg-sky-50/45' : 'border-sky-100 bg-sky-50/75')}
                                    >
                                        <div className={`mb-2 text-xs font-black uppercase tracking-wide text-sky-700 ${!item.isTranslating && !isEditingTranslated ? 'min-h-8 pe-32' : ''}`}>
                                            {t.screen.cardTranslation}
                                            {item.activeTarget && <> · <bdi dir="auto">{item.activeTarget}</bdi></>}
                                        </div>
                                        {item.isTranslating ? (
                                            <div role="status" aria-label={t.screen.cardTranslating} className="flex h-8 items-center gap-1" data-testid="question-translation-loading">
                                                <div className="h-1.5 w-1.5 animate-bounce rounded-full bg-sky-400" />
                                                <div className="h-1.5 w-1.5 animate-bounce rounded-full bg-sky-400 delay-75" />
                                                <div className="h-1.5 w-1.5 animate-bounce rounded-full bg-sky-400 delay-150" />
                                            </div>
                                        ) : isEditingTranslated ? (
                                            <div className="flex flex-1 flex-col gap-3">
                                                <textarea
                                                    dir="auto"
                                                    autoFocus
                                                    value={editTranslatedText}
                                                    onChange={(event) => setEditTranslatedText(event.target.value)}
                                                    className="min-h-[120px] w-full flex-1 resize-y rounded-lg border border-sky-200 bg-white p-3 text-base font-medium leading-relaxed text-sky-950 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                                    aria-label={translationEditLabel}
                                                />
                                                <div className="flex justify-end gap-2">
                                                    <button type="button" onClick={() => setEditingItemId(null)} className="rounded-full bg-gray-100 px-4 py-2 text-xs font-bold text-gray-600 hover:bg-gray-200">{t.cardCancel}</button>
                                                    <button type="button" onClick={() => handleSaveEdit(item.id)} className="rounded-full bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700">{t.cardSave}</button>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="flex flex-col gap-3">
                                                {translationTargets.length > 1 && (
                                                    <div role="group" aria-label={t.screen.cardSwitchLanguage} className="flex flex-wrap items-center gap-1.5">
                                                        {translationTargets.map((target) => (
                                                            <button
                                                                key={target}
                                                                type="button"
                                                                onClick={(event) => {
                                                                    event.stopPropagation();
                                                                    onSelectTranslationTarget?.(item.id, target);
                                                                }}
                                                                aria-pressed={item.activeTarget === target}
                                                                title={t.screen.cardSwitchLanguage}
                                                                className={'rounded-full border px-2 py-0.5 text-xs font-black uppercase tracking-wide transition-all ' + (item.activeTarget === target
                                                                    ? 'border-sky-700 bg-sky-700 text-white shadow-sm'
                                                                    : 'border-sky-200 bg-white text-sky-700 hover:bg-sky-50')}
                                                            >
                                                                <bdi dir="auto">{target}</bdi>
                                                            </button>
                                                        ))}
                                                    </div>
                                                )}
                                                {item.translationStale && (
                                                    <span className="w-fit rounded-full bg-amber-100 px-2 py-1 text-xs font-bold text-amber-800">
                                                        {t.screen.cardSourceEdited}
                                                    </span>
                                                )}
                                                <span dir="auto" className="block whitespace-pre-wrap font-medium text-sky-950">
                                                    {displayTranslation(item.translated, t) || t.screen.cardNoTranslation}
                                                </span>
                                                <div className="absolute end-2 top-2 z-10 flex items-center gap-1" data-testid="translation-row-actions">
                                                    <button
                                                        type="button"
                                                        onClick={(event) => { event.stopPropagation(); startEditing(item, 'translated'); }}
                                                        className="flex h-10 w-10 items-center justify-center rounded-lg border border-sky-100 bg-white/95 text-slate-500 shadow-sm transition hover:border-indigo-600 hover:bg-indigo-600 hover:text-white active:scale-95 sm:h-9 sm:w-9"
                                                        title={translationEditLabel}
                                                        aria-label={translationEditLabel}
                                                    >
                                                        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                                                    </button>
                                                    {item.translated && (
                                                        <button
                                                            type="button"
                                                            onClick={(event) => {
                                                                event.stopPropagation();
                                                                if (item.ttsStatus === 'playing') stopTTS();
                                                                else playTTS(item.translated, item.id);
                                                            }}
                                                            className="flex h-10 w-10 items-center justify-center rounded-lg border border-sky-100 bg-white/95 text-sky-700 shadow-sm transition hover:bg-sky-50 active:scale-95 sm:h-9 sm:w-9"
                                                            title={item.ttsStatus === 'playing' ? t.cardStop : t.cardPlay}
                                                            aria-label={item.ttsStatus === 'playing' ? t.cardStop : t.cardPlay}
                                                            aria-busy={item.ttsStatus === 'loading'}
                                                        >
                                                            {item.ttsStatus === 'loading' ? (
                                                                <span className="h-4 w-4 animate-spin rounded-full border-2 border-sky-300 border-t-sky-600" aria-hidden="true" />
                                                            ) : item.ttsStatus === 'playing' ? (
                                                                <svg className="h-3.5 w-3.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6h12v12H6z" /></svg>
                                                            ) : item.ttsStatus === 'error' ? (
                                                                <svg className="h-4 w-4 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                                            ) : (
                                                                <svg className="h-3.5 w-3.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                                                            )}
                                                        </button>
                                                    )}
                                                    {onRetranslate && (
                                                        <button
                                                            type="button"
                                                            onClick={(event) => { event.stopPropagation(); onRetranslate(item); }}
                                                            className="flex h-10 w-10 items-center justify-center rounded-lg border border-sky-200 bg-white/95 text-sky-700 shadow-sm transition hover:bg-sky-50 active:scale-95 sm:h-9 sm:w-9"
                                                            title={t.screen.cardRetranslate}
                                                            aria-label={t.screen.cardRetranslate}
                                                        >
                                                            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v6h6M20 20v-6h-6M5.5 15a7 7 0 0011.8 2.6L20 14M4 10l2.7-3.6A7 7 0 0118.5 9" />
                                                            </svg>
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {hasAnswerAssist && (
                                        <div className="sm:col-span-2 -mt-1">
                                            <button
                                                type="button"
                                                data-testid="answer-row-toggle"
                                                aria-expanded={answerExpanded}
                                                onClick={() => toggleAnswerRow(item.id)}
                                                className="flex w-full items-center justify-between rounded-xl border border-gray-200 bg-white/90 px-4 py-2.5 text-start text-sm font-bold text-gray-700 shadow-sm transition hover:border-emerald-200 hover:bg-emerald-50/40 active:scale-[0.995]"
                                            >
                                                <span className="flex min-w-0 items-center gap-2">
                                                    <span className={`h-2 w-2 shrink-0 rounded-full ${item.answerStatus === 'ready' ? 'bg-emerald-400' : item.answerStatus === 'error' ? 'bg-rose-400' : 'bg-amber-300'}`} aria-hidden="true" />
                                                    <span>{answerToggleLabel}</span>
                                                </span>
                                                <svg
                                                    className={`h-4 w-4 shrink-0 text-gray-400 transition-transform ${answerExpanded ? 'rotate-180' : ''}`}
                                                    fill="none"
                                                    stroke="currentColor"
                                                    viewBox="0 0 24 24"
                                                    aria-hidden="true"
                                                >
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                                </svg>
                                            </button>
                                        </div>
                                    )}

                                    {showAnswerRow && (
                                        <>
                                            <div
                                                data-testid="suggested-answer"
                                                data-answer-language={item.answerLanguage || ''}
                                                className="min-w-0 rounded-xl border border-emerald-100 bg-emerald-50/70 p-4 text-emerald-950 shadow-sm"
                                            >
                                                <div className="mb-2 text-xs font-black uppercase tracking-wide text-emerald-700">
                                                    {t.screen.cardSuggestedAnswer}
                                                    {item.answerLanguage && <> · <bdi dir="auto">{item.answerLanguage}</bdi></>}
                                                </div>
                                                {item.answerStatus === 'loading' && (
                                                    <div role="status" className="flex min-h-10 items-center gap-2 text-sm font-bold text-emerald-600" data-testid="answer-assist-loading">
                                                        <span className="h-4 w-4 animate-spin rounded-full border-2 border-emerald-200 border-t-emerald-600" aria-hidden="true" />
                                                        {t.screen.cardDraftingAnswer}
                                                    </div>
                                                )}
                                                {item.answerStatus === 'error' && (
                                                    <div role="alert" className="text-sm font-bold text-rose-600" data-testid="answer-assist-error">
                                                        {t.screen.cardAnswerFailed}
                                                    </div>
                                                )}
                                                {item.answerStatus === 'ready' && item.suggestedAnswer && (
                                                    <div dir="auto" className="whitespace-pre-wrap text-base font-medium leading-7 text-emerald-950 md:text-lg md:leading-8" data-testid="suggested-answer-text">
                                                        {item.suggestedAnswer}
                                                    </div>
                                                )}
                                            </div>

                                            <div
                                                data-testid="answer-translation-cell"
                                                className="min-w-0 rounded-xl border border-amber-100 bg-amber-50/65 p-4 text-amber-950 shadow-sm"
                                            >
                                                <div className="mb-2 text-xs font-black uppercase tracking-wide text-amber-700">
                                                    {t.screen.cardAnswerTranslation}
                                                    {(item.answerTranslationLanguage || item.activeTarget) && <> · <bdi dir="auto">{item.answerTranslationLanguage || item.activeTarget}</bdi></>}
                                                </div>
                                                {item.answerStatus === 'loading' || item.answerTranslationStatus === 'loading' ? (
                                                    <div role="status" className="flex min-h-10 items-center gap-2 text-sm font-bold text-amber-700" data-testid="answer-translation-loading">
                                                        <span className="h-4 w-4 animate-spin rounded-full border-2 border-amber-200 border-t-amber-600" aria-hidden="true" />
                                                        {t.screen.cardTranslatingAnswer}
                                                    </div>
                                                ) : item.answerTranslationStatus === 'error' ? (
                                                    <div role="alert" className="text-sm font-bold text-rose-600" data-testid="answer-translation-error">
                                                        {t.screen.cardAnswerTranslationFailed}
                                                    </div>
                                                ) : answerTranslationFresh && item.answerTranslation ? (
                                                    <div dir="auto" className="whitespace-pre-wrap text-base leading-7 text-amber-950 md:text-lg md:leading-8" data-testid="answer-translation">
                                                        {item.answerTranslation}
                                                    </div>
                                                ) : (
                                                    <div className="text-sm text-amber-800">
                                                        {t.screen.cardAnswerTranslationHint}
                                                    </div>
                                                )}
                                            </div>
                                        </>
                                    )}
                                </div>
                            );
                        }

                        return (
                            <div key={item.id} className="group relative">
                                {isEditing ? (
                                    <div className="bg-white border-2 border-indigo-500 p-4 rounded-xl shadow-xl animate-in fade-in zoom-in duration-200 z-30 relative">
                                        <div className="space-y-4">
                                            <div className="space-y-1.5">
                                                <label className="text-xs uppercase font-black text-indigo-600 tracking-wider">{t.cardEditOriginal}</label>
                                                <textarea
                                                    dir="auto"
                                                    aria-label={t.cardEditOriginal}
                                                    value={editOriginalText}
                                                    onChange={(e) => {
                                                        const val = e.target.value;
                                                        setEditOriginalText(val);
                                                        const words = val.trim().split(/\s+/);
                                                        const splitIdx = Math.floor(words.length / 2);
                                                        // handleSplitItem logic is outside if needed but we show a helper button
                                                    }}
                                                    className="w-full bg-gray-50 border-none rounded-lg p-3 text-sm focus:ring-2 focus:ring-indigo-500 min-h-[80px] resize-none"
                                                />
                                            </div>
                                            <div className="space-y-1.5">
                                                <label className="text-xs uppercase font-black text-indigo-600 tracking-wider">{t.cardEditTranslation}</label>
                                                <textarea
                                                    dir="auto"
                                                    aria-label={t.cardEditTranslation}
                                                    value={editTranslatedText}
                                                    onChange={(e) => setEditTranslatedText(e.target.value)}
                                                    className="w-full bg-gray-50 border-none rounded-lg p-3 text-sm focus:ring-2 focus:ring-indigo-500 min-h-[80px] resize-none font-medium text-indigo-900"
                                                />
                                            </div>
                                        </div>
                                        <div className="flex flex-wrap items-center justify-between gap-2 mt-4 pt-4 border-t border-gray-100">
                                            <div className="flex gap-1">
                                                <button
                                                    onClick={() => {
                                                        const words = editOriginalText.trim().split(/\s+/);
                                                        if (words.length > 1) {
                                                            handleSplitItem(item.id, Math.floor(words.length / 2));
                                                        }
                                                    }}
                                                    className="px-3 py-2 rounded-full bg-orange-50 text-orange-700 text-xs font-black hover:bg-orange-100 transition-all border border-orange-100"
                                                >
                                                    {t.cardSplitHere}
                                                </button>
                                            </div>
                                            <div className="flex gap-2">
                                                <button
                                                    onClick={() => setEditingItemId(null)}
                                                    className="px-4 py-2 rounded-full bg-gray-100 text-gray-600 text-xs font-bold hover:bg-gray-200 transition-all active:scale-95"
                                                >
                                                    {t.cardCancel}
                                                </button>
                                                <button
                                                    onClick={() => handleSaveEdit(item.id)}
                                                    className="px-4 py-2 rounded-full bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 hover:shadow-md transition-all active:scale-95"
                                                >
                                                    {t.cardSave}
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                ) : (
                                    <>
                                        {/* Always visible 3-dot menu for mobile + hover buttons for desktop */}
                                        {!item.isTranslating && (
                                            <div className="absolute top-2 end-2 z-20 flex items-center gap-1">
                                                {/* 3-dot menu button (always visible) */}
                                                <div className="relative">
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            startEditing(item);
                                                        }}
                                                        className="p-1.5 bg-white/80 backdrop-blur-sm border border-gray-200 rounded-lg shadow-sm text-gray-500 hover:bg-indigo-600 hover:text-white hover:border-indigo-600 transition-all active:scale-95 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                                                        title={t.cardEdit}
                                                        aria-label={t.cardEdit}
                                                    >
                                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                                                        </svg>
                                                    </button>
                                                </div>

                                                {/* Desktop-only hover buttons */}
                                                <div className="hidden md:flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleMergeWithAbove(item.id);
                                                        }}
                                                        className="p-1.5 bg-white border border-gray-100 rounded-lg shadow-sm hover:bg-indigo-600 hover:text-white transition-all text-gray-400"
                                                        title={t.screen.cardMergeItemAbove}
                                                        aria-label={t.screen.cardMergeItemAbove}
                                                    >
                                                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" /></svg>
                                                    </button>
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleMergeWithBelow(item.id);
                                                        }}
                                                        className="p-1.5 bg-white border border-gray-100 rounded-lg shadow-sm hover:bg-indigo-600 hover:text-white transition-all text-gray-400"
                                                        title={t.screen.cardMergeItemBelow}
                                                        aria-label={t.screen.cardMergeItemBelow}
                                                    >
                                                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                                                    </button>
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            copyToClipboard(`${item.original}\n${item.translated}`);
                                                        }}
                                                        className="p-1.5 bg-white border border-gray-100 rounded-lg shadow-sm hover:bg-indigo-600 hover:text-white transition-all text-gray-400"
                                                        title={t.cardCopy}
                                                        aria-label={t.cardCopyBoth}
                                                    >
                                                        <CopyIcon />
                                                    </button>
                                                </div>
                                            </div>
                                        )}


                                        <div className={interviewMode && !isOutputOnly ? 'grid grid-cols-2 gap-4 items-stretch' : ''}>
                                        {showOriginal && (
                                            <div dir="auto" className="bg-white border border-gray-200 p-4 rounded-xl shadow-sm text-gray-800 leading-relaxed text-sm md:text-base">
                                                {item.original}
                                            </div>
                                        )}

                                        <div
                                            className={`${showOriginal ? 'mt-2' : ''} p-4 rounded-xl border transition-all text-sm md:text-base relative ${item.isTranslating
                                                ? 'bg-gray-50 border-gray-100'
                                                : 'bg-indigo-50/50 border-indigo-100 shadow-sm'
                                                }`}
                                        >
                                            {item.isTranslating ? (
                                                <div role="status" aria-label={t.screen.cardTranslating} className="flex gap-1 h-6 items-center">
                                                    <div className="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce"></div>
                                                    <div className="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce delay-75"></div>
                                                    <div className="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce delay-150"></div>
                                                </div>
                                            ) : (
                                                <div className="flex flex-col gap-3 pe-9 md:pe-36">
                                                    {item.translationStale && (
                                                        <span className="w-fit rounded-full bg-amber-100 px-2 py-1 text-xs font-bold text-amber-800">
                                                            {t.screen.cardSourceEdited}
                                                        </span>
                                                    )}
                                                    <span dir="auto" className="text-indigo-900 font-medium leading-relaxed text-sm md:text-base block">
                                                        {displayTranslation(item.translated, t) || (interviewMode ? t.screen.cardNoTranslation : '')}
                                                    </span>
                                                    {item.translated && (
                                                        <div className="flex items-center gap-2">
                                                            <button
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    if (item.ttsStatus === 'playing') {
                                                                        stopTTS();
                                                                    } else {
                                                                        playTTS(item.translated, item.id);
                                                                    }
                                                                }}
                                                                className="flex items-center gap-2 px-3 py-2 rounded-lg bg-white border border-indigo-100 shadow-sm text-indigo-600 hover:bg-indigo-50 active:scale-95 transition text-xs font-bold"
                                                                aria-label={item.ttsStatus === 'playing' ? t.cardStop : t.cardPlay}
                                                                aria-busy={item.ttsStatus === 'loading'}
                                                            >
                                                                {item.ttsStatus === 'loading' ? (
                                                                    <div className="w-4 h-4 border-2 border-indigo-300 border-t-indigo-600 rounded-full animate-spin" />
                                                                ) : item.ttsStatus === 'playing' ? (
                                                                    <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" /></svg>
                                                                ) : item.ttsStatus === 'error' ? (
                                                                    <svg className="w-4 h-4 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                                                ) : (
                                                                    <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                                                                )}
                                                                <span className="hidden sm:inline">{item.ttsStatus === 'playing' ? t.cardStop : t.cardPlay}</span>
                                                            </button>
                                                        </div>
                                                    )}
                                                    {interviewMode && onRetranslate && (
                                                        <button
                                                            type="button"
                                                            onClick={(event) => {
                                                                event.stopPropagation();
                                                                onRetranslate(item);
                                                            }}
                                                            className="w-fit rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-50"
                                                        >
                                                            {t.screen.cardRetranslate}
                                                        </button>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                        </div>
                                    </>
                                )}
                            </div>
                        );
                    })}

                    {/* Live transcription keeps the original two-column Global Classroom layout. */}
                    {(currentTurnText || currentTurnTranslation) && (
                        isOutputOnly ? (
                            <div className="opacity-80">
                                <div dir="auto" className="border border-indigo-100 bg-indigo-50/60 p-4 rounded-xl text-indigo-900 font-medium">
                                    {currentTurnTranslation || <span role="status" aria-label={t.screen.cardTranslating}>...</span>}
                                </div>
                            </div>
                        ) : (
                            <div className="grid grid-cols-2 gap-4 opacity-80">
                                <div dir="auto" className="bg-gray-50 border border-gray-300 border-dashed p-4 rounded-xl text-gray-700 italic animate-pulse">
                                    {currentTurnText || t.statusListening}
                                </div>
                                <div className="border border-indigo-200 border-dashed bg-indigo-50/60 p-4 rounded-xl text-indigo-900">
                                    {!interviewMode && (
                                        <div className="mb-1 flex items-center justify-between gap-2 text-xs font-black uppercase tracking-wide text-indigo-700">
                                            <span>{t.screen.cardPendingTranslation}</span>
                                        </div>
                                    )}
                                    <div dir="auto" className={currentTurnTranslation ? 'font-medium' : 'text-gray-300 italic'}>
                                        {currentTurnTranslation || <span role="status" aria-label={t.screen.cardTranslating}>...</span>}
                                    </div>
                                </div>
                            </div>
                        )
                    )}
                </div>
                {!hasClassroomCards && !empty && <div className={interviewMode ? 'h-48' : 'h-40'} />}
            </div>

            {interviewMode && !isFollowingLatest && pendingNewRows > 0 && (
                <button
                    type="button"
                    data-testid="interview-latest-button"
                    onClick={scrollToLatest}
                    className="absolute bottom-52 end-4 max-w-[calc(100%-5rem)] wrap-anywhere z-50 inline-flex min-h-10 items-center gap-2 rounded-full border border-indigo-200 bg-white/95 px-4 py-2 text-xs font-black text-indigo-700 shadow-lg backdrop-blur-md transition hover:bg-indigo-50 active:scale-95 sm:bottom-28 sm:max-w-[calc(50%-2rem)]"
                >
                    <span aria-hidden="true">↓</span>
                    {latestLabel}
                </button>
            )}

            {!interviewMode && followEnabled && !isFollowingLatest && (
                <button
                    type="button"
                    data-testid="scroll-latest-button"
                    onClick={scrollToLatest}
                    className="absolute bottom-52 end-4 max-w-[calc(100%-2rem)] wrap-anywhere z-50 inline-flex min-h-10 items-center gap-2 rounded-full border border-indigo-200 bg-white/95 px-4 py-2 text-xs font-black text-indigo-700 shadow-lg backdrop-blur-md transition hover:bg-indigo-50 active:scale-95"
                >
                    <span aria-hidden="true">↓</span>
                    {latestLabel}
                </button>
            )}

            {/* Keep the focus toggle above the composer, opposite the Latest button. */}
            {interviewMode && onToggleFocusMode && (
                <button
                    type="button"
                    data-testid="interview-focus-toggle"
                    aria-pressed={focusMode}
                    aria-label={focusLabel}
                    title={focusLabel}
                    onClick={onToggleFocusMode}
                    className={`absolute bottom-52 start-3 z-50 flex min-h-10 min-w-10 items-center justify-center rounded-full border shadow-lg backdrop-blur-md transition active:scale-95 ${focusMode
                        ? 'border-indigo-600 bg-indigo-600 text-white hover:bg-indigo-700'
                        : 'border-indigo-200 bg-white/95 text-indigo-700 hover:bg-indigo-50'}`}
                >
                    {focusMode ? (
                        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 3v5a2 2 0 0 1-2 2H1M16 3v5a2 2 0 0 0 2 2h5M8 21v-5a2 2 0 0 1-2-2H1M16 21v-5a2 2 0 0 0 2-2h5" />
                        </svg>
                    ) : (
                        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 3h6v6M9 3H3v6M15 21h6v-6M9 21H3v-6" />
                        </svg>
                    )}
                </button>
            )}

            {interviewMode && !isOutputOnly && onSubmitText && (
                <div className="fixed bottom-[104px] start-3 end-3 z-40 sm:start-4 sm:end-[calc(50%+8px)]">
                    <div className="flex items-end gap-2 rounded-2xl border border-gray-200 bg-white/95 p-2 shadow-lg backdrop-blur-md focus-within:border-indigo-300 focus-within:ring-2 focus-within:ring-indigo-100">
                            <textarea
                                dir="auto"
                                value={interviewDraft}
                                onChange={(event) => setInterviewDraft(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                                        event.preventDefault();
                                        submitInterviewDraft();
                                    }
                                }}
                                rows={1}
                                aria-label={t.screen.cardInterviewInput}
                                aria-describedby="interview-keyboard-hint"
                                placeholder={t.screen.cardInterviewPlaceholder}
                                className="max-h-28 min-h-10 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-2 py-2 text-sm leading-relaxed text-gray-900 outline-none placeholder:text-gray-400"
                            />
                            <button
                                type="button"
                                onClick={submitInterviewDraft}
                                disabled={!interviewDraft.trim()}
                                className="mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white shadow-sm transition hover:bg-indigo-700 disabled:bg-gray-300"
                                title={t.screen.cardTranslateEnter}
                                aria-label={t.screen.cardTranslateTyped}
                            >
                                <svg className="h-4 w-4 rtl:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M5 12h14m-6-6 6 6-6 6" />
                                </svg>
                            </button>
                    </div>
                    <div id="interview-keyboard-hint" className="mt-1 max-w-[calc(50%-2rem)] wrap-anywhere ps-2 text-xs font-medium leading-tight text-gray-600 sm:max-w-none">
                        {t.screen.cardKeyboardHint}
                    </div>
                </div>
            )}
        </div>
    );
};

export default memo(ConversationList);
