import React, { useCallback, useRef } from 'react';
import { Language, ConversationItem, AppSettings, GlossaryEntry, TranslationVariant } from '../types';
import { SUPPORTED_LANGUAGES } from '../constants';
import {
    getTargetsForSource,
    normalizeLanguageCode,
    pickInitialActiveTarget,
    type InterviewLanguagePolicy,
} from '../utils/interviewLanguageRouting';
import {
    buildAnswerRequest,
    resolveAnswerTranslationTarget,
} from '../utils/interviewAnswer';
import { buildAiHeaders, bumpTrialCount, isTrialCall, rememberTrialRemaining } from '../utils/apiKey';
import { apiRequestError, apiUsageLimit, TRANSLATION_ERROR, type UsageLimit } from '../utils/speechIssue';
import { aiFetch } from '../utils/aiFetch';

/** A single short retry when a translate request is interrupted for a moment. */
const TRANSLATE_RETRY_DELAY_MS = 700;
const TRANSLATE_RETRY_STATUS = 502;

/** Waits, unless the caller cancels while waiting. */
function retryDelay(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        if (signal?.aborted) {
            onAbort();
            return;
        }
        signal?.addEventListener('abort', onAbort);
    });
}

/** True when the caller cancelled, so no retry may be started. */
function wasCanceled(error: unknown, signal?: AbortSignal): boolean {
    const name = (error as { name?: unknown } | null)?.name;
    return signal?.aborted === true || name === 'AbortError';
}

interface UseTranslationServiceProps {
    settings: AppSettings;
    history: ConversationItem[];
    setHistory: React.Dispatch<React.SetStateAction<ConversationItem[]>>;
    isAutoPlay: boolean;
    playTTS: (text: string, id: string, target?: string) => void;
    MODEL_TRANSLATE: string;
    onQuotaExhausted?: (limit: UsageLimit) => void;
}

export function useTranslationService({
    settings,
    history,
    setHistory,
    isAutoPlay,
    playTTS,
    MODEL_TRANSLATE,
    onQuotaExhausted
}: UseTranslationServiceProps) {
    const pendingIdsRef = useRef<Set<string>>(new Set());
    // A live session may outlast the UI language that started it.
    const quotaNoticeRef = useRef(onQuotaExhausted);
    quotaNoticeRef.current = onQuotaExhausted;

    // Latest conversation state, readable from callbacks that only receive an
    // utterance id (the on-demand answer translation resolves its target
    // language and cached text from the row it was pressed on).
    const historyRef = useRef<ConversationItem[]>(history);
    historyRef.current = history;

    const postApi = useCallback(async <T,>(endpoint: string, body: any, options?: { signal?: AbortSignal }): Promise<T> => {
        // #120: personal key > class key > shared trial (device/session counted
        // server-side). Header selection lives only in utils/apiKey.ts.
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
            ...buildAiHeaders(settings),
        };
        if (isTrialCall(settings)) {
            bumpTrialCount();
        }
        const attempt = () => aiFetch(`/api/${endpoint}`, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: options?.signal,
        });

        // Only a translate request that failed with 502, or that lost its
        // connection before any answer (fetch TypeError), gets one more try
        // after 0.7s. Every other status, path and cancellation stays as it was.
        let resp: Response;
        let retried = false;
        for (;;) {
            try {
                resp = await attempt();
            } catch (error) {
                const retryable = endpoint === 'translate' && !retried
                    && !wasCanceled(error, options?.signal) && error instanceof TypeError;
                if (!retryable) throw error;
                retried = true;
                await retryDelay(TRANSLATE_RETRY_DELAY_MS, options?.signal);
                continue;
            }
            if (endpoint === 'translate' && !retried && resp.status === TRANSLATE_RETRY_STATUS
                && options?.signal?.aborted !== true) {
                await resp.text().catch(() => undefined);
                retried = true;
                await retryDelay(TRANSLATE_RETRY_DELAY_MS, options?.signal);
                continue;
            }
            break;
        }
        // The server's remaining count is authoritative when present; the
        // local bump above only covers the window before the response.
        rememberTrialRemaining(resp.headers);
        if (!resp.ok) {
            let failure: unknown;
            try {
                failure = JSON.parse(await resp.text());
            } catch {
                // Even a missing or unreadable body has an HTTP status and headers.
            }
            throw apiRequestError(endpoint, resp, failure);
        }
        const text = await resp.text();
        return text ? JSON.parse(text) : ({} as T);
    }, [settings.userApiKey, settings.userGroqApiKey]);

    /**
     * The one /translate client path (#62). Question translations and the
     * on-demand answer translation go through the same request shaping, so the
     * answer side can never drift onto a different route or model contract.
     */
    const requestTranslation = useCallback(async (
        text: string,
        from: Language,
        to: Language,
        glossary: GlossaryEntry[] = [],
    ): Promise<string> => {
        const data = await postApi<{ translated: string }>('translate', {
            text,
            from: from.name,
            to: to.name,
            model: MODEL_TRANSLATE,
            glossary,
        });
        return data.translated?.trim() || '';
    }, [postApi, MODEL_TRANSLATE]);

    /**
     * #194: one translation of one sentence, with no side effect on the row.
     * Used when an edited original needs a fresh translation; the caller decides
     * which answer is still current.
     */
    const translateSentence = useCallback(async (
        text: string,
        fromLang: Language,
        toLang: Language,
        glossary: GlossaryEntry[] = [],
    ): Promise<{ text: string; targetCode: string }> => {
        let actualFrom = fromLang.name;
        let actualTo = toLang.name;
        let actualToCode = toLang.code;
        if (fromLang.code === 'auto') {
            try {
                const detectRes = await postApi<{ code: string }>('detect-language', { text });
                const detectedCode = detectRes.code;
                const detectedLang = SUPPORTED_LANGUAGES.find(l => l.code === detectedCode);
                if (detectedLang) {
                    actualFrom = detectedLang.name;
                    if (detectedCode === toLang.code) {
                        const otherCode = toLang.code === 'ko' ? 'en' : 'ko';
                        const otherLang = SUPPORTED_LANGUAGES.find(l => l.code === otherCode);
                        if (otherLang) {
                            actualTo = otherLang.name;
                            actualToCode = otherLang.code;
                        }
                    }
                }
            } catch (de) {
                console.error('Auto detection failed, falling back to English/target', de);
            }
        }
        const translated = await requestTranslation(text, { ...fromLang, name: actualFrom }, { ...toLang, name: actualTo }, glossary);
        return { text: translated, targetCode: actualToCode };
    }, [postApi, requestTranslation]);

    const translateText = async (
        text: string,
        id: string,
        fromLang: Language,
        toLang: Language,
        glossary: GlossaryEntry[] = [],
    ) => {
        if (pendingIdsRef.current.has(id)) return;
        pendingIdsRef.current.add(id);
        try {
            let actualFrom = fromLang.name;
            let actualTo = toLang.name;
            let actualToCode = toLang.code;
            let detectedCode = fromLang.code;

            // Handle Auto Detection
            if (fromLang.code === 'auto') {
                try {
                    const detectRes = await postApi<{ code: string }>('detect-language', { text });
                    detectedCode = detectRes.code;
                    const detectedLang = SUPPORTED_LANGUAGES.find(l => l.code === detectedCode);
                    if (detectedLang) {
                        actualFrom = detectedLang.name;

                        // If detected language is same as toLang, we need to swap target.
                        // For example: Mode is Auto -> Vietnamese.
                        // User speaks Korean -> actualFrom=Korean, actualTo=Vietnamese.
                        // User speaks Vietnamese -> actualFrom=Vietnamese, actualTo=Korean (fallback/swap).
                        if (detectedCode === toLang.code) {
                            // Try to find a sensible 'other' language. 
                            // Default to Korean if toLang is not Korean, else English.
                            const otherCode = toLang.code === 'ko' ? 'en' : 'ko';
                            const otherLang = SUPPORTED_LANGUAGES.find(l => l.code === otherCode);
                            if (otherLang) {
                                actualTo = otherLang.name;
                                actualToCode = otherLang.code;
                            }
                        }
                    }
                } catch (de) {
                    console.error("Auto detection failed, falling back to English/target", de);
                }
            }

            const translated = await requestTranslation(text, { ...fromLang, name: actualFrom }, { ...toLang, name: actualTo }, glossary);
            setHistory(prev => prev.map(item =>
                item.id === id ? {
                    ...item,
                    translated,
                    activeTarget: actualToCode,
                    isTranslating: false,
                    translationKind: 'manual',
                    translationStale: false,
                } : item
            ));
            if (isAutoPlay && translated) {
                playTTS(translated, id, actualToCode);
            }
        } catch (err) {
            const limit = apiUsageLimit(err);
            console.error('Translation failed:', limit ?? 'other');
            if (limit) quotaNoticeRef.current?.(limit);
            setHistory(prev => prev.map(item =>
                item.id === id ? { ...item, translated: TRANSLATION_ERROR, isTranslating: false } : item
            ));
        } finally {
            pendingIdsRef.current.delete(id);
        }
    };


    //
    // Interview mode: one utterance, several target languages. The detected
    // source language is removed from the requested target set before any
    // request is made, and every result is stored as its own variant so the
    // row can switch the displayed language without re-translating.
    //
    const translateToTargets = async (
        text: string,
        id: string,
        fromLang: Language,
        policy: InterviewLanguagePolicy,
        glossary: GlossaryEntry[] = [],
        detectedCodeOverride?: string,
        preferredActiveTarget?: string
    ) => {
        const uniqueTargets = Array.from(new Set(policy.targets.filter((code) => code && code !== 'auto')));
        if (uniqueTargets.length === 0) {
            setHistory(prev => prev.map(item => item.id === id ? { ...item, isTranslating: false } : item));
            return;
        }
        if (pendingIdsRef.current.has(id)) return;
        pendingIdsRef.current.add(id);
        try {
            // Authoritative source identity for text input; a caller that already
            // knows the language (e.g. retranslation) passes it via override.
            let detectedCode = normalizeLanguageCode(detectedCodeOverride || fromLang.code);
            if (fromLang.code === 'auto' && !detectedCodeOverride) {
                try {
                    const detectRes = await postApi<{ code: string }>('detect-language', { text });
                    detectedCode = normalizeLanguageCode(detectRes.code) || detectedCode;
                } catch (de) {
                    console.error('Auto detection failed, falling back to the input language', de);
                }
            }
            const sourceLang = SUPPORTED_LANGUAGES.find(l => l.code === detectedCode) || fromLang;

            // Routing policy: explicit pair rules win when they name the source;
            // otherwise the detected source is excluded from the selected set.
            const effectiveTargets = getTargetsForSource(detectedCode, {
                targets: uniqueTargets,
                pairRules: policy.pairRules,
            });
            if (effectiveTargets.length === 0) {
                setHistory(prev => prev.map(item => item.id === id
                    ? { ...item, isTranslating: false, sourceLanguage: sourceLang.code }
                    : item
                ));
                return;
            }

            const results = await Promise.all(effectiveTargets.map(async (targetCode) => {
                const targetLang = SUPPORTED_LANGUAGES.find(l => l.code === targetCode);
                if (!targetLang) return null;
                try {
                    const translated = await requestTranslation(text, sourceLang, targetLang, glossary);
                    return { targetCode, translated, error: null as any };
                } catch (err: any) {
                    return { targetCode, translated: '', error: err as any };
                }
            }));

            // React may defer or replay the state updater. Derive the single
            // notice from the settled requests, preferring a known trial limit.
            const limits = results.map(result => apiUsageLimit(result?.error));
            setHistory(prev => prev.map(item => {
                if (item.id !== id) return item;
                const translations: Record<string, TranslationVariant> = { ...(item.translations || {}) };
                for (const result of results) {
                    if (!result) continue;
                    if (result.error) {
                        translations[result.targetCode] = { text: TRANSLATION_ERROR, kind: 'manual', stale: false, updatedAt: Date.now() };
                        continue;
                    }
                    translations[result.targetCode] = { text: result.translated, kind: 'manual', stale: false, updatedAt: Date.now() };
                }
                // #63: a target the user manually selected on this row always
                // wins over the async default; otherwise the opposite-of-source
                // default applies (preferred target first, then the first
                // selected non-source target, deterministically).
                const activeTarget =
                    (item.activeTarget && (effectiveTargets.includes(item.activeTarget) || translations[item.activeTarget]?.text)
                        ? item.activeTarget
                        : pickInitialActiveTarget(sourceLang.code, effectiveTargets, preferredActiveTarget))
                    || '';
                return {
                    ...item,
                    translations,
                    sourceLanguage: sourceLang.code,
                    activeTarget,
                    translated: (activeTarget && translations[activeTarget]?.text) || item.translated,
                    isTranslating: false,
                    translationKind: 'manual',
                    translationStale: false,
                };
            }));

            if (limits.includes('key')) quotaNoticeRef.current?.('key');
            else if (limits.includes('login')) quotaNoticeRef.current?.('login');
            else if (limits.includes('ownkey')) quotaNoticeRef.current?.('ownkey');
            else if (limits.includes('tiercheck')) quotaNoticeRef.current?.('tiercheck');
            else if (limits.includes('trial')) quotaNoticeRef.current?.('trial');
            else if (limits.includes('rate')) quotaNoticeRef.current?.('rate');
            if (isAutoPlay) {
                const primary = results.find(result => result && !result.error);
                if (primary?.translated) {
                    playTTS(primary.translated, id, primary.targetCode);
                }
            }
        } finally {
            pendingIdsRef.current.delete(id);
        }
    };

    /**
     * #62/#70 answer assist: one bounded call per finalized interviewer
     * utterance. The answer itself follows the finalized source language.
     * Its translation is then produced automatically into the row's active
     * translation target; neither path waits for the question translation.
     */
    const answerRunRef = useRef<Map<string, number>>(new Map());
    const answerTranslationRunRef = useRef<Map<string, number>>(new Map());

    const languageForCode = useCallback((code: string | undefined): Language => {
        const found = SUPPORTED_LANGUAGES.find((language) => language.code === code);
        return found || { code: code || 'en', name: code || 'en', flag: '' };
    }, []);

    const translateAnswerToTarget = useCallback(async (
        id: string,
        targetLanguage: string,
        override?: { answer?: string; answerLanguage?: string },
    ) => {
        const item = historyRef.current.find((entry) => entry.id === id);
        const requestedAnswer = String(override?.answer || item?.suggestedAnswer || '').trim();
        const answerLanguage = normalizeLanguageCode(override?.answerLanguage || item?.answerLanguage || '');
        const target = normalizeLanguageCode(targetLanguage);
        if (!requestedAnswer || !answerLanguage || !target || target === 'auto' || target === answerLanguage) {
            return;
        }
        // A just-created row may not have reached historyRef yet when a very
        // fast answer provider responds. The generation path already carries
        // the exact answer/language in override, so keep its automatic
        // translation independent of that render timing.
        if (
            !override
            && item
            && item.answerTranslationStatus === 'ready'
            && String(item.answerTranslation || '').trim()
            && normalizeLanguageCode(item.answerTranslationLanguage || '') === target
            && String(item.answerTranslationSource || '').trim() === requestedAnswer
        ) {
            setHistory(prev => prev.map(entry => entry.id === id
                ? { ...entry, answerTranslationVisible: true }
                : entry
            ));
            return;
        }

        const run = (answerTranslationRunRef.current.get(id) || 0) + 1;
        answerTranslationRunRef.current.set(id, run);
        const isCurrentRun = () => answerTranslationRunRef.current.get(id) === run;

        setHistory(prev => prev.map(entry => entry.id === id ? {
            ...entry,
            answerTranslationStatus: 'loading',
            answerTranslation: entry.answerTranslationLanguage === target ? entry.answerTranslation : '',
            answerTranslationLanguage: target,
            answerTranslationSource: requestedAnswer,
            answerTranslationVisible: true,
        } : entry));

        try {
            const translated = await requestTranslation(
                requestedAnswer,
                languageForCode(answerLanguage),
                languageForCode(target),
            );
            if (!isCurrentRun()) return;
            setHistory(prev => prev.map(entry => {
                if (entry.id !== id) return entry;
                if (String(entry.suggestedAnswer || '').trim() !== requestedAnswer) {
                    return { ...entry, answerTranslationStatus: 'idle' };
                }
                if (!translated) {
                    return { ...entry, answerTranslationStatus: 'error', answerTranslationVisible: true };
                }
                return {
                    ...entry,
                    answerTranslationStatus: 'ready',
                    answerTranslation: translated,
                    answerTranslationLanguage: target,
                    answerTranslationSource: requestedAnswer,
                    answerTranslationVisible: true,
                };
            }));
        } catch (error) {
            console.error('Answer translation failed:', error);
            if (!isCurrentRun()) return;
            setHistory(prev => prev.map(entry => entry.id === id
                ? { ...entry, answerTranslationStatus: 'error', answerTranslationVisible: true }
                : entry
            ));
        }
    }, [requestTranslation, languageForCode, setHistory]);

    const generateInterviewAnswer = useCallback(async (
        text: string,
        id: string,
        recentUtterances: readonly string[],
        answerLanguage: string,
        options?: { answerLanguageName?: string; sourceLanguage?: string; answerTranslationTarget?: string },
    ) => {
        const request = buildAnswerRequest(text, recentUtterances, answerLanguage, options);
        if (!request.text) return;

        const run = (answerRunRef.current.get(id) || 0) + 1;
        answerRunRef.current.set(id, run);
        const isCurrentRun = () => answerRunRef.current.get(id) === run;

        setHistory(prev => prev.map(item => item.id === id ? { ...item, answerStatus: 'loading' } : item));

        try {
            const data = await postApi<{ shouldAnswer?: boolean; answer?: string; language?: string }>(
                'interview-answer',
                request
            );
            if (!isCurrentRun()) return;
            const suggestedAnswer = typeof data?.answer === 'string' ? data.answer.trim() : '';
            const shouldAnswer = data?.shouldAnswer === true && suggestedAnswer.length > 0;
            const resolvedAnswerLanguage = typeof data?.language === 'string' && data.language.trim()
                ? normalizeLanguageCode(data.language.trim())
                : request.answerLanguage;
            const latestRow = historyRef.current.find((entry) => entry.id === id);
            const translationTarget = normalizeLanguageCode(
                latestRow?.activeTarget || options?.answerTranslationTarget || ''
            );
            const shouldTranslate = shouldAnswer
                && Boolean(resolveAnswerTranslationTarget(resolvedAnswerLanguage, translationTarget));

            setHistory(prev => prev.map(item => item.id === id ? {
                ...item,
                answerStatus: shouldAnswer ? 'ready' : 'none',
                suggestedAnswer: shouldAnswer ? suggestedAnswer : '',
                answerLanguage: resolvedAnswerLanguage,
                answerTranslationStatus: shouldTranslate ? 'loading' : 'idle',
                answerTranslation: '',
                answerTranslationLanguage: shouldTranslate ? translationTarget : '',
                answerTranslationSource: shouldAnswer ? suggestedAnswer : '',
                answerTranslationVisible: shouldTranslate,
            } : item));

            if (shouldTranslate) {
                void translateAnswerToTarget(id, translationTarget, {
                    answer: suggestedAnswer,
                    answerLanguage: resolvedAnswerLanguage,
                });
            }
        } catch (error) {
            console.error('Interview answer assist failed:', error);
            if (!isCurrentRun()) return;
            setHistory(prev => prev.map(item => item.id === id ? { ...item, answerStatus: 'error' } : item));
        }
    }, [postApi, setHistory, translateAnswerToTarget]);

    return {
        postApi,
        translateText,
        translateSentence,
        translateToTargets,
        generateInterviewAnswer,
        translateAnswerToTarget,
    };
}
