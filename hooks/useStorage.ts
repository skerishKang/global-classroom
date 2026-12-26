import React, { useState, useCallback } from 'react';
import { listDriveSessions, restoreDriveSession } from '../utils/googleWorkspace';
import { DriveRestoreResult } from '../utils/googleWorkspace';
import { ConversationItem, TranslationMap } from '../types';
import { TRANSLATIONS } from '../constants';

/**
 * The restore branch extracted so the caller contract is unit-testable (#35):
 * history is replaced and the success toast shown ONLY when the result
 * discriminant says success. A failed restore — including a malformed
 * transcript.json — can never wipe the current conversation.
 */
export function applyRestoreResult(
    result: DriveRestoreResult,
    setHistory: React.Dispatch<React.SetStateAction<ConversationItem[]>>,
    enqueueToast: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void,
    t: TranslationMap = TRANSLATIONS.ko,
): boolean {
    if (result.success) {
        setHistory(result.history);
        const message = result.notice === 'missingManifest' ? t.screen.restoreNoManifest
            : result.notice === 'audio' ? t.screen.restoreAudio : t.screen.restoreText;
        enqueueToast(message, 'success');
        return true;
    }
    const message = result.notice === 'missingTranscript' ? t.screen.restoreMissing
        : result.notice === 'invalidTranscript' ? t.screen.restoreInvalid : t.screen.restoreFailed;
    enqueueToast(message, 'error');
    return false;
}

interface UseStorageProps {
    t: TranslationMap;
    accessToken: string | null;
    setHistory: React.Dispatch<React.SetStateAction<ConversationItem[]>>;
    setCurrentSessionId: (id: string) => void;
    enqueueToast: (message: string, type?: 'success' | 'error' | 'info' | 'warning') => void;
}

export function useStorage({ t, accessToken, setHistory, setCurrentSessionId, enqueueToast }: UseStorageProps) {
    const [driveSessions, setDriveSessions] = useState<any[]>([]);
    const [isLoadingDriveSessions, setIsLoadingDriveSessions] = useState(false);
    const [selectedDriveSessionId, setSelectedDriveSessionId] = useState('');
    const [isRestoringDriveSession, setIsRestoringDriveSession] = useState(false);
    const [driveRestoreMessage, setDriveRestoreMessage] = useState('');
    const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
    const [selectedLocalSessionId, setSelectedLocalSessionId] = useState('');

    const handleOpenHistory = useCallback(async () => {
        setDriveRestoreMessage('');
        setSelectedDriveSessionId('');
        if (accessToken) {
            setIsLoadingDriveSessions(true);
            try {
                const list = await listDriveSessions(accessToken, 20);
                setDriveSessions(list || []);
            } catch (e) {
                console.error(e);
                setDriveSessions([]);
            } finally {
                setIsLoadingDriveSessions(false);
            }
        } else {
            setDriveSessions([]);
        }
        setIsHistoryModalOpen(true);
    }, [accessToken]);

    const handleRestoreFromDrive = async (includeAudio: boolean) => {
        if (!accessToken || !selectedDriveSessionId) return;
        setIsRestoringDriveSession(true);
        setDriveRestoreMessage(t.dialogs.historyRestoring);
        try {
            const result = await restoreDriveSession(accessToken, selectedDriveSessionId, includeAudio);
            // Discriminated contract (#35): applyRestoreResult only replaces
            // history after success; a failure keeps the current conversation.
            if (applyRestoreResult(result, setHistory, enqueueToast, t)) {
                setIsHistoryModalOpen(false);
            }
        } catch (e) {
            console.error(e);
            enqueueToast(t.screen.restoreFailed, 'error');
        } finally {
            setIsRestoringDriveSession(false);
            setDriveRestoreMessage('');
        }
    };

    return {
        driveSessions,
        isLoadingDriveSessions,
        selectedDriveSessionId,
        setSelectedDriveSessionId,
        isRestoringDriveSession,
        driveRestoreMessage,
        setDriveRestoreMessage,
        isHistoryModalOpen,
        setIsHistoryModalOpen,
        selectedLocalSessionId,
        setSelectedLocalSessionId,
        handleOpenHistory,
        handleRestoreFromDrive
    };
}
