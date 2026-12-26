import { TRANSLATIONS } from '../constants';
import { GoogleHttpError } from './googleHttp';
import type { TranslationMap } from '../types';
import type { DriveBackupResult } from './googleDrive';
import { buildGoogleDocsDocumentUrl, type DocsExportResult } from './googleDocs';
import type { GooglePermission } from './googleScopes';

/**
 * Export result surface (#66).
 *
 * The export flow used to report every outcome with a blocking dialog, and a
 * successful Drive backup additionally popped the destination folder open in a
 * new tab. This module turns each export outcome into a single declarative
 * `ExportResult` value that a non-blocking surface renders, including the
 * explicit "open the destination" action when a real destination exists.
 *
 * Every helper here is pure so the contract is unit-testable without a DOM, and
 * destination URLs are always rebuilt from a validated Google resource id —
 * never forwarded from whatever URL a caller happened to hand us.
 */

export type ExportTarget = 'drive' | 'docs' | 'classroom' | 'notebooklm';
export type ExportFailureTarget = ExportTarget | 'classroomCourses';

/** `fallback` is deliberately distinct from `success`: nothing reached Google. */
export type ExportResultTone = 'success' | 'error' | 'fallback';

export type ExportResultActionId = 'open-drive-folder' | 'open-document';

export interface ExportResultAction {
    id: ExportResultActionId;
    label: string;
    href: string;
}

export interface ExportResult {
    target: ExportTarget;
    tone: ExportResultTone;
    title: string;
    message: string;
    detail?: string;
    /** Present only when a real destination was produced; never auto-opened. */
    action?: ExportResultAction;
    /** Present when the export was not started because Google permissions are missing. */
    reconnectLabel?: string;
}

export type ExportResultMessages = {
    driveSuccessTitle: string;
    driveSuccessBody: string;
    driveAudioDetail: (uploaded: number, failed: number) => string;
    driveFolderAction: string;
    docsSuccessTitle: string;
    docsSuccessBody: string;
    docsDocumentAction: string;
    classroomSuccessTitle: string;
    classroomSuccessBody: string;
    failureTitle: string;
    failureBody: (target: ExportFailureTarget, error: unknown) => string;
    localFallbackTitle: string;
    localFallbackSignedOut: string;
    localFallbackFailed: (error: unknown) => string;
    permissionTitle: string;
    permissionBody: string;
    permissionMissing: (missing: GooglePermission[]) => string;
    permissionReconnect: string;
    close: string;
};

/**
 * Canonical Drive folder URL. The folder URL produced by `backupToDrive` is
 * parsed rather than trusted: only `https://drive.google.com/drive/folders/<id>`
 * is accepted, and the returned link is rebuilt from the extracted id so query
 * strings or fragments cannot ride along into the rendered href.
 */
export const buildDriveFolderUrl = (folderUrl: unknown): string | null => {
    if (typeof folderUrl !== 'string' || folderUrl.length === 0) return null;

    let parsed: URL;
    try {
        parsed = new URL(folderUrl);
    } catch {
        return null;
    }

    if (parsed.protocol !== 'https:' || parsed.hostname !== 'drive.google.com') return null;

    const match = /^\/drive\/folders\/([a-zA-Z0-9_-]{1,128})$/.exec(parsed.pathname);
    if (!match) return null;

    return `https://drive.google.com/drive/folders/${match[1]}`;
};

// Never render API messages: they can contain request data and may not be in
// the user's language. Keep only a validated HTTP status across UI changes.
export const exportErrorStatus = (error: unknown): number | undefined => {
    const status = error instanceof GoogleHttpError ? error.status : error;
    return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
        ? status
        : undefined;
};

export const describeExportError = (error: unknown, label: string): string => {
    const status = exportErrorStatus(error);
    return status ? `${label} (${status})` : label;
};

export const getExportResultMessages = (
    langCode = 'en',
    labels?: Pick<TranslationMap, 'screen'>,
): ExportResultMessages => {
    const t = { screen: labels?.screen ?? TRANSLATIONS[langCode]?.screen ?? TRANSLATIONS.en.screen };
    const failureLabels: Record<ExportFailureTarget, string> = {
        drive: t.screen.exportDriveFailed,
        docs: t.screen.exportDocsFailed,
        classroom: t.screen.exportClassroomFailed,
        classroomCourses: t.screen.exportCoursesFailed,
        notebooklm: t.screen.exportNotebookFailed,
    };
    const permissionLabels: Record<GooglePermission, string> = {
        drive: t.screen.exportPermissionDrive,
        docs: t.screen.exportPermissionDocs,
        classroomCourses: t.screen.exportPermissionCourses,
        classroomCoursework: t.screen.exportPermissionCoursework,
    };
    return {
        driveSuccessTitle: t.screen.exportDriveSuccessTitle,
        driveSuccessBody: t.screen.exportDriveSuccessBody,
        driveAudioDetail: (uploaded, failed) => t.screen.exportDriveAudioDetail
            .replace('{uploaded}', String(uploaded)).replace('{failed}', String(failed)),
        driveFolderAction: t.screen.exportDriveFolderAction,
        docsSuccessTitle: t.screen.exportDocsSuccessTitle,
        docsSuccessBody: t.screen.exportDocsSuccessBody,
        docsDocumentAction: t.screen.exportDocsDocumentAction,
        classroomSuccessTitle: t.screen.exportClassroomSuccessTitle,
        classroomSuccessBody: t.screen.exportClassroomSuccessBody,
        failureTitle: t.screen.exportFailureTitle,
        failureBody: (target, error) => describeExportError(error, failureLabels[target]),
        localFallbackTitle: t.screen.exportLocalFallbackTitle,
        localFallbackSignedOut: t.screen.exportLocalFallbackSignedOut,
        localFallbackFailed: (error) => t.screen.exportLocalFallbackFailed
            .replace('{status}', describeExportError(error, '')),
        permissionTitle: t.screen.exportPermissionTitle,
        permissionBody: t.screen.exportPermissionBody,
        permissionMissing: (missing) => t.screen.exportPermissionMissing
            .replace('{permissions}', missing.map(p => permissionLabels[p]).join(', ')),
        permissionReconnect: t.screen.exportPermissionReconnect,
        close: t.screen.exportClose,
    };
};

export const buildExportFailureResult = (
    target: ExportFailureTarget,
    error: unknown,
    messages: ExportResultMessages = getExportResultMessages(),
): ExportResult => ({
    target: target === 'classroomCourses' ? 'classroom' : target,
    tone: 'error',
    title: messages.failureTitle,
    message: messages.failureBody(target, error),
});

/** Nothing was exported: the user has to grant the missing permissions first. */
export const buildMissingPermissionResult = (
    target: ExportTarget,
    missing: GooglePermission[],
    messages: ExportResultMessages = getExportResultMessages(),
): ExportResult => ({
    target,
    tone: 'error',
    title: messages.permissionTitle,
    message: messages.permissionBody,
    detail: messages.permissionMissing(missing),
    reconnectLabel: messages.permissionReconnect,
});

/**
 * Drive backup result. The destination folder is offered as an explicit action;
 * it is never opened on the user's behalf (#66).
 */
export const buildDriveExportResult = (
    result: Pick<DriveBackupResult, 'success' | 'folderUrl' | 'audioUploadedCount' | 'audioFailedCount'>,
    messages: ExportResultMessages = getExportResultMessages(),
): ExportResult => {
    if (!result?.success) {
        return buildExportFailureResult('drive', undefined, messages);
    }

    const folderUrl = buildDriveFolderUrl(result.folderUrl);
    const audioWasAttempted = result.audioUploadedCount > 0 || result.audioFailedCount > 0;

    return {
        target: 'drive',
        tone: 'success',
        title: messages.driveSuccessTitle,
        message: messages.driveSuccessBody,
        detail: audioWasAttempted
            ? messages.driveAudioDetail(result.audioUploadedCount, result.audioFailedCount)
            : undefined,
        action: folderUrl
            ? { id: 'open-drive-folder', label: messages.driveFolderAction, href: folderUrl }
            : undefined,
    };
};

/**
 * A Docs export is only ever reported as successful when the API returned both
 * a document id and a truthy success flag (#35): a created-but-unwritten
 * document must never be sold as a completed export.
 */
export const buildDocsExportResult = (
    result: Pick<DocsExportResult, 'success' | 'docId'> | null | undefined,
    messages: ExportResultMessages = getExportResultMessages(),
): ExportResult => {
    if (!result?.success || !result.docId) {
        return buildExportFailureResult('docs', undefined, messages);
    }

    // Rebuilt from the document id, so a documentUrl coming back from the API
    // layer can never redirect the action somewhere else.
    const documentUrl = buildGoogleDocsDocumentUrl(result.docId);

    return {
        target: 'docs',
        tone: 'success',
        title: messages.docsSuccessTitle,
        message: messages.docsSuccessBody,
        action: documentUrl
            ? { id: 'open-document', label: messages.docsDocumentAction, href: documentUrl }
            : undefined,
    };
};

/**
 * The Docs offline/failure path: `downloadTranscriptLocally` already ran, so the
 * surface states that outcome instead of implying anything reached Google Docs.
 */
export const buildDocsLocalFallbackResult = (
    reason: { kind: 'signed-out' } | { kind: 'failed'; error: unknown },
    messages: ExportResultMessages = getExportResultMessages(),
): ExportResult => ({
    target: 'docs',
    tone: 'fallback',
    title: messages.localFallbackTitle,
    message: reason.kind === 'signed-out'
        ? messages.localFallbackSignedOut
        : messages.localFallbackFailed(reason.error),
});

export const buildClassroomExportResult = (
    messages: ExportResultMessages = getExportResultMessages(),
): ExportResult => ({
    target: 'classroom',
    tone: 'success',
    title: messages.classroomSuccessTitle,
    message: messages.classroomSuccessBody,
});