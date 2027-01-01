import type { ConversationSession } from '../types';

/**
 * #194 — a conversation with no text and no user-chosen name is blank.
 * A row with text (even just the original) or a name the user typed is never blank.
 */
export function isBlankSession(session: ConversationSession): boolean {
    if (session.titleUserSet) return false;
    return !(session.items || []).some(item => Boolean((item.original || '').trim() || (item.translated || '').trim()));
}

/** What the history list shows: the open blank conversation and old blanks stay out of sight. */
export function visibleSessions(sessions: ConversationSession[]): ConversationSession[] {
    return sessions.filter(session => !isBlankSession(session));
}

/**
 * What gets stored: blanks are dropped, except the one open right now and any
 * except while the microphone is running (a sentence may be on its way).
 */
export function pruneBlankSessions(
    sessions: ConversationSession[],
    currentSessionId: string,
    speaking: boolean,
): ConversationSession[] {
    const kept = sessions.filter(session => {
        if (!isBlankSession(session)) return true;
        if (session.id === currentSessionId) return true;
        if (speaking) return true;
        return false;
    });
    return kept.length === sessions.length ? sessions : kept;
}
