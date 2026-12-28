// /api/translate model selection: a caller-provided model is honoured only when
// it matches the server allowlist; every model is called at most once per
// request and the existing budget/key rules stay in place.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  generateContent: vi.fn(),
  groqCreate: vi.fn(),
  googleCtorOptions: [] as any[],
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  class GoogleGenAI {
    models = { generateContent: mocks.generateContent };
    constructor(options: any) {
      mocks.googleCtorOptions.push(options);
    }
  }
  return { ...actual, GoogleGenAI };
});

vi.mock('groq-sdk', () => ({
  default: class Groq {
    chat = { completions: { create: mocks.groqCreate } };
    constructor(_options: any) {}
  },
}));

vi.mock('../../netlify/functions/_translationBudget', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../netlify/functions/_translationBudget')>();
  return { ...actual, planAttempt: vi.fn(actual.planAttempt) };
});

import { DEFAULT_TRANSLATION_MODEL, TRANSLATION_MODELS } from '../../constants';
import { planAttempt } from '../../netlify/functions/_translationBudget';
import { GOOGLE_MODELS, GROQ_MODELS, handler } from '../../netlify/functions/translate';

const GROQ_ORDER = ['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'];
const GOOGLE_ORDER = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];
// The settings list keeps its own order; only the automatic server order changed.
const SCREEN_ORDER = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
const DEFAULT_ORDER = [...GROQ_ORDER, ...GOOGLE_ORDER];

const makeEvent = (body: unknown) => ({
  httpMethod: 'POST',
  headers: {} as Record<string, string>,
  body: JSON.stringify(body),
});

const parse = (response: any) => ({ statusCode: response.statusCode, json: JSON.parse(response.body || '{}') });

const httpError = (status: number, message: string) =>
  Object.assign(new Error(message), { status });

const groqOk = (translated: string) => ({
  choices: [{ message: { content: translated } }],
});

const request = { text: 'Hello there', from: 'English', to: 'French' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.googleCtorOptions.length = 0;
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.GROQ_API_KEY = 'test-groq-key';
  delete process.env.API_KEY;
  mocks.groqCreate.mockResolvedValue(groqOk('translated'));
  mocks.generateContent.mockResolvedValue({ text: 'translated' });
});

afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  vi.restoreAllMocks();
});

/** Make every provider fail while recording the calls in real execution order. */
function allProvidersFail() {
  const seen: string[] = [];
  mocks.groqCreate.mockImplementation((body: any) => {
    seen.push(body.model);
    return Promise.reject(httpError(503, 'down'));
  });
  mocks.generateContent.mockImplementation((body: any) => {
    seen.push(body.model);
    return Promise.reject(httpError(503, 'down'));
  });
  return seen;
}

describe('screen and server model lists', () => {
  test('the screen list matches both server allowlists, with auto first', () => {
    expect([...TRANSLATION_MODELS.map((model) => model.id)].sort()).toEqual([
      'auto',
      ...GROQ_MODELS.map((route) => route.id),
      ...GOOGLE_MODELS,
    ].sort());
    expect(TRANSLATION_MODELS.map((model) => model.id)).toEqual(['auto', ...SCREEN_ORDER]);
    expect(DEFAULT_TRANSLATION_MODEL).toBe('auto');
  });

  test('every entry keeps only an id and a name', () => {
    for (const model of TRANSLATION_MODELS) {
      expect(Object.keys(model).sort()).toEqual(['id', 'name']);
    }
  });
});

describe('default order when no valid model is chosen', () => {
  test.each([
    ['auto', { model: 'auto' }],
    ['missing', {}],
    ['old gemini-2.5-flash', { model: 'gemini-2.5-flash' }],
    ['old gemini-2.5-flash-lite', { model: 'gemini-2.5-flash-lite' }],
    ['old gemini-2.0-flash', { model: 'gemini-2.0-flash' }],
    ['unknown', { model: 'not-a-real-model' }],
    ['non-string', { model: 123 }],
  ])('%s keeps the existing order', async (_label, extra) => {
    const seen = allProvidersFail();
    const res = parse(await handler(makeEvent({ ...request, ...extra })));
    expect(res.statusCode).toBe(500);
    expect(seen).toEqual(DEFAULT_ORDER);
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe('chosen Groq model', () => {
  test('runs first, then the rest of Groq, then Google', async () => {
    const seen = allProvidersFail();
    const res = parse(await handler(makeEvent({ ...request, model: 'qwen/qwen3.8-27b' })));
    expect(res.statusCode).toBe(500);
    expect(seen).toEqual([
      'qwen/qwen3.8-27b',
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      ...GOOGLE_ORDER,
    ]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  test('the middle Groq route also moves to the front without duplicating itself', async () => {
    const seen = allProvidersFail();
    await handler(makeEvent({ ...request, model: 'openai/gpt-oss-120b' }));
    expect(seen).toEqual([
      'openai/gpt-oss-120b',
      'qwen/qwen3.8-27b',
      'openai/gpt-oss-20b',
      ...GOOGLE_ORDER,
    ]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  test('when the chosen Groq model fails the next Groq route serves it', async () => {
    const seen: string[] = [];
    mocks.groqCreate.mockImplementation((body: any) => {
      seen.push(body.model);
      if (body.model === 'qwen/qwen3.8-27b') return Promise.reject(httpError(429, 'quota'));
      return Promise.resolve(groqOk('translated'));
    });
    const res = parse(await handler(makeEvent({ ...request, model: 'qwen/qwen3.8-27b' })));
    expect(res.statusCode).toBe(200);
    expect(res.json).toMatchObject({ provider: 'groq', model: 'openai/gpt-oss-120b' });
    expect(seen).toEqual(['qwen/qwen3.8-27b', 'openai/gpt-oss-120b']);
    expect(mocks.generateContent).not.toHaveBeenCalled();
  });
});

describe('chosen Google model', () => {
  test('is tried once first, then Groq, then the remaining Google model', async () => {
    const seen = allProvidersFail();
    const res = parse(await handler(makeEvent({ ...request, model: 'gemini-3.1-flash-lite' })));
    expect(res.statusCode).toBe(500);
    expect(seen).toEqual([
      'gemini-3.1-flash-lite',
      ...GROQ_ORDER,
      'gemini-3.5-flash-lite',
    ]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  test('choosing the primary Google model keeps the remaining Google model last', async () => {
    const seen = allProvidersFail();
    await handler(makeEvent({ ...request, model: 'gemini-3.5-flash-lite' }));
    expect(seen).toEqual([
      'gemini-3.5-flash-lite',
      ...GROQ_ORDER,
      'gemini-3.1-flash-lite',
    ]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  test('when the chosen Google model fails the next Groq route serves it', async () => {
    const seen: string[] = [];
    mocks.generateContent.mockImplementation((body: any) => {
      seen.push(body.model);
      return Promise.reject(httpError(503, 'down'));
    });
    mocks.groqCreate.mockImplementation((body: any) => {
      seen.push(body.model);
      return Promise.resolve(groqOk('translated'));
    });
    const res = parse(await handler(makeEvent({ ...request, model: 'gemini-3.1-flash-lite' })));
    expect(res.statusCode).toBe(200);
    expect(res.json).toMatchObject({ provider: 'groq', model: 'qwen/qwen3.8-27b' });
    expect(seen).toEqual(['gemini-3.1-flash-lite', 'qwen/qwen3.8-27b']);
  });

  test('when Groq also fails the remaining Google model serves it', async () => {
    const seen: string[] = [];
    mocks.groqCreate.mockImplementation((body: any) => {
      seen.push(body.model);
      return Promise.reject(httpError(503, 'down'));
    });
    mocks.generateContent.mockImplementation((body: any) => {
      seen.push(body.model);
      if (body.model === 'gemini-3.1-flash-lite') return Promise.reject(httpError(503, 'down'));
      return Promise.resolve({ text: 'translated' });
    });
    const res = parse(await handler(makeEvent({ ...request, model: 'gemini-3.1-flash-lite' })));
    expect(res.statusCode).toBe(200);
    expect(res.json).toMatchObject({ provider: 'google', model: 'gemini-3.5-flash-lite' });
    expect(seen).toEqual([
      'gemini-3.1-flash-lite',
      ...GROQ_ORDER,
      'gemini-3.5-flash-lite',
    ]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  test('the first chosen Google attempt is planned with one Google candidate remaining', async () => {
    const planAttemptMock = vi.mocked(planAttempt);
    allProvidersFail();
    await handler(makeEvent({ ...request, model: 'gemini-3.1-flash-lite' }));

    expect(planAttemptMock).toHaveBeenCalledWith({
      provider: 'google',
      elapsedMs: expect.any(Number),
      googleCandidatesRemaining: 1,
    });
    const googlePlans = planAttemptMock.mock.calls.filter(([input]) => input.provider === 'google');
    expect(googlePlans.every(([input]) => input.googleCandidatesRemaining === 1)).toBe(true);
    const groqPlans = planAttemptMock.mock.calls.filter(([input]) => input.provider === 'groq');
    expect(groqPlans.length).toBe(GROQ_ORDER.length);
    expect(groqPlans.every(([input]) => input.googleCandidatesRemaining === 1)).toBe(true);
  });

  test('the default path keeps the existing per-attempt candidate counts', async () => {
    const planAttemptMock = vi.mocked(planAttempt);
    allProvidersFail();
    await handler(makeEvent(request));

    const groqPlans = planAttemptMock.mock.calls.filter(([input]) => input.provider === 'groq');
    expect(groqPlans.every(([input]) => input.googleCandidatesRemaining === 2)).toBe(true);
    const googlePlans = planAttemptMock.mock.calls.filter(([input]) => input.provider === 'google');
    expect(googlePlans.map(([input]) => input.googleCandidatesRemaining)).toEqual([2, 1]);
  });
});

describe('a single provider key', () => {
  test('Groq only: Google choices and fallbacks never run', async () => {
    delete process.env.GEMINI_API_KEY;

    let seen = allProvidersFail();
    await handler(makeEvent(request));
    expect(seen).toEqual(GROQ_ORDER);
    expect(mocks.generateContent).not.toHaveBeenCalled();

    seen = allProvidersFail();
    await handler(makeEvent({ ...request, model: 'gemini-3.1-flash-lite' }));
    expect(seen).toEqual(GROQ_ORDER);
    expect(mocks.generateContent).not.toHaveBeenCalled();

    seen = allProvidersFail();
    await handler(makeEvent({ ...request, model: 'qwen/qwen3.8-27b' }));
    expect(seen).toEqual(['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
  });

  test('Gemini only: Groq choices and auto use the Google order, and a Google choice runs first', async () => {
    delete process.env.GROQ_API_KEY;

    let seen = allProvidersFail();
    await handler(makeEvent(request));
    expect(seen).toEqual(GOOGLE_ORDER);
    expect(mocks.groqCreate).not.toHaveBeenCalled();

    seen = allProvidersFail();
    await handler(makeEvent({ ...request, model: 'qwen/qwen3.8-27b' }));
    expect(seen).toEqual(GOOGLE_ORDER);
    expect(mocks.groqCreate).not.toHaveBeenCalled();

    seen = allProvidersFail();
    await handler(makeEvent({ ...request, model: 'gemini-3.1-flash-lite' }));
    expect(seen).toEqual(['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite']);
    expect(mocks.groqCreate).not.toHaveBeenCalled();
  });
});
