import React from 'react';
import LanguageChoice from './LanguageChoice';
import { Language, TranslationMap } from '../types';
import { SUPPORTED_LANGUAGES } from '../constants';

interface LanguageSelectorProps {
    langInput: Language;
    setLangInput: (l: Language) => void;
    langOutput: Language;
    setLangOutput: (l: Language) => void;
    onSwapLanguages: () => void;
    t: TranslationMap;
    onLanguageManualSelect: () => void;
    uiLangCode: string;
    interviewMode?: boolean;
    interviewTargetBadge?: string;
}

const LanguageSelector: React.FC<LanguageSelectorProps> = ({
    langInput,
    setLangInput,
    langOutput,
    setLangOutput,
    onSwapLanguages,
    t,
    onLanguageManualSelect,
    uiLangCode,
    interviewMode = false,
    interviewTargetBadge = '',
}) => {
    const h = t.header;
    const change = (setLanguage: (language: Language) => void) => (language: Language) => {
        onLanguageManualSelect();
        setLanguage(language);
    };
    const swapIcon = (
        <svg className="size-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
        </svg>
    );
    return (
        <div data-testid="language-bar" className="shrink-0 bg-white px-2 py-1 shadow-sm sm:px-3">
            <div className="flex items-center gap-1 rounded-2xl border border-gray-200 bg-gray-50 p-1.5 lg:p-1 text-center text-xs font-bold text-slate-700">
                {interviewMode ? (
                    <>
                        <div className="min-w-0 flex-1">
                            {t.inputLang}
                            <div className="text-sm text-slate-900" data-testid="interview-routing-source">
                                <span className="lg:hidden">{h.auto}</span>
                                <span className="hidden lg:inline">{h.detect}</span>
                            </div>
                        </div>
                        <span className="text-indigo-600">{swapIcon}</span>
                        <div className="min-w-0 flex-1">
                            {t.outputLang}
                            <div
                                className="text-sm text-slate-900"
                                data-testid="interview-routing-targets"
                                title={uiLangCode === 'ko' ? '인터뷰 번역 언어는 설정에서 변경합니다' : 'Change interview target languages in Settings'}
                            >
                                {interviewTargetBadge}
                            </div>
                        </div>
                    </>
                ) : (
                    <>
                        <LanguageChoice
                            label={t.inputLang}
                            title={uiLangCode === 'ko' ? '입력 언어 선택 (내가 말하는 언어)' : t.inputLang}
                            caption={t.inputLang}
                            value={langInput.code}
                            options={SUPPORTED_LANGUAGES}
                            detect={h.detect}
                            mobileName={langInput.code === 'auto' ? h.auto : undefined}
                            onChange={change(setLangInput)}
                        />
                        <button
                            onClick={onSwapLanguages}
                            className="grid size-11 shrink-0 place-items-center rounded-full border border-gray-200 bg-white text-indigo-700 shadow-sm hover:bg-indigo-50 lg:size-9"
                            title={h.swap}
                        >
                            {swapIcon}
                        </button>
                        <LanguageChoice
                            label={t.outputLang}
                            title={uiLangCode === 'ko' ? '번역 언어 선택 (듣고 싶은 언어)' : t.outputLang}
                            caption={t.outputLang}
                            value={langOutput.code}
                            options={SUPPORTED_LANGUAGES.filter(language => language.code !== 'auto')}
                            onChange={change(setLangOutput)}
                        />
                    </>
                )}
            </div>
        </div>
    );
};

export default LanguageSelector;
