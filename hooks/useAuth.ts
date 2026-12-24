import { useState, useEffect, useRef } from 'react';
import {
    PADIEM_PROVIDER_ID,
    clearLoginErrorFromUrl,
    fetchPadiemUser,
    googleTokenBelongsTo,
    padiemLoginUrl,
    padiemLogout,
    readLoginError,
    toAppUser,
    type LoginErrorCode
} from '../utils/padiemSession';
import {
    GOOGLE_CLIENT_ID,
    GOOGLE_SCOPES,
    GOOGLE_USER_STORAGE_KEY,
    GOOGLE_TOKEN_OWNER_STORAGE_KEY,
    ACCESS_TOKEN_STORAGE_KEY
} from '../constants';

export type AppUser = ReturnType<typeof toAppUser>;

const readStored = (key: string): string | null => {
    try {
        return sessionStorage.getItem(key);
    } catch {
        return null;
    }
};

const dropGoogleToken = () => {
    try {
        sessionStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
        sessionStorage.removeItem(GOOGLE_TOKEN_OWNER_STORAGE_KEY);
    } catch { }
};

/**
 * Sign-in is PADIEM only: the server owns the session (HttpOnly gc_session) and the browser
 * just asks who is signed in. Google is a separate connector (Drive/Docs/Classroom access
 * token) for the signed-in member; it never decides who the member is.
 */
export function useAuth(enabled: boolean = true) {
    const [user, setUser] = useState<AppUser | null>(null);
    const [accessToken, setAccessToken] = useState<string | null>(() => readStored(ACCESS_TOKEN_STORAGE_KEY));
    const [isAuthReady, setIsAuthReady] = useState(false);
    const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
    const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
    const [authNoticeCode, setAuthNoticeCode] = useState<LoginErrorCode | ''>('');

    const tokenClientRef = useRef<any>(null);
    const userRefRef = useRef<string>('');
    userRefRef.current = user?.uid || '';

    // Administrator status comes from the server (GC_ADMIN_SUBS) with the session answer.
    const isAdmin = user?.isAdmin === true;

    // A Google profile used to be stored here and treated as the user. It no longer is.
    useEffect(() => {
        try {
            sessionStorage.removeItem(GOOGLE_USER_STORAGE_KEY);
        } catch { }
    }, []);

    // 1. Initialize GIS Client (Drive/Docs/Classroom connector only)
    useEffect(() => {
        if (!enabled) return;
        const checkGoogle = setInterval(() => {
            if (typeof (window as any).google !== 'undefined' && (window as any).google.accounts && (window as any).google.accounts.oauth2) {
                if (!GOOGLE_CLIENT_ID) {
                    console.error('GOOGLE_CLIENT_ID is empty.');
                    clearInterval(checkGoogle);
                    return;
                }

                try {
                    tokenClientRef.current = (window as any).google.accounts.oauth2.initTokenClient({
                        client_id: GOOGLE_CLIENT_ID,
                        scope: GOOGLE_SCOPES,
                        callback: (tokenResponse: any) => {
                            const owner = userRefRef.current;
                            // Without a signed-in member there is nobody to attach the token to.
                            if (!tokenResponse || !tokenResponse.access_token || !owner) return;
                            setAccessToken(tokenResponse.access_token);
                            try {
                                sessionStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, tokenResponse.access_token);
                                sessionStorage.setItem(GOOGLE_TOKEN_OWNER_STORAGE_KEY, owner);
                            } catch { }
                            setIsLoginModalOpen(false);
                        },
                    });
                    clearInterval(checkGoogle);
                } catch (e) {
                    console.error('initTokenClient failed:', e);
                    tokenClientRef.current = null;
                }
            }
        }, 500);

        return () => clearInterval(checkGoogle);
    }, [enabled]);

    // PADIEM sign-in result: the server redirects back with ?login_error=<code> when it failed.
    useEffect(() => {
        const code = readLoginError(window.location.search);
        if (!code) return;
        setAuthNoticeCode(code);
        setIsLoginModalOpen(true);
        clearLoginErrorFromUrl();
    }, []);

    // 2. PADIEM session: ask the server who is signed in.
    useEffect(() => {
        if (!enabled) {
            setIsAuthReady(true);
            return;
        }
        let cancelled = false;
        fetchPadiemUser().then((result) => {
            if (cancelled) return;
            if (result.status !== 'unavailable') {
                // A Google token only ever belongs to the member who connected it.
                const current = result.status === 'signed-in' ? result.user.ref : null;
                if (!googleTokenBelongsTo(readStored(GOOGLE_TOKEN_OWNER_STORAGE_KEY), current)) {
                    dropGoogleToken();
                    setAccessToken(null);
                }
            }
            if (result.status === 'signed-in') {
                setUser(toAppUser(result.user));
                setAuthNoticeCode('');
                setIsLoginModalOpen(false);
            }
            setIsAuthReady(true);
        });
        return () => { cancelled = true; };
    }, [enabled]);

    const startLogin = () => {
        window.location.assign(padiemLoginUrl());
    };

    /**
     * Entry point for the header button and for features that need an account. Signed out goes
     * straight to PADIEM and back to this screen; signed in only needs the Google connector.
     */
    const requestLogin = () => {
        if (user) setIsLoginModalOpen(true);
        else startLogin();
    };

    const connectGoogle = () => {
        if (!user) return; // Google connects to a signed-in member only
        if (!tokenClientRef.current) {
            alert("Google Auth 초기화 중입니다. 잠시 후 쇼하세요.");
            return;
        }
        tokenClientRef.current.requestAccessToken();
    };

    const handleLogout = async () => {
        if (accessToken) {
            if (typeof (window as any).google !== 'undefined' && (window as any).google.accounts?.oauth2) {
                (window as any).google.accounts.oauth2.revoke(accessToken, () => console.log('Token revoked'));
            }
            setAccessToken(null);
        }
        dropGoogleToken();
        if (user?.providerId === PADIEM_PROVIDER_ID) {
            await padiemLogout();
        }
        setUser(null);
        setIsProfileMenuOpen(false);
    };

    return {
        user,
        accessToken,
        isAdmin,
        isAuthReady,
        isLoginModalOpen,
        setIsLoginModalOpen,
        startLogin,
        requestLogin,
        connectGoogle,
        isProfileMenuOpen,
        setIsProfileMenuOpen,
        authNoticeCode,
        handleLogout
    };
}
