import type { ConversationItem, ConversationSession, VisionResult } from '../types';

/**
 * #194 — a finished chalkboard translation becomes one ordinary conversation
 * row. The picture itself is never kept: only the read text and its translation.
 */
export function buildVisionRow(result: VisionResult, notificationId: string, now: number = Date.now()): ConversationItem | null {
    const original = (result?.originalText || '').trim();
    const translated = (result?.translatedText || '').trim();
    if (!original && !translated) return null;
    return {
        id: `vision_${now}_${Math.random().toString(16).slice(2, 10)}`,
        original,
        translated,
        isTranslating: false,
        timestamp: now,
        sourceKind: 'image',
        visionNotificationId: notificationId,
    };
}

/**
 * Adds the row to the conversation that was open when the picture was taken.
 * A deleted conversation is never recreated, and another conversation's order
 * (updatedAt) is left alone.
 */
export function appendVisionRowToSession(
    sessions: ConversationSession[],
    sessionId: string | undefined,
    row: ConversationItem,
): ConversationSession[] {
    if (!sessionId) return sessions;
    const index = sessions.findIndex(session => session.id === sessionId);
    if (index < 0) return sessions;
    const next = sessions.slice();
    next[index] = { ...next[index], items: [...(next[index].items || []), row] };
    return next;
}
