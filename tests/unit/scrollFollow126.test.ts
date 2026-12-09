import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FOLLOW_RESUME_THRESHOLD_PX,
  distanceFromBottom,
  nextFollowState,
} from '../../hooks/useScrollFollow';
import { TRANSLATIONS } from '../../constants';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readSource = (relativePath: string): string =>
  readFileSync(path.join(ROOT, relativePath), 'utf8');

const metrics = (scrollTop: number, scrollHeight = 2000, clientHeight = 400) => ({
  scrollTop,
  scrollHeight,
  clientHeight,
});

describe('#126 scroll-follow pause/resume decision', () => {
  test('resume threshold is 64px (interview parity)', () => {
    expect(FOLLOW_RESUME_THRESHOLD_PX).toBe(64);
    expect(distanceFromBottom(metrics(936, 1400, 400))).toBe(64);
    expect(distanceFromBottom(metrics(1400, 1400, 400))).toBe(-400);
  });

  test('scrolling up pauses following immediately', () => {
    const result = nextFollowState({ following: true, lastMetrics: metrics(900), metrics: metrics(700) });
    expect(result.movedUp).toBe(true);
    expect(result.following).toBe(false);
    expect(result.lastScrollTop).toBe(700);
  });

  test('sub-pixel jitter does not pause following', () => {
    const result = nextFollowState({ following: true, lastMetrics: metrics(900), metrics: metrics(899) });
    expect(result.movedUp).toBe(false);
    expect(result.following).toBe(true);
  });

  test('scrolling back within 64px of the bottom resumes following', () => {
    // distance exactly 64 while moving down -> resume
    const atBoundary = nextFollowState({
      following: false,
      lastMetrics: metrics(800),
      metrics: metrics(936, 1400, 400),
    });
    expect(atBoundary.movedDown).toBe(true);
    expect(atBoundary.following).toBe(true);

    // distance 65 while moving down -> stay paused
    const outside = nextFollowState({
      following: false,
      lastMetrics: metrics(800),
      metrics: metrics(935, 1400, 400),
    });
    expect(outside.following).toBe(false);
  });

  test('resume requires downward movement when paused', () => {
    const result = nextFollowState({
      following: false,
      lastMetrics: metrics(936, 1400, 400),
      metrics: metrics(936, 1400, 400),
    });
    expect(result.movedDown).toBe(false);
    expect(result.following).toBe(false);
  });

  test('following stays on near the bottom without movement', () => {
    const result = nextFollowState({
      following: true,
      lastMetrics: metrics(936, 1400, 400),
      metrics: metrics(936, 1400, 400),
    });
    expect(result.following).toBe(true);
  });

  test('content-shrink clamp at the bottom is not a user scroll-up (#130)', () => {
    // Pinned at bottom (147 = 867-720), content shrinks 8px, browser clamps
    // scrollTop to the new maximum (139 = 859-720): following must survive.
    const result = nextFollowState({
      following: true,
      lastMetrics: metrics(147, 867, 720),
      metrics: metrics(139, 859, 720),
    });
    expect(result.movedUp).toBe(false);
    expect(result.following).toBe(true);
  });

  test('shrink-clamp then regrow between events is not a user scroll-up (#133)', () => {
    // Pinned at bottom (424 = 1144-720). Content shrinks (browser clamps
    // scrollTop to 139) and regrows to 1152 before the event is read, so at
    // read time it looks like a 285px scroll-up with distance 293. The
    // previous event was pinned and the height changed: layout, not intent.
    const result = nextFollowState({
      following: true,
      lastMetrics: metrics(424, 1144, 720),
      metrics: metrics(139, 1152, 720),
    });
    expect(result.movedUp).toBe(false);
    expect(result.following).toBe(true);
  });

  test('touch scroll-up from the bottom with stable content still pauses (#133)', () => {
    const result = nextFollowState({
      following: true,
      lastMetrics: metrics(424, 1144, 720),
      metrics: metrics(300, 1144, 720),
    });
    expect(result.movedUp).toBe(true);
    expect(result.following).toBe(false);
  });

  test('genuine scroll-up away from the bottom still pauses', () => {
    const result = nextFollowState({
      following: true,
      lastMetrics: metrics(147, 867, 720),
      metrics: metrics(47, 867, 720),
    });
    expect(result.movedUp).toBe(true);
    expect(result.following).toBe(false);
  });

  test('moving down far from the bottom stays paused', () => {
    const result = nextFollowState({ following: false, lastMetrics: metrics(100), metrics: metrics(300) });
    expect(result.movedDown).toBe(true);
    expect(result.following).toBe(false);
  });
});

describe('#126 wiring contracts', () => {
  test('general mode defaults to following (isScrollLocked=false)', () => {
    const appSource = readSource('App.tsx');
    expect(appSource).toMatch(/\[isScrollLocked, setIsScrollLocked\] = useState\(false\)/);
    // The old unconditional jump-to-bottom effect must stay gone: it fought
    // the reading position while the user had scrolled up.
    expect(appSource).not.toContain('historyRef.current.scrollTop = historyRef.current.scrollHeight');
    expect(appSource).toContain('autoScrollEnabled={!isScrollLocked}');
  });

  test('ConversationList reuses the common hook instead of a local copy', () => {
    const listSource = readSource('components/ConversationList.tsx');
    expect(listSource).toContain('useScrollFollow');
    expect(listSource).not.toMatch(/followingLatestRef\s*=\s*useRef/);
    expect(listSource).not.toMatch(/\[isFollowingLatest, setIsFollowingLatest\]/);
    // Interview windowing still reacts to follow transitions.
    expect(listSource).toContain('onFollowChange');
    expect(listSource).toContain('setPausedHistoryEnd');
  });

  test('every shipped language carries the auto-expand copy (ko/en at minimum)', () => {
    for (const [code, map] of Object.entries(TRANSLATIONS)) {
      expect(map.answerAutoExpand, code).toBeTruthy();
      expect(map.answerAutoExpandHint, code).toBeTruthy();
    }
    expect(TRANSLATIONS.ko.answerAutoExpand).toBe('추천 답변 자동 펼침');
    expect(TRANSLATIONS.en.answerAutoExpand).toBeTruthy();
  });
});
