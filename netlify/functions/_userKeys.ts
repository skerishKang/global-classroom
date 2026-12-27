// Key selection shared by the server functions.
//
// A request with a Gemini user key (x-user-api-key, personal or class) is a
// personal-key request: it may only use that Gemini key and the optional
// x-user-groq-key from the same browser. Server keys are never consulted, even
// when the user keys fail. A request without x-user-api-key keeps the shared
// server-key behavior; a stray x-user-groq-key is ignored there.

export const USER_KEY_HEADER = 'x-user-api-key';
export const USER_GROQ_KEY_HEADER = 'x-user-groq-key';

export type UserKeyHeaderSource =
  | Record<string, string | string[] | undefined>
  | Headers
  | ((name: string) => string | undefined | null)
  | null
  | undefined;

export type UserKeyEnv = {
  GEMINI_API_KEY?: string;
  API_KEY?: string;
  GROQ_API_KEY?: string;
};

export interface UserKeys {
  /** True when the request carries its own Gemini key (personal or class). */
  personal: boolean;
  gemini: string | null;
  groq: string | null;
}

const trimmed = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function readHeader(headers: UserKeyHeaderSource, name: string): string {
  if (typeof headers === 'function') return trimmed(headers(name));
  if (!headers) return '';
  if (typeof (headers as Headers).get === 'function') return trimmed((headers as Headers).get(name));
  const record = headers as Record<string, unknown>;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() !== lower) continue;
    if (typeof value === 'string') return trimmed(value);
    if (Array.isArray(value) && typeof value[0] === 'string') return trimmed(value[0]);
  }
  return '';
}

export function resolveUserKeys(
  headers: UserKeyHeaderSource,
  env: Record<string, string | undefined> = process.env,
): UserKeys {
  const userGemini = readHeader(headers, USER_KEY_HEADER);
  if (userGemini) {
    return {
      personal: true,
      gemini: userGemini,
      groq: readHeader(headers, USER_GROQ_KEY_HEADER) || null,
    };
  }
  return {
    personal: false,
    gemini: trimmed(env?.GEMINI_API_KEY) || trimmed(env?.API_KEY) || null,
    groq: trimmed(env?.GROQ_API_KEY) || null,
  };
}
