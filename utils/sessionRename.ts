import type { ConversationSession } from '../types';
import { DEFAULT_SESSION_TITLE } from './sessionMetadata';

export const MAX_SESSION_TITLE_LENGTH = 60;

/** Trimmed name, at most 60 characters (counting an emoji as one). Empty is null. */
export function cleanSessionTitle(value: string): string | null {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) return null;
    const chars = [...trimmed];
    return chars.slice(0, MAX_SESSION_TITLE_LENGTH).join('').trim() || null;
}

/**
 * A name the user chose is kept as is. Renaming never moves a conversation:
 * updatedAt (the order key) is not touched.
 */
export function renameSession(sessions: ConversationSession[], id: string, value: string): ConversationSession[] {
    const title = cleanSessionTitle(value);
    if (!title) return sessions;
    const index = sessions.findIndex(session => session.id === id);
    if (index < 0) return sessions;
    if (sessions[index].title === title && sessions[index].titleUserSet) return sessions;
    const next = sessions.slice();
    next[index] = { ...sessions[index], title, titleUserSet: true };
    return next;
}

/** The title kept while saving: an automatic preview never replaces a chosen name. */
export function sessionTitleAfterSave(
    session: Pick<ConversationSession, 'title' | 'titleUserSet'>,
    preview: string | undefined,
    fallback: string = DEFAULT_SESSION_TITLE,
): string {
    if (session.titleUserSet) return session.title || fallback;
    if (!session.title || session.title === fallback) return preview || fallback;
    return session.title;
}

/** The AI title cleanup never replaces a name the user chose. */
export function sessionTitleAfterMetadata(
    session: Pick<ConversationSession, 'title' | 'titleUserSet'>,
    aiTitle: string,
): string {
    return session.titleUserSet ? (session.title || aiTitle) : aiTitle;
}
