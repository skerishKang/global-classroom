import { createAuthHandler } from '../_auth/handler.ts';
import { cleanSecret } from '../_auth/session.ts';

// Owns every /auth/* request; the handler answers unknown paths with a JSON 404.
/** @type {Record<string, unknown>} */
let currentEnv = {};
// Kept across requests so the PADIEM signing keys are cached. The environment is
// the same for every request of a deployment.
const handler = createAuthHandler({ env: (name) => cleanSecret(currentEnv[name]) });

/** @param {{ request: Request, env: Record<string, unknown> }} context */
export const onRequest = ({ request, env }) => {
  currentEnv = env;
  return handler(request);
};
