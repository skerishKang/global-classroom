// Thin adapters: the API server runs the same function modules as the other
// deployment. No endpoint logic lives here.
import { handler as detectLanguage } from '../netlify/functions/detect-language';
import { handler as interviewAnswer } from '../netlify/functions/interview-answer';
import { handler as liveToken } from '../netlify/functions/live-token';
import { handler as sessionMetadata } from '../netlify/functions/session-metadata';
import { handler as summarize } from '../netlify/functions/summarize';
import transcribe from '../netlify/functions/transcribe.mts';
import transcribeAccounts from '../netlify/functions/transcribe-accounts.mts';
import transcribeFile, { config as transcribeFileConfig } from '../netlify/functions/transcribe-file.mts';
import { handler as translate } from '../netlify/functions/translate';
import { handler as tts } from '../netlify/functions/tts';
import { handler as vision } from '../netlify/functions/vision';
import type { WindowRule } from './windowLimit';

export interface ApiRequest {
  method: string;
  path: string;
  /** Lower-case names. Contains only verified identity headers, never raw proxy ones. */
  headers: Record<string, string>;
  body: Buffer;
  /** Public host the proxy verified and signed. */
  clientHost: string;
  /** Account subject verified from gc_session by the proxy (only on login routes). */
  subject?: string;
  /** Signed role for the AI routes: "admin" or "persona:pk_...". */
  role?: string;
}

export interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface Endpoint {
  run(request: ApiRequest): Promise<ApiResponse>;
  rateLimit?: WindowRule;
  /** Separate window for requests that bring their own key. */
  userKeyRateLimit?: WindowRule;
}

type EventHandler = (event: any) => Promise<{ statusCode: number; headers?: Record<string, string>; body: string }>;
type WebHandler = (request: Request) => Promise<Response>;

const fromEvent = (handler: EventHandler): Endpoint => ({
  async run({ method, path, headers, body }) {
    const result = await handler({
      httpMethod: method, path, headers, body: body.toString('utf8'), isBase64Encoded: false,
    });
    return { status: result.statusCode, headers: result.headers ?? {}, body: result.body };
  },
});

const fromWeb = (handler: WebHandler, rateLimit?: WindowRule, userKeyRateLimit?: WindowRule): Endpoint => ({
  rateLimit,
  ...(userKeyRateLimit ? { userKeyRateLimit } : {}),
  async run({ method, path, headers, body }) {
    const response = await handler(new Request(`http://localhost${path}`, {
      method, headers, body: method === 'GET' ? undefined : body as unknown as BodyInit,
    }));
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    };
  },
});

export const ENDPOINTS: ReadonlyMap<string, Endpoint> = new Map([
  ['/api/detect-language', fromEvent(detectLanguage)],
  ['/api/interview-answer', fromEvent(interviewAnswer)],
  ['/api/live-token', fromEvent(liveToken)],
  ['/api/session-metadata', fromEvent(sessionMetadata)],
  ['/api/summarize', fromEvent(summarize)],
  ['/api/transcribe', fromWeb(transcribe)],
  ['/api/transcribe-accounts', fromWeb(transcribeAccounts)],
  ['/api/transcribe-file', fromWeb(
    transcribeFile,
    transcribeFileConfig.rateLimit,
    (transcribeFileConfig as { userKeyRateLimit?: WindowRule }).userKeyRateLimit,
  )],
  ['/api/translate', fromEvent(translate)],
  ['/api/tts', fromEvent(tts)],
  ['/api/vision', fromEvent(vision)],
]);
