import React, { useRef, useState } from 'react';
import { FeedbackCategory, TranslationMap } from '../types';
import { fetchPadiemUser } from '../utils/padiemSession';

interface FeedbackFormProps {
    t: TranslationMap;
    accountId?: string;
    startLogin?: () => void;
}

const MAX_FEEDBACK_CHARS = 2000;

const CATEGORY_ORDER: Array<{ value: FeedbackCategory; labelKey: keyof TranslationMap['dialogs'] }> = [
    { value: 'bug', labelKey: 'feedbackCategoryBug' },
    { value: 'inconvenient', labelKey: 'feedbackCategoryInconvenient' },
    { value: 'feature', labelKey: 'feedbackCategoryFeature' },
    { value: 'other', labelKey: 'feedbackCategoryOther' },
];

const FeedbackForm: React.FC<FeedbackFormProps> = ({ t, accountId = '', startLogin }) => {
    const [category, setCategory] = useState<FeedbackCategory>('inconvenient');
    const [text, setText] = useState('');
    const [sending, setSending] = useState(false);
    const [status, setStatus] = useState<'idle' | 'success' | 'daily' | 'error'>('idle');
    const [loginRequired, setLoginRequired] = useState(false);
    const sendingRef = useRef(false);

    const remaining = MAX_FEEDBACK_CHARS - text.length;
    const trimmed = text.trim();
    const canSend = trimmed.length > 0 && !sending;

    const sendOnce = (body: string) => fetch('/api/feedback', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ category, body }),
    });

    const submit = async () => {
        if (sendingRef.current || !trimmed) return;
        sendingRef.current = true;
        setSending(true);
        setStatus('idle');
        setLoginRequired(false);
        try {
            let response = await sendOnce(trimmed);
            if (response.status === 401) {
                const session = await fetchPadiemUser();
                if (session.status === 'signed-in') {
                    response = await sendOnce(trimmed);
                } else {
                    setLoginRequired(true);
                    return;
                }
            }
            if (response.status === 202) {
                setText('');
                setStatus('success');
                return;
            }
            if (response.status === 401) {
                setLoginRequired(true);
                return;
            }
            if (response.status === 429) {
                setStatus('daily');
                return;
            }
            setStatus('error');
        } catch {
            setStatus('error');
        } finally {
            sendingRef.current = false;
            setSending(false);
        }
    };

    const header = (
        <div className="text-sm font-bold text-gray-800 flex items-center gap-2">
            <svg className="w-4 h-4 shrink-0 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h8M8 14h5m8 6-4-4H6a2 2 0 01-2-2V6a2 2 0 012-2h12a2 2 0 012 2v10a2 2 0 01-2 2h-2z" />
            </svg>
            {t.dialogs.feedbackTitle}
        </div>
    );

    if (!accountId) {
        return (
            <div data-testid="feedback-section" className="space-y-2 pt-4 border-t border-gray-100">
                {header}
                <p className="text-xs text-gray-600 leading-relaxed">{t.dialogs.feedbackLoginPrompt}</p>
                <button
                    type="button"
                    onClick={startLogin}
                    data-testid="feedback-login"
                    className="min-h-11 min-w-11 max-w-full px-4 py-2 rounded-xl text-sm font-bold bg-indigo-600 text-white hover:bg-indigo-700 active:scale-95 transition"
                >
                    {t.dialogs.feedbackLogin}
                </button>
            </div>
        );
    }

    return (
        <div data-testid="feedback-section" className="space-y-2 pt-4 border-t border-gray-100">
            {header}

            {loginRequired && (
                <div role="alert" data-testid="feedback-login-required" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 space-y-2">
                    <p className="text-xs font-bold text-amber-800">{t.dialogs.feedbackLoginPrompt}</p>
                    <button
                        type="button"
                        onClick={startLogin}
                        data-testid="feedback-login"
                        className="min-h-11 min-w-11 max-w-full px-3 py-2 rounded-xl text-xs font-bold border border-indigo-200 text-indigo-700 hover:bg-indigo-50 active:scale-95 transition"
                    >
                        {t.dialogs.feedbackLogin}
                    </button>
                </div>
            )}

            <div className="grid grid-cols-2 gap-2" role="group" aria-label={t.dialogs.feedbackInputLabel}>
                {CATEGORY_ORDER.map(({ value, labelKey }) => {
                    const selected = category === value;
                    return (
                        <button
                            key={value}
                            type="button"
                            aria-pressed={selected}
                            data-testid={`feedback-category-${value}`}
                            onClick={() => setCategory(value)}
                            className={`min-w-0 min-h-11 px-2 py-2 rounded-xl text-sm font-bold border transition-all active:scale-95 shadow-sm ${selected
                                ? 'bg-indigo-600 border-indigo-700 text-white shadow-indigo-100'
                                : 'bg-white border-gray-200 text-gray-700 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-600'
                                }`}
                        >
                            {t.dialogs[labelKey]}
                        </button>
                    );
                })}
            </div>

            <label htmlFor="feedback-body" className="block text-sm font-bold text-gray-800">
                {t.dialogs.feedbackInputLabel}
            </label>
            <textarea
                id="feedback-body"
                name="feedbackBody"
                value={text}
                maxLength={MAX_FEEDBACK_CHARS}
                rows={4}
                onChange={(event) => setText(event.target.value.slice(0, MAX_FEEDBACK_CHARS))}
                placeholder={t.dialogs.feedbackPlaceholder}
                className="w-full min-w-0 px-3 py-2 rounded-xl border border-gray-200 text-sm focus:ring-2 focus:ring-indigo-500 outline-none transition-all resize-y"
            />
            <p data-testid="feedback-remaining" className="text-xs text-gray-600 leading-relaxed">
                {t.dialogs.feedbackRemaining.replace('{n}', String(remaining))}
            </p>
            <p className="text-xs text-gray-600 leading-relaxed">
                {t.dialogs.feedbackNotice}
            </p>

            {status === 'success' && (
                <p role="status" aria-live="polite" data-testid="feedback-status" className="text-xs font-bold text-emerald-700 leading-relaxed">
                    {t.dialogs.feedbackSuccess}
                </p>
            )}
            {(status === 'daily' || status === 'error') && (
                <p role="alert" data-testid="feedback-status" className="text-xs font-bold text-red-600 leading-relaxed">
                    {status === 'daily' ? t.dialogs.feedbackDailyLimit : t.dialogs.feedbackFailed}
                </p>
            )}

            <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                data-testid="feedback-submit"
                className="w-full min-h-11 px-4 py-2 rounded-xl text-sm font-bold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed active:scale-95 transition"
            >
                {t.dialogs.feedbackSend}
            </button>
        </div>
    );
};

export default FeedbackForm;
