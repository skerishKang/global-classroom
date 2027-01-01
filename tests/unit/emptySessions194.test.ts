import { describe, expect, test } from 'vitest';
import { isBlankSession, pruneBlankSessions, visibleSessions } from '../../utils/emptySessions';
import type { ConversationItem, ConversationSession } from '../../types';

const item = (original: string): ConversationItem => ({
    id: 'i' + original, original, translated: '', isTranslating: false, timestamp: 1,
});
const session = (over: Partial<ConversationSession> = {}): ConversationSession => ({
    id: 'blank', createdAt: 1, updatedAt: 2, items: [], title: '새 대화', ...over,
});

describe('#194 빈 대화는 쌓이지 않는다', () => {
    test('글이 없고 직접 정한 이름도 없으면 빈 대화다', () => {
        expect(isBlankSession(session())).toBe(true);
        expect(isBlankSession(session({ items: [item('  ')] }))).toBe(true);
        expect(isBlankSession(session({ items: [item('안녕')] }))).toBe(false);
    });

    test('직접 정한 이름이 있으면 빈 대화로 보지 않는다', () => {
        expect(isBlankSession(session({ title: '내 이름', titleUserSet: true }))).toBe(false);
    });

    test('기록 목록에는 열려 있는 빈 대화도, 예전의 빈 대화도 보이지 않는다', () => {
        const sessions = [
            session({ id: 'open' }),
            session({ id: 'old-empty' }),
            session({ id: 'named', title: '이름 있음', titleUserSet: true }),
            session({ id: 'with-text', items: [item('문장')] }),
        ];
        expect(visibleSessions(sessions).map(s => s.id)).toEqual(['named', 'with-text']);
    });

    test('저장할 때 빈 대화는 지우되, 지금 열린 것과 말하는 중은 남긴다', () => {
        const sessions = [session({ id: 'open' }), session({ id: 'old-empty' }), session({ id: 'with-text', items: [item('문장')] })];
        expect(pruneBlankSessions(sessions, 'open', false).map(s => s.id)).toEqual(['open', 'with-text']);
        // 다름 대화로 옮겼을 때는 앞서 열려 있던 빈 대화도 같이 정리된다.
        expect(pruneBlankSessions(sessions, 'with-text', false).map(s => s.id)).toEqual(['with-text']);
        expect(pruneBlankSessions(sessions, 'with-text', true).map(s => s.id)).toEqual(['open', 'old-empty', 'with-text']);
    });

    test('직접 정한 이름이 있는 빈 대화는 지우지 않는다', () => {
        const sessions = [session({ id: 'named', title: '내 수업', titleUserSet: true })];
        expect(pruneBlankSessions(sessions, 'other', false).map(s => s.id)).toEqual(['named']);
    });
});
