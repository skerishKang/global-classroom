import { afterEach, describe, expect, test, vi } from 'vitest';
import { GOOGLE_SCOPES } from '../../constants';
import { missingPermissions, readGrantedScopes, rememberGrantedScopes } from '../../utils/googleScopes';
import { buildMissingPermissionResult, getExportResultMessages, type ExportTarget } from '../../utils/exportResult';

const TARGETS: ExportTarget[] = ['drive', 'docs', 'classroom', 'notebooklm'];
const scope = (name: string) => `https://www.googleapis.com/auth/${name}`;

afterEach(() => vi.unstubAllGlobals());

describe('granted Google permissions', () => {
    test('everything granted: nothing is missing', () => {
        for (const target of TARGETS) expect(missingPermissions(target, GOOGLE_SCOPES)).toEqual([]);
    });

    test('nothing ticked: each export names what it needs', () => {
        const granted = 'openid ' + scope('userinfo.email');
        expect(missingPermissions('drive', granted)).toEqual(['drive']);
        expect(missingPermissions('notebooklm', granted)).toEqual(['drive']);
        expect(missingPermissions('docs', granted)).toEqual(['docs']);
        expect(missingPermissions('classroom', granted)).toEqual(['classroomCourses', 'classroomCoursework']);
    });

    test('some ticked: only the exports that need the others are blocked', () => {
        const granted = [scope('drive.file'), scope('classroom.courses.readonly')].join(' ');
        expect(missingPermissions('drive', granted)).toEqual([]);
        expect(missingPermissions('docs', granted)).toEqual(['docs']);
        expect(missingPermissions('classroom', granted)).toEqual(['classroomCoursework']);
    });

    test('an unknown grant (token from before this check) is not blocked', () => {
        for (const target of TARGETS) expect(missingPermissions(target, null)).toEqual([]);
    });

    test('each new token replaces the remembered list', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('sessionStorage', {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, v),
            removeItem: (k: string) => void store.delete(k),
        });
        rememberGrantedScopes('a b');
        expect(readGrantedScopes()).toBe('a b');
        rememberGrantedScopes(undefined);
        expect(readGrantedScopes()).toBeNull();
    });

    test('the notice names the missing permission in plain words', () => {
        const ko = buildMissingPermissionResult('docs', ['docs'], getExportResultMessages('ko'));
        expect(ko.message).toContain('Google 권한 화면에서 항목을 모두 체크해 주세요');
        expect(ko.detail).toBe('빠진 권한: Google Docs 문서 만들기');
        expect(ko.reconnectLabel).toBe('다시 연결');
        const en = buildMissingPermissionResult('classroom', ['classroomCourses', 'classroomCoursework'], getExportResultMessages('en'));
        expect(en.detail).toBe('Missing permission: see your Classroom classes, post Classroom assignments');
    });
});
