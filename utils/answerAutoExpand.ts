/**
 * Suggested-answer auto-expand preference (#126).
 *
 * Stored in this browser's localStorage only, under a dedicated key so the
 * preference survives reloads without touching the shared settings blob.
 * When storage is unavailable (privacy modes, quota errors) every helper
 * silently falls back to the default: collapsed (`false`), matching the
 * long-standing behaviour.
 */

export const ANSWER_AUTOEXPAND_STORAGE_KEY = 'global-classroom-answer-autoexpand-v1';

export type AnswerAutoExpandStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): AnswerAutoExpandStorage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

/** Pure parser: only the exact string 'true' enables auto-expand. */
export function parseAnswerAutoExpand(raw: string | null): boolean {
    return raw === 'true';
}

export function loadAnswerAutoExpand(
    storage: AnswerAutoExpandStorage | null = defaultStorage(),
): boolean {
    if (!storage) return false;
    try {
        return parseAnswerAutoExpand(storage.getItem(ANSWER_AUTOEXPAND_STORAGE_KEY));
    } catch {
        return false;
    }
}

export function saveAnswerAutoExpand(
    value: boolean,
    storage: AnswerAutoExpandStorage | null = defaultStorage(),
): void {
    if (!storage) return;
    try {
        storage.setItem(ANSWER_AUTOEXPAND_STORAGE_KEY, value ? 'true' : 'false');
    } catch {
        // Storage unavailable: keep the in-memory value, stay silent (#126).
    }
}
