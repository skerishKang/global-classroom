// AI requests go through this wrapper so a session that expired in the middle of
// a lesson is renewed once and the same request is sent again.
//
// Only a 401 whose body carries code "login_required" is handled here. Every
// other status (and every other code) is returned untouched to the caller.
import { fetchPadiemUser, type PadiemSessionResult } from './padiemSession';

/** Raised when the login could not be checked (as opposed to being signed out). */
export class LoginCheckFailedError extends TypeError {
    constructor() {
        super('login check unavailable');
        this.name = 'TypeError';
    }
}

let lastRefresh: { at: number; promise: Promise<PadiemSessionResult> } | null = null;

/** Concurrent 401s share one /auth/me call; a very recent answer is reused too. */
export function refreshLoginOnce(): Promise<PadiemSessionResult> {
    const now = Date.now();
    if (lastRefresh && now - lastRefresh.at < 2000) return lastRefresh.promise;
    const promise = fetchPadiemUser().catch((): PadiemSessionResult => ({ status: 'unavailable' }));
    lastRefresh = { at: now, promise };
    return promise;
}

/** Test helper: forget the shared refresh. */
export function resetAiFetchStateForTests(): void {
    lastRefresh = null;
}

async function isLoginRequired401(response: Response): Promise<boolean> {
    if (response.status !== 401) return false;
    try {
        const body = await response.clone().json();
        return body?.code === 'login_required';
    } catch {
        return false;
    }
}

/**
 * Same signature as fetch. Returns the first response as-is unless it was a 401
 * login_required: then it refreshes the login once and repeats the request once.
 * A signed-out result keeps the original 401 (login_required); an unavailable
 * check throws a TypeError-like error so callers show a connection problem.
 */
export async function aiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const first = await fetch(input, init);
    if (!(await isLoginRequired401(first))) return first;
    if (init?.signal?.aborted) return first;

    const session = await refreshLoginOnce();
    if (session.status === 'unavailable') throw new LoginCheckFailedError();
    if (session.status !== 'signed-in') return first;
    if (init?.signal?.aborted) return first;

    return fetch(input, init);
}
