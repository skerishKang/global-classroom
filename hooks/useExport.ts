import { useState } from 'react';
import { backupToDrive, exportToDocs, listCourses, createCourseWork } from '../utils/googleWorkspace';
import { downloadTranscriptLocally } from '../utils/fileExport';
import {
    ExportResult,
    type ExportTarget,
    buildClassroomExportResult,
    buildDocsExportResult,
    buildDocsLocalFallbackResult,
    buildDriveExportResult,
    buildExportFailureResult,
    buildMissingPermissionResult,
    getExportResultMessages,
} from '../utils/exportResult';
import { missingPermissions, readGrantedScopes } from '../utils/googleScopes';
import { AppSettings, ConversationItem, TranslationMap, VoiceOption } from '../types';
import { MODEL_TTS } from '../constants';

export type ExportChoice = 'local' | ExportTarget;
export type ExportMenuMode = 'closed' | 'options' | 'access';

interface UseExportProps {
    accessToken: string | null;
    history: ConversationItem[];
    selectedVoice: VoiceOption;
    uiLangCode: string;
    t: TranslationMap;
    enqueueToast: (message: string, type: 'info' | 'success' | 'error') => void;
    /** Settings carry the local-only personal key used by the backup TTS path. */
    settings: AppSettings;
}

export function useExport({ accessToken, history, selectedVoice, uiLangCode, t, enqueueToast, settings }: UseExportProps) {
    const [exportMenuMode, setExportMenuMode] = useState<ExportMenuMode>('closed');
    const [isExporting, setIsExporting] = useState(false);
    const [isClassroomModalOpen, setIsClassroomModalOpen] = useState(false);
    const [isNotebookLMGuideOpen, setIsNotebookLMGuideOpen] = useState(false);
    const [courses, setCourses] = useState<any[]>([]);
    const [isLoadingCourses, setIsLoadingCourses] = useState(false);
    // #66: export outcomes go to one actionable surface instead of a blocking
    // alert, so the destination stays openable without hijacking a tab.
    const [exportResult, setExportResult] = useState<ExportResult | null>(null);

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
            console.error("Failed to fetch courses", e);
            setExportResult(buildExportFailureResult('classroom', e, getExportResultMessages(uiLangCode, t)));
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
        const messages = getExportResultMessages(uiLangCode, t);

        // The user may have ticked only some boxes on Google's permission screen.
        const missing = missingPermissions(type, readGrantedScopes());
        if (missing.length > 0) {
            setExportResult(buildMissingPermissionResult(type, missing, messages));
            return;
        }

        setIsExporting(true);
        try {
            if (type === 'drive') {
                const result = await backupToDrive(accessToken, history, {
                    includeAudio: true,
                    generateMissingAudio: true,
                    voiceName: selectedVoice.name,
                    ttsModel: MODEL_TTS,
                    userApiKey: settings.userApiKey || undefined,
                });
                // No automatic popup: the result surface offers the folder as an
                // explicit action the user chooses to follow (#66).
                setExportResult(buildDriveExportResult(result, messages));
            } else if (type === 'notebooklm') {
                const result = await backupToDrive(accessToken, history, {
                    includeAudio: false,
                    generateMissingAudio: false,
                    notebookLMMode: true,
                    userApiKey: settings.userApiKey || undefined,
                });
                if (result?.folderUrl) window.open(result.folderUrl, '_blank');
                setIsNotebookLMGuideOpen(true);
            } else if (type === 'docs') {
                const result = await exportToDocs(accessToken, history);
                setExportResult(buildDocsExportResult(result, messages));
            } else if (type === 'classroom') {
                setIsClassroomModalOpen(true);
                fetchCourses();
            }
        } catch (e) {
            console.error("Export failed", e);
            if (type === 'docs') {
                try {
                    downloadTranscriptLocally(history);
                    setExportResult(buildDocsLocalFallbackResult({ kind: 'failed', error: e }, messages));
                } catch {
                    setExportResult(buildExportFailureResult(type, e, messages));
                    enqueueToast(t.dialogs.exportDownloadFailed, 'error');
                }
            } else {
                setExportResult(buildExportFailureResult(type, e, messages));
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
            setExportResult(buildClassroomExportResult(getExportResultMessages(uiLangCode, t)));
        } catch (e) {
            console.error(e);
            setExportResult(buildExportFailureResult('classroom', e, getExportResultMessages(uiLangCode, t)));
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
