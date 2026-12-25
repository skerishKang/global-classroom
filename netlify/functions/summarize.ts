import { GoogleGenAI } from '@google/genai';
import Groq from 'groq-sdk';
import {
    errorResponse,
    enforceTextLimit,
    jsonResponse,
    readJsonBody,
    safeErrorDetail,
    MAX_SUMMARY_TEXT_CHARS,
} from './_aiGuards';
import { AI_RATE_LIMITS, enforceAiUsageGate, withTrialHeaders } from './_rateLimit';

// History summaries use the owner's chosen Gemma order (#76).
const SUMMARY_MODELS = ['gemma-4-31b-it', 'gemma-4-26b-a4b-it', 'gemini-2.5-flash-lite'];

// #151: every UI language (SUPPORTED_LANGUAGES minus auto) gets a fixed
// language name and localized section headings. `lang` from the client is only
// ever looked up here, never interpolated into the prompt; unknown values fall
// back to English.
export const SUMMARY_LANGUAGES: Record<string, { name: string; summary: string; topics: string }> = {
    ko: { name: 'Korean', summary: '요약', topics: '핵심 주제' },
    en: { name: 'English', summary: 'Summary', topics: 'Key Topics' },
    ja: { name: 'Japanese', summary: '要約', topics: '主なトピック' },
    zh: { name: 'Chinese', summary: '摘要', topics: '关键主题' },
    vi: { name: 'Vietnamese', summary: 'Tóm tắt', topics: 'Chủ đề chính' },
    es: { name: 'Spanish', summary: 'Resumen', topics: 'Temas clave' },
    fr: { name: 'French', summary: 'Résumé', topics: 'Points clés' },
    de: { name: 'German', summary: 'Zusammenfassung', topics: 'Hauptthemen' },
    ru: { name: 'Russian', summary: 'Резюме', topics: 'Ключевые темы' },
    th: { name: 'Thai', summary: 'สรุป', topics: 'หัวข้อสำคัญ' },
    id: { name: 'Indonesian', summary: 'Ringkasan', topics: 'Topik Utama' },
    ar: { name: 'Arabic', summary: 'ملخص', topics: 'المواضيع الرئيسية' },
    hi: { name: 'Hindi', summary: 'सारांश', topics: 'मुख्य विषय' },
    tl: { name: 'Tagalog', summary: 'Buod', topics: 'Mga Pangunahing Paksa' },
    mn: { name: 'Mongolian', summary: 'Хураангуй', topics: 'Гол сэдвүүд' },
    uz: { name: 'Uzbek', summary: 'Xulosa', topics: 'Asosiy mavzular' },
};

export function resolveSummaryLanguage(lang: unknown) {
    if (typeof lang === 'string' && Object.prototype.hasOwnProperty.call(SUMMARY_LANGUAGES, lang)) {
        return SUMMARY_LANGUAGES[lang];
    }
    return SUMMARY_LANGUAGES.en;
}

export function buildSummaryPrompt(historyText: string, lang: unknown): string {
    const language = resolveSummaryLanguage(lang);
    return `
      Please analyze and summarize the following conversation.
      Write the entire answer in ${language.name}, and write both section headings exactly as shown below.
      
      Format your response exactly as follows:
      ## 📝 ${language.summary}
      (3 bullet points summarizing the main content)
      
      ## 💡 ${language.topics}
      (List of important terms or topics mentioned)
      
      Conversation:
      ${historyText}
    `;
}

export const handler = async (event: any) => {
    if (event.httpMethod !== 'POST') {
        return errorResponse(405, '허용되지 않은 메서드입니다.');
    }

    // #111: 익명 사용량 보호 — 요약은 비용이 큰 일회성 호출이라 한도를 더 타이트히 둔다.
    const gate = await enforceAiUsageGate(event, AI_RATE_LIMITS.summarize, 'summarize');
    if (gate.blocked) return gate.blocked;

    const userApiKey = event.headers['x-user-api-key'];
    const apiKey = userApiKey || process.env.GEMINI_API_KEY || process.env.API_KEY;
    const groqApiKey = process.env.GROQ_API_KEY;
    if (!apiKey && !groqApiKey) {
        return errorResponse(500, 'API 키가 설정되지 않았습니다.');
    }

    const parsedBody = readJsonBody(event);
    if (parsedBody.ok === false) return parsedBody.response;
    const body = parsedBody.body;

    const historyText = typeof body.history === 'string' ? body.history : '';
    const lang = typeof body.lang === 'string' ? body.lang : 'ko';

    if (!historyText) {
        return errorResponse(400, 'History text is required');
    }

    const oversize = enforceTextLimit(historyText, MAX_SUMMARY_TEXT_CHARS, 'history');
    if (oversize) return oversize;

    const prompt = buildSummaryPrompt(historyText, lang);

    let lastDetail = '';

    for (const model of apiKey ? SUMMARY_MODELS : []) {
        try {
            const ai = new GoogleGenAI({
                apiKey,
                httpOptions: { timeout: model === 'gemma-4-31b-it' ? 10_000 : 11_000, retryOptions: { attempts: 1 } },
            });
            // Current SDK API (@google/genai 2.x). The legacy Gemini 1.x
            // model-factory call shape is intentionally gone (#36).
            const response = await ai.models.generateContent({
                model,
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
            });

            const resultText = response.text?.trim() || '';
            if (!resultText) {
                throw new Error(`${model} returned an empty summary`);
            }

            return withTrialHeaders(jsonResponse(200, { summary: resultText }), gate);
        } catch (error) {
            lastDetail = safeErrorDetail(error);
            console.error(`summarize: ${model} failed:`, lastDetail);
        }
    }

    if (groqApiKey) {
        const groq = new Groq({ apiKey: groqApiKey });
        for (const model of ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']) {
            try {
                const request: any = {
                    model,
                    messages: [{ role: 'user', content: prompt }],
                    temperature: 0.1,
                    max_tokens: 1600,
                    reasoning_effort: 'low',
                    reasoning_format: 'hidden',
                };
                const response = await groq.chat.completions.create(request);
                const summary = response.choices?.[0]?.message?.content?.trim() || '';
                if (!summary) throw new Error('empty summary');
                return withTrialHeaders(jsonResponse(200, { summary }), gate);
            } catch (error) {
                lastDetail = safeErrorDetail(error);
                console.error(`summarize: Groq ${model} failed:`, lastDetail);
            }
        }
    }
    return errorResponse(502, '요약에 실패했습니다.', lastDetail ? { detail: lastDetail } : undefined);
};

