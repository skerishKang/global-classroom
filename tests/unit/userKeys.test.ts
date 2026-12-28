import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  generateContent: vi.fn(),
  authTokensCreate: vi.fn(),
  googleCtorKeys: [] as string[],
  googleCtorTimeouts: [] as Array<number | undefined>,
  groqCreate: vi.fn(),
  groqCtorKeys: [] as string[],
  fetchCalls: [] as Array<{ url: string; auth: string; model: string }>,
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  class GoogleGenAI {
    models = { generateContent: mocks.generateContent };
    authTokens = { create: mocks.authTokensCreate };
    constructor(options: any) {
      mocks.googleCtorKeys.push(options?.apiKey || '');
      mocks.googleCtorTimeouts.push(options?.httpOptions?.timeout);
    }
  }
  return { ...actual, GoogleGenAI };
});

vi.mock('groq-sdk', () => ({
  default: class Groq {
    chat = { completions: { create: mocks.groqCreate } };
    constructor(options: any) {
      mocks.groqCtorKeys.push(options?.apiKey || '');
    }
  },
}));

import { handler as translateHandler } from '../../netlify/functions/translate';
import { handler as interviewAnswerHandler } from '../../netlify/functions/interview-answer';
import { handler as visionHandler } from '../../netlify/functions/vision';
import { handler as summarizeHandler } from '../../netlify/functions/summarize';
import { handler as sessionMetadataHandler } from '../../netlify/functions/session-metadata';
import { handler as detectLanguageHandler } from '../../netlify/functions/detect-language';
import { handler as ttsHandler } from '../../netlify/functions/tts';
import { handler as liveTokenHandler } from '../../netlify/functions/live-token';
import transcribeHandler from '../../netlify/functions/transcribe.mts';
import { resetRateLimitsForTests, resetTrialCountersForTests } from '../../netlify/functions/_rateLimit';
import { redactSecrets } from '../../netlify/functions/_aiGuards';

const SERVER_GEMINI = 'AIzaServerGeminiFake0000000001';
const SERVER_LEGACY = 'AIzaServerLegacyFake0000000001';
const SERVER_GROQ = 'gsk_server_secret_key_000001';
const PERSONAL_GEMINI = 'AIzaPersonalGeminiFake00000001';
const PERSONAL_GROQ = 'gsk_personal_secret_key_000002';
const BROWSER_GROQ_IGNORED = 'gsk_browser_ignored_key_000003';

const PERSONAL_HEADERS = {
  'x-user-api-key': PERSONAL_GEMINI,
  'x-user-groq-key': PERSONAL_GROQ,
};

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00]).toString('base64');
const AUDIO_URL = `data:audio/wav;base64,${Buffer.from('fake-audio').toString('base64')}`;

const postEvent = (body: unknown, headers: Record<string, string> = {}) => ({
  httpMethod: 'POST',
  headers,
  body: JSON.stringify(body),
});

const asResult = (response: any) => ({ status: response.statusCode, body: response.body || '' });

let fetchOk = true;
const fetchSpy = vi.fn(async (url: any, init: any) => {
  const headers = init?.headers || {};
  const auth = String(headers.Authorization || headers.authorization || '');
  let model = '';
  try {
    if (init?.body && typeof init.body.get === 'function') model = String(init.body.get('model') || '');
  } catch { /* not form data */ }
  mocks.fetchCalls.push({ url: String(url), auth, model });
  if (!fetchOk) {
    return new Response(JSON.stringify({ error: { message: 'stt upstream down' } }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    });
  }
  return new Response(JSON.stringify({ text: 'transcript' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
});

function providersSucceed() {
  fetchOk = true;
  mocks.generateContent.mockImplementation(async (req: any) => {
    const prompt = (req?.contents?.[0]?.parts || [])
      .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
      .join('\n');
    if (req?.config?.responseModalities) {
      return { candidates: [{ content: { parts: [{ inlineData: { data: 'AAAA' } }] } }] };
    }
    if (prompt.includes('Detect the language')) {
      return { text: JSON.stringify({ code: 'en', confidence: 0.9 }) };
    }
    if (prompt.includes('LIVE SPOKEN INTERVIEW CUE')) {
      return { text: JSON.stringify({ shouldAnswer: true, answer: 'ok' }) };
    }
    if (prompt.includes('Analyze the text in this image')) {
      return { text: JSON.stringify({ originalText: 'a', translatedText: 'b' }) };
    }
    if (prompt.includes('Please analyze and summarize')) {
      return { text: 'summary' };
    }
    if (prompt.includes('descriptive library listing')) {
      return { text: JSON.stringify({ title: 't', summary: 's' }) };
    }
    if (prompt.includes('Translate the following text')) {
      return { text: 'translated' };
    }
    return { text: 'ok' };
  });
  mocks.groqCreate.mockImplementation(async (req: any) => {
    const content = req?.messages?.[0]?.content;
    const prompt = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((part: any) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
        : '';
    if (prompt.includes('LIVE SPOKEN INTERVIEW CUE')) {
      return { choices: [{ message: { content: JSON.stringify({ shouldAnswer: true, answer: 'ok' }) } }] };
    }
    if (prompt.includes('Analyze the text in this image')) {
      return { choices: [{ message: { content: JSON.stringify({ originalText: 'a', translatedText: 'b' }) } }] };
    }
    if (prompt.includes('descriptive library listing')) {
      return { choices: [{ message: { content: JSON.stringify({ title: 't', summary: 's' }) } }] };
    }
    return { choices: [{ message: { content: prompt.includes('summarize') ? 'summary' : 'translated' } }] };
  });
  mocks.authTokensCreate.mockResolvedValue({ name: 'auth_tokens/test' });
}

function providersFail() {
  fetchOk = false;
  mocks.generateContent.mockRejectedValue(new Error('google provider down'));
  mocks.groqCreate.mockRejectedValue(new Error('groq provider down'));
  mocks.authTokensCreate.mockRejectedValue(new Error('token provider down'));
}

const runners: Record<string, (headers: Record<string, string>) => Promise<{ status: number; body: string }>> = {
  translate: async (headers) => asResult(await translateHandler(postEvent(
    { text: 'Hello', from: 'English', to: 'French' }, headers,
  ))),
  'interview-answer': async (headers) => asResult(await interviewAnswerHandler(postEvent(
    { text: 'Explain GC.', answerLanguage: 'en' }, headers,
  ))),
  vision: async (headers) => asResult(await visionHandler(postEvent(
    { base64Image: JPG, langA: 'ko', langB: 'en' }, headers,
  ))),
  summarize: async (headers) => asResult(await summarizeHandler(postEvent(
    { history: 'hello there', lang: 'ko' }, headers,
  ))),
  'session-metadata': async (headers) => asResult(await sessionMetadataHandler(postEvent(
    { history: 'hello there' }, headers,
  ))),
  'detect-language': async (headers) => asResult(await detectLanguageHandler(postEvent(
    { text: 'hello' }, headers,
  ))),
  tts: async (headers) => asResult(await ttsHandler(postEvent(
    { text: 'hello', voiceName: 'Kore' }, headers,
  ))),
  'live-token': async (headers) => asResult(await liveTokenHandler(postEvent(
    { model: 'gemini-3.5-transcribe-live' }, headers,
  ))),
  transcribe: async (headers) => {
    const response = await transcribeHandler(new Request('http://localhost/api/transcribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ audioDataUrl: AUDIO_URL, language: 'ko' }),
    }));
    return { status: response.status, body: await response.text() };
  },
};

const FUNCTION_NAMES = Object.keys(runners);

function capturedKeys(): string[] {
  return [
    ...mocks.googleCtorKeys,
    ...mocks.groqCtorKeys,
    ...mocks.fetchCalls.map((call) => call.auth.replace(/^Bearer\s+/i, '')),
  ].filter(Boolean);
}

function allCapturedData(response: { status: number; body: string }): string {
  return JSON.stringify({
    googleCalls: mocks.generateContent.mock.calls,
    groqCalls: mocks.groqCreate.mock.calls,
    tokenCalls: mocks.authTokensCreate.mock.calls,
    fetchCalls: mocks.fetchCalls,
    googleKeys: mocks.googleCtorKeys,
    groqKeys: mocks.groqCtorKeys,
    status: response.status,
    body: response.body,
  });
}

let consoleLines: string[] = [];

beforeEach(() => {
  resetRateLimitsForTests();
  resetTrialCountersForTests();
  mocks.generateContent.mockReset();
  mocks.authTokensCreate.mockReset();
  mocks.groqCreate.mockReset();
  mocks.googleCtorKeys.length = 0;
  mocks.googleCtorTimeouts.length = 0;
  mocks.groqCtorKeys.length = 0;
  mocks.fetchCalls.length = 0;
  fetchSpy.mockClear();
  consoleLines = [];
  vi.spyOn(console, 'info').mockImplementation((...args) => { consoleLines.push(args.map(String).join(' ')); });
  vi.spyOn(console, 'warn').mockImplementation((...args) => { consoleLines.push(args.map(String).join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...args) => { consoleLines.push(args.map(String).join(' ')); });
  vi.stubGlobal('fetch', fetchSpy);
  process.env.GEMINI_API_KEY = SERVER_GEMINI;
  process.env.API_KEY = SERVER_LEGACY;
  process.env.GROQ_API_KEY = SERVER_GROQ;
  delete process.env.GEMINI_API_KEY_ACCOUNT_1;
  delete process.env.GEMINI_API_KEY_ACCOUNT_2;
  delete process.env.GC_LIMITS_OPEN;
  (globalThis as Record<string, unknown>).Netlify = {
    env: { get: (name: string) => process.env[name] },
  };
  providersSucceed();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (globalThis as Record<string, unknown>).Netlify;
});

describe('personal-key requests never use server keys', () => {
  test.each(FUNCTION_NAMES)('%s: success uses only personal keys', async (name) => {
    const response = await runners[name](PERSONAL_HEADERS);
    expect(response.status).toBe(200);
    const keys = capturedKeys();
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect([PERSONAL_GEMINI, PERSONAL_GROQ], name).toContain(key);
    }
    const data = allCapturedData(response);
    for (const serverKey of [SERVER_GEMINI, SERVER_LEGACY, SERVER_GROQ]) {
      expect(data, `${name} server key`).not.toContain(serverKey);
    }
    for (const personalKey of [PERSONAL_GEMINI, PERSONAL_GROQ]) {
      expect(response.body, `${name} response key`).not.toContain(personalKey);
      expect(consoleLines.join('\n'), `${name} log key`).not.toContain(personalKey);
    }
  });

  test.each(FUNCTION_NAMES)('%s: all personal providers failing never falls back to server keys', async (name) => {
    providersFail();
    const response = await runners[name](PERSONAL_HEADERS);
    expect(response.status, name).toBeGreaterThanOrEqual(400);
    const keys = capturedKeys();
    expect(keys.length, name).toBeGreaterThan(0);
    for (const key of keys) {
      expect([PERSONAL_GEMINI, PERSONAL_GROQ], name).toContain(key);
    }
    const data = allCapturedData(response);
    for (const serverKey of [SERVER_GEMINI, SERVER_LEGACY, SERVER_GROQ]) {
      expect(data, `${name} server key`).not.toContain(serverKey);
    }
    const logsAndBody = `${response.body}\n${consoleLines.join('\n')}`;
    for (const key of [PERSONAL_GEMINI, PERSONAL_GROQ, SERVER_GEMINI, SERVER_LEGACY, SERVER_GROQ]) {
      expect(logsAndBody, `${name} leak`).not.toContain(key);
    }
  });
});

describe('optional Groq key on personal requests', () => {
  test.each(['translate', 'interview-answer'])('%s: personal Groq key is used and server Groq is not', async (name) => {
    const response = await runners[name](PERSONAL_HEADERS);
    expect(response.status).toBe(200);
    expect(mocks.groqCtorKeys).toEqual([PERSONAL_GROQ]);
    expect(mocks.googleCtorKeys).toEqual([]);
  });

  test.each(['vision', 'summarize', 'session-metadata'])('%s: falls through to personal Groq with the personal Groq key', async (name) => {
    mocks.generateContent.mockRejectedValue(new Error('google down'));
    const response = await runners[name](PERSONAL_HEADERS);
    expect(response.status).toBe(200);
    expect(mocks.groqCtorKeys).toEqual([PERSONAL_GROQ]);
    expect(mocks.googleCtorKeys.every((key) => key === PERSONAL_GEMINI)).toBe(true);
    expect(allCapturedData(response)).not.toContain(SERVER_GROQ);
  });

  test('transcribe uses the personal Groq key in the Authorization header', async () => {
    const response = await runners.transcribe(PERSONAL_HEADERS);
    expect(response.status).toBe(200);
    expect(mocks.fetchCalls.length).toBeGreaterThan(0);
    expect(mocks.fetchCalls.every((call) => call.auth === `Bearer ${PERSONAL_GROQ}`)).toBe(true);
    expect(allCapturedData(response)).not.toContain(SERVER_GROQ);
  });

  test.each(['translate', 'interview-answer'])('%s: personal Gemini only skips Groq and uses Gemini', async (name) => {
    const response = await runners[name]({ 'x-user-api-key': PERSONAL_GEMINI });
    expect(response.status).toBe(200);
    expect(mocks.groqCreate).not.toHaveBeenCalled();
    expect(mocks.groqCtorKeys).toEqual([]);
    expect(mocks.googleCtorKeys).toEqual([PERSONAL_GEMINI]);
    if (name === 'translate') expect(JSON.parse(response.body)).toMatchObject({ provider: 'google' });
    else expect(JSON.parse(response.body)).toMatchObject({ shouldAnswer: true, answer: 'ok' });
  });

  test.each(['vision', 'summarize', 'session-metadata'])('%s: personal Gemini only never calls Groq even after Gemini fails', async (name) => {
    mocks.generateContent.mockRejectedValue(new Error('google down'));
    const response = await runners[name]({ 'x-user-api-key': PERSONAL_GEMINI });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mocks.groqCreate).not.toHaveBeenCalled();
    expect(mocks.groqCtorKeys).toEqual([]);
    expect(allCapturedData(response)).not.toContain(SERVER_GROQ);
  });

  test('transcribe: personal Gemini only without a Groq key returns the same 500 and makes no outbound call', async () => {
    const response = await runners.transcribe({ 'x-user-api-key': PERSONAL_GEMINI });
    expect(response.status).toBe(500);
    expect(JSON.parse(response.body)).toEqual({ error: 'GROQ_API_KEY가 설정되지 않았습니다.' });
    expect(mocks.fetchCalls).toEqual([]);
  });

  test.each(FUNCTION_NAMES)('%s: a browser Groq key without a personal Gemini key is ignored (shared server keys)', async (name) => {
    if (name === 'vision' || name === 'summarize' || name === 'session-metadata') {
      mocks.generateContent.mockRejectedValue(new Error('google down'));
    }
    const response = await runners[name]({ 'x-user-groq-key': BROWSER_GROQ_IGNORED });
    expect(response.status).toBe(200);
    const keys = capturedKeys();
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect([SERVER_GEMINI, SERVER_LEGACY, SERVER_GROQ], name).toContain(key);
      expect(key).not.toBe(BROWSER_GROQ_IGNORED);
    }
    expect(allCapturedData(response)).not.toContain(BROWSER_GROQ_IGNORED);
  });
});

describe('keyless requests keep the existing model order', () => {
  test('translate: Groq pool then Google pool', async () => {
    providersFail();
    const response = await runners.translate({});
    expect(response.status).toBe(500);
    expect(mocks.groqCreate.mock.calls.map(([request]) => request.model)).toEqual([
      'qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b',
    ]);
    expect(mocks.generateContent.mock.calls.map(([request]) => request.model)).toEqual([
      'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite',
    ]);
    expect(mocks.googleCtorKeys.every((key) => key === SERVER_GEMINI)).toBe(true);
    expect(mocks.groqCtorKeys.every((key) => key === SERVER_GROQ)).toBe(true);
  });

  test('interview-answer: Groq pool then Google pool', async () => {
    providersFail();
    const response = await runners['interview-answer']({});
    expect(response.status).toBe(502);
    expect(mocks.groqCreate.mock.calls.map(([request]) => request.model)).toEqual([
      'openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b',
    ]);
    expect(mocks.generateContent.mock.calls.map(([request]) => request.model)).toEqual([
      'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite',
    ]);
  });

  test('vision: Google models then Groq Qwen fallback', async () => {
    providersFail();
    const response = await runners.vision({});
    expect(response.status).toBe(502);
    expect(mocks.generateContent.mock.calls.map(([request]) => request.model)).toEqual([
      'gemini-3.5-flash-lite', 'gemma-4-31b-it', 'gemma-4-26b-a4b-it',
    ]);
    expect(mocks.groqCreate.mock.calls.map(([request]) => request.model)).toEqual(['qwen/qwen3.8-27b']);
  });

  test('summarize: Gemma/Gemini pool then Groq pool', async () => {
    providersFail();
    const response = await runners.summarize({});
    expect(response.status).toBe(502);
    expect(mocks.generateContent.mock.calls.map(([request]) => request.model)).toEqual([
      'gemma-4-31b-it', 'gemma-4-26b-a4b-it', 'gemini-2.5-flash-lite',
    ]);
    expect(mocks.groqCreate.mock.calls.map(([request]) => request.model)).toEqual([
      'openai/gpt-oss-20b', 'openai/gpt-oss-120b',
    ]);
  });

  test('session-metadata: Gemma/Gemini pool then Groq pool', async () => {
    providersFail();
    const response = await runners['session-metadata']({});
    expect(response.status).toBe(502);
    expect(mocks.generateContent.mock.calls.map(([request]) => request.model)).toEqual([
      'gemma-4-31b-it', 'gemma-4-26b-a4b-it', 'gemini-2.5-flash-lite',
    ]);
    expect(mocks.groqCreate.mock.calls.map(([request]) => request.model)).toEqual([
      'openai/gpt-oss-20b', 'openai/gpt-oss-120b',
    ]);
  });

  test('detect-language: both approved flash-lite models', async () => {
    providersFail();
    const response = await runners['detect-language']({});
    expect(response.status).toBe(500);
    expect(mocks.generateContent.mock.calls.map(([request]) => request.model)).toEqual([
      'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite',
    ]);
    expect(mocks.googleCtorKeys.every((key) => key === SERVER_GEMINI)).toBe(true);
  });

  test('tts: default model with the server key', async () => {
    const response = await runners.tts({});
    expect(response.status).toBe(200);
    expect(mocks.generateContent.mock.calls[0][0].model).toBe('gemini-2.5-flash-preview-tts');
    expect(mocks.googleCtorKeys).toEqual([SERVER_GEMINI]);
  });

  test('live-token: one token creation with the server key', async () => {
    const response = await runners['live-token']({});
    expect(response.status).toBe(200);
    expect(mocks.googleCtorKeys).toEqual([SERVER_GEMINI]);
    expect(mocks.authTokensCreate).toHaveBeenCalledTimes(1);
  });

  test('transcribe: Groq whisper models in order with the server key', async () => {
    providersFail();
    const response = await runners.transcribe({});
    expect(response.status).toBe(502);
    expect(mocks.fetchCalls.map((call) => call.model)).toEqual([
      'whisper-large-v3-turbo', 'whisper-large-v3',
    ]);
    expect(mocks.fetchCalls.every((call) => call.auth === `Bearer ${SERVER_GROQ}`)).toBe(true);
  });
});

describe('personal key details', () => {
  test('translate: choosing a Groq model without a Groq key falls back to Gemini order inside the budget', async () => {
    mocks.groqCreate.mockRejectedValue(new Error('groq should not be called'));
    mocks.generateContent
      .mockRejectedValueOnce(new Error('first gemini down'))
      .mockResolvedValueOnce({ text: 'translated' });
    const response = await translateHandler(postEvent(
      { text: 'Hello', from: 'English', to: 'French', model: 'openai/gpt-oss-120b' },
      { 'x-user-api-key': PERSONAL_GEMINI },
    ));
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({ provider: 'google', model: 'gemini-3.5-flash-lite' });
    expect(mocks.groqCreate).not.toHaveBeenCalled();
    expect(mocks.googleCtorKeys).toEqual([PERSONAL_GEMINI, PERSONAL_GEMINI]);
    expect(mocks.googleCtorTimeouts).toEqual([10_000, 10_000]);
  });

  test.each(['1', '2'] as const)('live-token with body account %s uses the personal key, never the account key', async (account) => {
    process.env.GEMINI_API_KEY_ACCOUNT_1 = 'acct1-fake-server-key';
    process.env.GEMINI_API_KEY_ACCOUNT_2 = 'acct2-fake-server-key';
    const response = await liveTokenHandler(postEvent(
      { model: 'gemini-3.5-transcribe-live', account },
      PERSONAL_HEADERS,
    ));
    expect(response.statusCode).toBe(200);
    expect(mocks.googleCtorKeys).toEqual([PERSONAL_GEMINI]);
  });

  test('live-token without a personal key keeps using the chosen account key', async () => {
    process.env.GEMINI_API_KEY_ACCOUNT_1 = 'acct1-fake-server-key';
    process.env.GEMINI_API_KEY_ACCOUNT_2 = 'acct2-fake-server-key';
    const response = await liveTokenHandler(postEvent(
      { model: 'gemini-3.5-transcribe-live', account: '2' },
      {},
    ));
    expect(response.statusCode).toBe(200);
    expect(mocks.googleCtorKeys).toEqual(['acct2-fake-server-key']);
  });

  test('gsk_ Groq keys are redacted from provider errors and logs', () => {
    expect(redactSecrets(`failed ${PERSONAL_GROQ} and ${SERVER_GROQ}`)).not.toContain('gsk_');
  });

  test('translate error response and logs never contain provider keys even when an upstream error does', async () => {
    mocks.groqCreate.mockRejectedValue(new Error(`bad key ${PERSONAL_GROQ} and ${SERVER_GROQ}`));
    mocks.generateContent.mockRejectedValue(new Error(`bad key ${PERSONAL_GEMINI} and ${SERVER_GEMINI}`));
    const response = await translateHandler(postEvent(
      { text: 'Hello', from: 'English', to: 'French' }, PERSONAL_HEADERS,
    ));
    expect(response.statusCode).toBe(500);
    const text = `${response.body}\n${consoleLines.join('\n')}`;
    for (const key of [PERSONAL_GEMINI, PERSONAL_GROQ, SERVER_GEMINI, SERVER_LEGACY, SERVER_GROQ]) {
      expect(text).not.toContain(key);
    }
  });
});
