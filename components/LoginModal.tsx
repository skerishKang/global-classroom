import React from 'react';
import { GoogleLogo } from './Icons';

interface LoginModalProps {
    isOpen: boolean;
    onClose: () => void;
    t: any;
    /** The signed-in PADIEM member, or null. Signed out: sign in. Signed in: connect Google. */
    user: { uid: string } | null;
    handleLoginSelection: (type: 'padiem' | 'google') => void;
    authNoticeCode: '' | 'invalid_state' | 'denied' | 'unavailable';
}

const LoginModal: React.FC<LoginModalProps> = ({
    isOpen,
    onClose,
    t,
    user,
    handleLoginSelection,
    authNoticeCode,
}) => {
    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-200">
            <div className="bg-white rounded-2xl w-full max-w-sm shadow-2xl overflow-hidden flex flex-col p-6" role="dialog" aria-label={user ? t.loginGoogle : '로그인'}>
                <div className="text-center mb-6">
                    <div className="w-12 h-12 bg-indigo-100 rounded-full flex items-center justify-center mx-auto mb-3 text-indigo-600">
                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1" />
                        </svg>
                    </div>
                    <h2 className="text-xl font-bold text-gray-800">{user ? t.loginGoogle : t.loginModalTitle}</h2>
                </div>

                <div className="space-y-3">
                    {authNoticeCode ? (
                        <div role="alert" className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-xl px-3 py-2">
                            {authNoticeCode === 'denied'
                                ? t.loginErrorDenied
                                : authNoticeCode === 'invalid_state'
                                    ? t.loginErrorInvalidState
                                    : t.loginErrorUnavailable}
                        </div>
                    ) : null}

                    {user ? (
                        /* Signed in: Google is a connector for Drive / Docs / Classroom, not a way to sign in. */
                        <button
                            onClick={() => handleLoginSelection('google')}
                            className="w-full flex items-center p-4 rounded-xl border border-gray-200 hover:border-blue-300 hover:bg-blue-50 transition-all group text-left relative overflow-hidden active:scale-[0.98] hover:shadow-lg"
                        >
                            <div className="bg-white p-2 rounded-full shadow-sm mr-4 z-10 transition-transform group-hover:scale-110">
                                <GoogleLogo />
                            </div>
                            <div className="z-10">
                                <h3 className="font-bold text-gray-800 group-hover:text-blue-700 transition-colors">{t.loginGoogle}</h3>
                                <p className="text-xs text-gray-500 mt-0.5 group-hover:text-blue-600 transition-colors">{t.loginGoogleDesc}</p>
                            </div>
                            <div className="absolute inset-0 border-2 border-transparent group-hover:border-blue-100 rounded-xl pointer-events-none transition-all"></div>
                        </button>
                    ) : (
                        <button
                            onClick={() => handleLoginSelection('padiem')}
                            className="w-full flex items-center p-4 rounded-xl border-2 border-indigo-200 bg-indigo-50 hover:border-indigo-400 hover:bg-indigo-100 transition-all group text-left active:scale-[0.98] hover:shadow-lg"
                        >
                            <div className="bg-indigo-600 text-white w-9 h-9 rounded-full mr-4 flex items-center justify-center font-black text-sm shrink-0">P</div>
                            <div>
                                <h3 className="font-bold text-indigo-900">{t.loginPadiem}</h3>
                                <p className="text-xs text-indigo-700 mt-0.5">{t.loginPadiemDesc}</p>
                            </div>
                        </button>
                    )}
                </div>

                <button
                    onClick={onClose}
                    className="mt-6 text-sm text-gray-400 hover:text-indigo-600 transition-colors underline font-bold"
                >
                    Cancel
                </button>
            </div>
        </div>
    );
};

export default LoginModal;
