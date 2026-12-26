import React from 'react';
import { Toast } from '../hooks/useToast';

interface ToastSystemProps {
    toasts: Toast[];
    closeLabel: string;
    onDismiss: (id: string) => void;
    inline?: boolean;
    cardInset?: 'controls' | 'input';
}

const ToastSystem: React.FC<ToastSystemProps> = ({ toasts, onDismiss, cardInset, closeLabel, inline }) => {
    if (toasts.length === 0) return null;

    // Clear the raised mic or the text entry row without moving the controls.
    const position = cardInset === 'input'
        ? 'bottom-[calc(14rem+env(safe-area-inset-bottom,0px))]'
        : cardInset === 'controls'
            ? 'bottom-[calc(9.5rem+env(safe-area-inset-bottom,0px))]'
            : 'bottom-24';
    return (
        <div className={inline ? 'mx-auto mb-2 flex w-full max-w-xl flex-col gap-2 text-left' : `fixed ${position} left-1/2 -translate-x-1/2 z-[100] flex flex-col gap-2 w-max max-w-[90vw]`}>
            {toasts.map((toast) => (
                <div
                    key={toast.id}
                    role="status"
                    data-testid="app-toast"
                    className={`px-4 ${inline ? 'py-0.5 shadow-sm' : 'py-3 shadow-2xl'} rounded-2xl border backdrop-blur-xl animate-in fade-in slide-in-from-bottom-4 duration-300 flex items-center justify-between gap-3 min-w-[280px] ${toast.type === 'success' ? 'bg-emerald-50/90 border-emerald-100 text-emerald-800' :
                            toast.type === 'error' ? 'bg-red-50/90 border-red-100 text-red-800' :
                                toast.type === 'warning' ? 'bg-orange-50/90 border-orange-100 text-orange-800' :
                                    'bg-white/90 border-gray-100 text-gray-800'
                        }`}
                >
                    <div className="flex items-center gap-3 min-w-0">
                        {toast.type === 'success' && (
                            <svg className="w-5 h-5 shrink-0 text-emerald-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                            </svg>
                        )}
                        {toast.type === 'error' && (
                            <svg className="w-5 h-5 shrink-0 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                            </svg>
                        )}
                        <p className="break-keep text-sm font-bold leading-tight">{toast.message}</p>
                    </div>
                    {toast.action && (
                        <button
                            type="button"
                            data-testid="toast-action"
                            onClick={() => {
                                const action = toast.action;
                                onDismiss(toast.id);
                                action?.onClick();
                            }}
                            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-current bg-white/80 px-3 text-xs font-black transition-colors hover:bg-white sm:min-h-9"
                        >
                            {toast.action.label}
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => onDismiss(toast.id)}
                        aria-label={closeLabel}
                        className="p-1 min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 shrink-0 flex items-center justify-center text-gray-500 hover:text-gray-700 transition-colors"
                    >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>
            ))}
        </div>
    );
};

export default ToastSystem;
