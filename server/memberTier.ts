// Member tier lookup for the API server's tier gate.
//
// Asks the operations endpoint for one account at a time, remembers the answer
// for a minute, and falls back to the last known tier for a day when the lookup
// fails. Nothing about the account, the key or the answer body is ever logged.

export const TIER_HOSTS: readonly string[] = Object.freeze([
  'classroom.padiem.net',
  'global-classroom-8ff.pages.dev',
]);

export const TIER_VALUES = ['free', 'plus', 'pro', 'max'] as const;
export type MemberTier = (typeof TIER_VALUES)[number];

const TIER_URL = 'https://chat.padiem.net/api/ops/member-tier';
const FRESH_MS = 60_000;
const STALE_MS = 24 * 60 * 60 * 1000;
const FAIL_SKIP_MS = 5_000;
const TIMEOUT_MS = 3_000;
const MAX_ANSWER_BYTES = 4096;
const MAX_ENTRIES = 5_000;
const KEY_MIN_LENGTH = 32;
const LOG_INTERVAL_MS = 60_000;

export interface MemberTierOptions {
  fetcher?: typeof fetch;
  now?: () => number;
  /** PADIEM_TIER_READ_KEY. Shorter than 32 characters means "not configured". */
  key?: string;
  /** Failure kinds only. */
  log?: (line: string) => void;
}

export interface MemberTierReader {
  /** The tier, or null when it cannot be confirmed. */
  lookup(account: string, clientHost: string): Promise<MemberTier | null>;
}

export function createMemberTier(options: MemberTierOptions = {}): MemberTierReader {
  const fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
  const now = options.now ?? Date.now;
  const key = (options.key ?? '').trim();
  const log = options.log ?? (() => {});

  const fresh = new Map<string, { tier: MemberTier; at: number }>();
  const lastKnown = new Map<string, { tier: MemberTier; at: number }>();
  const failedAt = new Map<string, number>();
  const inFlight = new Map<string, Promise<MemberTier | null>>();
  let lastLogAt = -Infinity;

  const trim = <T>(map: Map<string, T>) => {
    while (map.size > MAX_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  const reportFailure = (kind: string) => {
    const at = now();
    if (at - lastLogAt < LOG_INTERVAL_MS) return;
    lastLogAt = at;
    log(`member-tier: ${kind}`);
  };

  async function ask(account: string): Promise<MemberTier | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetcher(TIER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Padiem-Tier-Read-Key': key },
        body: JSON.stringify({ account_id: account }),
        redirect: 'manual',
        signal: controller.signal,
      });
      if (response.status !== 200) {
        reportFailure(`status_${response.status}`);
        return null;
      }
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_ANSWER_BYTES) {
        reportFailure('answer_too_large');
        return null;
      }
      let body: any = null;
      try { body = JSON.parse(text); } catch { body = null; }
      const tier = body?.tier;
      if (body?.ok === true && (TIER_VALUES as readonly string[]).includes(tier)) {
        return tier as MemberTier;
      }
      reportFailure('invalid_answer');
      return null;
    } catch (error) {
      const aborted = (error as { name?: unknown } | null)?.name === 'AbortError';
      reportFailure(aborted ? 'timeout' : 'network');
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async lookup(account, clientHost) {
      // Only the two public addresses of this product get a real lookup.
      if (!TIER_HOSTS.includes(clientHost)) return 'free';
      if (key.length < KEY_MIN_LENGTH) {
        reportFailure('no_key');
        return null;
      }

      const at = now();
      const cached = fresh.get(account);
      if (cached && at - cached.at < FRESH_MS) return cached.tier;

      const pending = inFlight.get(account);
      if (pending) return pending;

      const failed = failedAt.get(account);
      if (failed !== undefined && at - failed < FAIL_SKIP_MS) {
        const known = lastKnown.get(account);
        return known && at - known.at < STALE_MS ? known.tier : null;
      }

      const run = (async (): Promise<MemberTier | null> => {
        const tier = await ask(account);
        const time = now();
        if (tier) {
          fresh.set(account, { tier, at: time });
          lastKnown.set(account, { tier, at: time });
          failedAt.delete(account);
          trim(fresh); trim(lastKnown);
          return tier;
        }
        failedAt.set(account, time);
        trim(failedAt);
        const known = lastKnown.get(account);
        return known && time - known.at < STALE_MS ? known.tier : null;
      })();

      inFlight.set(account, run);
      try {
        return await run;
      } finally {
        inFlight.delete(account);
      }
    },
  };
}
