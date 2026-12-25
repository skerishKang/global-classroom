import React, { useEffect, useId, useMemo } from 'react';
import { TranslationMap } from '../types';
import { localDateStamp } from '../utils/localDate';
import {
    parseSummary,
    summaryPlainText,
    type SummaryBlock,
    type SummaryInline,
} from '../utils/summaryFormat';

export type SummaryModalStatus = 'loading' | 'success' | 'error';

interface SummaryModalProps {
    isOpen: boolean;
    onClose: () => void;
    status: SummaryModalStatus;
    summaryText: string;
    errorMessage?: string;
    onRetry: () => void;
    onRegenerate: () => void;
    t: TranslationMap;
    enqueueToast: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
}

const renderInline = (parts: SummaryInline[]) => parts.map((part, index) => (
    part.bold
        ? <strong key={index} className="font-extrabold text-gray-900">{part.text}</strong>
        : <React.Fragment key={index}>{part.text}</React.Fragment>
));

const SummaryContent: React.FC<{ blocks: SummaryBlock[] }> = ({ blocks }) => (
    <div data-testid="summary-content" className="space-y-4">
        {blocks.map((block, index) => {
            if (block.type === 'heading') {
                return (
                    <h3 key={index} className="break-keep text-base font-black leading-snug text-gray-900">
                        {renderInline(block.content)}
                    </h3>
                );
            }
            if (block.type === 'paragraph') {
                return (
                    <p key={index} className="break-keep text-sm font-medium leading-relaxed text-gray-700">
                        {renderInline(block.content)}
                    </p>
                );
            }
            if (block.type === 'unordered-list') {
                return (
                    <ul key={index} className="list-disc space-y-1.5 pl-5 text-sm font-medium leading-relaxed text-gray-700 marker:text-indigo-600">
                        {block.items.map((item, itemIndex) => (
                            <li key={itemIndex} className="break-keep pl-0.5">{renderInline(item)}</li>
                        ))}
                    </ul>
                );
            }
            return (
                <ol
                    key={index}
                    start={block.start}
                    className="list-decimal space-y-1.5 pl-5 text-sm font-medium leading-relaxed text-gray-700 marker:font-bold marker:text-indigo-700"
                >
                    {block.items.map((item, itemIndex) => (
                        <li key={itemIndex} className="break-keep pl-0.5">{renderInline(item)}</li>
                    ))}
                </ol>
            );
        })}
    </div>
);

const SummaryModal: React.FC<SummaryModalProps> = ({
    isOpen,
    onClose,
    status,
    summaryText,
    errorMessage,
    onRetry,
    onRegenerate,
    t,
    enqueueToast,
}) => {
    const titleId = useId();
    const blocks = useMemo(() => parseSummary(summaryText), [summaryText]);
    const hasContent = status === 'success' && blocks.length > 0;

    useEffect(() => {
        if (!isOpen) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const closeLabel = t.summaryClose || '닫기';

    const handleCopy = async () => {
        const text = summaryPlainText(blocks);
        try {
            await navigator.clipboard.writeText(text);
            enqueueToast(t.summaryCopied || '요약을 복사했습니다.', 'success');
        } catch {
            enqueueToast(t.summaryCopyFailed || '복사에 실패했습니다.', 'error');
        }
    };

    const handleDownload = () => {
        try {
            const text = summaryPlainText(blocks);
            const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `GlobalClassroom_Summary_${localDateStamp()}.txt`;
            document.body.appendChild(anchor);
            anchor.click();
            document.body.removeChild(anchor);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            enqueueToast(t.summarySaved || '요약을 파일로 저장했습니다.', 'success');
        } catch {
            enqueueToast(t.summarySaveFailed || '파일 저장에 실패했습니다.', 'error');
        }
    };

    return (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} aria-hidden="true"></div>
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                data-testid="summary-modal"
                className="relative flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-3xl bg-white shadow-2xl animate-in fade-in zoom-in duration-300"
            >
                <div className="relative shrink-0 bg-gradient-to-br from-indigo-500 to-purple-600 p-5 pr-16 text-white sm:p-6 sm:pr-16">
                    <button
                        type="button"
                        onClick={onClose}
                        data-testid="summary-close"
                        aria-label={closeLabel}
                        title={closeLabel}
                        className="absolute right-4 top-4 flex h-11 w-11 items-center justify-center rounded-full bg-white text-indigo-700 shadow-sm transition-all hover:bg-indigo-50 active:scale-95"
                    >
                        <span aria-hidden="true" className="text-lg font-black leading-none">✕</span>
                    </button>
                    <h2 id={titleId} className="flex items-center gap-2 break-keep text-xl font-black">
                        <span aria-hidden="true">✨</span> {t.summaryTitle || '대화 요약 리포트'}
                    </h2>
                    <p className="mt-1 text-xs font-medium text-white">{t.summarySubtitle || 'AI가 분석한 핵심 내용입니다.'}</p>
                </div>

                <div data-testid="summary-body" className="min-h-0 flex-1 overflow-y-auto bg-slate-50 p-5 sm:p-6">
                    {status === 'loading' ? (
                        <div data-testid="summary-loading" className="flex flex-col items-center justify-center gap-3 py-12 text-center">
                            <div className="h-12 w-12 animate-spin rounded-full border-4 border-indigo-200 border-t-indigo-600" aria-hidden="true"></div>
                            <p className="text-sm font-bold text-gray-700">{t.summaryLoading || 'AI가 대화를 분석 중입니다...'}</p>
                            <p className="text-xs font-medium text-gray-600">{t.summaryWaitHint || '보통 15~20초 걸립니다'}</p>
                        </div>
                    ) : status === 'error' ? (
                        <div data-testid="summary-error" role="alert" className="flex flex-col items-center justify-center gap-4 py-10 text-center">
                            <p className="break-keep text-sm font-bold leading-relaxed text-red-700">
                                {errorMessage || t.summaryFailed || '요약에 실패했습니다. 잠시 후 다시 시도해 주세요.'}
                            </p>
                            <button
                                type="button"
                                onClick={onRetry}
                                data-testid="summary-retry"
                                className="inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-indigo-600 px-6 text-sm font-black text-white shadow-lg shadow-indigo-100 transition-all hover:bg-indigo-700 active:scale-95"
                            >
                                {t.summaryRetry || '다시 시도'}
                            </button>
                        </div>
                    ) : hasContent ? (
                        <SummaryContent blocks={blocks} />
                    ) : (
                        <div className="break-keep py-12 text-center text-sm font-bold text-gray-600">
                            {t.summaryInsufficient || '분석할 대화 내용이 충분하지 않습니다.'}
                        </div>
                    )}
                </div>

                <div data-testid="summary-footer" className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-gray-100 bg-white p-4">
                    {hasContent && (
                        <>
                            <button
                                type="button"
                                onClick={onRegenerate}
                                data-testid="summary-regenerate"
                                className="inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-full border border-indigo-200 bg-white px-4 text-sm font-black text-indigo-700 transition-all hover:bg-indigo-50 active:scale-95"
                            >
                                {t.summaryRegenerate || '다시 요약'}
                            </button>
                            <button
                                type="button"
                                onClick={handleCopy}
                                data-testid="summary-copy"
                                className="inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-full border border-indigo-200 bg-white px-4 text-sm font-black text-indigo-700 transition-all hover:bg-indigo-50 active:scale-95"
                            >
                                {t.summaryCopy || '복사'}
                            </button>
                            <button
                                type="button"
                                onClick={handleDownload}
                                data-testid="summary-save"
                                className="inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-full border border-indigo-200 bg-white px-4 text-sm font-black text-indigo-700 transition-all hover:bg-indigo-50 active:scale-95"
                            >
                                {t.summarySave || '파일로 저장'}
                            </button>
                        </>
                    )}
                    <button
                        type="button"
                        onClick={onClose}
                        className="inline-flex min-h-11 w-full shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-indigo-600 px-6 text-sm font-black text-white shadow-lg shadow-indigo-100 transition-all hover:bg-indigo-700 active:scale-95 sm:w-auto"
                    >
                        {closeLabel}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default SummaryModal;
