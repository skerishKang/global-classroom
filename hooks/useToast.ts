import { useState, useCallback } from 'react';

export interface ToastAction {
    label: string;
    onClick: () => void;
}

export interface Toast {
    id: string;
    message: string;
    type: 'success' | 'error' | 'info' | 'warning';
    duration?: number;
    /** #154: optional inline action button (e.g. "되돌리기" after a merge). */
    action?: ToastAction;
}

export function useToast() {
    const [toasts, setToasts] = useState<Toast[]>([]);

    const enqueueToast = useCallback((message: string, type: Toast['type'] = 'info', duration = 4000, action?: ToastAction) => {
        const id = Math.random().toString(36).substring(2, 9);
        const newToast: Toast = { id, message, type, duration, action };
        setToasts((prev) => [...prev, newToast]);

        if (duration > 0) {
            setTimeout(() => {
                setToasts((prev) => prev.filter((t) => t.id !== id));
            }, duration);
        }
    }, []);

    const dismissToast = useCallback((id: string) => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
    }, []);

    return { toasts, enqueueToast, dismissToast };
}
