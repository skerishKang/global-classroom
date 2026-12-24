// Browser side of PADIEM sign-in. The browser never sees a token: the server keeps
// the session in an HttpOnly gc_session cookie and answers /auth/me with display
// data, a short non-reversible `ref`, and the member's own account number.

export const PADIEM_PROVIDER_ID = 'padiem';

export interface PadiemUser {
  /** Short hash of the PADIEM subject. Tells accounts apart; it is not the account key. */
  ref: string;
  name: string;
  picture: string;
  email: string;
  emailVerified: boolean;
  /** The member's own PADIEM account number, for display in settings only. Not stored or logged. */
  accountId: string;
  /** Decided by the server (GC_ADMIN_SUBS) on every /auth/me. Never computed in the browser. */
  isAdmin: boolean;
}

export type LoginErrorCode = 'invalid_state' | 'denied' | 'unavailable';
const LOGIN_ERROR_CODES: readonly string[] = ['invalid_state', 'denied', 'unavailable'];

export type PadiemSessionResult =
  | { status: 'signed-in'; user: PadiemUser }
  | { status: 'signed-out' }
  | { status: 'unavailable' };

type LocationLike = { pathname: string; search: string };

/** The same return targets the server accepts; anything else becomes '/'. */
export function currentNext(location: LocationLike = window.location): string {
  if (location.pathname === '/interview') return '/interview';
  if (location.pathname === '/transcribe') return '/transcribe';
  if (location.pathname === '/' && new URLSearchParams(location.search).get('mode') === 'interview') return '/?mode=interview';
  return '/';
}

export const padiemLoginUrl = (next: string = currentNext()): string => `/auth/login?next=${encodeURIComponent(next)}`;

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '');

function parseUser(body: any): PadiemUser | null {
  const user = body?.authenticated === true ? body.user : null;
  if (!user || typeof user.ref !== 'string' || !/^[0-9a-f]{12}$/.test(user.ref)) return null;
  return {
    ref: user.ref,
    name: text(user.name, 80),
    picture: typeof user.picture === 'string' && user.picture.startsWith('https://') ? user.picture.slice(0, 300) : '',
    email: text(user.email, 254),
    emailVerified: user.emailVerified === true,
    accountId: typeof user.accountId === 'string' && /^sub_[A-Za-z0-9_-]{1,120}$/.test(user.accountId) ? user.accountId : '',
    isAdmin: body.isAdmin === true,
  };
}

async function readSession(fetcher: typeof fetch): Promise<{ result: PadiemSessionResult; retry: boolean }> {
  try {
    const response = await fetcher('/auth/me', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    // A dev server (or a missing route) answers with HTML: that is "not signed in", not an error.
    const body: any = await response.json().catch(() => null);
    if (response.status === 200) {
      const user = parseUser(body);
      return { result: user ? { status: 'signed-in', user } : { status: 'signed-out' }, retry: false };
    }
    if (response.status === 503) return { result: { status: 'unavailable' }, retry: false };
    return { result: { status: 'signed-out' }, retry: body?.retry === true };
  } catch {
    return { result: { status: 'unavailable' }, retry: false };
  }
}

let inFlight: Promise<PadiemSessionResult> | null = null;

/**
 * Asks the server who is signed in. Concurrent callers share one request, and a refresh
 * that lost a race with another tab gets exactly one retry.
 */
export function fetchPadiemUser(fetcher: typeof fetch = fetch, retryDelayMs = 400): Promise<PadiemSessionResult> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    let attempt = await readSession(fetcher);
    if (attempt.retry) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      attempt = await readSession(fetcher);
    }
    return attempt.result;
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Revokes the session on the server. Never throws: the local state is cleared by the caller regardless. */
export async function padiemLogout(fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetcher('/auth/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    return response.ok;
  } catch {
    return false;
  }
}

/** The shape the rest of the app already reads from `user`. */
export function toAppUser(user: PadiemUser) {
  return {
    uid: user.ref,
    displayName: user.name,
    email: user.email,
    photoURL: user.picture,
    isAnonymous: false,
    providerId: PADIEM_PROVIDER_ID,
    accountId: user.accountId,
    isAdmin: user.isAdmin,
  };
}

/**
 * A Google (Drive/Docs/Classroom) access token is only a connector for the signed-in PADIEM
 * member who granted it. It is kept for that member's `ref` alone, so it can never be picked up
 * by whoever signs in next on a shared computer.
 */
export function googleTokenBelongsTo(ownerRef: string | null, currentRef: string | null): boolean {
  return Boolean(currentRef) && ownerRef === currentRef;
}

export function readLoginError(search: string): LoginErrorCode | '' {
  const code = new URLSearchParams(search).get('login_error') || '';
  return LOGIN_ERROR_CODES.includes(code) ? (code as LoginErrorCode) : '';
}

export function clearLoginErrorFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('login_error');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    /* cosmetic only */
  }
}
