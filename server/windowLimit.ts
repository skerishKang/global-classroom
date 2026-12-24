// Platform-level rate limit declared in a function's exported config
// (rateLimit: { windowSize, windowLimit, aggregateBy }), enforced here because
// this server has no platform in front of it that reads that declaration.

export interface WindowRule {
  /** Seconds. */
  windowSize: number;
  windowLimit: number;
}

const MAX_KEYS = 20_000;

export function createWindowLimiter(rule: WindowRule, now: () => number = Date.now) {
  const windowMs = rule.windowSize * 1000;
  const windows = new Map<string, { startedAt: number; count: number }>();

  /** Returns 0 when allowed, otherwise the seconds to wait. */
  return function hit(key: string): number {
    const current = now();
    const row = windows.get(key);
    if (!row || current - row.startedAt >= windowMs) {
      windows.delete(key);
      windows.set(key, { startedAt: current, count: 1 });
      // Insertion order is start order, so expired windows are always at the front.
      for (const [oldKey, old] of windows) {
        if (windows.size <= MAX_KEYS && current - old.startedAt < windowMs) break;
        windows.delete(oldKey);
      }
      return 0;
    }
    if (row.count < rule.windowLimit) {
      row.count += 1;
      return 0;
    }
    return Math.max(1, Math.ceil((row.startedAt + windowMs - current) / 1000));
  };
}
