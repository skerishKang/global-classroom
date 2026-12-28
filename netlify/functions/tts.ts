import { GoogleGenAI, Modality } from '@google/genai';
import {
    enforceTextLimit,
    errorResponse,
    isAllowedString,
    readJsonBody,
    safeErrorDetail,
    ALLOWED_TTS_MODELS,
    ALLOWED_TTS_VOICES,
    MAX_TTS_TEXT_CHARS,
} from './_aiGuards';
import { AI_RATE_LIMITS, enforceAiUsageGate } from './_rateLimit';
import { resolveUserKeys } from './_userKeys';
import { isGoogleKeyRejection, USER_KEY_REJECTED } from './_providerBudget';

// The new model is tried first whatever name the caller sends (older screens
// still send the previous name). Each model is called at most once per request.
export const TTS_MODEL_ORDER = ['gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts'] as const;
const DEFAULT_TTS_MODEL = TTS_MODEL_ORDER[0];
const MODEL_TIMEOUT_MS = 15_000;

export type TtsAudioResult =
  | { ok: true; audioBase64: string }
  | { ok: false; reason: 'empty' | 'bad_wav' | 'bad_format' | 'bad_mime' };

/**
 * The screen plays raw PCM (24kHz, 16-bit, mono). A provider that answers with
 * a RIFF/WAVE container is unpacked: its fmt chunk must be that PCM shape and
 * only the data chunk bytes are returned. A RIFF that is not this shape fails,
 * so the next model is tried. Non-RIFF payloads pass through unchanged.
 */
export function extractTtsPcm(base64Audio: string, mimeType = ''): TtsAudioResult {
  const bytes = Buffer.from(base64Audio, 'base64');
  const isRiff = bytes.length >= 12
    && bytes.toString('latin1', 0, 4) === 'RIFF'
    && bytes.toString('latin1', 8, 12) === 'WAVE';
  if (!isRiff) {
    const rate = /rate=(\d+)/i.exec(mimeType || '');
    if (rate && Number(rate[1]) !== 24000) return { ok: false, reason: 'bad_mime' };
    return { ok: true, audioBase64: base64Audio };
  }

  let format: Buffer | null = null;
  let dataStart = -1;
  let dataDeclared = 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (id === 'fmt ') format = bytes.subarray(start, Math.min(start + size, bytes.length));
    if (id === 'data') { dataStart = start; dataDeclared = size; break; }
    offset = start + size + (size % 2);
  }
  if (!format || format.length < 16 || dataStart < 0) return { ok: false, reason: 'bad_wav' };

  const audioFormat = format.readUInt16LE(0);
  const channels = format.readUInt16LE(2);
  const sampleRate = format.readUInt32LE(4);
  const bits = format.readUInt16LE(14);
  if (audioFormat !== 1 || channels !== 1 || sampleRate !== 24000 || bits !== 16) {
    return { ok: false, reason: 'bad_format' };
  }

  const available = Math.max(0, bytes.length - dataStart);
  // A truncated WAV is used as far as it goes, in whole 16-bit samples.
  const length = Math.min(dataDeclared, available);
  const even = length - (length % 2);
  if (even <= 0) return { ok: false, reason: 'empty' };
  return { ok: true, audioBase64: bytes.subarray(dataStart, dataStart + even).toString('base64') };
}

function failureKind(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'AbortError' || name === 'APIUserAbortError') return 'timeout';
  const status = (error as { status?: unknown; statusCode?: unknown } | null)?.status
    ?? (error as { statusCode?: unknown } | null)?.statusCode;
  const code = typeof status === 'string' ? Number(status) : status;
  if (code === 429) return 'rate_limited';
  if (code === 404) return 'not_found';
  if (code === 400) return 'bad_request';
  if (typeof code === 'number' && code >= 500) return 'server_error';
  return 'error';
}

export const handler = async (event: any) => {
  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: '허용되지 않은 메서드입니다.' }),
    };
  }

  // #111: 익명 사용량 보호 — "전체 듣기"의 문장 묶음 버스트를 흡수하면서 남용은 429.
  const gate = await enforceAiUsageGate(event, AI_RATE_LIMITS.tts, 'tts');
  if (gate.blocked) return gate.blocked;

  const keys = resolveUserKeys(event.headers);
  const apiKey = resolveUserKeys(event.headers).gemini;
  if (!apiKey) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'API 키가 설정되지 않았습니다.' }),
    };
  }

  const parsedBody = readJsonBody(event);
  if (parsedBody.ok === false) return parsedBody.response;
  const body = parsedBody.body;

  const text = typeof body.text === 'string' ? body.text : '';
  const voiceName = typeof body.voiceName === 'string' ? body.voiceName : 'Kore';
  const model = body.model === undefined ? DEFAULT_TTS_MODEL : body.model;

  if (!text.trim()) {
    return errorResponse(400, '필수 값(text)이 누락되었습니다.');
  }

  const oversize = enforceTextLimit(text, MAX_TTS_TEXT_CHARS, 'text');
  if (oversize) return oversize;

  if (!isAllowedString(model, ALLOWED_TTS_MODELS)) {
    return errorResponse(400, '지원하지 않는 모델입니다.');
  }

  if (!isAllowedString(voiceName, ALLOWED_TTS_VOICES)) {
    return errorResponse(400, '지원하지 않는 음성입니다.');
  }

  const attempts: string[] = [];
  const ai = new GoogleGenAI({ apiKey });

  for (const tryModel of TTS_MODEL_ORDER) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS);
    try {
      const response = await ai.models.generateContent({
        model: tryModel,
        contents: [{ role: 'user', parts: [{ text }] }],
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } },
          },
          abortSignal: controller.signal,
        },
      });

      const part = response.candidates?.[0]?.content?.parts?.[0];
      const base64Audio = part?.inlineData?.data;
      const mimeType = part?.inlineData?.mimeType ?? '';
      clearTimeout(timer);

      if (!base64Audio) {
        attempts.push(`${tryModel}:empty`);
        continue;
      }
      const unpacked = extractTtsPcm(base64Audio, mimeType);
      if (unpacked.ok === false) {
        attempts.push(`${tryModel}:${unpacked.reason}`);
        continue;
      }
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json', ...gate.headers },
        body: JSON.stringify({ audioBase64: unpacked.audioBase64, model: tryModel }),
      };
    } catch (error) {
      clearTimeout(timer);
      // A refused key is not retried with the other model.
      if (isGoogleKeyRejection(error)) {
        attempts.push(`${tryModel}:key_rejected`);
        if (keys.personal) {
          return errorResponse(401, '개인 API 키를 사용할 수 없습니다. 설정에서 키를 확인해 주세요.', { code: USER_KEY_REJECTED });
        }
        const detail = safeErrorDetail(error);
        console.error('tts: generation failed', tryModel, 'key_rejected');
        return errorResponse(500, 'TTS 생성에 실패했습니다.', { detail });
      }
      attempts.push(`${tryModel}:${failureKind(error)}`);
    }
  }

  // Model names and failure kinds only; the text that was read aloud is never logged.
  console.error('tts: generation failed', attempts.join(', '));
  return errorResponse(500, 'TTS 생성에 실패했습니다.', { detail: attempts.join(', ') });
};
