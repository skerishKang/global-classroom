import type { ExportTarget } from './exportResult';

/**
 * Google's consent screen lets the user tick permissions one by one, so an access token
 * may cover only some of what was requested. The granted list is kept next to the token
 * and checked before an export starts.
 */
export type GooglePermission = 'drive' | 'docs' | 'classroomCourses' | 'classroomCoursework';

const GRANTED_SCOPES_STORAGE_KEY = 'google_granted_scopes';

const PERMISSION_SCOPE: Record<GooglePermission, string> = {
    drive: 'https://www.googleapis.com/auth/drive.file',
    docs: 'https://www.googleapis.com/auth/documents',
    classroomCourses: 'https://www.googleapis.com/auth/classroom.courses.readonly',
    classroomCoursework: 'https://www.googleapis.com/auth/classroom.coursework.students',
};

const REQUIRED_PERMISSIONS: Record<ExportTarget, GooglePermission[]> = {
    drive: ['drive'],
    notebooklm: ['drive'],
    docs: ['docs'],
    classroom: ['classroomCourses', 'classroomCoursework'],
};

/** Called with every new token, so the list always describes the current one. */
export const rememberGrantedScopes = (scope: unknown): void => {
    try {
        if (typeof scope === 'string') sessionStorage.setItem(GRANTED_SCOPES_STORAGE_KEY, scope);
        else sessionStorage.removeItem(GRANTED_SCOPES_STORAGE_KEY);
    } catch { }
};

/** `null` when unknown, e.g. a token connected before the list was recorded. */
export const readGrantedScopes = (): string | null => {
    try {
        return sessionStorage.getItem(GRANTED_SCOPES_STORAGE_KEY);
    } catch {
        return null;
    }
};

/** Permissions the export needs but the user did not grant. Unknown grants are not blocked. */
export const missingPermissions = (target: ExportTarget, granted: string | null): GooglePermission[] => {
    if (granted === null) return [];
    const scopes = new Set(granted.split(/\s+/));
    return REQUIRED_PERMISSIONS[target].filter((permission) => !scopes.has(PERMISSION_SCOPE[permission]));
};
