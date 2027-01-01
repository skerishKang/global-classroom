import { describe, expect, test } from 'vitest';
import { appendVisionRowToSession, buildVisionRow } from '../../utils/visionRow';
import type { ConversationItem, ConversationSession } from '../../types';

const result = { originalText: '  오늘의 과제\n1. 물의 순환  ', translatedText: 'Bài tập hôm nay\n1. Tuần hoàn của nước' };
const item = (over: Partial<ConversationItem> = {}): ConversationItem => ({
    id: 'row-1', original: '한 줄', translated: 'một dòng', isTranslating: false, timestamp: 5, ...over,
});
const session = (id: string, items: ConversationItem[], title = '대화'): ConversationSession => ({
    id, createdAt: 1, updatedAt: 10, items, title,
});

describe('#194 칠판 번역은 대화 줄로 남는다', () => {
    test('성공한 결과는 읽은 글·번역한 글·칠판 표시가 있는 줄이 된다', () => {
        const row = buildVisionRow(result, 'vision_1', 1000);
        expect(row).not.toBeNull();
        expect(row).toMatchObject({
            original: '오늘의 과제\n1. 물의 순환',
            translated: 'Bài tập hôm nay\n1. Tuần hoàn của nước',
            sourceKind: 'image',
            visionNotificationId: 'vision_1',
            isTranslating: false,
            timestamp: 1000,
        });
        expect(row!.id).toMatch(/^vision_/);
        // 칠판 줄은 실시간 공유로 받은 문장이 아니다.
        expect(row!.receivedLive).toBeUndefined();
    });

    test('읽은 글과 번역이 모두 비면 줄을 만들지 않는다', () => {
        expect(buildVisionRow({ originalText: '  ', translatedText: '' }, 'vision_2', 1000)).toBeNull();
    });

    test('줄에는 사진 자체가 담기지 않는다', () => {
        const row = buildVisionRow(result, 'vision_3', 1000)!;
        const serialized = JSON.stringify(row);
        expect(serialized).not.toContain('data:image');
        expect(serialized).not.toContain('base64');
        expect(Object.keys(row)).not.toContain('base64Image');
    });

    test('찍을 때의 대화에 넣고, 그 대화가 지워졌으면 넣지 않는다', () => {
        const sessions = [session('s1', [item()]), session('s2', [item({ id: 'row-2' })])];
        const row = buildVisionRow(result, 'vision_4', 1000)!;
        const next = appendVisionRowToSession(sessions, 's1', row);
        expect(next).not.toBe(sessions);
        expect(next.find(s => s.id === 's1')!.items.map(i => i.id)).toEqual(['row-1', row.id]);
        expect(next.find(s => s.id === 's2')!.items.map(i => i.id)).toEqual(['row-2']);

        expect(appendVisionRowToSession(sessions, 's9', row)).toBe(sessions);
        expect(appendVisionRowToSession(sessions, undefined, row)).toBe(sessions);
    });

    test('다른 대화에 넣어도 그 대화의 순서 표시(updatedAt)는 그대로다', () => {
        const sessions = [session('s1', []), session('s2', [item()])];
        const row = buildVisionRow(result, 'vision_5', 1000)!;
        const next = appendVisionRowToSession(sessions, 's1', row);
        expect(next.find(s => s.id === 's1')!.updatedAt).toBe(sessions[0].updatedAt);
    });
});
