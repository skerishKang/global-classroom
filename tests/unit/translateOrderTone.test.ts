// Translation order, Korean tone line, and the "answer repeats the source" filter.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  generateContent: vi.fn(),
  groqCreate: vi.fn(),
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  return {
    ...actual,
    GoogleGenAI: class {
      models = { generateContent: mocks.generateContent };
      constructor(_options: any) {}
    },
  };
});

vi.mock('groq-sdk', () => ({
  default: class Groq {
    chat = { completions: { create: mocks.groqCreate } };
    constructor(_options: any) {}
  },
}));

import { GOOGLE_MODELS, GROQ_120B_FIRST_TARGETS, GROQ_MODELS, handler } from '../../netlify/functions/translate';
import { SUPPORTED_LANGUAGES } from '../../constants';

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });
const groqOk = (translated: string) => ({ choices: [{ message: { content: translated } }] });
const parse = (response: any) => ({ statusCode: response.statusCode, json: JSON.parse(response.body || '{}') });
const makeEvent = (body: unknown) => ({
  httpMethod: 'POST', headers: {} as Record<string, string>, body: JSON.stringify(body),
});

const GROQ_ORDER = ['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'];
const GOOGLE_ORDER = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];
const KO = '한국어 (Korean)';
const EN = 'English';

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GEMINI_API_KEY = 'gemini-test-key';
  process.env.GROQ_API_KEY = 'groq-test-key';
  delete process.env.API_KEY;
  mocks.groqCreate.mockResolvedValue(groqOk('번역 결과'));
  mocks.generateContent.mockResolvedValue({ text: '번역 결과' });
});

afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  vi.restoreAllMocks();
});

const groqPrompts = () => mocks.groqCreate.mock.calls.map(([request]) => request.messages[0].content as string);
const googlePrompts = () => mocks.generateContent.mock.calls.map(([request]) => request.contents[0].parts[0].text as string);

describe('automatic translation order', () => {
  test('Groq then Google use the new order', () => {
    expect(GROQ_MODELS.map((r) => r.id)).toEqual(GROQ_ORDER);
    expect(GOOGLE_MODELS).toEqual(GOOGLE_ORDER);
  });

  test('a 429 moves to the next model in the new order', async () => {
    const seen: string[] = [];
    mocks.groqCreate.mockImplementation((request: any) => {
      seen.push(request.model);
      if (request.model === 'qwen/qwen3.8-27b') return Promise.reject(httpError(429, 'quota'));
      return Promise.resolve(groqOk('번역 결과'));
    });
    const res = parse(await handler(makeEvent({ text: 'Hello there', from: EN, to: 'Français' })));
    expect(res.statusCode).toBe(200);
    expect(res.json).toMatchObject({ provider: 'groq', model: 'openai/gpt-oss-120b' });
    expect(seen).toEqual(['qwen/qwen3.8-27b', 'openai/gpt-oss-120b']);
  });

  test('a chosen model still goes first', async () => {
    const seen: string[] = [];
    mocks.groqCreate.mockImplementation((request: any) => {
      seen.push(request.model);
      return Promise.reject(httpError(503, 'down'));
    });
    mocks.generateContent.mockImplementation((request: any) => {
      seen.push(request.model);
      return Promise.reject(httpError(503, 'down'));
    });
    await handler(makeEvent({ text: 'Hello there', from: EN, to: 'Français', model: 'openai/gpt-oss-20b' }));
    expect(seen).toEqual([
      'openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-120b',
      ...GOOGLE_ORDER,
    ]);
  });
});

describe('the Korean-only polite-speech line', () => {
  const frenchPrompt = `Translate the following text from English to Français.
Preserve the speaker's meaning, technical terminology, numbers, product names, uncertainty, sentence boundaries, paragraph breaks, and list structure as closely as the target language allows.
Do not summarize, combine separate ideas, omit repetitions, or rewrite the speaker's argument.
Apply the preferred terminology exactly when the matching source term occurs.
Output ONLY the translated text, with no explanation or quotation marks.

Text:
Hello there`;

  test('a non-Korean target keeps the exact previous prompt', async () => {
    await handler(makeEvent({ text: 'Hello there', from: EN, to: 'Français' }));
    expect(groqPrompts()[0]).toBe(frenchPrompt);
  });

  test('a Korean target adds the polite-speech line only then', async () => {
    await handler(makeEvent({ text: 'Hello there', from: EN, to: KO }));
    const prompt = groqPrompts()[0];
    expect(prompt).toContain('polite form (합니다/해요)');
    expect(prompt).toContain('~한다/~했다');
    expect(prompt).toContain('나는');

    expect(prompt).not.toBe(frenchPrompt);
  });
});

describe('an answer that only repeats the source', () => {
  const source = 'The release notes describe every change in the last version.';

  test('the next model answers instead', async () => {
    const seen: string[] = [];
    mocks.groqCreate.mockImplementation((request: any) => {
      seen.push(request.model);
      if (seen.length === 1) return Promise.resolve(groqOk(source));
      return Promise.resolve(groqOk('릴리스 노트는 지난 버전의 모든 변경을 설명합니다.'));
    });
    const res = parse(await handler(makeEvent({ text: source, from: EN, to: KO })));
    expect(res.statusCode).toBe(200);
    expect(res.json.translated).toBe('릴리스 노트는 지난 버전의 모든 변경을 설명합니다.');
    expect(seen).toEqual(['qwen/qwen3.8-27b', 'openai/gpt-oss-120b']);
  });

  test('a second repeat is returned as it is', async () => {
    const seen: string[] = [];
    mocks.groqCreate.mockImplementation((request: any) => {
      seen.push(request.model);
      return Promise.resolve(groqOk(source));
    });
    const res = parse(await handler(makeEvent({ text: source, from: EN, to: KO })));
    expect(res.statusCode).toBe(200);
    expect(res.json.translated).toBe(source);
    expect(seen).toEqual(['qwen/qwen3.8-27b', 'openai/gpt-oss-120b']);
  });

  test('when every later model fails, the first held answer is still a 200', async () => {
    mocks.groqCreate.mockImplementation((request: any) => {
      if (request.model === 'qwen/qwen3.8-27b') return Promise.resolve(groqOk(source));
      return Promise.reject(httpError(503, 'down'));
    });
    mocks.generateContent.mockRejectedValue(httpError(503, 'down'));
    const res = parse(await handler(makeEvent({ text: source, from: EN, to: KO })));
    expect(res.statusCode).toBe(200);
    expect(res.json.translated).toBe(source);
    expect(res.json.model).toBe('qwen/qwen3.8-27b');
  });

  test('an answer that contains the whole source is also held', async () => {
    let call = 0;
    mocks.groqCreate.mockImplementation(() => {
      call += 1;
      return Promise.resolve(groqOk(call === 1 ? `Note: ${source} (unchanged)` : '릴리스 노트 번역'));
    });
    const res = parse(await handler(makeEvent({ text: source, from: EN, to: KO })));
    expect(res.json.translated).toBe('릴리스 노트 번역');
    expect(res.json.provider).toBe('groq');
    expect(call).toBe(2);
  });

  test('a short word like OK is never held', async () => {
    mocks.groqCreate.mockResolvedValue(groqOk('OK'));
    const res = parse(await handler(makeEvent({ text: 'OK', from: EN, to: KO })));
    expect(res.statusCode).toBe(200);
    expect(res.json.translated).toBe('OK');
    expect(mocks.groqCreate).toHaveBeenCalledTimes(1);
  });

  test('the same source and target language is never held', async () => {
    mocks.groqCreate.mockResolvedValue(groqOk(source));
    const res = parse(await handler(makeEvent({ text: source, from: EN, to: EN })));
    expect(res.statusCode).toBe(200);
    expect(res.json.translated).toBe(source);
    expect(mocks.groqCreate).toHaveBeenCalledTimes(1);
    expect(mocks.generateContent).not.toHaveBeenCalled();
  });
});

describe('languages that prefer the 120B model first', () => {
  const nameOf = (code: string) => SUPPORTED_LANGUAGES.find((language) => language.code === code)!.name;
  const FOUR = ['tl', 'mn', 'ru', 'hi'];

  test("the four names match the screen's SUPPORTED_LANGUAGES names", () => {
    for (const code of FOUR) {
      expect(GROQ_120B_FIRST_TARGETS, code).toContain(nameOf(code));
    }
    expect(GROQ_120B_FIRST_TARGETS).toHaveLength(4);
  });

  test.each(FOUR)('%s: automatic order starts with the 120B model', async (code) => {
    const seen: string[] = [];
    mocks.groqCreate.mockImplementation((request: any) => {
      seen.push(request.model);
      return Promise.reject(httpError(503, 'down'));
    });
    mocks.generateContent.mockImplementation((request: any) => {
      seen.push(request.model);
      return Promise.reject(httpError(503, 'down'));
    });
    await handler(makeEvent({ text: 'Hello there', from: EN, to: nameOf(code) }));
    expect(seen).toEqual([
      'openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b',
      ...GOOGLE_ORDER,
    ]);
  });

  test('another language still starts with qwen', async () => {
    const seen: string[] = [];
    mocks.groqCreate.mockImplementation((request: any) => {
      seen.push(request.model);
      return Promise.reject(httpError(503, 'down'));
    });
    mocks.generateContent.mockImplementation((request: any) => {
      seen.push(request.model);
      return Promise.reject(httpError(503, 'down'));
    });
    await handler(makeEvent({ text: 'Hello there', from: EN, to: 'Français' }));
    expect(seen).toEqual([...GROQ_ORDER, ...GOOGLE_ORDER]);
  });

  test.each(FOUR)('%s: choosing qwen still puts qwen first, then the 120B model', async (code) => {
    const seen: string[] = [];
    mocks.groqCreate.mockImplementation((request: any) => {
      seen.push(request.model);
      return Promise.reject(httpError(503, 'down'));
    });
    mocks.generateContent.mockImplementation((request: any) => {
      seen.push(request.model);
      return Promise.reject(httpError(503, 'down'));
    });
    await handler(makeEvent({ text: 'Hello there', from: EN, to: nameOf(code), model: 'qwen/qwen3.8-27b' }));
    expect(seen).toEqual([
      'qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b',
      ...GOOGLE_ORDER,
    ]);
  });

  test.each(FOUR)('%s: a 429 on the 120B model falls to qwen', async (code) => {
    const seen: string[] = [];
    mocks.groqCreate.mockImplementation((request: any) => {
      seen.push(request.model);
      if (request.model === 'openai/gpt-oss-120b') return Promise.reject(httpError(429, 'quota'));
      return Promise.resolve(groqOk('번역 결과'));
    });
    const res = parse(await handler(makeEvent({ text: 'Hello there', from: EN, to: nameOf(code) })));
    expect(res.statusCode).toBe(200);
    expect(res.json).toMatchObject({ provider: 'groq', model: 'qwen/qwen3.8-27b' });
    expect(seen).toEqual(['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
  });
});
