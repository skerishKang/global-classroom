import { useState } from 'react';
import { backupToDrive, exportToDocs, listCourses, createCourseWork } from '../utils/googleWorkspace';
import { downloadTranscriptLocally } from '../utils/fileExport';
import {
    type ExportFailureTarget,
    type ExportResult,
    type ExportResultMessages,
    type ExportTarget,
    buildClassroomExportResult,
    buildDocsExportResult,
    buildDocsLocalFallbackResult,
    buildDriveExportResult,
    buildExportFailureResult,
    buildMissingPermissionResult,
    exportErrorStatus,
    getExportResultMessages,
} from '../utils/exportResult';
import { type GooglePermission, missingPermissions, readGrantedScopes } from '../utils/googleScopes';
import { AppSettings, ConversationItem, TranslationMap, VoiceOption } from '../types';
import { MODEL_TTS } from '../constants';

export type ExportChoice = 'local' | ExportTarget;
export type ExportMenuMode = 'closed' | 'options' | 'access';

// Keep the outcome, not the old UI language or the underlying error, in state.
type ExportOutcome =
    | { kind: 'drive'; data: Parameters<typeof buildDriveExportResult>[0] }
    | { kind: 'docs'; data: Parameters<typeof buildDocsExportResult>[0] }
    | { kind: 'classroom' }
    | { kind: 'permission'; target: ExportTarget; missing: GooglePermission[] }
    | { kind: 'failure'; target: ExportFailureTarget; status?: number }
    | { kind: 'fallback'; status?: number };

function localizeResult(outcome: ExportOutcome, messages: ExportResultMessages): ExportResult {
    switch (outcome.kind) {
        case 'drive': return buildDriveExportResult(outcome.data, messages);
        case 'docs': return buildDocsExportResult(outcome.data, messages);
        case 'classroom': return buildClassroomExportResult(messages);
        case 'permission': return buildMissingPermissionResult(outcome.target, outcome.missing, messages);
        case 'failure': return buildExportFailureResult(outcome.target, outcome.status, messages);
        case 'fallback': return buildDocsLocalFallbackResult({ kind: 'failed', error: outcome.status }, messages);
    }
}

interface UseExportProps {
    accessToken: string | null;
    history: ConversationItem[];
    selectedVoice: VoiceOption;
    uiLangCode: string;
    t: TranslationMap;
    enqueueToast: (message: string, type: 'info' | 'success' | 'error') => void;
    /** Settings carry the local-only personal key used by the backup TTS path. */
    settings: AppSettings;
    /** #194: the name the user gave this conversation, so a Drive backup keeps it. */
    sessionTitle?: string;
}

export function useExport({ accessToken, history, selectedVoice, uiLangCode, t, enqueueToast, settings, sessionTitle }: UseExportProps) {
    const [exportMenuMode, setExportMenuMode] = useState<ExportMenuMode>('closed');
    const [isExporting, setIsExporting] = useState(false);
    const [isClassroomModalOpen, setIsClassroomModalOpen] = useState(false);
    const [isNotebookLMGuideOpen, setIsNotebookLMGuideOpen] = useState(false);
    const [courses, setCourses] = useState<any[]>([]);
    const [isLoadingCourses, setIsLoadingCourses] = useState(false);
    // #66: export outcomes go to one actionable surface instead of a blocking
    // alert, so the destination stays openable without hijacking a tab.
    const [outcome, setExportResult] = useState<ExportOutcome | null>(null);
    const exportResult = outcome && localizeResult(outcome, getExportResultMessages(uiLangCode, t));

    const ensureContent = () => {
        if (history.some(item => item.original?.trim() || item.translated?.trim())) return true;
        enqueueToast(t.dialogs.exportEmpty, 'info');
        return false;
    };

    const fetchCourses = async () => {
        if (!accessToken) return;
        setIsLoadingCourses(true);
        try {
            const list = await listCourses(accessToken);
            setCourses(list);
        } catch (e) {
            setExportResult({ kind: 'failure', target: 'classroomCourses', status: exportErrorStatus(e) });
            setIsClassroomModalOpen(false);
        } finally {
            setIsLoadingCourses(false);
        }
    };

    const handleExport = async (type: ExportChoice) => {
        setExportResult(null);
        if (!ensureContent()) {
            setExportMenuMode('closed');
            return;
        }

        if (type === 'local') {
            setExportMenuMode('closed');
            try {
                downloadTranscriptLocally(history);
                enqueueToast(t.dialogs.exportDownloaded, 'success');
            } catch {
                enqueueToast(t.dialogs.exportDownloadFailed, 'error');
            }
            return;
        }

        if (!accessToken) {
            setExportMenuMode('access');
            return;
        }

        setExportMenuMode('closed');

        // The user may have ticked only some boxes on Google's permission screen.
        const missing = missingPermissions(type, readGrantedScopes());
        if (missing.length > 0) {
            setExportResult({ kind: 'permission', target: type, missing });
            return;
        }

        setIsExporting(true);
        try {
            if (type === 'drive') {
                const result = await backupToDrive(accessToken, history, {
                    includeAudio: false,
                    generateMissingAudio: false,
                    voiceName: selectedVoice.name,
                    ttsModel: MODEL_TTS,
                    ...(sessionTitle ? { sessionName: sessionTitle } : {}),
                    userApiKey: settings.userApiKey || undefined,
                    userGroqApiKey: settings.userGroqApiKey || undefined,
                });
                // No automatic popup: the result surface offers the folder as an
                // explicit action the user chooses to follow (#66).
                setExportResult(result?.success ? {
                    kind: 'drive',
                    data: {
                        success: result.success,
                        folderUrl: result.folderUrl,
                        audioUploadedCount: result.audioUploadedCount,
                        audioFailedCount: result.audioFailedCount,
                    },
                } : { kind: 'failure', target: type });
            } else if (type === 'notebooklm') {
                const result = await backupToDrive(accessToken, history, {
                    includeAudio: false,
                    generateMissingAudio: false,
                    notebookLMMode: true,
                    ...(sessionTitle ? { sessionName: sessionTitle } : {}),
                    userApiKey: settings.userApiKey || undefined,
                    userGroqApiKey: settings.userGroqApiKey || undefined,
                });
                if (result?.folderUrl) window.open(result.folderUrl, '_blank');
                setIsNotebookLMGuideOpen(true);
            } else if (type === 'docs') {
                const result = await exportToDocs(accessToken, history);
                setExportResult(result?.success
                    ? { kind: 'docs', data: { success: result.success, docId: result.docId } }
                    : { kind: 'failure', target: type });
            } else if (type === 'classroom') {
                setIsClassroomModalOpen(true);
                fetchCourses();
            }
        } catch (e) {
            const status = exportErrorStatus(e);
            if (type === 'docs') {
                try {
                    downloadTranscriptLocally(history);
                    setExportResult({ kind: 'fallback', status });
                } catch {
                    setExportResult({ kind: 'failure', target: type, status });
                    enqueueToast(t.dialogs.exportDownloadFailed, 'error');
                }
            } else {
                setExportResult({ kind: 'failure', target: type, status });
            }
        } finally {
            setIsExporting(false);
        }
    };

    const handleSubmitCourseWork = async (courseId: string) => {
        if (!accessToken) return;
        if (!ensureContent()) {
            setIsClassroomModalOpen(false);
            return;
        }
        setIsExporting(true);
        try {
            await createCourseWork(accessToken, courseId, history);
            setIsClassroomModalOpen(false);
            setExportResult({ kind: 'classroom' });
        } catch (e) {
            setExportResult({ kind: 'failure', target: 'classroom', status: exportErrorStatus(e) });
        } finally {
            setIsExporting(false);
        }
    };

    return {
        exportMenuMode,
        setExportMenuMode,
        isExporting,
        isClassroomModalOpen,
        setIsClassroomModalOpen,
        isNotebookLMGuideOpen,
        setIsNotebookLMGuideOpen,
        courses,
        isLoadingCourses,
        exportResult,
        setExportResult,
        handleExport,
        handleSubmitCourseWork
    };
}
