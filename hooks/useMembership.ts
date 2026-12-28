// Member gate state for the screen. When the server's gate is off the answer is
// { gate: false } and nothing changes. Before an answer (or after a failure) the
// screen treats the gate as off, so it never waits or blocks on this.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppUser } from './useAuth';

export interface Membership {
    gate: boolean;
    signedIn: boolean;
    access: 'shared' | 'own_key' | 'unknown';
    tier: 'free' | 'plus' | 'pro' | 'max' | 'admin' | null;
}

export const CLOSED_MEMBERSHIP: Membership = { gate: false, signedIn: false, access: 'unknown', tier: null };
const FRESH_MS = 60_000;

function parseMembership(body: any): Membership {
    if (!body || body.gate !== true) return CLOSED_MEMBERSHIP;
    const access = body.access === 'shared' || body.access === 'own_key' ? body.access : 'unknown';
    const tier = ['free', 'plus', 'pro', 'max', 'admin'].includes(body.tier) ? body.tier : null;
    return { gate: true, signedIn: body.signedIn === true, access, tier };
}

export function useMembership(options: { authReady: boolean; user: AppUser | null }) {
    const [membership, setMembership] = useState<Membership>(CLOSED_MEMBERSHIP);
    const lastAt = useRef(0);
    const inFlight = useRef(false);
    const authReady = options.authReady;
    const userKey = options.user?.uid ?? '';

    const check = useCallback(async (staleMs: number) => {
        if (!authReady) return;
        if (inFlight.current) return;
        if (staleMs > 0 && lastAt.current && Date.now() - lastAt.current < staleMs) return;
        inFlight.current = true;
        try {
            const response = await fetch('/api/membership', {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                headers: { accept: 'application/json' },
            });
            const body = await response.json().catch(() => null);
            // An older server has no such route (404): the gate is off.
            setMembership(response.ok ? parseMembership(body) : CLOSED_MEMBERSHIP);
            lastAt.current = Date.now();
        } catch {
            setMembership(CLOSED_MEMBERSHIP);
        } finally {
            inFlight.current = false;
        }
    }, [authReady]);

    // After the login check finishes and whenever the signed-in account changes.
    useEffect(() => {
        if (!authReady) {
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

    return { membership, refreshIfStale, refreshNow };
}
