// /api/translate gets one more try after 502 or a dropped connection (fetch TypeError).
// Everything else (other statuses, other paths, cancellations) stays single-shot.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const reactState = vi.hoisted(() => {
  let index = 0;
  const refs: Array<{ current: unknown }> = [];
  return {
    useRef<T>(initial: T) {
      const i = index++;
      if (!(i in refs)) refs[i] = { current: initial };
      return refs[i] as { current: T };
    },
    useCallback<T>(fn: T) { index++; return fn; },
    rewind() { index = 0; },
    reset() { index = 0; refs.length = 0; },
  };
});

vi.mock('react', () => ({
  default: {},
  useRef: reactState.useRef,
  useCallback: reactState.useCallback,
  useState: (initial: unknown) => [initial, () => {}],
}));

const apiKeyMock = vi.hoisted(() => ({
  bumpTrialCount: vi.fn(() => 1),
  isTrialCall: vi.fn(() => false),
}));

vi.mock('../../utils/apiKey', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    bumpTrialCount: apiKeyMock.bumpTrialCount,
    isTrialCall: apiKeyMock.isTrialCall,
  };
});

import { useTranslationService } from '../../hooks/useTranslationService';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});

type Scripted =
  | { status: number; body?: unknown }
  | { throw: unknown };

let script: Scripted[] = [];
let calls: Array<{ url: string; body: any }> = [];

beforeEach(() => {
  calls = [];
  script = [];
  apiKeyMock.bumpTrialCount.mockClear();
  apiKeyMock.isTrialCall.mockReturnValue(false);
  vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
    const next = script.shift() ?? { status: 200, body: { translated: 'ok' } };
    if ('throw' in next) throw next.throw;
    return json(next.body ?? {}, next.status);
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  reactState.reset();
});

function makeHook() {
  reactState.reset();
  let history: any[] = [{ id: 'c1', original: 'hello', translated: '', isTranslating: true, timestamp: 1 }];
  const quotas: string[] = [];
  const setHistory = (updater: any) => { history = typeof updater === 'function' ? updater(history) : updater; };
  reactState.rewind();
  const hook = useTranslationService({
    settings: { userApiKey: '', userGroqApiKey: '' } as any,
    history,
    setHistory,
    isAutoPlay: false,
    playTTS: () => {},
    MODEL_TRANSLATE: 'auto',
    onQuotaExhausted: (limit: string) => quotas.push(limit),
  });
  return { hook, history: () => history, quotas };
}

const FROM = { code: 'en', name: 'English', flag: '' } as any;
const TO = { code: 'ko', name: 'Korean', flag: '' } as any;

describe('translate retries once when interrupted', () => {
  test('502 then 200: the translation shows and two requests were made', async () => {
    script = [{ status: 502, body: { error: 'upstream' } }, { status: 200, body: { translated: '안녕' } }];
    const { hook, history } = makeHook();
    await hook.translateText('hello', 'c1', FROM, TO);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.url === '/api/translate')).toBe(true);
    expect(history()[0].translated).toBe('안녕');
    expect(history()[0].isTranslating).toBe(false);
  });

  test('502 twice: 번역 오류 and exactly two requests', async () => {
    script = [{ status: 502, body: {} }, { status: 502, body: {} }];
    const { hook, history } = makeHook();
    await hook.translateText('hello', 'c1', FROM, TO);
    expect(calls).toHaveLength(2);
    expect(history()[0].translated).toBe('번역 오류');
  });

  test('a dropped connection (fetch TypeError) then 200: the translation shows', async () => {
    script = [{ throw: new TypeError('Failed to fetch') }, { status: 200, body: { translated: '안녕' } }];
    const { hook, history } = makeHook();
    await hook.translateText('hello', 'c1', FROM, TO);
    expect(calls).toHaveLength(2);
    expect(history()[0].translated).toBe('안녕');
  });

  test('a dropped connection twice leaves 번역 오류', async () => {
    script = [
      { throw: new TypeError('Failed to fetch') },
      { throw: new TypeError('Failed to fetch') },
    ];
    const { hook, history } = makeHook();
    await hook.translateText('hello', 'c1', FROM, TO);
    expect(calls).toHaveLength(2);
    expect(history()[0].translated).toBe('번역 오류');
  });

  test.each([400, 401, 413, 429, 500, 503, 504])('%i is not retried and keeps its own notice', async (status) => {
    script = [{ status, body: { error: 'x' } }];
    const { hook, history, quotas } = makeHook();
    await hook.translateText('hello', 'c1', FROM, TO);
    expect(calls).toHaveLength(1);
    expect(history()[0].translated).toBe('번역 오류');
    if (status === 429) expect(quotas).toContain('rate');
  });

  test('a cancelled request is not retried', async () => {
    const controller = new AbortController();
    controller.abort();
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    script = [{ throw: abort }];
    const { hook, history } = makeHook();
    await hook.translateText('hello', 'c1', FROM, TO);
    expect(calls).toHaveLength(1);
    expect(history()[0].translated).toBe('번역 오류');
  });

  test('other endpoints are never retried on 502', async () => {
    script = [{ status: 502, body: {} }];
    const { hook } = makeHook();
    await expect(hook.postApi('detect-language', { text: 'hello' })).rejects.toBeTruthy();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/detect-language');
  });

  test('a 502 on one target leaves the other target translated', async () => {
    const perTarget: Record<string, number> = {};
    vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
      const body = JSON.parse(String(init?.body || '{}'));
      calls.push({ url: String(url), body });
      perTarget[body.to] = (perTarget[body.to] || 0) + 1;
      if (body.to.startsWith('한국어') && perTarget[body.to] === 1) return json({ error: 'upstream' }, 502);
      return json({ translated: body.to.startsWith('한국어') ? '안녕' : 'こんにちは' });
    }));

    const { hook, history, quotas } = makeHook();
    await hook.translateToTargets(
      'hello', 'c1', FROM,
      { targets: ['ko', 'ja'] } as any,
    );
    const item = history()[0];
    expect(item.translations.ko.text).toBe('안녕');
    expect(item.translations.ja.text).toBe('こんにちは');
    expect(quotas).toEqual([]);
  });

  test('the trial counter is bumped once even when the request was retried', async () => {
    apiKeyMock.isTrialCall.mockReturnValue(true);
    script = [{ status: 502, body: {} }, { status: 200, body: { translated: '안녕' } }];
    const { hook } = makeHook();
    await hook.translateText('hello', 'c1', FROM, TO);
    expect(calls).toHaveLength(2);
    expect(apiKeyMock.bumpTrialCount).toHaveBeenCalledTimes(1);
  });
});
