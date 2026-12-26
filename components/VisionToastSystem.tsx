import React from 'react';
import type { TranslationMap, VisionNotification } from '../types';
import { visionStatusMessage } from '../utils/interviewImage';

interface VisionToastSystemProps {
    toastIds: string[];
    notifications: VisionNotification[];
    onOpen: (id: string) => void;
    onDismiss: (id: string) => void;
    t: TranslationMap;
}

export default function VisionToastSystem({
    toastIds,
    notifications,
    onOpen,
    onDismiss,
    t
}: VisionToastSystemProps) {
    if (toastIds.length === 0) return null;

    return (
        <div className="fixed top-20 right-4 z-[60] flex flex-col gap-2 w-[320px] max-w-[calc(100vw-2rem)]">
            {toastIds.map((id) => {
                const n = notifications.find((x) => x.id === id);
                if (!n) return null;
                const title = t.visionTitle;
                const originalText = (n.result?.originalText || '').trim();
                const translatedText = (n.result?.translatedText || '').trim();
                const message = n.status === 'done'
                    ? (n.interviewImported ? t.screen.imgImported : (translatedText || originalText || t.visionNoText))
                    : visionStatusMessage(t, n);

                const statusClass =
                    n.status === 'done'
                        ? 'text-emerald-700'
                        : n.status === 'error'
                            ? 'text-red-700'
                            : 'text-indigo-600';

                return (
                    <div key={id} className="bg-white border border-gray-200 shadow-lg rounded-xl p-3">
                        <div className="flex items-start justify-between gap-2">
                            <button onClick={() => onOpen(id)} className="min-h-11 flex-1 text-left lg:min-h-9">
                                <div className="text-xs font-bold text-gray-800">{title}</div>
                                <div className={`text-xs mt-1 whitespace-pre-wrap break-words line-clamp-3 ${statusClass}`}>
                                    {String(message).trim().slice(0, 160)}
                                </div>
                            </button>
                            <button
                                onClick={() => onDismiss(id)}
                                className="grid size-11 shrink-0 place-items-center text-gray-500 hover:text-gray-700 lg:size-9"
                                aria-label={t.summaryClose}
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                                </svg>
                            </button>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
