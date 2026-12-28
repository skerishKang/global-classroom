// TTS model order, fallback and WAV unpacking.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generateContent: vi.fn(), ctorKeys: [] as string[] }));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  return {
    ...actual,
    GoogleGenAI: class {
      models = { generateContent: mocks.generateContent };
      constructor(options: any) { mocks.ctorKeys.push(options?.apiKey || ''); }
    },
  };
});

import { handler, extractTtsPcm, TTS_MODEL_ORDER } from '../../netlify/functions/tts';

const NEW = 'gemini-3.8-flash-lite-tts';
const OLD = 'gemini-2.5-flash-preview-tts';
const PCM = Buffer.from([1, 2, 3, 4, 5, 6]).toString('base64');

const event = (body: unknown, headers: Record<string, string> = {}) => ({
  httpMethod: 'POST', headers, body: JSON.stringify(body),
});
const parse = (r: any) => ({ status: r.statusCode, json: JSON.parse(r.body || '{}') });
const audio = (data: string, mimeType?: string) => ({
  candidates: [{ content: { parts: [{ inlineData: { data, ...(mimeType ? { mimeType } : {}) } }] } }],
});
const httpError = (status: number, message = 'x') => Object.assign(new Error(message), { status });

function wav(options: { rate?: number; channels?: number; bits?: number; audioFormat?: number; data?: Buffer; listChunk?: boolean; declared?: number } = {}) {
  const rate = options.rate ?? 24000;
  const channels = options.channels ?? 1;
  const bits = options.bits ?? 16;
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(options.audioFormat ?? 1, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * channels * bits / 8, 8);
  fmt.writeUInt16LE(channels * bits / 8, 12);
  fmt.writeUInt16LE(bits, 14);
  const data = options.data ?? Buffer.from([10, 0, 20, 0, 30, 0]);
  const chunks: Buffer[] = [];
  const push = (id: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.write(id, 0, 'latin1');
    head.writeUInt32LE(body.length, 4);
    chunks.push(head, body);
    if (body.length % 2) chunks.push(Buffer.from([0]));
  };
  if (options.listChunk) push('LIST', Buffer.from('INFOxxxx', 'latin1'));
  push('fmt ', fmt);
  push('data', data);
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(4 + body.length, 4);
  head.write('WAVE', 8, 'latin1');
  const out = Buffer.concat([head, body]);
  if (options.declared !== undefined) {
    // Patch the declared data size without changing real bytes (truncated WAV).
    const at = out.indexOf(Buffer.from('data', 'latin1'));
    out.writeUInt32LE(options.declared, at + 4);
  }
  return out.toString('base64');
}

beforeEach(() => {
  mocks.generateContent.mockReset();
  mocks.ctorKeys.length = 0;
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  delete process.env.GROQ_API_KEY;
  delete process.env.API_KEY;
  delete process.env.GC_LIMITS_OPEN;
  delete process.env.GC_TIER_GATE;
});

afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  vi.restoreAllMocks();
});

describe('tts model order and fallback', () => {
  test('the old name still calls the new model first', async () => {
    mocks.generateContent.mockResolvedValue(audio(PCM, 'audio/pcm;rate=24000'));
    const res = parse(await handler(event({ text: 'hello', model: OLD })));
    expect(res.status).toBe(200);
    expect(mocks.generateContent.mock.calls[0][0].model).toBe(NEW);
    expect(res.json.model).toBe(NEW);
  });

  test.each([
    ['429', () => Promise.reject(httpError(429, 'quota'))],
    ['404', () => Promise.reject(httpError(404, 'not found'))],
    ['timeout', () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))],
    ['empty audio', () => Promise.resolve({ candidates: [] })],
  ])('the new model failing with %s falls to the old model', async (_name, fail) => {
    mocks.generateContent
      .mockImplementationOnce(fail as any)
      .mockResolvedValueOnce(audio(PCM, 'audio/pcm;rate=24000'));
    const res = parse(await handler(event({ text: 'hello' })));
    expect(res.status).toBe(200);
    expect(res.json.model).toBe(OLD);
    expect(mocks.generateContent.mock.calls.map(([r]) => r.model)).toEqual([NEW, OLD]);
  });

  test('both models failing is a 500 after exactly two calls', async () => {
    mocks.generateContent.mockRejectedValue(httpError(500, 'down'));
    const res = parse(await handler(event({ text: 'hello' })));
    expect(res.status).toBe(500);
    expect(mocks.generateContent).toHaveBeenCalledTimes(2);
  });

  test('a refused personal key stops after the first call with 401 user_key_rejected', async () => {
    mocks.generateContent.mockRejectedValue(Object.assign(new Error('API key not valid'), { status: 400 }));
    const res = parse(await handler(event({ text: 'hello' }, { 'x-user-api-key': 'personal-test-key' })));
    expect(res.status).toBe(401);
    expect(res.json.code).toBe('user_key_rejected');
    expect(mocks.generateContent).toHaveBeenCalledTimes(1);
  });

  test('a refused server key stays a 500', async () => {
    mocks.generateContent.mockRejectedValue(Object.assign(new Error('API key not valid'), { status: 400 }));
    const res = parse(await handler(event({ text: 'hello' })));
    expect(res.status).toBe(500);
  });

  test('a disallowed model name is still a 400', async () => {
    const res = parse(await handler(event({ text: 'hello', model: 'other-model' })));
    expect(res.status).toBe(400);
  });

  test('the order is new then old', () => {
    expect([...TTS_MODEL_ORDER]).toEqual([NEW, OLD]);
  });
});

describe('WAV unpacking', () => {
  test('a LIST chunk before fmt and data is skipped; only PCM data is returned', () => {
    const out = extractTtsPcm(wav({ listChunk: true, data: Buffer.from([1, 0, 2, 0]) }), 'audio/wav');
    expect(out).toEqual({ ok: true, audioBase64: Buffer.from([1, 0, 2, 0]).toString('base64') });
  });

  test('a 48000 Hz WAV fails so the next model is tried', async () => {
    expect(extractTtsPcm(wav({ rate: 48000 }), 'audio/wav')).toEqual({ ok: false, reason: 'bad_format' });
    mocks.generateContent
      .mockResolvedValueOnce(audio(wav({ rate: 48000 }), 'audio/wav'))
      .mockResolvedValueOnce(audio(PCM, 'audio/pcm;rate=24000'));
    const res = parse(await handler(event({ text: 'hello' })));
    expect(res.json.model).toBe(OLD);
  });

  test('a truncated WAV uses the bytes present, in 2-byte steps', () => {
    const data = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
    const full = Buffer.from(wav({ data, declared: 1000 }), 'base64');
    const cut = full.subarray(0, full.length - 3); // leaves 5 bytes of data
    const out = extractTtsPcm(cut.toString('base64'), 'audio/wav');
    expect(out).toEqual({ ok: true, audioBase64: Buffer.from([1, 0, 2, 0]).toString('base64') });
  });

  test('raw PCM passes through unchanged', () => {
    expect(extractTtsPcm(PCM, 'audio/pcm;rate=24000')).toEqual({ ok: true, audioBase64: PCM });
  });

  test('a non-RIFF payload with another rate fails', () => {
    expect(extractTtsPcm(PCM, 'audio/pcm;rate=48000')).toEqual({ ok: false, reason: 'bad_mime' });
  });
});
