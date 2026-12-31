import { describe, expect, test, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConnectionStatus, type ConversationItem, type ConversationSession } from '../../types';
import ko from '../../locales/ko';
import ConversationList from '../../components/ConversationList';
import BottomControls from '../../components/BottomControls';
import { TRANSLATION_ERROR } from '../../utils/speechIssue';
import { CLOSED_MEMBERSHIP, parseMembership } from '../../hooks/useMembership';
import { loadSessions, saveSessions } from '../../utils/localStorage';
import { makeSessionMetadataInput, needsSessionMetadata } from '../../utils/sessionMetadata';

const received: ConversationItem = {
    id: 'r', original: 'incoming', translated: '', receivedLive: true, isTranslating: false, timestamp: 1,
};
const local: ConversationItem = {
    id: 'l', original: 'local', translated: '', isTranslating: false, timestamp: 2,
};

describe.each([false, true])('번역만 보기 (인터뷰: %s)', interviewMode => {
    test('미번역·번역 실패 수신 원문만 예외로 표시한다', () => {
        const noop = () => {};
        const html = renderToStaticMarkup(createElement(ConversationList, {
            history: [local, received, { ...received, id: 'e', original: 'failed', translated: TRANSLATION_ERROR },
                { ...received, id: 't', original: 'hidden', translated: 'translated' }],
            isOutputOnly: true, interviewMode, historyRef: { current: null }, uiLangCode: 'ko', t: ko,
            analyser: null, isMicOn: false, status: ConnectionStatus.DISCONNECTED, errorMessage: '',
            currentTurnText: '', editingItemId: null, editingField: 'both', editOriginalText: '', editTranslatedText: '',
            setEditingItemId: noop, setEditOriginalText: noop, setEditTranslatedText: noop, startEditing: noop,
            handleSaveEdit: noop, handleMergeWithAbove: noop, handleMergeWithBelow: noop, handleSplitItem: noop,
            copyToClipboard: noop, playTTS: noop, stopTTS: noop, connectToGemini: noop,
        }));
        expect(html.includes('>incoming<')).toBe(true);
        expect(html.includes('>failed<')).toBe(true);
        expect(html.includes('>local<')).toBe(false);
        expect(html.includes('>hidden<')).toBe(false);
        expect(html.includes('>translated<')).toBe(true);
    });
});

describe('마이크 제한은 켜기에만 적용한다', () => {
    test.each([ConnectionStatus.CONNECTED, ConnectionStatus.CONNECTING, ConnectionStatus.DISCONNECTED])(
        '제한 상태에서 버튼 동작: %s', status => {
            const noop = () => {};
            const html = renderToStaticMarkup(createElement(BottomControls, {
                isAutoPlay: false, setIsAutoPlay: noop, isScrollLocked: false, setIsScrollLocked: noop,
                status, toggleMic: noop, playAll: noop, setIsCameraOpen: noop,
                t: ko, micRestricted: true, handRaiseStatus: 'denied', isHost: false, uiLangCode: 'ko',
            }));
            const stopped = status === ConnectionStatus.DISCONNECTED;
            const title = stopped ? ko.screen.micRestricted : ko.screen.micOff;
            const button = html.match(/<button[^>]*>/g)?.find((tag: string) => tag.includes(`title="${title}"`));
            expect(button).toBeDefined();
            expect(button!.includes('disabled=')).toBe(stopped);
        },
    );
});

describe('수신 원문을 보내기 전 회원 확인', () => {
    test('제한이 없다는 응답과 등급 조회 실패는 일반 화면의 gate 값만 같다', () => {
        expect(CLOSED_MEMBERSHIP).toMatchObject({ gate: false, confirmed: false });
        expect(parseMembership({ gate: false })).toMatchObject({ gate: false, confirmed: true });
        for (const invalid of [null, {}, { gate: 0 }, { gate: 'false' }]) {
            expect(parseMembership(invalid)).toMatchObject({ gate: false, confirmed: false });
        }
    });

    test('로그인한 회원의 미확인·누락·모순된 등급은 확인으로 간주하지 않는다', () => {
        const member = { gate: true, signedIn: true };
        for (const invalid of [
            { ...member, access: 'unknown', tier: null }, { ...member, tier: 'plus' },
            { ...member, access: 'shared' }, { ...member, access: 'shared', tier: 'free' },
            { gate: true, access: 'shared', tier: 'pro' },
        ]) expect(parseMembership(invalid).confirmed).toBe(false);
        for (const tier of ['plus', 'pro', 'max', 'admin']) {
            expect(parseMembership({ ...member, access: 'shared', tier }).confirmed).toBe(true);
        }
        expect(parseMembership({ ...member, access: 'own_key', tier: 'free' })).toMatchObject({
            confirmed: true, access: 'own_key', gate: true, signedIn: true,
        });
    });
});

describe('공유방 수신 기록과 자동 대화 요약', () => {
    const session = (items: ConversationItem[]): ConversationSession => ({ id: 's', createdAt: 1, updatedAt: 2, items });

    test('수신한 원문만 있으면 저장 후에도 자동 요약 대상으로 고르지 않는다', () => {
        const storage = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            setItem: (key: string, value: string) => storage.set(key, value),
            getItem: (key: string) => storage.get(key) ?? null,
        });
        try {
            const saved = session([received, { ...local, original: '  ' }]);
            expect(saveSessions([saved]).ok).toBe(true);
            const [loaded] = loadSessions();
            expect(loaded).toEqual(saved);
            expect(needsSessionMetadata(loaded)).toBe(false);
            expect(makeSessionMetadataInput(loaded.items)).toBe('');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    test('섞인 대화는 직접 입력한 원문만 보내고 번역을 마친 수신 행도 기록에 남긴다', () => {
        const mixed = session([received, local, { ...received, id: 't', translated: 'translated' }]);
        const before = structuredClone(mixed);
        expect(needsSessionMetadata(mixed)).toBe(true);
        expect(makeSessionMetadataInput(mixed.items) === makeSessionMetadataInput([local])).toBe(true);
        expect(mixed).toEqual(before);
    });
});
