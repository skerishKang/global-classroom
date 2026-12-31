// Member gate state for the screen. When the server's gate is off the answer is
// { gate: false } and nothing changes. Before an answer (or after a failure) the
// screen treats the gate as off. Only automatic forwarding of received room
// captions needs a confirmed answer rather than this permissive fallback.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppUser } from './useAuth';
import { refreshLoginOnce } from '../utils/aiFetch';

export interface Membership {
    confirmed: boolean;
    gate: boolean;
    signedIn: boolean;
    access: 'shared' | 'own_key' | 'unknown';
    tier: 'free' | 'plus' | 'pro' | 'max' | 'admin' | null;
}

export const CLOSED_MEMBERSHIP: Membership = { confirmed: false, gate: false, signedIn: false, access: 'unknown', tier: null };
const FRESH_MS = 60_000;

export function parseMembership(body: any): Membership {
    if (body?.gate === false) return { ...CLOSED_MEMBERSHIP, confirmed: true };
    if (!body || body.gate !== true) return CLOSED_MEMBERSHIP;
    const access = body.access === 'shared' || body.access === 'own_key' ? body.access : 'unknown';
    const tier = ['free', 'plus', 'pro', 'max', 'admin'].includes(body.tier) ? body.tier : null;
    const signedIn = body.signedIn === true;
    const confirmed = body.signedIn === false || (signedIn && tier !== null &&
        access === (tier === 'free' ? 'own_key' : 'shared'));
    return { confirmed, gate: true, signedIn, access, tier };
}

async function askMembership(): Promise<Membership> {
    try {
        const response = await fetch('/api/membership', {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { accept: 'application/json' },
        });
        const body = await response.json().catch(() => null);
        // Even a gate-off response needs a successful HTTP status to be confirmed.
        return response.ok ? parseMembership(body) : CLOSED_MEMBERSHIP;
    } catch {
        return CLOSED_MEMBERSHIP;
    }
}

export function useMembership(options: { authReady: boolean; user: AppUser | null }) {
    const [membership, setMembership] = useState<Membership>(CLOSED_MEMBERSHIP);
    const [checkedFor, setCheckedFor] = useState<string | null>(null);
    const lastAt = useRef(0);
    const seq = useRef(0);
    const authReady = options.authReady;
    const userKey = options.user?.uid ?? '';
    const hasUser = Boolean(options.user);

    const check = useCallback(async (staleMs: number) => {
        if (!authReady) return;
        if (staleMs > 0 && lastAt.current && Date.now() - lastAt.current < staleMs) return;
        // A newer check (for example after the signed-in person changed) wins:
        // any answer from an older run is dropped.
        const run = ++seq.current;
        // During a refresh, do not send new captions under a previous answer.
        setCheckedFor(null);
        let answer = await askMembership();
        if (run !== seq.current) return;

        if (hasUser && answer.gate && !answer.signedIn) {
            // The screen knows someone is signed in, so the session cookie may
            // only have expired. Renew it once and ask the gate again.
            const session = await refreshLoginOnce();
            if (run !== seq.current) return;
            if (session.status === 'signed-in') {
                answer = await askMembership();
                if (run !== seq.current) return;
            } else if (session.status === 'unavailable') {
                // Let the server decide; the screen does not block on an unknown.
                answer = CLOSED_MEMBERSHIP;
            }
        }
        lastAt.current = Date.now();
        setMembership(answer);
        setCheckedFor(userKey);
    }, [authReady, hasUser, userKey]);

    // After the login check finishes and whenever the signed-in account changes.
    useEffect(() => {
        if (!authReady) {
            setCheckedFor(null);
            setMembership(CLOSED_MEMBERSHIP);
            return;
        }
        lastAt.current = 0;
        void check(0);
    }, [authReady, userKey, check]);

    /** Settings opens: re-ask only when the last answer is a minute old. */
    const refreshIfStale = useCallback(() => { void check(FRESH_MS); }, [check]);
    /** A request was refused with login_required / own_key_required. */
    const refreshNow = useCallback(() => { void check(0); }, [check]);

    return { membership, refreshIfStale, refreshNow, checked: authReady && checkedFor === userKey };
}
