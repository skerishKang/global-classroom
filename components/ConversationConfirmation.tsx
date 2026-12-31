import React, { useLayoutEffect, useRef } from 'react';
import type { TranslationMap } from '../types';

interface Props {
    action: 'new' | 'clear' | 'logout';
    t: TranslationMap;
    onAccept: () => void;
    onCancel: () => void;
}

export function ConversationConfirmation({ action, t, onAccept, onCancel }: Props) {
    const modal = useRef<HTMLDialogElement>(null);
    const cancel = useRef<HTMLButtonElement>(null);
    const accept = useRef<HTMLButtonElement>(null);
    const deleting = action === 'clear';
    const logout = action === 'logout';
    const title = logout ? t.interviewUi.logout : deleting ? t.dialogs.eraseAll : t.header.newChat;

    useLayoutEffect(() => {
        const element = modal.current!;
        const trigger = document.activeElement;
        element.showModal();
        cancel.current?.focus();
        return () => {
            element.close();
            // The profile menu unmounts when its new-conversation action is chosen.
            if (trigger instanceof HTMLElement && trigger !== document.body && trigger.isConnected) {
                trigger.focus();
            } else {
                document.querySelector<HTMLButtonElement>('[data-testid="profile-toggle"]')?.focus();
            }
        };
    }, []);

    return (
        <dialog
            ref={modal}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="conversation-action"
            aria-describedby="conversation-prompt"
            onCancel={event => {
                event.preventDefault();
                onCancel();
            }}
            onKeyDown={event => {
                if (event.key === 'Escape') event.stopPropagation();
                if (event.key !== 'Tab') return;
                event.preventDefault();
                const next = document.activeElement === cancel.current ? accept : cancel;
                next.current?.focus();
            }}
            className="m-auto w-[calc(100%-2rem)] max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-white p-6 text-start text-gray-900 shadow-2xl backdrop:bg-slate-950/50"
        >
            <h2 id="conversation-action" className="text-lg font-bold">{title}</h2>
            <p id="conversation-prompt" className="mt-2 text-sm leading-relaxed text-slate-700 break-keep wrap-anywhere">
                {logout ? t.screen.shareLogoutPrompt : deleting ? t.dialogs.erasePrompt : t.dialogs.newPrompt}
            </p>
            <div className="mt-6 flex flex-wrap justify-end gap-2">
                <button type="button" ref={cancel} onClick={onCancel}
                    className="min-h-11 rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-indigo-600">
                    {t.dialogs.cancelAction}
                </button>
                <button type="button" ref={accept} onClick={onAccept}
                    className={`min-h-11 rounded-xl px-4 py-2 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 ${deleting ? 'bg-red-700 focus-visible:outline-red-700' : 'bg-indigo-700 focus-visible:outline-indigo-700'}`}>
                    {title}
                </button>
            </div>
        </dialog>
    );
}
