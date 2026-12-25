import { describe, expect, test } from 'vitest';
import {
    parseSummary,
    parseSummaryInline,
    parseSummaryApiError,
    summaryConversationKey,
    summaryPlainText,
} from '../../utils/summaryFormat';

describe('#151 summary formatter', () => {
    test('converts headings, bullet/numbered lists, bold and paragraphs', () => {
        const source = [
            '## 📝 요약',
            '- **첫째** 항목',
            '* 둘째 항목',
            '',
            '### 세부 내용',
            '1. 하나',
            '2) 둘',
            '',
            '마지막 문단 **강조** 포함',
        ].join('\n');
        const blocks = parseSummary(source);
        expect(blocks.map((block) => block.type)).toEqual([
            'heading',
            'unordered-list',
            'heading',
            'ordered-list',
            'paragraph',
        ]);
        expect(blocks[0]).toMatchObject({ type: 'heading', level: 2 });
        expect(blocks[2]).toMatchObject({ type: 'heading', level: 3 });
        expect(blocks[3]).toMatchObject({ type: 'ordered-list', start: 1 });
        const plain = summaryPlainText(blocks);
        expect(plain).toBe([
            '📝 요약',
            '',
            '• 첫째 항목',
            '• 둘째 항목',
            '',
            '세부 내용',
            '',
            '1. 하나',
            '2. 둘',
            '',
            '마지막 문단 강조 포함',
        ].join('\n'));
        expect(plain).not.toMatch(/[#*]|(^|\n)-\s/);
        expect(plain).not.toContain('**');
    });

    test('bold text is marked inline and delimiters are stripped', () => {
        const parts = parseSummaryInline('앞 **굵게** 뒤 __두번째__ *기울임* 끝');
        expect(parts.map((part) => part.text).join('')).toBe('앞 굵게 뒤 두번째 기울임 끝');
        expect(parts.filter((part) => part.bold).map((part) => part.text)).toEqual(['굵게', '두번째']);
        expect(parseSummaryInline('**닫히지 않은 굵게').map((part) => part.text).join('')).toBe('닫히지 않은 굵게');
    });

    test('legacy English headings and asterisk bullets still parse', () => {
        const legacy = [
            '## 📝 Summary',
            '* point one',
            '* point **two**',
            '',
            '## 💡 Key Topics',
            '- term A',
            '- term B',
        ].join('\n');
        const blocks = parseSummary(legacy);
        const headings = blocks.filter((block) => block.type === 'heading');
        expect(headings.map((block) => block.content.map((part) => part.text).join(''))).toEqual([
            '📝 Summary',
            '💡 Key Topics',
        ]);
        expect(blocks.filter((block) => block.type === 'unordered-list')).toHaveLength(2);
        const plain = summaryPlainText(blocks);
        expect(plain).toContain('📝 Summary');
        expect(plain).toContain('💡 Key Topics');
        expect(plain).toContain('• point two');
        expect(plain).not.toContain('##');
        expect(plain).not.toContain('*');
        expect(plain).not.toContain('- ');
    });

    test('HTML in the result stays literal text', () => {
        const source = '## <b>제목</b>\n<script>alert(1)</script> **굵게** <img src=x onerror=alert(1)>';
        const blocks = parseSummary(source);
        const plain = summaryPlainText(blocks);
        expect(plain).toContain('<b>제목</b>');
        expect(plain).toContain('<script>alert(1)</script>');
        expect(plain).toContain('굵게');
        expect(plain).toContain('<img src=x onerror=alert(1)>');
        const inline = parseSummaryInline('<i>기울임</i> **굵게**');
        expect(inline.map((part) => part.text).join('')).toBe('<i>기울임</i> 굵게');
        expect(inline.find((part) => part.bold)?.text).toBe('굵게');
    });

    test('empty and whitespace-only input yields no blocks and empty text', () => {
        expect(parseSummary('')).toEqual([]);
        expect(parseSummary('   \n\t\n  ')).toEqual([]);
        expect(parseSummary(undefined as unknown as string)).toEqual([]);
        expect(summaryPlainText([])).toBe('');
        expect(parseSummaryInline('')).toEqual([]);
    });

    test('horizontal rules are dropped and multi-line paragraphs join', () => {
        const blocks = parseSummary('첫 줄\n둘째 줄\n\n---\n\n다음 문단');
        expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'paragraph']);
        expect(summaryPlainText(blocks)).toBe('첫 줄 둘째 줄\n\n다음 문단');
    });

    test('conversation key changes with content, session or language', () => {
        const items = [{ original: 'Hello', translated: '안녕' }];
        const base = summaryConversationKey('s1', 'ko', items);
        expect(summaryConversationKey('s1', 'ko', [{ original: 'Hello', translated: '안녕' }])).toBe(base);
        expect(summaryConversationKey('s1', 'ko', [{ original: 'Hello!', translated: '안녕' }])).not.toBe(base);
        expect(summaryConversationKey('s1', 'ko', [{ original: 'Hello', translated: '안녕!' }])).not.toBe(base);
        expect(summaryConversationKey('s2', 'ko', items)).not.toBe(base);
        expect(summaryConversationKey('s1', 'en', items)).not.toBe(base);
    });

    test('parses server guidance from 429 API errors', () => {
        const error = new Error('API Error 429 Too Many Requests: AI 기능 사용량이 일시적으로 제한에 도달했습니다. 잠시 후 다시 시도해 주세요.');
        expect(parseSummaryApiError(error)).toEqual({
            status: 429,
            serverMessage: 'AI 기능 사용량이 일시적으로 제한에 도달했습니다. 잠시 후 다시 시도해 주세요.',
        });
        expect(parseSummaryApiError(new Error('API Error 500 Internal Server Error'))).toEqual({ status: 500, serverMessage: '' });
        expect(parseSummaryApiError(new Error('network failed'))).toEqual({ status: null, serverMessage: '' });
    });
});
