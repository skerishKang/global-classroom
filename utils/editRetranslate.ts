/**
 * #194 — what to do after the user saves an edit of a row.
 *
 * 'auto'   : the original changed and the translation was not touched — ask for
 *            a fresh translation right away.
 * 'manual' : the user also edited the translation (now or before) — keep their
 *            wording, only show the marker and the [retranslate] button.
 * 'none'   : nothing that affects the translation changed.
 */
export type EditDecision = 'none' | 'auto' | 'manual';

export interface EditDecisionInput {
    originalBefore: string;
    translatedBefore: string;
    originalAfter: string;
    translatedAfter: string;
    /** True when the translation on screen was written by the user before. */
    translationManual?: boolean;
}

export function decideAfterEdit(input: EditDecisionInput): EditDecision {
    const originalChanged = input.originalAfter !== input.originalBefore;
    if (!originalChanged) return 'none';
    const translationChanged = input.translatedAfter !== input.translatedBefore;
    if (translationChanged || input.translationManual) return 'manual';
    return 'auto';
}

/**
 * Only the newest request for a row may write its translation. Editing again
 * while a translation is on the way therefore keeps just the last answer.
 */
export class RetranslateGate {
    private readonly versions = new Map<string, number>();
    private last = 0;

    begin(id: string): number {
        // Never reuse a number: an old answer may arrive after a newer one finished.
        const next = this.last += 1;
        this.versions.set(id, next);
        return next;
    }

    isCurrent(id: string, version: number): boolean {
        return this.versions.get(id) === version;
    }

    finish(id: string, version: number): void {
        if (this.isCurrent(id, version)) this.versions.delete(id);
    }

    /** Drops the request on its way, if any. Returns whether there was one. */
    cancel(id: string): boolean {
        return this.versions.delete(id);
    }
}
