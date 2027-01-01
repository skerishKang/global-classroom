import { describe, expect, test } from 'vitest';
import { decideAfterEdit, RetranslateGate } from '../../utils/editRetranslate';

const base = {
    originalBefore: '오늘은 문법을 배웁니다.',
    translatedBefore: 'Hôm nay học ngữ pháp.',
    translationManual: false,
};

describe('#194 원문을 고치면 번역을 다시 한다', () => {
    test('번역은 그대로 두고 원문만 고치면 바로 다시 번역한다', () => {
        expect(decideAfterEdit({
            ...base,
            originalAfter: '오늘은 문법을 배웠습니다.',
            translatedAfter: base.translatedBefore,
        })).toBe('auto');
    });

    test('원문이 그대로면 번역하지 않는다', () => {
        expect(decideAfterEdit({
            ...base,
            originalAfter: base.originalBefore,
            translatedAfter: base.translatedBefore,
        })).toBe('none');
        // 번역만 고친 경우도 다시 번역하지 않는다.
        expect(decideAfterEdit({
            ...base,
            originalAfter: base.originalBefore,
            translatedAfter: 'Tôi đã tự sửa bản dịch.',
        })).toBe('none');
    });

    test('번역도 같이 고쳤으면 자동으로 다시 번역하지 않는다', () => {
        expect(decideAfterEdit({
            ...base,
            originalAfter: '오늘은 문법을 배웠습니다.',
            translatedAfter: 'Hôm nay học ngữ pháp xong.',
        })).toBe('manual');
    });

    test('전에 직접 고친 번역이 있으면 자동으로 바꾸지 않는다', () => {
        expect(decideAfterEdit({
            ...base,
            translationManual: true,
            originalAfter: '오늘은 문법을 배웠습니다.',
            translatedAfter: base.translatedBefore,
        })).toBe('manual');
    });

    test('번역 중에 또 고치면 마지막 것만 남는다', () => {
        const gate = new RetranslateGate();
        const first = gate.begin('row-1');
        const second = gate.begin('row-1');
        expect(gate.isCurrent('row-1', first)).toBe(false);
        expect(gate.isCurrent('row-1', second)).toBe(true);
        // 다른 줄의 번역은 서로 막지 않는다.
        const otherRow = gate.begin('row-2');
        expect(gate.isCurrent('row-2', otherRow)).toBe(true);
        expect(gate.isCurrent('row-1', second)).toBe(true);
        gate.finish('row-1', second);
        expect(gate.isCurrent('row-1', second)).toBe(false);
    });
});
