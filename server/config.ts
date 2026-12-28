import { usableSecret } from '../functions/_lib/proof.js';

/** Loopback only. Public access is provided by the tunnel, never by this listener. */
export const HOST = '127.0.0.1';
export const DEFAULT_PORT = 8796;

export function readConfig(env: NodeJS.ProcessEnv) {
  const port = Number(env.GC_API_PORT || DEFAULT_PORT);
  const secret = usableSecret(env.GC_PROXY_SECRET);
  const trialDb = (env.GC_TRIAL_DB || '').trim();
  const tierGate = env.GC_TIER_GATE === '1';
  const tierKey = (env.PADIEM_TIER_READ_KEY || '').trim();
  const [major, minor] = process.versions.node.split('.').map(Number);
  // Presence only. Values are never printed.
  const checks = {
    NODE: major > 22 || (major === 22 && minor >= 13),
    GC_API_PORT: Number.isInteger(port) && port > 0 && port < 65536,
    GC_PROXY_SECRET: secret !== null,
    GC_TRIAL_DB: trialDb !== '',
    PROVIDER_KEY: Boolean(env.GEMINI_API_KEY || env.API_KEY || env.GROQ_API_KEY),
  };
  return {
    port,
    secret: secret ?? '',
    trialDb,
    tierGate,
    tierKey,
    tierKeyReady: tierKey.length >= 32,
    feedbackSecret: usableSecret(env.GC_FEEDBACK_SECRET) ?? '',
    checks,
    ok: Object.values(checks).every(Boolean),
  };
}
