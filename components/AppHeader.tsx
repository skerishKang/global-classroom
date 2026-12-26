import React from 'react';
import ServiceBrand from './ServiceBrand';
import ServiceNav from './ServiceNav';
import { ExportIcon, SparklesIcon, SpeakerIcon } from './Icons';
import { VoiceOption, TranslationMap } from '../types';
import { VOICE_OPTIONS, UI_LANGUAGES } from '../constants';
import LanguageChoice from './LanguageChoice';

const toolClass = 'flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl border px-1 text-xs font-semibold hover:bg-indigo-100 hover:text-indigo-800 lg:min-h-9 lg:px-2';
const toolLabel = 'hidden min-[560px]:block';

interface AppHeaderProps {
    user: any;
    accessToken: string | null;
    isAdmin: boolean;
    handleLogout: () => void;
    isProfileMenuOpen: boolean;
    setIsProfileMenuOpen: (v: boolean) => void;
    setIsHistoryModalOpen: (v: boolean) => void;
    setIsSettingsModalOpen: (v: boolean) => void;
    setIsAdminPanelOpen: (v: boolean) => void;
    requestLogin: () => void;
    selectedVoice: VoiceOption;
    setSelectedVoice: (v: VoiceOption) => void;
    isOutputOnly: boolean;
    setIsOutputOnly: (v: boolean) => void;
    uiLangCode: string;
    setUiLangCode: (v: string) => void;
    setIsExportMenuOpen: (v: boolean) => void;
    handleSummarize: () => void;
    setIsLiveModalOpen: (v: boolean) => void;
    roomStatus: 'idle' | 'hosting' | 'joined';
    t: TranslationMap;
    onNewConversation?: () => void;
    interviewMode?: boolean;
    profileMenuRef: React.RefObject<HTMLDivElement>;
    onToggleInterviewMode?: () => void;
}

const AppHeader: React.FC<AppHeaderProps> = ({
    user,
    accessToken,
    isAdmin,
    handleLogout,
    isProfileMenuOpen,
    setIsProfileMenuOpen,
    setIsHistoryModalOpen,
    setIsSettingsModalOpen,
    setIsAdminPanelOpen,
    requestLogin,
    selectedVoice,
    setSelectedVoice,
    isOutputOnly,
    setIsOutputOnly,
    uiLangCode,
    setUiLangCode,
    setIsExportMenuOpen,
    handleSummarize,
    setIsLiveModalOpen,
    roomStatus,
    t,
    onNewConversation,
    interviewMode = false,
    profileMenuRef,
    onToggleInterviewMode,
}) => {
    const h = t.header;
    const labels = t.interviewUi;
    const guestInterview = interviewMode && !user;
    const outputTitle = `${h.output} (${h.outputHint})`;
    return (
        <header className={`${guestInterview ? 'max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_auto_auto_auto] max-lg:items-center max-lg:gap-x-1 max-lg:gap-y-2' : ''} bg-white/80 backdrop-blur-md px-2 pt-1.5 pb-2 sm:px-3 lg:pb-1.5 shadow-sm z-40 border-b border-gray-100 shrink-0`}>
            <div className={guestInterview ? 'contents lg:flex lg:items-center lg:justify-between lg:mb-1.5' : 'flex flex-wrap items-center justify-between gap-1 mb-2 lg:mb-1.5'}>
                <ServiceBrand
                    title={interviewMode ? (uiLangCode === 'ko' ? 'AI 인터뷰 통역' : h.interview) : t.appTitle}
                    subtitle={t.subtitle}
                />

                <div className={guestInterview ? 'contents lg:flex lg:items-center lg:gap-2' : 'ml-auto flex flex-wrap items-center justify-end gap-1 sm:gap-2'}>
                    <LanguageChoice
                        label={h.uiLanguage}
                        value={uiLangCode}
                        options={UI_LANGUAGES}
                        mobileName={uiLangCode.toUpperCase()}
                        onChange={language => setUiLangCode(language.code)}
                    />
                    <button
                        data-testid="new-conversation"
                        onClick={onNewConversation}
                        className="flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full bg-slate-900 px-2 text-white shadow-sm hover:bg-black lg:min-h-10 lg:px-3"
                        title={h.newChat}
                        aria-label={h.newChat}
                    >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                        </svg>
                        <span className="text-xs font-black uppercase tracking-tight hidden lg:inline">
                            {h.newChat}
                        </span>
                    </button>

                    {interviewMode && (
                        <button
                            type="button"
                            onClick={() => setIsHistoryModalOpen(true)}
                            className={`col-start-3 row-start-2 ${user ? 'hidden lg:flex' : 'flex'} min-h-11 min-w-11 justify-center lg:min-h-9 items-center gap-1.5 rounded-full border border-gray-200 bg-white px-2 sm:px-3 text-xs font-black text-gray-600 shadow-sm transition-colors hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700`}
                            title={labels.history}
                            aria-label={labels.history}
                        >
                            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-3-6.708M21 3v6h-6" />
                            </svg>
                            <span className="hidden lg:inline">{labels.history}</span>
                        </button>
                    )}

                    {interviewMode && (
                        <button
                            type="button"
                            onClick={() => setIsSettingsModalOpen(true)}
                            className={`col-start-4 row-start-2 justify-self-end ${user ? 'hidden lg:flex' : 'flex'} size-11 lg:size-9 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-500 shadow-sm transition-colors hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700`}
                            title={labels.interviewSettings}
                            aria-label={labels.interviewSettings}
                        >
                            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM19.4 15a1.7 1.7 0 00.34 1.88l.06.06-2.12 2.12-.06-.06a1.7 1.7 0 00-1.88-.34 1.7 1.7 0 00-1.03 1.56V20.3h-3v-.08a1.7 1.7 0 00-1.03-1.56 1.7 1.7 0 00-1.88.34l-.06.06-2.12-2.12.06-.06A1.7 1.7 0 007 15a1.7 1.7 0 00-1.56-1.03H5.36v-3h.08A1.7 1.7 0 007 9a1.7 1.7 0 00-.34-1.88l-.06-.06 2.12-2.12.06.06A1.7 1.7 0 0010.66 5a1.7 1.7 0 001.03-1.56v-.08h3v.08A1.7 1.7 0 0015.72 5a1.7 1.7 0 001.88-.34l.06-.06 2.12 2.12-.06.06A1.7 1.7 0 0019.4 9a1.7 1.7 0 001.56 1.03h.08v3h-.08A1.7 1.7 0 0019.4 15z" />
                            </svg>
                        </button>
                    )}

                    {user ? (
                        <div className="relative" ref={profileMenuRef} onKeyDown={event => {
                            if (event.key === 'Escape' && isProfileMenuOpen) {
                                setIsProfileMenuOpen(false);
                                event.currentTarget.querySelector('button')?.focus();
                            }
                        }}>
                            <button
                                data-testid="profile-toggle"
                                aria-label={labels.profile}
                                aria-expanded={isProfileMenuOpen}
                                onClick={() => setIsProfileMenuOpen(!isProfileMenuOpen)}
                                className="size-11 lg:size-10 rounded-full border-2 border-white shadow-md hover:shadow-lg hover:scale-105 transition-all overflow-hidden bg-gray-100"
                            >
                                {user.photoURL ? (
                                    <img src={user.photoURL} alt="Profile" className="w-full h-full object-cover" />
                                ) : (
                                    <div className="w-full h-full bg-indigo-500 flex items-center justify-center text-white font-bold uppercase">
                                        {(user.displayName || user.email || '?')[0]}
                                    </div>
                                )}
                            </button>

                            {isProfileMenuOpen && (
                                <div data-testid="profile-menu" className="absolute right-0 mt-2 w-56 max-h-[calc(100dvh-5rem)] overflow-y-auto bg-white rounded-2xl shadow-2xl border border-gray-100 py-2 animate-in fade-in zoom-in duration-200 z-[100]">
                                    <div className="px-4 py-3 border-b border-gray-50 mb-1">
                                        <p className="text-xs font-bold text-gray-900 truncate">{user.displayName || user.email || 'PADIEM'}</p>
                                        <p className="text-xs text-gray-600 truncate mt-0.5">{user.email}</p>
                                    </div>

                                    {/* New Conversation Button */}
                                    <button
                                        onClick={() => {
                                            setIsProfileMenuOpen(false);
                                            onNewConversation?.();
                                        }}
                                        className="w-full text-left px-4 py-3 hover:bg-gray-50 flex items-center gap-3 text-sm text-gray-700 font-medium border-b border-gray-50"
                                    >
                                        <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
                                        </svg>
                                        {h.newChat}
                                    </button>

                                    <button
                                        onClick={() => {
                                            setIsProfileMenuOpen(false);
                                            setIsHistoryModalOpen(true);
                                        }}
                                        className="w-full text-left px-4 py-3 hover:bg-gray-50 flex items-center gap-3 text-sm text-gray-700 font-medium border-b border-gray-50"
                                    >
                                        <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                                        </svg>
                                        {labels.history}
                                    </button>

                                    <button
                                        onClick={() => {
                                            setIsProfileMenuOpen(false);
                                            setIsSettingsModalOpen(true);
                                        }}
                                        className="w-full text-left px-4 py-3 hover:bg-gray-50 flex items-center gap-3 text-sm text-gray-700 font-medium border-b border-gray-50"
                                    >
                                        <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                        </svg>
                                        {labels.settings}
                                    </button>

                                    {isAdmin && (
                                        <button
                                            onClick={() => {
                                                setIsProfileMenuOpen(false);
                                                setIsAdminPanelOpen(true);
                                            }}
                                            className="w-full text-left px-4 py-3 hover:bg-gray-50 flex items-center gap-3 text-sm text-gray-700 font-medium border-b border-gray-50"
                                        >
                                            <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622C17.176 19.29 21 14.59 21 9c0-1.042-.133-2.052-.382-3.016z" />
                                            </svg>
                                            {uiLangCode === 'ko' ? '관리자 모드' : 'Admin Panel'}
                                        </button>
                                    )}

                                    <button
                                        onClick={() => {
                                            setIsProfileMenuOpen(false);
                                            handleLogout();
                                        }}
                                        className="w-full text-left px-4 py-3 hover:bg-gray-50 flex items-center gap-3 text-sm text-gray-700 font-medium"
                                    >
                                        <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                                        </svg>
                                        {labels.logout}
                                    </button>
                                </div>
                            )}
                        </div>
                    ) : (
                        <button
                            onClick={requestLogin}
                            data-testid="login"
                            className="min-h-11 min-w-11 whitespace-nowrap rounded-full bg-indigo-600 px-1 text-xs font-bold text-white shadow-sm hover:bg-indigo-700 min-[390px]:px-2 lg:min-h-10 lg:px-4"
                            title={t.loginModalTitle}
                        >
                            {t.loginModalTitle}
                        </button>
                    )}
                </div>
            </div>

            <div className={`${guestInterview ? 'contents lg:flex' : 'flex flex-col gap-2'} lg:gap-1.5 lg:flex-row lg:items-center lg:justify-between`}>
                <ServiceNav active={interviewMode ? 'interview' : 'classroom'} labels={h} compact={guestInterview} />
                <div data-testid="tools" className="col-span-full flex items-center justify-between gap-1 lg:gap-1.5">
                    <label className="flex items-center rounded-xl bg-slate-100 px-1 text-xs font-semibold text-slate-700 focus-within:ring-2 focus-within:ring-indigo-600">
                        <span className="hidden sm:block sm:px-1">{t.voiceLabel}</span>
                        <select
                            aria-label={t.voiceLabel}
                            value={selectedVoice.name}
                            onChange={(e) => {
                                const v = VOICE_OPTIONS.find(v => v.name === e.target.value);
                                if (v) setSelectedVoice(v);
                            }}
                            className="min-h-11 min-w-16 cursor-pointer text-indigo-700 outline-none lg:min-h-9"
                        >
                            {VOICE_OPTIONS.map(v => (
                                <option key={v.name} value={v.name}>{v.label}</option>
                            ))}
                        </select>
                    </label>
                    <button
                        onClick={handleSummarize}
                        className={`${toolClass} border-indigo-100 bg-indigo-50 text-indigo-700`}
                        title={`AI ${h.summary}`}
                        aria-label={h.summary}
                    >
                        <SparklesIcon />
                        <span data-tool-label className={toolLabel}>{h.summary}</span>
                    </button>

                    <button
                        onClick={() => setIsExportMenuOpen(true)}
                        className={`${toolClass} border-slate-200 text-slate-700`}
                        title={t.exportMenu}
                        aria-label={t.exportMenu}
                    >
                        <ExportIcon />
                        <span data-tool-label className={toolLabel}>{t.exportMenu}</span>
                    </button>
                    <button
                        onClick={() => setIsOutputOnly(!isOutputOnly)}
                        className={`${toolClass} ${isOutputOnly ? 'bg-indigo-600 border-indigo-700 text-white' : 'border-slate-200 text-slate-700'}`}
                        title={outputTitle}
                        aria-label={outputTitle}
                        aria-pressed={isOutputOnly}
                    >
                        <SpeakerIcon />
                        <span data-tool-label>{h.output}</span>
                    </button>

                    <button
                        onClick={() => setIsLiveModalOpen(true)}
                        className={`${toolClass} ${roomStatus === 'idle' ? 'border-slate-200 text-slate-700' : 'bg-emerald-700 border-emerald-800 text-white'}`}
                        title={h.live}
                        aria-label={h.live}
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0M1.313 7.636c5.857-5.857 15.355-5.857 21.213 0" />
                        </svg>
                        <span data-tool-label className={toolLabel}>{h.live}</span>
                    </button>
                </div>
            </div>
        </header>
    );
};

export default AppHeader;
