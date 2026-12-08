import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
    DEVICE_ID_HEADER,
    TRIAL_DEVICE_LIMIT,
    TRIAL_SESSION_HEADER,
    TRIAL_SESSION_LIMIT,
    enforceAiUsageGate,
    limitsOpen,
    resetRateLimitsForTests,
    resetTrialCountersForTests,
} from '../../netlify/functions/_rateLimit';

const DEVICE = 'device-token-abcdef01';
const SESSION = 'session-token-12345678';
const ENDPOINT = 'test';
const GENEROUS_RULE = { burstLimit: 500, perMinuteLimit: 500 };

const trialEvent = (overrides: Record<string, string> = {}) => ({
    headers: {
        [DEVICE_ID_HEADER]: DEVICE,
        [TRIAL_SESSION_HEADER]: SESSION,
        ...overrides,
    },
});
const gate = (eventLike: any, rule = GENEROUS_RULE) =>
    enforceAiUsageGate(eventLike, rule, ENDPOINT);

const ORIGINAL = process.env.GC_LIMITS_OPEN;

beforeEach(() => {
    resetTrialCountersForTests();
    resetRateLimitsForTests();
    vi.restoreAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
    if (ORIGINAL === undefined) {
        delete process.env.GC_LIMITS_OPEN;
    } else {
        process.env.GC_LIMITS_OPEN = ORIGINAL;
    }
    resetTrialCountersForTests();
    resetRateLimitsForTests();
});

describe('GC_LIMITS_OPEN 사용 한도 임시 해제 스위치', () => {
    test("정확히 '1'일 때만 켜진다", () => {
        process.env.GC_LIMITS_OPEN = '1';
        expect(limitsOpen()).toBe(true);
        for (const value of ['true', '0', '']) {
            process.env.GC_LIMITS_OPEN = value;
            expect(limitsOpen()).toBe(false);
        }
        delete process.env.GC_LIMITS_OPEN;
        expect(limitsOpen()).toBe(false);
    });

    test("켜지면 기기 누적·세션 한도를 넘겨도 모두 통과한다", async () => {
        process.env.GC_LIMITS_OPEN = '1';
        const calls = TRIAL_DEVICE_LIMIT + TRIAL_SESSION_LIMIT + 5;
        for (let i = 0; i < calls; i += 1) {
            const result = await gate(trialEvent());
            expect(result.blocked).toBeNull();
            expect(result.headers).toEqual({});
            expect(result.trial).toBeNull();
        }
    });

    test("켜지면 버스트·분당 한도도 건너뜀한다", async () => {
        process.env.GC_LIMITS_OPEN = '1';
        const rule = { burstLimit: 3, perMinuteLimit: 3 };
        for (let i = 0; i < 10; i += 1) {
            expect((await gate(trialEvent(), rule)).blocked).toBeNull();
        }
        // 스위치를 끄면 같은 버킷이 다시 막힌다 — 켜진 동안 계수하지 않았다.
        delete process.env.GC_LIMITS_OPEN;
        expect((await gate(trialEvent(), rule)).blocked).toBeNull();
    });

    test("켜진 인스턴스에서는 limits_open 로그가 처음 한 번만 남는다", async () => {
        process.env.GC_LIMITS_OPEN = '1';
        await gate(trialEvent());
        await gate(trialEvent());
        await gate(trialEvent());
        const lines = (console.info as any).mock.calls
            .map((call: any[]) => String(call[0]));
        expect(lines).toEqual(['limits_open']);
    });

    test("꺼진 값에서는 지금처럼 막힌다", async () => {
        for (const value of ['true', '0', '']) {
            resetTrialCountersForTests();
            resetRateLimitsForTests();
            process.env.GC_LIMITS_OPEN = value;
            for (let i = 0; i < TRIAL_SESSION_LIMIT; i += 1) {
                expect((await gate(trialEvent())).blocked).toBeNull();
            }
            const blocked = await gate(trialEvent());
            expect(blocked.blocked?.statusCode).toBe(429);
            expect(JSON.parse(blocked.blocked!.body).reason).toBe('session_limit');
        }
    });
});
