import { useCallback, useRef, useState, type RefObject } from 'react';

/**
 * Scroll-follow ("따라가기") logic shared by general and interview modes (#126).
 *
 * Behaviour (identical in both modes):
 * - While following, new content scrolls the pane to the very bottom.
 * - An upward wheel/touch/scroll pauses following immediately.
 * - Scrolling back within {@link FOLLOW_RESUME_THRESHOLD_PX} of the bottom
 *   (while moving down) resumes following.
 *
 * Interview mode previously owned this logic inside ConversationList; it now
 * lives here so general mode reuses it instead of copying it (#126).
 */

/** Distance from the bottom (px) within which following resumes. */
export const FOLLOW_RESUME_THRESHOLD_PX = 64;

/** Scroll deltas at or below this size are jitter, not user intent. */
const SCROLL_DIRECTION_EPSILON_PX = 2;

export interface ScrollMetrics {
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
}

export function distanceFromBottom(metrics: ScrollMetrics): number {
    return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
}

export interface FollowStateResult {
    following: boolean;
    lastScrollTop: number;
    movedUp: boolean;
    movedDown: boolean;
}

/**
 * Pure follow-state decision for one scroll event. Kept separate from the
 * hook so the pause/resume contract is unit-testable without a DOM.
 */
export function nextFollowState(args: {
    following: boolean;
    lastScrollTop: number;
    metrics: ScrollMetrics;
}): FollowStateResult {
    const { following, lastScrollTop, metrics } = args;
    const maxScrollTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
    // A scrollTop decrease that lands exactly on the (new) maximum is the
    // browser clamping after content shrank while pinned to the bottom —
    // not a user scroll-up. Genuine wheel/touch pauses land below the max
    // (and the wheel handler pauses immediately regardless).
    const movedUp = metrics.scrollTop < lastScrollTop - SCROLL_DIRECTION_EPSILON_PX
        && metrics.scrollTop < maxScrollTop - SCROLL_DIRECTION_EPSILON_PX;
    const movedDown = metrics.scrollTop > lastScrollTop + SCROLL_DIRECTION_EPSILON_PX;

    let nextFollowing = following;
    if (movedUp) {
        nextFollowing = false;
    } else if (
        distanceFromBottom(metrics) <= FOLLOW_RESUME_THRESHOLD_PX
        && (following || movedDown)
    ) {
        nextFollowing = true;
    }

    return {
        following: nextFollowing,
        lastScrollTop: metrics.scrollTop,
        movedUp,
        movedDown,
    };
}

export interface UseScrollFollowOptions {
    containerRef: RefObject<HTMLElement | null>;
    /**
     * Master switch. When false the pane never auto-follows and the
     * wheel/scroll handlers are inert (general mode "자동스크롤" off, #126).
     * Interview mode always passes true.
     */
    enabled: boolean;
    /** Notified on every follow-state transition (e.g. interview windowing). */
    onFollowChange?: (following: boolean) => void;
}

export function useScrollFollow({ containerRef, enabled, onFollowChange }: UseScrollFollowOptions) {
    const [isFollowingLatest, setIsFollowingLatest] = useState(true);
    const followingRef = useRef(true);
    const lastScrollTopRef = useRef(0);
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;
    const onFollowChangeRef = useRef(onFollowChange);
    onFollowChangeRef.current = onFollowChange;

    const setFollowing = useCallback((value: boolean) => {
        if (followingRef.current === value) return;
        followingRef.current = value;
        setIsFollowingLatest(value);
        onFollowChangeRef.current?.(value);
    }, []);

    const handleWheel = useCallback((deltaY: number) => {
        if (!enabledRef.current || deltaY >= 0) return;
        const container = containerRef.current;
        // Pause immediately on upward wheel intent, even when native scroll
        // events arrive later or a "Latest" jump is still in flight.
        if (container && container.scrollHeight > container.clientHeight + 4) {
            setFollowing(false);
        }
    }, [containerRef, setFollowing]);

    const handleScroll = useCallback(() => {
        if (!enabledRef.current) return;
        const container = containerRef.current;
        if (!container) return;

        const result = nextFollowState({
            following: followingRef.current,
            lastScrollTop: lastScrollTopRef.current,
            metrics: {
                scrollTop: container.scrollTop,
                scrollHeight: container.scrollHeight,
                clientHeight: container.clientHeight,
            },
        });
        lastScrollTopRef.current = result.lastScrollTop;
        if (result.following !== followingRef.current) {
            setFollowing(result.following);
        }
    }, [containerRef, setFollowing]);

    const scrollToLatest = useCallback(() => {
        const container = containerRef.current;
        if (!container) return;
        setFollowing(true);
        // Jump instantly: a lingering smooth-scroll animation must never
        // compete with an immediate wheel reversal.
        container.scrollTo({ top: container.scrollHeight, behavior: 'auto' });
        lastScrollTopRef.current = container.scrollTop;
    }, [containerRef, setFollowing]);

    return {
        /** Effective follow state: always false while the master switch is off. */
        isFollowingLatest: enabled ? isFollowingLatest : false,
        followingRef,
        lastScrollTopRef,
        setFollowing,
        handleWheel,
        handleScroll,
        scrollToLatest,
    };
}
