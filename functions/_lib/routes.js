// Single route table shared by the Pages proxy and the API server.
//
// Only these paths and methods are ever forwarded. Everything else under /api/*
// ends as a JSON 404/405 at the edge.

/** Same request ceiling as the current function platform (6 MB). Handlers keep their own tighter limits. */
export const MAX_REQUEST_BYTES = 6 * 1024 * 1024;
/** Responses are small JSON documents; TTS audio (base64) is the largest. */
export const MAX_RESPONSE_BYTES = 12 * 1024 * 1024;

export const DEFAULT_TIMEOUT_MS = 35_000;
export const TRANSCRIBE_TIMEOUT_MS = 65_000;
// Stays below the 100s origin read limit of the tunnel in front of the API
// server, so callers receive our JSON 504 rather than an HTML error page.
export const TRANSCRIBE_FILE_TIMEOUT_MS = 95_000;

/** @type {ReadonlyMap<string, { method: 'GET' | 'POST', timeoutMs: number, login?: boolean }>} */
export const ROUTES = new Map([
  ['/api/detect-language', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
  ['/api/feedback', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS, login: true }],
  ['/api/interview-answer', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
  ['/api/live-token', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
  ['/api/membership', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
  ['/api/session-metadata', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
  ['/api/summarize', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
  ['/api/transcribe', { method: 'POST', timeoutMs: TRANSCRIBE_TIMEOUT_MS }],
  ['/api/transcribe-accounts', { method: 'GET', timeoutMs: DEFAULT_TIMEOUT_MS }],
  ['/api/transcribe-file', { method: 'POST', timeoutMs: TRANSCRIBE_FILE_TIMEOUT_MS }],
  ['/api/translate', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
  ['/api/tts', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
  ['/api/vision', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
]);

/**
 * Routes the member tier gate covers when GC_TIER_GATE=1: every AI route.
 * The feedback endpoint, the transcribe account status, /api/membership and the
 * internal routes are not gated.
 */
export const TIER_ROUTES = Object.freeze([
  '/api/detect-language',
  '/api/interview-answer',
  '/api/live-token',
  '/api/session-metadata',
  '/api/summarize',
  '/api/transcribe',
  '/api/transcribe-file',
  '/api/translate',
  '/api/tts',
  '/api/vision',
]);

/** Paths whose request the proxy signs with the account (and role when it has one). */
export const SIGNED_ACCOUNT_ROUTES = new Set([...TIER_ROUTES, '/api/membership']);

/**
 * API-server-only routes. These are NOT in ROUTES, so the Pages proxy answers
 * them with a JSON 404 from the outside. Only a signed request reaches them.
 *
 * @type {ReadonlyMap<string, { method: 'POST', timeoutMs: number }>}
 */
export const INTERNAL_ROUTES = new Map([
  ['/api/_internal/persona-login', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
  ['/api/_internal/persona-check', { method: 'POST', timeoutMs: DEFAULT_TIMEOUT_MS }],
]);

/** The only public hosts the persona endpoints answer for (the API server's own hosts). */
export const PERSONA_HOSTS = Object.freeze([
  'classroom.padiem.net',
  'global-classroom-8ff.pages.dev',
]);
