import { beforeEach, describe, expect, test } from 'vitest';
import { rememberPendingRoom, takePendingRoom } from '../../utils/pendingRoom';

function memoryStorage(): Storage {
    const map = new Map<string, string>();
    return {
        get length() { return map.size; },
        clear: () => map.clear(),
        getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
        key: (index: number) => [...map.keys()][index] ?? null,
        removeItem: (key: string) => { map.delete(key); },
        setItem: (key: string, value: string) => { map.set(key, String(value)); },
    };
}

describe('#194 손님이 로그인하고 돌아오면 방 번호를 채워 둔다', () => {
    beforeEach(() => {
        (globalThis as any).sessionStorage = memoryStorage();
    });

    test('같은 탭에서 한 번만 쓰고 지운다', () => {
        rememberPendingRoom('123456');
        expect(takePendingRoom()).toBe('123456');
        expect(takePendingRoom()).toBeNull();
    });

    test('방 번호 모양이 아니면 버린다', () => {
        sessionStorage.setItem('gc_live_pending_room', 'abc');
        expect(takePendingRoom()).toBeNull();
        rememberPendingRoom('12');
        expect(takePendingRoom()).toBeNull();
    });

    test('저장소를 쓸 수 없어도 앱을 멈추지 않는다', () => {
        (globalThis as any).sessionStorage = {
            getItem: () => { throw new Error('blocked'); },
            setItem: () => { throw new Error('blocked'); },
            removeItem: () => { throw new Error('blocked'); },
        };
        expect(() => rememberPendingRoom('123456')).not.toThrow();
        expect(takePendingRoom()).toBeNull();
    });
});
