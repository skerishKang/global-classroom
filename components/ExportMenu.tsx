import React, { useLayoutEffect, useRef } from 'react';
import type { ExportChoice, ExportMenuMode } from '../hooks/useExport';
import type { TranslationMap } from '../types';
import { ExportIcon, DocsIcon, DriveIcon, ClassroomIcon, NotebookLMIcon } from './Icons';

export interface ExportMenuControls {
    mode: ExportMenuMode;
    setMode: (mode: ExportMenuMode) => void;
    onExport: (type: ExportChoice) => void;
}

interface ExportMenuProps extends ExportMenuControls {
    signedIn: boolean;
    connected: boolean;
    requestLogin: () => void;
    buttonClass: string;
    labelClass: string;
    t: TranslationMap;
}

function placeMenu(button: HTMLButtonElement, menu: HTMLDivElement) {
    const rect = button.getBoundingClientRect();
    const viewport = window.visualViewport;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    // A short visual viewport (e.g. a keyboard) must still leave one row usable.
    const y = Math.max(top, Math.min(rect.bottom + 4, top + height - 64));
    menu.style.maxWidth = `${Math.max(0, width - 16)}px`;
    const centered = rect.left + (rect.width - menu.offsetWidth) / 2;
    menu.style.left = `${Math.max(left + 8, Math.min(centered, left + width - menu.offsetWidth - 8))}px`;
    menu.style.top = `${y}px`;
    menu.style.maxHeight = `${Math.max(0, top + height - y - 8)}px`;
}

export default function ExportMenu({ mode, setMode, onExport, signedIn, connected, requestLogin, buttonClass, labelClass, t }: ExportMenuProps) {
    const trigger = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const startAtEnd = useRef(false);
    const open = mode !== 'closed';
    const requirement = !signedIn ? t.dialogs.exportLoginRequired : !connected ? t.dialogs.exportGoogleRequired : null;
    const showAccess = mode === 'access' && !!requirement;
    const close = () => {
        setMode('closed');
        trigger.current?.focus({ preventScroll: true });
    };

    useLayoutEffect(() => {
        const button = trigger.current;
        const menu = panel.current;
        if (!button || !menu) return;

        // Keep the panel above the header's backdrop filter and the page controls.
        menu.showPopover?.();
        const place = () => placeMenu(button, menu);
        const outside = (event: Event) => {
            const node = event.target as Node;
            if (!button.contains(node) && !menu.contains(node)) setMode('closed');
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            setMode('closed');
            button.focus({ preventScroll: true });
        };
        const observer = new ResizeObserver(place);
        observer.observe(button);
        const header = button.closest('header');
        if (header) observer.observe(header);
        place();
        window.addEventListener('resize', place);
        window.visualViewport?.addEventListener('resize', place);
        window.visualViewport?.addEventListener('scroll', place);
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('focusin', outside);
        document.addEventListener('keydown', escape, true);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', place);
            window.visualViewport?.removeEventListener('resize', place);
            window.visualViewport?.removeEventListener('scroll', place);
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('focusin', outside);
            document.removeEventListener('keydown', escape, true);
        };
    }, [open, setMode]);

    useLayoutEffect(() => {
        const buttons = panel.current?.querySelectorAll('button');
        if (!buttons?.length) return;
        buttons[startAtEnd.current ? buttons.length - 1 : 0].focus();
        startAtEnd.current = false;
    }, [open, showAccess]);

    const navigate = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const items = Array.from<HTMLButtonElement>(event.currentTarget.querySelectorAll('button'));
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'Tab' && event.shiftKey && index === 0) {
            event.preventDefault();
            close();
            return;
        }
        const last = items.length - 1;
        const positions: Record<string, number> = {
            ArrowDown: index === last ? 0 : index + 1,
            ArrowUp: index <= 0 ? last : index - 1,
            Home: 0,
            End: last,
        };
        const next = positions[event.key];
        if (next === undefined) return;
        event.preventDefault();
        items[next].focus();
    };

    const choices = [
        ['local', t.dialogs.exportLocal, (
            <svg className="size-5 text-indigo-700" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" />
            </svg>
        )],
        ['docs', t.exportDocs, <DocsIcon />],
        ['drive', t.exportDrive, <DriveIcon />],
        ['classroom', t.exportClassroom, <ClassroomIcon />],
        ['notebooklm', t.exportNotebookLM, <NotebookLMIcon />],
    ] as const;

    return (
        <>
            <button
                type="button"
                ref={trigger}
                title={t.exportMenu}
                aria-label={t.exportMenu}
                aria-controls={open ? 'export-menu' : undefined}
                aria-expanded={open}
                className={`${buttonClass} border-slate-200 text-slate-700`}
                onClick={() => open ? close() : setMode('options')}
                onKeyDown={(event: React.KeyboardEvent<HTMLButtonElement>) => {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                        event.preventDefault();
                        startAtEnd.current = event.key === 'ArrowUp';
                        setMode('options');
                    }
                }}
            >
                <ExportIcon />
                <span data-tool-label className={labelClass}>{t.exportMenu}</span>
            </button>
            {open && (
                <div
                    ref={panel}
                    id="export-menu"
                    data-testid="export-menu"
                    popover="manual"
                    role="group"
                    aria-label={t.exportMenu}
                    onKeyDown={navigate}
                    className="fixed inset-auto z-[100] m-0 w-72 overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-1 text-sm text-slate-800 shadow-xl"
                >
                    <h2 className="px-3 pt-2 pb-1 text-xs font-semibold text-slate-600">{t.exportMenu}</h2>
                    {showAccess ? (
                        <div className="p-3">
                            <div id="export-requirement">
                                <p className="font-bold">{requirement}</p>
                                <p className="mt-1 text-slate-600">{t.dialogs.exportRetry}</p>
                            </div>
                            <div className="mt-3 flex flex-wrap gap-2">
                                <button
                                    type="button"
                                    aria-describedby="export-requirement"
                                    className="min-h-11 rounded-xl bg-indigo-700 px-3 font-bold text-white hover:bg-indigo-800"
                                    onClick={() => {
                                        close();
                                        requestLogin();
                                    }}
                                >
                                    {signedIn ? t.dialogs.exportConnectGoogle : t.loginModalTitle}
                                </button>
                                <button type="button" className="min-h-11 rounded-xl px-3 hover:bg-slate-100" onClick={close}>
                                    {t.summaryClose}
                                </button>
                            </div>
                        </div>
                    ) : choices.map(([type, name, icon]) => {
                        const hint = type === 'local' ? null : requirement;
                        return (
                            <button
                                key={type}
                                type="button"
                                aria-label={name}
                                aria-describedby={hint ? `export-${type}-hint` : undefined}
                                onClick={() => {
                                    trigger.current?.focus({ preventScroll: true });
                                    onExport(type);
                                }}
                                className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-start hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-600"
                            >
                                <span aria-hidden="true" className="shrink-0">{icon}</span>
                                <span className="min-w-0 break-words font-bold">
                                    {name}
                                    {hint && <span id={`export-${type}-hint`} className="block text-xs font-medium text-slate-600">{hint}</span>}
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}
        </>
    );
}
