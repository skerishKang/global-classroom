import { GoogleGenAI } from '@google/genai';
import Groq from 'groq-sdk';
import {
  enforceBodySize,
  enforceTextLimit,
  errorResponse,
  readJsonBody,
  safeErrorDetail,
  MAX_GLOSSARY_ENTRIES,
  MAX_GLOSSARY_TERM_CHARS,
  MAX_LANGUAGE_LABEL_CHARS,
    MAX_TRANSLATE_BODY_BYTES,
    MAX_TRANSLATE_TEXT_CHARS,
} from './_aiGuards';
import { AI_RATE_LIMITS, enforceAiUsageGate } from './_rateLimit';
import { resolveUserKeys } from './_userKeys';
import { isGoogleKeyRejection, USER_KEY_REJECTED } from './_providerBudget';
import {
  TranslationTelemetry,
  classifyProviderError,
  planAttempt,
  type AttemptOutcome,
  type TranslationProvider,
} from './_translationBudget';

type GroqRoute = {
  id: string;
  reasoningEffort: 'low' | 'none';
};

// Automatic translation order: strong multilingual quality first, then the two
// OpenAI-compatible routes. Free-plan limits are model-specific, so exhausting
// one model can fall through to the next.
export const GROQ_MODELS: GroqRoute[] = [
  { id: 'qwen/qwen3.8-27b', reasoningEffort: 'none' },     // ~450+ t/s, strong multilingual
  { id: 'openai/gpt-oss-120b', reasoningEffort: 'low' },  // ~500 t/s, production
  { id: 'openai/gpt-oss-20b', reasoningEffort: 'low' },   // ~1000 t/s, production
];

// Google-family fallbacks after Groq, in the owner-approved order.
// The pool is the three Groq routes plus these two Gemini Flash-Lite fallbacks.
export const GOOGLE_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
];

// These target languages read better with the 120B model first. The names are
// the exact `to` values the screen sends (SUPPORTED_LANGUAGES), written here so
// the server never imports screen code.
export const GROQ_120B_FIRST_TARGETS: readonly string[] = [
  'Tagalog',
  'Монгол (Mongolian)',
  'Русский',
  'हिन्दी (Hindi)',
];

const GROQ_120B_FIRST_ORDER = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];

/**
 * Run one provider attempt inside a hard wall-clock bound and report what
 * happened.
 *
 * The bound is enforced twice on purpose. The `AbortSignal` is handed to the
 * provider so a stalled request is really cancelled and its socket released
 * instead of finishing in the background after we already answered. The deadline
 * is also raced locally, because a bound that depends on the provider honouring
 * cancellation is not a bound: a client that ignores its signal would otherwise
 * keep the handler waiting past the platform window this change exists to fit in.
 */
async function withDeadline<T>(input: {
  provider: TranslationProvider;
  model: string;
  timeoutMs: number;
  telemetry: TranslationTelemetry;
  run: (signal: AbortSignal) => Promise<T | null>;
}): Promise<{ state: 'ok'; value: T } | { state: 'failed'; outcome: AttemptOutcome }> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(Object.assign(
        new Error(`${input.provider} ${input.model} exceeded its ${input.timeoutMs}ms budget`),
        { name: 'AbortError' },
      ));
    }, input.timeoutMs);
  });

  const startedAt = Date.now();

  try {
    const value = await Promise.race([input.run(controller.signal), deadline]);
    const ms = Date.now() - startedAt;
    if (value === null) {
      input.telemetry.record({ provider: input.provider, model: input.model, ms, outcome: 'empty_response' });
      return { state: 'failed', outcome: 'empty_response' };
    }
    input.telemetry.record({ provider: input.provider, model: input.model, ms, outcome: 'ok' });
    return { state: 'ok', value };
  } catch (error: any) {
    const ms = Date.now() - startedAt;
    // A deadline abort is reported as a timeout, not as a generic abort: the
    // distinction is what tells an operator that the bound fired.
    const outcome: AttemptOutcome = timedOut
      ? 'timeout'
      : classifyProviderError(error);
    input.telemetry.record({ provider: input.provider, model: input.model, ms, outcome });
    console.error(
      `translate: ${input.provider} ${input.model} failed after ${ms}ms `
      + `(${outcome}):`,
      safeErrorDetail(error),
    );
    return { state: 'failed', outcome };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    // Covers the success path too: a provider promise that resolved late, or is
    // still pending after we lost interest, must not keep running.
    controller.abort();
  }
}

const translationPrompt = (
  text: string,
  from: string,
  to: string,
  glossary: Array<{ source: string; target: string }>,
) => {
  const glossaryBlock = glossary.length
    ? `\nPreferred terminology (apply when relevant, do not invent occurrences):\n${glossary
        .map((entry) => `- ${entry.source} => ${entry.target}`)
        .join('\n')}`
    : '';

  // Korean output is written in polite speech; every other target keeps the
  // prompt exactly as it was.
  const koreanLine = /Korean|한국어/i.test(to)
    ? '\nWhen the target language is Korean, write in polite form (합니다/해요). Do not use the plain "~한다/~했다" style or "나는". If the source is only a heading or a single word, do not force it into a sentence.'
    : '';

  return `Translate the following text from ${from} to ${to}.
Preserve the speaker's meaning, technical terminology, numbers, product names, uncertainty, sentence boundaries, paragraph breaks, and list structure as closely as the target language allows.
Do not summarize, combine separate ideas, omit repetitions, or rewrite the speaker's argument.
Apply the preferred terminology exactly when the matching source term occurs.${koreanLine}
Output ONLY the translated text, with no explanation or quotation marks.${glossaryBlock}

Text:
${text}`;
};

export const handler = async (event: any) => {
  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: '허용되지 않은 메서드입니다.' }),
    };
  }

  // #111: 익명 사용량 보호 — 발화마다 번역 호출이 나가므로 정상 면접 턴이 여유 있게
  // 통과하는 선에서 버스트·분당 예산을 둔다.
  const gate = await enforceAiUsageGate(event, AI_RATE_LIMITS.translate, 'translate');
  if (gate.blocked) return gate.blocked;

  const keys = resolveUserKeys(event.headers);
  const geminiApiKey = keys.gemini;
  const groqApiKey = keys.groq;

  if (!geminiApiKey && !groqApiKey) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'API 키가 설정되지 않았습니다.' }),
    };
  }

  const tooLarge = enforceBodySize(event, MAX_TRANSLATE_BODY_BYTES);
  if (tooLarge) return tooLarge;

  // Malformed JSON is an explicit 400 instead of being silently treated as {} (#36).
  const parsedBody = readJsonBody(event);
  if (parsedBody.ok === false) return parsedBody.response;
  const body = parsedBody.body;

  // A caller-provided "model" is honoured only when it exactly matches an entry
  // in the server allowlists below; a missing or unknown value keeps the default
  // order. The matched allowlist entry is what gets called.
  const text = typeof body.text === 'string' ? body.text : '';
  const from = typeof body.from === 'string' ? body.from : '';
  const to = typeof body.to === 'string' ? body.to : '';
  const glossary = Array.isArray(body.glossary)
    ? body.glossary
        .filter((entry: any) => entry && typeof entry.source === 'string' && typeof entry.target === 'string')
        .map((entry: any) => ({ source: entry.source.trim(), target: entry.target.trim() }))
        .filter((entry: any) => entry.source && entry.target)
        .slice(0, MAX_GLOSSARY_ENTRIES)
    : [];

  if (!text.trim() || !from || !to) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: '필수 값(text/from/to)이 누락되었습니다.' }),
    };
  }

  const langOversize = enforceTextLimit(from, MAX_LANGUAGE_LABEL_CHARS, 'from')
    || enforceTextLimit(to, MAX_LANGUAGE_LABEL_CHARS, 'to');
  if (langOversize) return langOversize;

  const oversizedGlossaryTerm = glossary.find(
    (entry) => entry.source.length > MAX_GLOSSARY_TERM_CHARS || entry.target.length > MAX_GLOSSARY_TERM_CHARS
  );
  if (oversizedGlossaryTerm) {
    return errorResponse(413, `glossary source/target 값이 너무 깁니다. 최대 ${MAX_GLOSSARY_TERM_CHARS}자까지 허용됩니다.`);
  }

  const oversize = enforceTextLimit(text, MAX_TRANSLATE_TEXT_CHARS, 'text');
  if (oversize) return oversize;

  const prompt = translationPrompt(text, from, to, glossary);
  const telemetry = new TranslationTelemetry(() => Date.now());
  let lastDetail = 'unknown';
  // A personal key that Google refuses is reported as such, but only when every
  // Google attempt was a key refusal (usage limits and timeouts stay as they are).
  let googleFailures = 0;
  let googleKeyRejections = 0;

  // An answer that only repeats the source is not a translation. It is skipped
  // once per request so the next model can answer; if every later model fails,
  // that first answer is still returned instead of an error.
  const flatOriginal = text.replace(/\s+/g, ' ').trim();
  const echoCanApply = from !== to
    && flatOriginal.split(' ').filter(Boolean).length >= 3
    && flatOriginal.length >= 15;
  const repeatsOriginal = (translated: string): boolean => {
    if (!echoCanApply) return false;
    const answer = translated.replace(/\s+/g, ' ').trim();
    return answer === flatOriginal || answer.includes(flatOriginal);
  };
  let echoHeld: { translated: string; provider: TranslationProvider; model: string } | null = null;
  let echoSkipped = false;

  const answer = (translated: string, provider: TranslationProvider, model: string) => {
    console.info(telemetry.summary({ statusCode: 200, provider, model }));
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', ...gate.headers },
      body: JSON.stringify({ translated, model, provider }),
    };
  };

  const succeed = (translated: string, provider: TranslationProvider, model: string) => {
    if (!echoSkipped && repeatsOriginal(translated)) {
      echoSkipped = true;
      echoHeld = { translated, provider, model };
      lastDetail = 'original_echo';
      return null;
    }
    return answer(translated, provider, model);
  };

  // maxRetries 0: a retry inside one route would double the latency of a model
  // that already failed, while the next route is a genuine fallback.
  const groq = groqApiKey ? new Groq({ apiKey: groqApiKey, maxRetries: 0 }) : null;

  const runGroqRoutes = async (
    routes: GroqRoute[],
    googleCandidatesRemaining: number,
  ): Promise<any | null> => {
    if (!groq) return null;

    for (const route of routes) {
      const plan = planAttempt({
        provider: 'groq',
        elapsedMs: telemetry.elapsedMs,
        googleCandidatesRemaining,
      });
      if (plan.state === 'skip') {
        telemetry.skipped('groq', route.id, plan.reason);
        lastDetail = plan.reason;
        break;
      }

      const request: any = {
        model: route.id,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.1,
        max_tokens: 2048,
        reasoning_effort: route.reasoningEffort,
      };

      if (route.reasoningEffort !== 'none') {
        request.reasoning_format = 'hidden';
      }

      const attempt = await withDeadline({
        provider: 'groq',
        model: route.id,
        timeoutMs: plan.timeoutMs,
        telemetry,
        run: (signal) => groq.chat.completions
          .create(request, { signal, timeout: plan.timeoutMs, maxRetries: 0 })
          // An empty completion is a failure of THIS route, not a success: the
          // caller must never receive a blank translation.
          .then((response) => {
            const translated = response.choices?.[0]?.message?.content?.trim() || '';
            return translated || null;
          }),
      });

      if (attempt.state === 'ok') {
        const replied = succeed(attempt.value, 'groq', route.id);
        if (replied) return replied;
        continue;
      }
      lastDetail = attempt.outcome;
    }

    return null;
  };

  const runGoogleModels = async (
    models: string[],
    googleCandidatesRemaining: (model: string) => number,
  ): Promise<any | null> => {
    if (!geminiApiKey) return null;

    for (const model of models) {
      const plan = planAttempt({
        provider: 'google',
        elapsedMs: telemetry.elapsedMs,
        googleCandidatesRemaining: googleCandidatesRemaining(model),
      });
      if (plan.state === 'skip') {
        telemetry.skipped('google', model, plan.reason);
        lastDetail = plan.reason;
        break;
      }

      // The Google client takes its bound at construction, so one client per
      // attempt keeps each candidate inside the time this request can still pay
      // for. attempts:1 disables in-client retry for the same reason as Groq.
      const ai = new GoogleGenAI({
        apiKey: geminiApiKey,
        httpOptions: { timeout: plan.timeoutMs, retryOptions: { attempts: 1 } },
      });

      let attemptKeyRejected = false;
      const attempt = await withDeadline({
        provider: 'google',
        model,
        timeoutMs: plan.timeoutMs,
        telemetry,
        run: (signal) => ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          config: { abortSignal: signal },
        }).then(
          (response) => response.text?.trim() || null,
          (error) => {
            attemptKeyRejected = isGoogleKeyRejection(error);
            throw error;
          },
        ),
      });

      if (attempt.state === 'ok') {
        const replied = succeed(attempt.value, 'google', model);
        if (replied) return replied;
        continue;
      }
      googleFailures += 1;
      if (attemptKeyRejected) googleKeyRejections += 1;
      lastDetail = attempt.outcome;
    }

    return null;
  };

  const requestedModel = typeof body.model === 'string' ? body.model : '';
  const requestedGroq = GROQ_MODELS.find((route) => route.id === requestedModel);
  const requestedGoogle = GOOGLE_MODELS.find((model) => model === requestedModel);

  // 0) A chosen Google-family model gets its own first attempt.
  if (requestedGoogle) {
    const first = await runGoogleModels([requestedGoogle], () => 1);
    if (first) return first;
  }

  // 1) Groq next. A chosen Groq model moves to the front of its own pool; the
  // rest follow the automatic order, which prefers the 120B model for the four
  // languages listed above.
  const automaticGroq = GROQ_120B_FIRST_TARGETS.includes(to)
    ? GROQ_120B_FIRST_ORDER.map((id) => GROQ_MODELS.find((route) => route.id === id)!)
    : GROQ_MODELS;
  const groqRoutes = requestedGroq
    ? [requestedGroq, ...automaticGroq.filter((route) => route.id !== requestedGroq.id)]
    : automaticGroq;
  const groqGoogleRemaining = requestedGoogle
    ? (geminiApiKey ? GOOGLE_MODELS.length - 1 : 0)
    : (geminiApiKey ? GOOGLE_MODELS.length : 0);
  const groqResponse = await runGroqRoutes(groqRoutes, groqGoogleRemaining);
  if (groqResponse) return groqResponse;

  // 2) Google-family fallbacks. A chosen Google model already ran above, so
  // only the other Google models remain, each tried at most once.
  const remainingGoogleModels = requestedGoogle
    ? GOOGLE_MODELS.filter((model) => model !== requestedGoogle)
    : GOOGLE_MODELS;
  const googleResponse = await runGoogleModels(
    remainingGoogleModels,
    (model) => (requestedGoogle ? 1 : GOOGLE_MODELS.length - GOOGLE_MODELS.indexOf(model)),
  );
  if (googleResponse) return googleResponse;

  // Every remaining model failed after the first answer repeated the source:
  // that first answer is still returned, so the request never turns into an error.
  if (echoHeld) {
    return answer(echoHeld.translated, echoHeld.provider, echoHeld.model);
  }

  if (keys.personal && googleFailures > 0 && googleKeyRejections === googleFailures) {
    console.info(telemetry.summary({ statusCode: 401, provider: null, model: null }));
    return {
      statusCode: 401,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        error: '개인 API 키를 사용할 수 없습니다. 설정에서 키를 확인해 주세요.',
        code: USER_KEY_REJECTED,
      }),
    };
  }

  console.info(telemetry.summary({ statusCode: 500, provider: null, model: null }));
  return {
    statusCode: 500,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      error: '번역에 실패했습니다. 사용 가능한 번역 모델을 모두 시도했습니다.',
      detail: lastDetail,
    }),
  };
};
