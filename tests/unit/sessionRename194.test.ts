import { describe, expect, test } from 'vitest';
import {
    MAX_SESSION_TITLE_LENGTH,
    cleanSessionTitle,
    renameSession,
    sessionTitleAfterSave,
    sessionTitleAfterMetadata,
} from '../../utils/sessionRename';
import type { ConversationSession } from '../../types';

const session = (over: Partial<ConversationSession> = {}): ConversationSession => ({
    id: 's1', createdAt: 1, updatedAt: 10, items: [], title: '새 대화', ...over,
});

describe('#194 대화 이름 바꾸기', () => {
    test('앞뒤 빈칸을 빼고 최대 60자까지 저장한다', () => {
        expect(cleanSessionTitle('  수업 1  ')).toBe('수업 1');
        expect(cleanSessionTitle('         ')).toBeNull();
        expect(cleanSessionTitle('')).toBeNull();
        const long = '가'.repeat(80);
        expect([...cleanSessionTitle(long)!].length).toBe(MAX_SESSION_TITLE_LENGTH);
        expect(MAX_SESSION_TITLE_LENGTH).toBe(60);
        // 글자 중간이 깨지지 않는다(이모지도 한 글자로 센다).
        const withEmoji = '😀'.repeat(61);
        expect([...cleanSessionTitle(withEmoji)!].length).toBe(60);
    });

    test('이름을 바꿔도 대화 순서(updatedAt)를 바꾸지 않는다', () => {
        const sessions = [session({ id: 'a', updatedAt: 5 }), session({ id: 'b', updatedAt: 90 })];
        const next = renameSession(sessions, 'a', '  수업 자료  ');
        expect(next).not.toBe(sessions);
        expect(next.find(s => s.id === 'a')).toMatchObject({ title: '수업 자료', titleUserSet: true, updatedAt: 5 });
        expect(next.find(s => s.id === 'b')).toBe(sessions[1]);
    });

    test('빈 이름은 저장하지 않는다', () => {
        const sessions = [session({ id: 'a', title: '기존 이름' })];
        expect(renameSession(sessions, 'a', '   ')).toBe(sessions);
    });

    test('직접 정한 이름은 첫 문장이 덮어쓰지 않는다', () => {
        const mine = { title: '내 수업 이름', titleUserSet: true };
        expect(sessionTitleAfterSave(mine, '첫 문장입니다')).toBe('내 수업 이름');
        expect(sessionTitleAfterSave({ title: '새 대화' }, '첫 문장입니다')).toBe('첫 문장입니다');
        expect(sessionTitleAfterSave({ title: '예전 자동 제목' }, '첫 문장입니다')).toBe('예전 자동 제목');
    });

    test('직접 정한 이름은 AI 제목 정리가 덮어쓰지 않는다', () => {
        expect(sessionTitleAfterMetadata({ title: '내 수업 이름', titleUserSet: true }, 'AI 제목')).toBe('내 수업 이름');
        expect(sessionTitleAfterMetadata({ title: '새 대화' }, 'AI 제목')).toBe('AI 제목');
    });
});
