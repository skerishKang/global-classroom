import React, { useLayoutEffect, useRef, useState } from 'react';
import { SpeakerIcon, PlayAllIcon, CameraIcon, MicOffIcon, MicIcon } from './Icons';
import { TranslationMap, ConnectionStatus } from '../types';

// #152: whether the text input row is open is remembered in this browser.
// Reading and writing are wrapped in try/catch (private mode / blocked storage).
const TEXT_INPUT_OPEN_KEY = 'global_class_text_input_open';

const readTextInputOpen = (): boolean => {
    try {
        return localStorage.getItem(TEXT_INPUT_OPEN_KEY) === 'open';
    } catch {
        return false;
    }
};

// Small keyboard glyph for the visible text-input toggle (#152).
const SmallKeyboardIcon = () => (
    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="2" y="6" width="20" height="12" rx="2" strokeWidth={2} />
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" />
    </svg>
);

// Recognisable send glyph: a paper plane pointing right (#152).
const SendIcon = () => (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M22 2 11 13" />
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M22 2 15 22l-4-9-9-4 20-7z" />
    </svg>
);

// Auto-scroll glyph: an arrow following down to the floor line (#152, was a padlock).
const ScrollFollowIcon = () => (
    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v10m0 0-4-4m4 4 4-4" />
        <path strokeLinecap="round" strokeWidth={2} d="M6 20h12" />
    </svg>
);

interface BottomControlsProps {
    isAutoPlay: boolean;
    setIsAutoPlay: (v: boolean) => void;
    isScrollLocked: boolean;
    setIsScrollLocked: (v: boolean) => void;
    interviewMode?: boolean;
    status: ConnectionStatus;
    toggleMic: () => void;
    playAll: () => void;
    setIsCameraOpen: (v: boolean) => void;
    onOpenInterviewImage?: () => void;
    t: TranslationMap;
    micRestricted: boolean;
    handRaiseStatus: 'idle' | 'pending' | 'approved' | 'denied';
    isHost: boolean
    uiLangCode: string;
    onTextSubmit?: (text: string) => void;
    /** #152: tells the app when the text row opens so the conversation can pad past it. */
    onTextInputOpenChange?: (open: boolean) => void;
}

const BottomControls: React.FC<BottomControlsProps> = ({
    isAutoPlay,
    setIsAutoPlay,
    isScrollLocked,
    setIsScrollLocked,
    interviewMode = false,
    status,
    toggleMic,
    playAll,
    setIsCameraOpen,
    onOpenInterviewImage,
    t,
    micRestricted,
    handRaiseStatus,
    isHost,
    uiLangCode,
    onTextSubmit,
    onTextInputOpenChange,
}) => {
    // #152: the central button is mic-only now; the text row has its own visible toggle.
    const [isTextInputOpen, setIsTextInputOpen] = useState(readTextInputOpen);
    const [inputText, setInputText] = useState('');
    const inputRef = useRef<HTMLInputElement>(null);

    const isMicDisabled = !isHost && micRestricted && handRaiseStatus !== 'approved';

    // Move notifications clear of the text row before the first paint.
    useLayoutEffect(() => {
        onTextInputOpenChange?.(isTextInputOpen);
    }, [isTextInputOpen, onTextInputOpenChange]);

    const submitText = () => {
        const text = inputText.trim();
        if (!text || !onTextSubmit) return;
        onTextSubmit(text);
        setInputText('');
    };

    const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key !== 'Enter') return;
        // Enter that confirms a Korean/Japanese/Chinese composition must not send.
        // Safari reports the composition-ending Enter with isComposing=false and keyCode 229.
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        submitText();
    };

    const toggleTextInput = () => {
        const opening = !isTextInputOpen;
        setIsTextInputOpen(opening);
        try {
            localStorage.setItem(TEXT_INPUT_OPEN_KEY, opening ? 'open' : 'closed');
        } catch { }
        if (opening) {
            // Focus only on the user's own press; a restored-open row must not
            // steal focus (the phone keyboard would pop up by itself).
            window.setTimeout(() => inputRef.current?.focus(), 60);
        }
    };

    return (
        <div className="fixed bottom-0 left-0 right-0 z-50">
            {/* Text Input Row — mounted only while open so a closed row takes no
                Tab focus and is not announced (#152). Typed text lives in state,
                so closing and reopening keeps it. */}
            {!interviewMode && isTextInputOpen && (
                <div className="bg-white/95 backdrop-blur-xl border-t border-gray-200 shadow-lg pb-8">
                    {/* pb-8 keeps the row 8px+ clear of the raised mic and paints the
                        band behind the mic white so conversation text never shows through. */}
                    <div className="px-4 py-3">
                        <div className="flex items-center gap-2 max-w-2xl mx-auto">
                            <input
                                id="translation-input"
                                name="translationInput"
                                ref={inputRef}
                                type="text"
                                value={inputText}
                                onChange={(e) => setInputText(e.target.value)}
                                onKeyDown={handleInputKeyDown}
                                placeholder={t.textPlaceholder}
                                aria-label={t.textPlaceholder}
                                className="flex-1 min-w-0 bg-gray-100 border border-gray-200 rounded-full px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
                            />
                            <button
                                type="button"
                                onClick={submitText}
                                disabled={!inputText.trim()}
                                aria-label={t.sendButton}
                                title={t.sendButton}
                                className="h-11 w-11 shrink-0 flex items-center justify-center bg-indigo-600 text-white rounded-full disabled:bg-gray-300 disabled:cursor-not-allowed hover:bg-indigo-700 transition-colors active:scale-95"
                            >
                                <SendIcon />
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Bottom Control Bar — three equal-sided tracks so the mic always sits on
                the screen centre. */}
            <div className="bg-white/80 backdrop-blur-xl border-t border-gray-100 px-1 pt-2 pb-[calc(env(safe-area-inset-bottom,16px)+12px)] grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center shadow-[0_-10px_30px_rgba(0,0,0,0.05)]">
                {/* Left Tabs */}
                <div className="flex justify-around items-center gap-x-1 min-w-0">
                    <button
                        onClick={() => setIsAutoPlay(!isAutoPlay)}
                        aria-pressed={isAutoPlay}
                        className={`flex flex-col items-center gap-1 transition-all active:scale-90 hover:scale-105 group cursor-pointer hover:text-indigo-600 ${isAutoPlay ? 'text-indigo-600' : 'text-gray-600'
                            }`}
                        title={isAutoPlay ? (uiLangCode === 'ko' ? '자동 읽기 끄기' : 'Turn off auto-play') : (uiLangCode === 'ko' ? '자동 읽기 켜기' : 'Turn on auto-play')}
                    >
                        <div className={`p-2 rounded-xl transition-all group-hover:bg-indigo-50 ${isAutoPlay ? 'bg-indigo-50 shadow-sm' : 'bg-transparent'}`}>
                            <SpeakerIcon />
                        </div>
                        <span className="text-xs font-bold tracking-tighter text-center leading-tight break-keep">{t.autoPlay}</span>
                    </button>

                    {!interviewMode && (
                        <button
                            onClick={() => setIsScrollLocked(!isScrollLocked)}
                            aria-pressed={!isScrollLocked}
                            className={`flex flex-col items-center gap-1 transition-all active:scale-90 hover:scale-105 group cursor-pointer hover:text-indigo-600 ${!isScrollLocked ? 'text-indigo-600' : 'text-gray-600'
                                }`}
                            title={isScrollLocked ? (uiLangCode === 'ko' ? '자동 스크롤 켜기' : 'Enable auto-scroll') : (uiLangCode === 'ko' ? '자동 스크롤 끄기' : 'Disable auto-scroll')}
                        >
                            <div className={`p-2 rounded-xl transition-all group-hover:bg-indigo-50 ${!isScrollLocked ? 'bg-indigo-50 shadow-sm' : 'bg-transparent'}`}>
                                <ScrollFollowIcon />
                            </div>
                            <span className="text-xs font-bold tracking-tighter text-center leading-tight break-keep">{t.autoScroll || '자동스크롤'}</span>
                        </button>
                    )}
                </div>

                {/* Central Main Button — mic toggle only (#152). Long-press, the
                    flip animation and the green keyboard state are gone. */}
                <div className="relative -mt-10 flex flex-col items-center">
                    <button
                        onClick={toggleMic}
                        className={`flex items-center justify-center shadow-2xl border-[6px] border-white transition-all transform hover:scale-110 active:scale-90 cursor-pointer w-18 h-18 md:w-20 md:h-20 ${status === ConnectionStatus.CONNECTED
                            ? 'rounded-full bg-gradient-to-br from-red-500 to-rose-600 text-white shadow-red-200'
                            : isMicDisabled
                                ? 'rounded-full bg-gray-400 text-white/50 shadow-none cursor-not-allowed opacity-60'
                                : 'rounded-full bg-gradient-to-br from-indigo-500 to-indigo-700 text-white shadow-indigo-200'
                            }`}
                        disabled={isMicDisabled}
                        title={isMicDisabled
                            ? '발언권이 제한되었습니다.'
                            : (status === ConnectionStatus.CONNECTED
                                ? (uiLangCode === 'ko' ? '마이크 끄기' : 'Turn off mic')
                                : (uiLangCode === 'ko' ? '마이크 켜기' : 'Turn on mic'))}
                    >
                        <div className="scale-125">
                            {status === ConnectionStatus.CONNECTING ? (
                                <div className="w-8 h-8 border-3 border-white/30 border-t-white rounded-full animate-spin"></div>
                            ) : isMicDisabled ? (
                                <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                                </svg>
                            ) : status === ConnectionStatus.CONNECTED ? (
                                <MicOffIcon />
                            ) : (
                                <MicIcon />
                            )}
                        </div>
                        {/* Hand Raise Status Badge for Mic */}
                        {!isHost && micRestricted && handRaiseStatus === 'approved' && (
                            <div className="absolute -top-1 -right-1 bg-emerald-500 text-white w-6 h-6 rounded-full flex items-center justify-center text-xs shadow-lg border-2 border-white animate-bounce">
                                ✋
                            </div>
                        )}
                    </button>
                    {/* Visible text-input toggle where the old long-press hint was (#152).
                        Kept 8px+ below the mic button so the two are not mis-tapped. */}
                    {!interviewMode && onTextSubmit && (
                        <button
                            type="button"
                            data-testid="text-input-toggle"
                            onClick={toggleTextInput}
                            aria-expanded={isTextInputOpen}
                            aria-controls="translation-input"
                            className={`mt-3 flex items-center justify-center gap-1 min-h-[44px] md:min-h-[36px] px-0.5 md:px-2 max-w-[80px] md:max-w-none rounded-full text-xs font-bold transition-colors cursor-pointer ${isTextInputOpen
                                ? 'bg-indigo-600 text-white shadow-sm'
                                : 'bg-white text-gray-700 border border-gray-200 shadow-sm hover:text-indigo-600'
                                }`}
                        >
                            <SmallKeyboardIcon />
                            <span className="text-center leading-tight break-keep">
                                {isTextInputOpen ? t.textInputClose : t.textInputOpen}
                            </span>
                        </button>
                    )}
                </div>

                {/* Right Tabs */}
                <div className="flex justify-around items-center gap-x-1 min-w-0">
                    <button
                        onClick={playAll}
                        className="flex flex-col items-center gap-1 text-gray-600 transition-all active:scale-90 hover:scale-105 hover:text-indigo-600 group cursor-pointer"
                        title={uiLangCode === 'ko' ? '전체 음성 재생' : 'Play all history'}
                    >
                        <div className="p-2 rounded-xl group-hover:bg-indigo-50 transition-all">
                            <PlayAllIcon />
                        </div>
                        <span className="text-xs font-bold tracking-tighter text-center leading-tight break-keep">{t.playAll}</span>
                    </button>

                    <button
                        onClick={() => interviewMode ? onOpenInterviewImage?.() : setIsCameraOpen(true)}
                        className="flex flex-col items-center gap-1 text-gray-600 transition-all active:scale-90 hover:scale-105 hover:text-emerald-600 group cursor-pointer"
                        title={interviewMode ? (uiLangCode === 'ko' ? '이미지에서 질문 읽기' : 'Read interview image') : (uiLangCode === 'ko' ? '칠판/노트 촬영 및 번역' : 'Capture & Translate notes')}
                    >
                        <div className="p-2 rounded-xl group-hover:bg-emerald-50 transition-all">
                            <CameraIcon />
                        </div>
                        <span className="text-xs font-bold tracking-tighter text-center leading-tight break-keep">
                            {interviewMode ? (uiLangCode === 'ko' ? '이미지' : 'Image') : (uiLangCode === 'jp' ? '撮影' : t.visionButton)}
                        </span>
                    </button>
                </div>
            </div>
        </div>
    );
};

export default BottomControls;