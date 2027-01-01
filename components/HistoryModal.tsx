import React, { useState } from 'react';
import type { ConversationSession, TranslationMap } from '../types';
import { DEFAULT_SESSION_TITLE, sessionPreviewTitle } from '../utils/sessionMetadata';
import { MAX_SESSION_TITLE_LENGTH } from '../utils/sessionRename';

interface HistoryModalProps {
    isOpen: boolean;
    onClose: () => void;
    t: TranslationMap;
    uiLangCode: string;
    accessToken: string | null;
    driveSessions: any[];
    isLoadingDriveSessions: boolean;
    selectedDriveSessionId: string;
    setSelectedDriveSessionId: (id: string) => void;
    isRestoringDriveSession: boolean;
    driveRestoreMessage: string;
    handleRestoreFromDrive: (includeAudio: boolean) => void;
    sessions: any[];
    metadataActiveId?: string;
    metadataErrors?: Record<string, true>;
    metadataDone?: number;
    metadataTotal?: number;
    selectedLocalSessionId: string;
    setSelectedLocalSessionId: (id: string) => void;
    handleLoadSessionFromLocal: () => void;
    handleClearLocalSessions: () => void;
    handleDownloadSessionAudio: (session: any) => void;
    /** #194: keep the name the user typed for this conversation. */
    onRenameSession?: (id: string, name: string) => void;
}

const HistoryModal: React.FC<HistoryModalProps> = ({
    isOpen,
    onClose,
    t,
    uiLangCode,
    accessToken,
    driveSessions,
    isLoadingDriveSessions,
    selectedDriveSessionId,
    setSelectedDriveSessionId,
    isRestoringDriveSession,
    driveRestoreMessage,
    handleRestoreFromDrive,
    sessions,
    metadataActiveId,
    metadataErrors = {},
    metadataDone = 0,
    metadataTotal = 0,
    selectedLocalSessionId,
    setSelectedLocalSessionId,
    handleLoadSessionFromLocal,
    handleClearLocalSessions,
    handleDownloadSessionAudio,
    onRenameSession,
}) => {
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState('');

    if (!isOpen) return null;

    const startRename = (session: ConversationSession) => {
        setRenamingId(session.id);
        setRenameValue(String(session.title || '').trim() === DEFAULT_SESSION_TITLE ? '' : String(session.title || ''));
    };
    const commitRename = () => {
        if (!renamingId) return;
        const name = renameValue.trim();
        if (!name) return; // an empty name is never saved
        onRenameSession?.(renamingId, name);
        setRenamingId(null);
        setRenameValue('');
    };
    const cancelRename = () => {
        setRenamingId(null);
        setRenameValue('');
    };

    const previewTitle = (session: ConversationSession) => {
        const title = sessionPreviewTitle(session);
        return title === DEFAULT_SESSION_TITLE && !session.items?.some(item => item.original?.trim())
            ? t.dialogs.historyNew
            : title;
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4 animate-in fade-in duration-200">
            <div role="dialog" aria-modal="true" aria-labelledby="history-title"
                 className="bg-white rounded-2xl w-full min-w-0 max-w-2xl shadow-2xl overflow-y-auto max-h-[80vh] text-gray-800 [overflow-wrap:anywhere]">
                <div className="sticky top-0 z-10 px-4 py-3 sm:px-6 gap-2 border-b border-gray-100 flex justify-between items-center bg-gray-50">
                    <h2 id="history-title" className="min-w-0 text-lg font-bold text-gray-800 flex items-center gap-2">
                        <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                        {t.dialogs.historyTitle}
                    </h2>

                    <button
                        onClick={onClose}
                        aria-label={t.dialogs.historyClose}
                        className="grid size-11 shrink-0 place-items-center text-gray-600 hover:text-indigo-700 bg-white rounded-full shadow-sm hover:shadow-md transition-all active:scale-95"
                    >
                        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                </div>

                <div className="px-4 py-3 border-b border-gray-100 bg-white flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-medium text-gray-700">
                        {t.dialogs.historyDriveCount.replace('{count}', String(driveSessions.length))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <button
                            onClick={() => handleRestoreFromDrive(false)}
                            disabled={!selectedDriveSessionId || isRestoringDriveSession}
                            className="min-h-11 min-w-11 max-w-full flex-auto px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shadow-sm bg-indigo-600 border-indigo-700 text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-200"
                        >
                            {t.dialogs.historyRestore}
                        </button>

                        <button
                            onClick={() => handleRestoreFromDrive(true)}
                            disabled={!selectedDriveSessionId || isRestoringDriveSession}
                            className="min-h-11 min-w-11 max-w-full flex-auto px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shadow-sm bg-white border-gray-200 text-gray-700 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-700 disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-200"
                        >
                            {t.dialogs.historyRestoreAudio}
                        </button>
                    </div>
                </div>

                {driveRestoreMessage && (
                    <div role="status" className="px-4 py-2 border-b border-gray-100 bg-white text-xs text-gray-600">
                        {isRestoringDriveSession ? (
                            <span className="font-bold text-indigo-700">{t.dialogs.historyRestoring}</span>
                        ) : (
                            <span>{driveRestoreMessage}</span>
                        )}
                    </div>
                )}

                <div className="p-4 space-y-3">
                    {accessToken ? (
                        isLoadingDriveSessions ? (
                            <div className="text-center py-8 text-gray-600 text-sm">{t.dialogs.historyDriveLoading}</div>
                        ) : driveSessions.length === 0 ? (
                            <div className="text-center py-8 text-gray-600 text-sm">{t.dialogs.historyDriveEmpty}</div>
                        ) : (
                            <div className="space-y-2">
                                {driveSessions.map((s: any) => (
                                    <div key={s.folderId} className="flex flex-wrap items-center gap-2">
                                        <button
                                            onClick={() => setSelectedDriveSessionId(s.folderId)}
                                            aria-pressed={selectedDriveSessionId === s.folderId}
                                            className={`flex-1 min-w-0 basis-48 min-h-11 text-left px-4 py-3 rounded-xl border transition-all ${selectedDriveSessionId === s.folderId
                                                ? 'bg-indigo-50 border-indigo-300 shadow-sm'
                                                : 'bg-white border-gray-100 hover:bg-gray-50 hover:border-gray-200 hover:shadow-sm'
                                                }`}
                                        >
                                            <span className="block text-sm font-bold text-gray-800">{s.folderName}</span>
                                            <span className="block text-xs text-gray-600">{s.createdTime || ''}</span>
                                        </button>
                                        <a
                                            href={s.folderUrl}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="inline-flex min-h-11 min-w-11 items-center text-xs font-bold text-indigo-700 hover:text-indigo-800 hover:underline px-2 py-1 rounded-lg"
                                        >
                                            {t.dialogs.historyDriveOpen}
                                        </a>
                                    </div>
                                ))}
                            </div>
                        )
                    ) : (
                        <div className="text-center py-8 text-gray-600 text-sm">{t.dialogs.historyDriveLogin}</div>
                    )}

                    <div className="pt-4 mt-4 border-t border-gray-100">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                            <div>
                                <div className="text-xs font-medium text-gray-700">{t.dialogs.historyLocalCount.replace('{count}', String(sessions.length))}</div>
                                <div className="mt-0.5 text-xs text-gray-600">{t.dialogs.historyLocalHint}</div>
                                {metadataTotal > 0 && (
                                    <div data-testid="history-metadata-progress" className="mt-1 text-xs font-medium text-indigo-600">
                                        {t.dialogs.historyProgress.replace('{done}', String(metadataDone)).replace('{total}', String(metadataTotal))}
                                    </div>
                                )}
                            </div>
                            <div className="flex flex-wrap gap-2 min-w-0">
                                <button
                                    onClick={handleLoadSessionFromLocal}
                                    disabled={!selectedLocalSessionId || sessions.length === 0}
                                    className="min-h-11 min-w-11 max-w-full flex-auto px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shadow-sm bg-indigo-600 border-indigo-700 text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-200"
                                >
                                    {t.dialogs.historyLoad}
                                </button>

                                <button
                                    data-testid="history-clear-all"
                                    onClick={handleClearLocalSessions}
                                    disabled={sessions.length === 0}
                                    className="min-h-11 min-w-11 max-w-full flex-auto px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shadow-sm bg-white border-red-200 text-red-700 hover:bg-red-50 hover:border-red-300 hover:text-red-800 disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-600 disabled:border-gray-200"
                                >
                                    {t.dialogs.historyClearAll}
                                </button>
                            </div>
                        </div>

                        {sessions.length === 0 ? (
                            <div className="text-center py-6 text-gray-600 text-sm">{t.dialogs.historyLocalEmpty}</div>
                        ) : (
                            <div className="space-y-2">
                                {sessions
                                    .slice()
                                    .sort((a, b) => Number(b.updatedAt || b.createdAt) - Number(a.updatedAt || a.createdAt))
                                    .map((s) => (
                                        <div key={s.id} className="flex flex-wrap items-center gap-2">
                                            {renamingId === s.id ? (
                                                <div className="min-w-0 flex-1 space-y-2 rounded-xl border border-indigo-300 bg-indigo-50 px-3 py-3">
                                                    <input
                                                        data-testid="history-rename-input"
                                                        autoFocus
                                                        value={renameValue}
                                                        maxLength={MAX_SESSION_TITLE_LENGTH}
                                                        aria-label={t.dialogs.historyRename}
                                                        onChange={(event) => setRenameValue(event.target.value)}
                                                        onKeyDown={(event) => {
                                                            // Enter may only be finishing a Korean or Japanese syllable.
                                                            if (event.nativeEvent.isComposing) return;
                                                            if (event.key === 'Enter') { event.preventDefault(); commitRename(); }
                                                            if (event.key === 'Escape') { event.preventDefault(); cancelRename(); }
                                                        }}
                                                        className="min-h-11 w-full rounded-lg border border-indigo-200 bg-white px-2 py-2 text-sm font-bold text-gray-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                                    />
                                                    <div className="flex flex-wrap gap-2">
                                                        <button
                                                            type="button"
                                                            data-testid="history-rename-save"
                                                            onClick={commitRename}
                                                            disabled={!renameValue.trim()}
                                                            className="min-h-11 min-w-11 rounded-lg bg-indigo-600 px-3 text-xs font-black text-white disabled:opacity-50"
                                                        >
                                                            {t.dialogs.settingsSave}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            data-testid="history-rename-cancel"
                                                            onClick={cancelRename}
                                                            className="min-h-11 min-w-11 rounded-lg border border-gray-200 bg-white px-3 text-xs font-bold text-gray-600"
                                                        >
                                                            {t.dialogs.cancelAction}
                                                        </button>
                                                    </div>
                                                </div>
                                            ) : (
                                            <button
                                                onClick={() => setSelectedLocalSessionId(s.id)}
                                                aria-pressed={selectedLocalSessionId === s.id}
                                                className={`min-h-11 flex-1 min-w-0 text-left px-3 py-3 rounded-xl border transition-all ${selectedLocalSessionId === s.id
                                                    ? 'bg-indigo-50 border-indigo-300 shadow-sm'
                                                    : 'bg-white border-gray-100 hover:bg-gray-50 hover:border-gray-200 hover:shadow-sm'
                                                    }`}
                                            >
                                                <span className="block text-sm font-bold text-gray-800">{previewTitle(s)}</span>
                                                {s.summary ? (
                                                    <span data-testid="history-session-summary" className="block mt-1 text-xs leading-relaxed text-gray-600">{s.summary}</span>
                                                ) : metadataActiveId === s.id ? (
                                                    <span className="block mt-1 text-xs text-indigo-700">{t.dialogs.historyCreating}</span>
                                                ) : metadataErrors[s.id] ? (
                                                    <span className="block mt-1 text-xs text-rose-700">{t.dialogs.historySummaryFailed}</span>
                                                ) : null}
                                                <span className="block text-xs text-gray-600">
                                                    {new Date(Number(s.updatedAt || s.createdAt)).toLocaleString(uiLangCode)} · {t.dialogs.historyItems.replace('{count}', String(Array.isArray(s.items) ? s.items.length : 0))}
                                                </span>
                                                {selectedLocalSessionId === s.id && <span className="block text-xs font-bold text-indigo-700">{t.dialogs.historySelected}</span>}
                                            </button>
                                            )}
                                            {onRenameSession && renamingId !== s.id && (
                                                <button
                                                    type="button"
                                                    data-testid="history-rename"
                                                    onClick={() => startRename(s)}
                                                    aria-label={t.dialogs.historyRename}
                                                    title={t.dialogs.historyRename}
                                                    className="grid size-11 shrink-0 place-items-center rounded-lg border border-gray-200 bg-white text-gray-600 shadow-sm hover:border-indigo-600 hover:bg-indigo-600 hover:text-white"
                                                >
                                                    <svg className="size-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
                                                        <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                                                    </svg>
                                                </button>
                                            )}
                                        </div>
                                    ))}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default HistoryModal;
