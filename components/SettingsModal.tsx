import React, { useEffect, useState } from 'react';
import type { Membership } from '../hooks/useMembership';
import { AppSettings, AudioInputMode, TranslationMap } from '../types';
import { TRANSLATION_MODELS, DEFAULT_TRANSLATION_MODEL, SUPPORTED_LANGUAGES } from '../constants';
import { MIN_INTERVIEW_TARGETS } from '../utils/interviewLanguageRouting';
import { isSystemAudioInputSupported } from '../utils/inputSource';
import { getClassApiKey, setClassApiKey, trialRemaining, trialServerRemaining } from '../utils/apiKey';
import FeedbackForm from './FeedbackForm';

interface SettingsModalProps {
    isOpen: boolean;
    onClose: () => void;
    settings: AppSettings;
    setSettings: React.Dispatch<React.SetStateAction<AppSettings>>;
    t: TranslationMap;
    interviewMode?: boolean;
    interviewGlossaryText?: string;
    onInterviewGlossaryChange?: (value: string) => void;
    interviewTargets?: string[];
    onInterviewTargetsChange?: (targets: string[]) => void;
    interviewPairRulesText?: string;
    onInterviewPairRulesChange?: (value: string) => void;
    answerAutoExpand?: boolean;
    onAnswerAutoExpandChange?: (value: boolean) => void;
    /** The signed-in member's own account number, or '' when signed out. */
    accountId?: string;
    startLogin?: () => void;
    /** Member gate state; absent or gate false shows no plan line. */
    membership?: Membership;
    /** Increases when something asks the personal key field to take focus. */
    focusKeyRequest?: number;
    /** Called once the focus request has been used, so a normal open does not refocus. */
    onFocusKeyHandled?: () => void;
}

const AccountNumberRow: React.FC<{ accountId: string; t: TranslationMap }> = ({ accountId, t }) => {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(accountId);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
        } catch {
            /* 복사 권한이 없으면 번호를 직접 선택해 복사할 수 있다. */
        }
    };
    return (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1" data-testid="account-number-row">
            <div className="text-sm font-bold text-gray-800 col-span-2">{t.dialogs.settingsAccount}</div>
            <code className="min-w-0 select-all text-xs text-gray-600" title={accountId}>{accountId}</code>
            <button
                type="button"
                onClick={copy}
                aria-label={t.dialogs.settingsCopyAccount}
                className="min-h-11 min-w-11 max-w-full px-3 py-1.5 rounded-xl text-xs font-bold border border-indigo-200 text-indigo-700 hover:bg-indigo-50 active:scale-95 transition"
            >
                {copied ? t.dialogs.settingsCopied : t.dialogs.settingsCopy}
            </button>
        </div>
    );
};

const SettingsModal: React.FC<SettingsModalProps> = ({
    isOpen,
    onClose,
    settings,
    setSettings,
    t,
    interviewMode = false,
    interviewGlossaryText = '',
    onInterviewGlossaryChange,
    interviewTargets,
    onInterviewTargetsChange,
    interviewPairRulesText = '',
    onInterviewPairRulesChange,
    answerAutoExpand = false,
    onAnswerAutoExpandChange,
    accountId = '',
    startLogin,
    membership,
    focusKeyRequest = 0,
    onFocusKeyHandled,
}) => {
    if (!isOpen) return null;
    // Runs only while the dialog is open, with the other hooks below it.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useEffect(() => {
        if (!focusKeyRequest) return;
        const input = document.querySelector('#user-api-key') as HTMLInputElement | null;
        if (input) {
            input.scrollIntoView({ block: 'center' });
            input.focus();
        }
        onFocusKeyHandled?.();
    }, [focusKeyRequest]);

    const currentModel = settings.translationModel || DEFAULT_TRANSLATION_MODEL;
    const modelLabel = (model: typeof TRANSLATION_MODELS[number]) =>
        model.id === 'auto' ? t.dialogs.settingsModelAuto : model.name;
    const selectedModel = TRANSLATION_MODELS.find(model => model.id === currentModel) ?? TRANSLATION_MODELS[0];
    const targetNames: Record<string, string> = {
        ko: t.dialogs.settingsLangKo,
        en: t.dialogs.settingsLangEn,
        ja: t.dialogs.settingsLangJa,
        zh: t.dialogs.settingsLangZh,
        vi: t.dialogs.settingsLangVi,
        es: t.dialogs.settingsLangEs,
        fr: t.dialogs.settingsLangFr,
        de: t.dialogs.settingsLangDe,
        ru: t.dialogs.settingsLangRu,
        th: t.dialogs.settingsLangTh,
        id: t.dialogs.settingsLangId,
        ar: t.dialogs.settingsLangAr,
        hi: t.dialogs.settingsLangHi,
        tl: t.dialogs.settingsLangTl,
        mn: t.dialogs.settingsLangMn,
        uz: t.dialogs.settingsLangUz,
    };
    // #114: 화면 공유 오디오는 Chrome/Edge만 지원한다. 미지원 브라우저에서는 선택지를 잠근다.
    const systemAudioSupported = isSystemAudioInputSupported();
    const [confirmState, setConfirmState] = useState<{
        open: boolean;
        title: string;
        desc?: string;
        onConfirm: () => void;
    }>({ open: false, title: '', desc: '', onConfirm: () => { } });

    const openConfirm = (title: string, desc: string | undefined, onConfirm: () => void) => {
        setConfirmState({ open: true, title, desc, onConfirm });
    };

    // #120: 반 키는 개인 키와 같은 #32 계약(브라우저 저장만)으로 둔다. 서버는
    // 개인/반을 구분하지 않으므로 이 값도 x-user-api-key로만 이동한다.
    const [classApiKeyDraft, setClassApiKeyDraft] = useState(() => getClassApiKey());
    const trialLeft = trialRemaining();
    const trialInUse = !((settings.userApiKey || '').trim() || classApiKeyDraft.trim());
    const serverTrial = trialServerRemaining();
    const hasOwnKey = Boolean((settings.userApiKey || '').trim() || classApiKeyDraft.trim());
    const tierName = membership?.tier === 'admin'
        ? t.dialogs.tierAdminName
        : membership?.tier
            ? membership.tier.charAt(0).toUpperCase() + membership.tier.slice(1)
            : null;
    const showTierRow = Boolean(membership?.gate && membership.signedIn);
    const tierLine = membership?.gate && membership.signedIn
        ? membership.access === 'shared' ? t.dialogs.settingsTierShared
            : membership.access === 'own_key' ? (hasOwnKey ? t.dialogs.settingsTierOwnKeyWithKey : t.dialogs.settingsTierOwnKeyNoKey)
                : t.dialogs.settingsTierUnknown
        : '';

    const closeConfirm = () => setConfirmState(prev => ({ ...prev, open: false }));

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4 animate-in fade-in duration-200">
            <div role="dialog" aria-modal="true" aria-labelledby="settings-title"
                 className="bg-white rounded-2xl w-full min-w-0 max-w-md shadow-2xl overflow-hidden flex flex-col max-h-[90vh] text-gray-800 [overflow-wrap:anywhere]">
                <div className="px-4 py-3 sm:px-6 gap-2 shrink-0 border-b border-gray-100 flex justify-between items-center bg-gray-50">
                    <h2 id="settings-title" className="min-w-0 text-lg font-bold text-gray-800 flex items-center gap-2">
                        <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        </svg>
                        {t.dialogs.settingsTitle}
                    </h2>

                    <button
                        onClick={onClose}
                        aria-label={t.dialogs.settingsClose}
                        className="grid size-11 shrink-0 place-items-center text-gray-600 hover:text-indigo-700 bg-white rounded-full shadow-sm hover:shadow-md transition-all active:scale-95"
                    >
                        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                </div>

                <div className="min-h-0 p-4 sm:p-6 space-y-6 overflow-y-auto">
                    {accountId && <AccountNumberRow accountId={accountId} t={t} />}

                    {showTierRow && (
                        <div data-testid="membership-row" className="space-y-1">
                            <div className="text-sm font-bold text-gray-800">{t.dialogs.settingsTierLabel}</div>
                            {tierName && <div data-testid="membership-tier" className="text-xs font-bold text-indigo-700">{tierName}</div>}
                            <p data-testid="membership-line" className="text-xs text-gray-600 leading-relaxed">{tierLine}</p>
                        </div>
                    )}

                    {interviewMode && onInterviewGlossaryChange && (
                        <div className="space-y-2">
                            <label htmlFor="interview-glossary" className="block text-sm font-bold text-gray-800">{t.dialogs.settingsGlossary}</label>
                            <textarea
                                id="interview-glossary"
                                value={interviewGlossaryText}
                                onChange={(event) => onInterviewGlossaryChange(event.target.value)}
                                rows={5}
                                placeholder={t.dialogs.settingsGlossaryExample}
                                className="w-full min-w-0 resize-y placeholder:text-gray-600 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm leading-relaxed outline-none transition-all focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
                            />
                            <p className="text-xs text-gray-600 leading-relaxed">
                                {t.dialogs.settingsGlossaryHint}
                            </p>
                        </div>
                    )}

                    {interviewMode && onInterviewTargetsChange && (
                        <div className="space-y-2">
                            <div className="text-sm font-bold text-gray-800">{t.dialogs.settingsTargets}</div>
                            <div className="flex flex-wrap gap-1.5">
                                {SUPPORTED_LANGUAGES.filter((language) => language.code !== 'auto').map((language) => {
                                    const selected = (interviewTargets || []).includes(language.code);
                                    const isMinimumSelection = selected && (interviewTargets || []).length <= MIN_INTERVIEW_TARGETS;
                                    return (
                                        <button
                                            key={language.code}
                                            type="button"
                                            disabled={isMinimumSelection}
                                            aria-pressed={selected}
                                            onClick={() => {
                                                const current = interviewTargets || [];
                                                if (selected) {
                                                    if (isMinimumSelection) return;
                                                    onInterviewTargetsChange(current.filter((code) => code !== language.code));
                                                } else {
                                                    onInterviewTargetsChange([...current, language.code]);
                                                }
                                            }}
                                            className={`min-h-11 min-w-11 max-w-full rounded-full border px-3 py-1.5 text-xs font-bold transition-all active:scale-95 ${selected
                                                ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm'
                                                : 'border-gray-200 bg-white text-gray-700 hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-600'} disabled:cursor-not-allowed disabled:bg-indigo-700`}
                                        >
                                            <span aria-hidden="true" className="mr-1">{language.flag}</span>
                                            {targetNames[language.code] ?? language.name}
                                            {selected && <span aria-hidden="true"> ✓</span>}
                                        </button>
                                    );
                                })}
                            </div>
                            <p className="text-xs text-gray-600 leading-relaxed">
                                {t.dialogs.settingsTargetsHint}
                            </p>
                        </div>
                    )}

                    {interviewMode && onInterviewPairRulesChange && (
                        <div className="space-y-2">
                            <label htmlFor="interview-pairs" className="block text-sm font-bold text-gray-800">{t.dialogs.settingsPairs}</label>
                            <textarea
                                id="interview-pairs"
                                value={interviewPairRulesText}
                                onChange={(event) => onInterviewPairRulesChange(event.target.value)}
                                rows={3}
                                placeholder={t.dialogs.settingsPairsExample}
                                className="w-full min-w-0 resize-y placeholder:text-gray-600 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm leading-relaxed outline-none transition-all focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
                            />
                            <p className="text-xs text-gray-600 leading-relaxed">
                                {t.dialogs.settingsPairsHint}
                            </p>
                        </div>
                    )}

                    {interviewMode && onAnswerAutoExpandChange && (
                        <div className="space-y-2">
                            <div className="text-sm font-bold text-gray-800">{t.dialogs.settingsAutoExpand}</div>
                            <button
                                type="button"
                                data-testid="answer-autoexpand-toggle"
                                aria-pressed={answerAutoExpand}
                                onClick={() => onAnswerAutoExpandChange(!answerAutoExpand)}
                                className={`w-full min-h-11 flex flex-wrap gap-2 items-center justify-between text-left px-4 py-3 rounded-xl border transition-all active:scale-[0.98] shadow-sm ${answerAutoExpand
                                    ? 'bg-indigo-600 border-indigo-700 text-white shadow-indigo-100'
                                    : 'bg-white border-gray-200 text-gray-700 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-600'
                                    }`}
                            >
                                <span className="text-sm font-bold">{t.dialogs.settingsAutoExpand}</span>
                                <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${answerAutoExpand ? 'bg-indigo-800 text-white' : 'bg-gray-100 text-gray-600'}`}>{answerAutoExpand ? t.dialogs.settingsOn : t.dialogs.settingsOff}</span>
                            </button>
                            <p className="text-xs text-gray-600 leading-relaxed">
                                {t.dialogs.settingsAutoExpandHint}
                            </p>
                        </div>
                    )}

                    {/* 번역 모델 선택 */}
                    <div className="space-y-2">
                        <label htmlFor="translation-model" className="text-sm font-bold text-gray-800 flex items-center gap-2">
                            <svg className="w-4 h-4 shrink-0 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                            </svg>
                            {t.dialogs.settingsModel}
                        </label>
                        <div className="relative flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 focus-within:ring-2 focus-within:ring-indigo-600">
                            <span id="translation-model-details" aria-hidden="true" className="min-w-0 flex-1 text-sm font-medium leading-relaxed text-gray-800">
                                {modelLabel(selectedModel)}
                            </span>
                            <svg className="size-4 shrink-0" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="m3 6 5 5 5-5" />
                            </svg>
                            <select
                                id="translation-model"
                                name="translationModel"
                                value={selectedModel.id}
                                onChange={(e) => setSettings(prev => ({ ...prev, translationModel: e.target.value }))}
                                className="absolute inset-0 h-full min-h-11 w-full cursor-pointer opacity-0"
                            >
                                {TRANSLATION_MODELS.map((model) => (
                                    <option key={model.id} value={model.id}>
                                        {modelLabel(model)}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <p className="text-xs text-gray-600 leading-relaxed">
                            {t.dialogs.settingsModelHint}
                        </p>
                    </div>

                    {/* Drive 백업 방식 */}
                    <div className="space-y-2">
                        <div className="text-sm font-bold text-gray-800 flex items-center gap-2">
                            <svg className="w-4 h-4 shrink-0 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.5l2.598 4.5H9.402L12 4.5zM4.5 19.5l2.598-4.5h7.804l2.598 4.5H4.5z" />
                            </svg>
                            {t.dialogs.settingsDrive}
                        </div>
                        <div className="grid grid-cols-2 items-stretch gap-2">
                            <button
                                aria-pressed={settings.driveBackupMode === 'manual'}
                                onClick={() => setSettings(prev => ({ ...prev, driveBackupMode: 'manual' }))}
                                className={`min-w-0 min-h-11 px-2 py-2 rounded-xl text-sm font-bold border transition-all active:scale-95 shadow-sm ${settings.driveBackupMode === 'manual'
                                    ? 'bg-indigo-600 border-indigo-700 text-white shadow-indigo-100'
                                    : 'bg-white border-gray-200 text-gray-700 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-600'
                                    }`}
                            >
                                {t.dialogs.settingsManual}
                            </button>
                            <button
                                aria-pressed={settings.driveBackupMode === 'auto'}
                                onClick={() => setSettings(prev => ({ ...prev, driveBackupMode: 'auto' }))}
                                className={`min-w-0 min-h-11 px-2 py-2 rounded-xl text-sm font-bold border transition-all active:scale-95 shadow-sm ${settings.driveBackupMode === 'auto'
                                    ? 'bg-indigo-600 border-indigo-700 text-white shadow-indigo-100'
                                    : 'bg-white border-gray-200 text-gray-700 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-600'
                                    }`}
                            >
                                {t.dialogs.settingsAutomatic}
                            </button>
                        </div>
                        <p className="text-xs text-gray-600 leading-relaxed">
                            {t.dialogs.settingsDriveHint}
                        </p>
                    </div>

                    {/* 음성 입력 소스 (#114, 면접 모드 공유: #116) */}
                    <div className="space-y-2">
                        <div className="text-sm font-bold text-gray-800 flex items-center gap-2">
                            <svg className="w-4 h-4 shrink-0 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4M12 3a3 3 0 00-3 3v6a3 3 0 006 0V6a3 3 0 00-3-3z" />
                            </svg>
                            {t.dialogs.settingsAudioInput}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            {([
                                { mode: 'mic', label: t.dialogs.settingsMic },
                                { mode: 'system', label: t.dialogs.settingsComputer },
                                { mode: 'both', label: t.dialogs.settingsBoth },
                            ] as { mode: AudioInputMode; label: string }[]).map(({ mode, label }) => {
                                const selected = (settings.audioInputMode ?? 'mic') === mode;
                                const disabled = mode !== 'mic' && !systemAudioSupported;
                                return (
                                    <button
                                        key={mode}
                                        type="button"
                                        disabled={disabled}
                                        aria-pressed={selected}
                                        onClick={() => setSettings(prev => ({ ...prev, audioInputMode: mode }))}
                                        className={`min-w-0 min-h-11 px-2 py-2 rounded-xl text-xs font-bold border transition-all active:scale-95 shadow-sm ${selected
                                            ? 'bg-indigo-600 border-indigo-700 text-white shadow-indigo-100'
                                            : 'bg-white border-gray-200 text-gray-700 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-600'
                                            } disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-200`}
                                    >
                                        {label}
                                    </button>
                                );
                            })}
                        </div>
                        <p className="text-xs text-gray-600 leading-relaxed">
                            {systemAudioSupported ? t.dialogs.settingsAudioHint : t.dialogs.settingsAudioUnsupported}
                        </p>
                    </div>

                    {/* 저장된 음성 */}
                    <div className="space-y-2">
                        <div className="text-sm font-bold text-gray-800 flex items-center justify-between">
                            <span>{t.dialogs.settingsAudioSaved}</span>
                        </div>
                        <button
                            aria-pressed={Boolean(settings.audioCacheEnabled)}
                            onClick={() => setSettings(prev => ({ ...prev, audioCacheEnabled: !prev.audioCacheEnabled }))}
                            className={`w-full min-h-11 flex flex-wrap gap-2 items-center justify-between text-left px-4 py-3 rounded-xl border transition-all active:scale-[0.98] shadow-sm ${settings.audioCacheEnabled
                                ? 'bg-indigo-600 border-indigo-700 text-white shadow-indigo-100'
                                : 'bg-white border-gray-200 text-gray-700 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-600'
                                }`}
                        >
                            <span className="text-sm font-bold">{t.dialogs.settingsAudioUse}</span>
                            <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${settings.audioCacheEnabled ? 'bg-indigo-800 text-white' : 'bg-gray-100 text-gray-600'}`}>{settings.audioCacheEnabled ? t.dialogs.settingsOn : t.dialogs.settingsOff}</span>
                        </button>
                        <p className="text-xs text-gray-600 leading-relaxed">
                            {t.dialogs.settingsAudioSavedHint}
                        </p>
                    </div>

                    {/* 개인 API 키 */}
                    <div className="space-y-3 pt-4 border-t border-gray-100">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <label htmlFor="user-api-key" className="text-sm font-bold text-gray-800 flex items-center gap-2">
                                <svg className="w-4 h-4 shrink-0 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                                </svg>
                                {t.dialogs.settingsPersonal}
                            </label>
                            <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer" className="inline-flex items-center min-h-11 min-w-11 text-xs text-indigo-700 font-bold hover:underline">{t.dialogs.settingsGetKey}</a>
                        </div>
                        <div className="space-y-2">
                            <div className="grid grid-cols-1 gap-2">
                                <input
                                    id="user-api-key"
                                    name="userApiKey"
                                    type="password"
                                    placeholder={t.dialogs.settingsKeyExample}
                                    value={settings.userApiKey || ''}
                                    onChange={(e) => setSettings(prev => ({ ...prev, userApiKey: e.target.value }))}
                                    className="w-full min-w-0 px-3 placeholder:text-gray-600 py-3 rounded-xl border border-gray-200 text-sm focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                                />
                                <button
                                    onClick={() => {
                                        const newKey = (settings.userApiKey || '').trim();
                                        if (!newKey) return;
                                        setSettings(prev => {
                                            const next = prev.savedApiKeys || [];
                                            if (next.includes(newKey)) return prev;
                                            return { ...prev, savedApiKeys: [...next, newKey] };
                                        });
                                    }}
                                    className="min-w-11 min-h-11 px-3 py-2 rounded-xl text-xs font-bold border border-indigo-200 text-indigo-700 hover:bg-indigo-50 active:scale-95 transition"
                                >
                                    {t.dialogs.settingsAddKey}
                                </button>
                            </div>
                            <p className="text-xs text-gray-600 leading-relaxed">
                                {t.dialogs.settingsKeyHint}
                            </p>
                        </div>
                        <div className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <label htmlFor="user-groq-api-key" className="text-sm font-bold text-gray-800 flex items-center gap-2">
                                    <svg className="w-4 h-4 shrink-0 text-amber-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                                    </svg>
                                    {t.dialogs.settingsPersonalGroq}
                                </label>
                                <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer" className="inline-flex items-center min-h-11 min-w-11 text-xs text-indigo-700 font-bold hover:underline">{t.dialogs.settingsGetGroqKey}</a>
                            </div>
                            <input
                                id="user-groq-api-key"
                                name="userGroqApiKey"
                                type="password"
                                placeholder={t.dialogs.settingsGroqKeyExample}
                                value={settings.userGroqApiKey || ''}
                                onChange={(e) => setSettings(prev => ({ ...prev, userGroqApiKey: e.target.value }))}
                                className="w-full min-w-0 px-3 placeholder:text-gray-600 py-3 rounded-xl border border-gray-200 text-sm focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                            />
                            <p className="text-xs text-gray-600 leading-relaxed">
                                {t.dialogs.settingsGroqKeyHint}
                            </p>
                        </div>
                        <div className="space-y-2">
                            <div className="flex items-center justify-between text-sm font-bold text-gray-800">
                                <span>{t.dialogs.settingsSavedKeys}</span>
                            </div>
                            <div className="space-y-2">
                                {(settings.savedApiKeys || []).length === 0 && (
                                    <div className="text-xs text-gray-600 border border-dashed border-gray-200 rounded-lg px-3 py-2">
                                        {t.dialogs.settingsEmptyKeys}
                                    </div>
                                )}
                                <div className="space-y-2">
                                    {(settings.savedApiKeys || []).map((k, idx) => {
                                        const number = String(idx + 1);
                                        const label = t.dialogs.settingsKeyNumber.replace('{n}', number);
                                        const applyLabel = t.dialogs.settingsApplyKey.replace('{n}', number);
                                        const removeLabel = t.dialogs.settingsRemoveKey.replace('{n}', number);
                                        const masked = `${k.slice(0, 4)}••••`;
                                        return (
                                            <div key={`${k}-${idx}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 px-3 py-2">
                                                <div className="min-w-0 flex-auto">
                                                    <div className="text-xs font-bold text-gray-700">{label}</div>
                                                    <div className="text-xs text-gray-600">{masked}</div>
                                                </div>
                                                <button
                                                    aria-label={applyLabel}
                                                    onClick={() => {
                                                        openConfirm(applyLabel, t.dialogs.settingsApplyHint, () => {
                                                            setSettings(prev => ({ ...prev, userApiKey: k }));
                                                        });
                                                    }}
                                                    className="min-h-11 min-w-11 max-w-full px-3 py-1 rounded-lg text-xs font-bold border border-indigo-200 text-indigo-700 hover:bg-indigo-50 active:scale-95 transition"
                                                >
                                                    {t.dialogs.settingsUse}
                                                </button>
                                                <button
                                                    aria-label={removeLabel}
                                                    onClick={() => {
                                                        openConfirm(removeLabel, t.dialogs.settingsRemoveHint, () => {
                                                            setSettings(prev => ({
                                                                ...prev,
                                                                savedApiKeys: (prev.savedApiKeys || []).filter((_, i) => i !== idx)
                                                            }));
                                                        });
                                                    }}
                                                    className="min-h-11 min-w-11 max-w-full px-3 py-1 rounded-lg text-xs font-bold border border-red-200 text-red-700 hover:bg-red-50 active:scale-95 transition"
                                                >
                                                    {t.dialogs.settingsRemove}
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                                {(settings.savedApiKeys || []).length > 0 && (
                                    <button
                                        onClick={() => {
                                            openConfirm(t.dialogs.settingsRemoveAll, t.dialogs.settingsRemoveAllHint, () => {
                                                setSettings(prev => ({ ...prev, savedApiKeys: [] }));
                                            });
                                        }}
                                        className="w-full min-h-11 px-3 py-2 rounded-xl text-xs font-bold border border-gray-200 text-gray-700 hover:bg-gray-50 active:scale-95 transition"
                                    >
                                        {t.dialogs.settingsRemoveAll}
                                    </button>
                                )}
                            </div>
                            <p className="text-xs text-gray-600 leading-relaxed">
                                {t.dialogs.settingsSavedHint}
                            </p>
                        </div>

                        {/* 반 API 키(#120): 교사가 배포한 키 — 브라우저에만 저장, 개인 키보다 우선순위 낮음 */}
                        <div className="space-y-2 pt-4 border-t border-gray-100">
                            <label htmlFor="class-api-key" className="block text-sm font-bold text-gray-800">{t.dialogs.settingsClassKey}</label>
                            <div className="grid grid-cols-1 gap-2">
                                <input
                                    id="class-api-key"
                                    name="classApiKey"
                                    type="password"
                                    placeholder={t.dialogs.settingsClassExample}
                                    value={classApiKeyDraft}
                                    onChange={(e) => setClassApiKeyDraft(e.target.value)}
                                    className="w-full min-w-0 px-3 placeholder:text-gray-600 py-3 rounded-xl border border-gray-200 text-sm focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                                />
                                <button
                                    onClick={() => {
                                        setClassApiKey(classApiKeyDraft);
                                        openConfirm(t.dialogs.settingsClassSaved, t.dialogs.settingsClassSavedHint, () => { });
                                    }}
                                    className="min-w-11 min-h-11 px-3 py-2 rounded-xl text-xs font-bold border border-indigo-200 text-indigo-700 hover:bg-indigo-50 active:scale-95 transition"
                                >
                                    {t.dialogs.settingsSave}
                                </button>
                            </div>
                            <p className="text-xs text-gray-600 leading-relaxed">
                                {t.dialogs.settingsClassHint}
                            </p>
                        </div>

                        {trialInUse && !membership?.gate && serverTrial !== null && (
                            <div className="pt-2">
                                <p className="text-xs text-gray-600 leading-relaxed">
                                    {t.dialogs.settingsTrial.replace('{count}', String(trialLeft))}
                                </p>
                            </div>
                        )}

                        <FeedbackForm t={t} accountId={accountId} startLogin={startLogin} />
                    </div>
                </div>
                {confirmState.open && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
                        <div role="alertdialog" aria-modal="true" aria-labelledby="settings-confirm-title" aria-describedby="settings-confirm-description"
                             className="bg-white rounded-2xl shadow-2xl w-full min-w-0 max-w-sm max-h-[90vh] overflow-y-auto p-6 space-y-4">
                            <div id="settings-confirm-title" className="text-base font-bold text-gray-900">{confirmState.title}</div>
                            {confirmState.desc && <div id="settings-confirm-description" className="text-sm text-gray-600">{confirmState.desc}</div>}
                            <div className="flex flex-wrap gap-2 justify-end">
                                <button
                                    onClick={closeConfirm}
                                    className="min-h-11 min-w-11 max-w-full px-4 py-2 rounded-xl text-sm font-bold border border-gray-200 text-gray-600 hover:bg-gray-50 active:scale-95 transition"
                                >
                                    {t.dialogs.settingsCancel}
                                </button>
                                <button
                                    onClick={() => {
                                        confirmState.onConfirm();
                                        closeConfirm();
                                    }}
                                    className="min-h-11 min-w-11 max-w-full px-4 py-2 rounded-xl text-sm font-bold bg-indigo-600 text-white hover:bg-indigo-700 active:scale-95 transition"
                                >
                                    {t.dialogs.settingsConfirm}
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default SettingsModal;
