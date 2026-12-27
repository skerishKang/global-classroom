import { createPersonaKeyHandler } from '../../_auth/personaKey.ts';
import { cleanSecret } from '../../_auth/session.ts';

// Owns /api/auth/persona-key only. Every other /api/* request goes to the proxy.
/** @type {Record<string, unknown>} */
let currentEnv = {};
const handler = createPersonaKeyHandler({ env: (name) => cleanSecret(currentEnv[name]) });

/** @param {{ request: Request, env: Record<string, unknown> }} context */
export const onRequest = ({ request, env }) => {
  currentEnv = env;
  return handler(request);
};
