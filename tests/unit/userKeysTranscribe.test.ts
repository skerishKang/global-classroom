// #132 (2nd round): file transcription and live tokens follow the same personal-key
// rule as translation, with their own per-minute window and a shared key-rejection answer.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  generateContent: vi.fn(),
  authTokensCreate: vi.fn(),
  upload: vi.fn(),
  deleteFile: vi.fn(),
  googleCtorKeys: [] as string[],
  groqCreate: vi.fn(),
  groqCtorKeys: [] as string[],
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  class GoogleGenAI {
    models = { generateContent: mocks.generateContent };
    authTokens = { create: mocks.authTokensCreate };
    files = { upload: mocks.upload, delete: mocks.deleteFile };
    constructor(options: any) {
      mocks.googleCtorKeys.push(options?.apiKey || '');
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

import transcribeFile, { config as transcribeConfig } from '../../netlify/functions/transcribe-file.mts';
import { handler as liveTokenHandler } from '../../netlify/functions/live-token';
import { handler as translateHandler } from '../../netlify/functions/translate';
import { isGoogleKeyRejection } from '../../netlify/functions/_providerBudget';
import { resetRateLimitsForTests, resetTrialCountersForTests } from '../../netlify/functions/_rateLimit';
import { createApp } from '../../server/app';
import { createProxy } from '../../functions/_lib/proxy.js';

const SERVER_GEMINI = 'server-gemini-fake-value-01';
const SERVER_LEGACY = 'server-legacy-fake-value-01';
const SERVER_ACCOUNT_1 = 'account-one-fake-value-0001';
const SERVER_ACCOUNT_2 = 'account-two-fake-value-0002';
const SERVER_GROQ = 'server-groq-fake-value-0001';
const PERSONAL_GEMINI = 'personal-gemini-fake-value-1';
const PERSONAL_GROQ = 'personal-groq-fake-value-001';
const PROXY_SECRET = 'proxy-secret-fake-value-for-tests-0001';

const KEYED = { 'x-user-api-key': PERSONAL_GEMINI, 'x-user-groq-key': PERSONAL_GROQ };

let consoleLines: string[] = [];

const audioForm = (account: string) => {
  const form = new FormData();
  form.append('audio', new File([new Uint8Array([1, 2, 3, 4])], 'sample.mp3', { type: 'audio/mpeg' }));
  form.append('account', account);
  return form;
};

const callTranscribeFile = async (account: string, headers: Record<string, string> = {}) => {
  const response = await transcribeFile(new Request('http://localhost/api/transcribe-file', {
    method: 'POST',
    headers,
    body: audioForm(account),
  }));
  return { status: response.status, body: await response.text() };
};

const postEvent = (body: unknown, headers: Record<string, string> = {}) => ({
  httpMethod: 'POST',
  headers,
  body: JSON.stringify(body),
});

function providersSucceed() {
  mocks.generateContent.mockImplementation(async (req: any) => {
    if (req?.config?.audioTranscriptionConfig) return { text: 'transcript', candidates: [] };
    return { text: 'translated' };
  });
  mocks.authTokensCreate.mockResolvedValue({ name: 'auth_tokens/test' });
  mocks.upload.mockResolvedValue({ name: 'files/test', uri: 'https://files.test/1', mimeType: 'audio/mpeg' });
  mocks.deleteFile.mockResolvedValue({});
  mocks.groqCreate.mockResolvedValue({ choices: [{ message: { content: 'translated' } }] });
}

const keyRejectedError = (status: number, message = 'API key not valid. Please pass a valid API key.') =>
  Object.assign(new Error(message), { status });

beforeEach(() => {
  resetRateLimitsForTests();
  resetTrialCountersForTests();
  mocks.generateContent.mockReset();
  mocks.authTokensCreate.mockReset();
  mocks.upload.mockReset();
  mocks.deleteFile.mockReset();
  mocks.groqCreate.mockReset();
  mocks.googleCtorKeys.length = 0;
  mocks.groqCtorKeys.length = 0;
  consoleLines = [];
  vi.spyOn(console, 'info').mockImplementation((...args) => { consoleLines.push(args.map(String).join(' ')); });
  vi.spyOn(console, 'warn').mockImplementation((...args) => { consoleLines.push(args.map(String).join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...args) => { consoleLines.push(args.map(String).join(' ')); });
  process.env.GEMINI_API_KEY = SERVER_GEMINI;
  process.env.API_KEY = SERVER_LEGACY;
  process.env.GROQ_API_KEY = SERVER_GROQ;
  process.env.GEMINI_API_KEY_ACCOUNT_1 = SERVER_ACCOUNT_1;
  process.env.GEMINI_API_KEY_ACCOUNT_2 = SERVER_ACCOUNT_2;
  delete process.env.GC_LIMITS_OPEN;




  (globalThis as Record<string, unknown>).Netlify = { env: { get: (name: string) => process.env[name] } };
  providersSucceed();
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as Record<string, unknown>).Netlify;
});

describe('transcribe-file follows the personal-key rule', () => {
  test.each(['1', '2'] as const)('account %s: the personal key is used and no server key is', async (account) => {
    const response = await callTranscribeFile(account, KEYED);
    expect(response.status).toBe(200);
    expect(mocks.googleCtorKeys).toEqual([PERSONAL_GEMINI]);
  });

  test('a personal request that fails never falls back to a server key', async () => {
    mocks.upload.mockRejectedValue(keyRejectedError(403));
    const response = await callTranscribeFile('1', KEYED);
    expect(response.status).toBe(401);
    expect(mocks.googleCtorKeys).toEqual([PERSONAL_GEMINI]);
  });

  test.each(['1', '2'] as const)('keyless account %s uses that account key', async (account) => {
    const response = await callTranscribeFile(account, {});
    expect(response.status).toBe(200);
    expect(mocks.googleCtorKeys).toEqual([account === '2' ? SERVER_ACCOUNT_2 : SERVER_ACCOUNT_1]);
  });

  test('a personal request works even when no server account key exists', async () => {
    delete process.env.GEMINI_API_KEY_ACCOUNT_1;
    delete process.env.GEMINI_API_KEY_ACCOUNT_2;
    delete process.env.GEMINI_API_KEY;
    delete process.env.API_KEY;
    const response = await callTranscribeFile('2', KEYED);
    expect(response.status).toBe(200);
  });
});

describe('live-token follows the personal-key rule', () => {
  test.each(['1', '2'] as const)('account %s in the body still uses the personal key', async (account) => {
    const response = await liveTokenHandler(postEvent(
      { model: 'gemini-3.5-transcribe-live', account }, KEYED,
    ));
    expect(response.statusCode).toBe(200);
    expect(mocks.googleCtorKeys).toEqual([PERSONAL_GEMINI]);
  });

  test('keyless requests keep the selected account key', async () => {
    const response = await liveTokenHandler(postEvent({ model: 'gemini-3.5-transcribe-live', account: '2' }, {}));
    expect(response.statusCode).toBe(200);
    expect(mocks.googleCtorKeys).toEqual([SERVER_ACCOUNT_2]);
  });
});

describe('key rejection is one shared judgement', () => {
  test.each([
    ['401', keyRejectedError(401), true],
    ['403', keyRejectedError(403), true],
    ['400 saying the key is not valid', keyRejectedError(400), true],
    ['400 about something else', keyRejectedError(400, 'Invalid JSON payload received.'), false],
    ['404', keyRejectedError(404, 'models/x is not found'), false],
    ['429', keyRejectedError(429, 'Resource has been exhausted'), false],
    ['500', keyRejectedError(500, 'internal error'), false],
    ['timeout', Object.assign(new Error('exceeded its 10000ms budget'), { name: 'AbortError' }), false],
    ['plain error', new Error('something else'), false],
  ])('%s', (_name, error, expected) => {
    expect(isGoogleKeyRejection(error)).toBe(expected);
  });

  test.each([401, 403, 400])('live-token answers 401 user_key_rejected on a Google %i for a personal key', async (status) => {
    mocks.authTokensCreate.mockRejectedValue(keyRejectedError(status));
    const response = await liveTokenHandler(postEvent({ model: 'gemini-3.5-transcribe-live' }, KEYED));
    expect(response.statusCode).toBe(401);
    expect(JSON.parse(response.body).code).toBe('user_key_rejected');
  });

  test.each([
    ['a 400 about something else', keyRejectedError(400, 'Invalid JSON payload received.'), 500],
    ['a 404', keyRejectedError(404, 'models/x is not found'), 500],
    ['a 429', keyRejectedError(429, 'Resource has been exhausted'), 500],
    ['a 500', keyRejectedError(500, 'internal error'), 500],
  ])('live-token keeps its own answer for %s', async (_name, error, expected) => {
    mocks.authTokensCreate.mockRejectedValue(error);
    const response = await liveTokenHandler(postEvent({ model: 'gemini-3.5-transcribe-live' }, KEYED));
    expect(response.statusCode).toBe(expected);
    expect(JSON.parse(response.body).code).toBeUndefined();
  });

  test.each([401, 403, 400])('transcribe-file answers 401 user_key_rejected on a Google %i for a personal key', async (status) => {
    mocks.upload.mockRejectedValue(keyRejectedError(status));
    const response = await callTranscribeFile('1', KEYED);
    expect(response.status).toBe(401);
    expect(JSON.parse(response.body).code).toBe('user_key_rejected');
  });

  test('transcribe-file keeps its own answers for other failures', async () => {
    const cases: Array<[unknown, number]> = [
      [keyRejectedError(400, 'Invalid JSON payload received.'), 502],
      [keyRejectedError(404, 'not found'), 502],
      [keyRejectedError(429, 'quota'), 429],
      [keyRejectedError(500, 'internal'), 502],
    ];
    for (const [error, expected] of cases) {
      resetRateLimitsForTests();
      mocks.upload.mockRejectedValue(error);
      const response = await callTranscribeFile('1', KEYED);
      expect(response.status, String(error)).toBe(expected);
    }
  });

  test('a keyless request never receives user_key_rejected', async () => {
    mocks.authTokensCreate.mockRejectedValue(keyRejectedError(401));
    mocks.upload.mockRejectedValue(keyRejectedError(401));
    const live = await liveTokenHandler(postEvent({ model: 'gemini-3.5-transcribe-live' }, {}));
    expect(live.statusCode).toBe(500);
    expect(JSON.parse(live.body).code).toBeUndefined();
    const file = await callTranscribeFile('1', {});
    expect(file.status).toBe(503);
    expect(JSON.parse(file.body).code).toBeUndefined();
  });

  test('translate answers 401 only when every Google attempt was a key refusal', async () => {
    mocks.generateContent.mockRejectedValue(keyRejectedError(400));
    mocks.groqCreate.mockRejectedValue(keyRejectedError(429, 'rate limited'));
    const response = await translateHandler(postEvent(
      { text: 'Hello', from: 'English', to: 'French' }, KEYED,
    ));
    expect(response.statusCode).toBe(401);
    expect(JSON.parse(response.body).code).toBe('user_key_rejected');
  });

  test('translate keeps the existing answer when a Google failure is not a key refusal', async () => {
    mocks.generateContent
      .mockRejectedValueOnce(keyRejectedError(401))
      .mockRejectedValue(keyRejectedError(429, 'quota'));
    mocks.groqCreate.mockRejectedValue(keyRejectedError(429, 'rate limited'));
    const response = await translateHandler(postEvent(
      { text: 'Hello', from: 'English', to: 'French' }, KEYED,
    ));
    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body).code).toBeUndefined();
  });

  test('translate never answers user_key_rejected without a personal key', async () => {
    mocks.generateContent.mockRejectedValue(keyRejectedError(401));
    mocks.groqCreate.mockRejectedValue(keyRejectedError(401));
    const response = await translateHandler(postEvent({ text: 'Hello', from: 'English', to: 'French' }, {}));
    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body).code).toBeUndefined();
  });

  test('no key appears in the answers or the logs', async () => {
    mocks.upload.mockRejectedValue(keyRejectedError(401));
    mocks.authTokensCreate.mockRejectedValue(keyRejectedError(401));
    mocks.generateContent.mockRejectedValue(keyRejectedError(401));
    const file = await callTranscribeFile('1', KEYED);
    const live = await liveTokenHandler(postEvent({ model: 'gemini-3.5-transcribe-live' }, KEYED));
    const translate = await translateHandler(postEvent({ text: 'Hello', from: 'English', to: 'French' }, KEYED));
    const text = `${file.body}\n${live.body}\n${translate.body}\n${consoleLines.join('\n')}`;
    for (const value of [PERSONAL_GEMINI, PERSONAL_GROQ, SERVER_GEMINI, SERVER_LEGACY, SERVER_GROQ, SERVER_ACCOUNT_1, SERVER_ACCOUNT_2]) {
      expect(text).not.toContain(value);
    }
  });
});

describe('the per-minute window for transcribe-file', () => {
  let server: Server;
  let origin = '';
  const personalKey = { 'x-user-api-key': PERSONAL_GEMINI };

  const start = async () => {
    const app = createApp({
      secret: PROXY_SECRET,
      endpoints: new Map([['/api/transcribe-file', {
        rateLimit: transcribeConfig.rateLimit,
        userKeyRateLimit: (transcribeConfig as {
          userKeyRateLimit?: { windowSize: number; windowLimit: number };
        }).userKeyRateLimit,
        run: async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{}' }),
      }]]) as any,
      ready: () => true,
    });
    server = createServer(app);
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const send = (headers: Record<string, string>) => createProxy()({
    env: { GC_API_ORIGIN: origin, GC_PROXY_SECRET: PROXY_SECRET },
    request: new Request('https://app.test/api/transcribe-file', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x', 'cf-connecting-ip': '203.0.113.7', ...headers },
      body: 'audio',
    }),
  });

  beforeEach(async () => { await start(); });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    resetRateLimitsForTests();
  });

  test('a keyless request is refused on the third call', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await send({})).status);
    expect(statuses).toEqual([200, 200, 429, 429]);
  });

  test('a personal-key request is refused on the eleventh call', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) statuses.push((await send(personalKey)).status);
    expect(statuses).toEqual([...Array(10).fill(200), 429, 429]);
  });

  test('the two windows do not affect each other', async () => {
    // Seven personal-key calls leave the shared window untouched.
    for (let i = 0; i < 7; i += 1) {
      expect((await send(personalKey)).status).toBe(200);
    }
    const keyless: number[] = [];
    for (let i = 0; i < 3; i += 1) keyless.push((await send({})).status);
    expect(keyless).toEqual([200, 200, 429]);
    // The personal window still has its last three slots.
    const keyed: number[] = [];
    for (let i = 0; i < 4; i += 1) keyed.push((await send(personalKey)).status);
    expect(keyed).toEqual([200, 200, 200, 429]);
  });

  test('the personal window is counted per client, not per key', async () => {
    await send(personalKey);
    // A different key from the same client shares the same window: the key
    // itself is never part of the bucket name.
    const response = await send({ 'x-user-api-key': 'another-personal-gemini-key-01' });
    expect(response.status).toBe(200);
  });
});
