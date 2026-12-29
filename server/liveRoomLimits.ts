import type { Command } from './liveRoomProtocol';

interface Window { expires: number; count: number }

// Keep counters across reconnects. Never evict a current window to admit
// another key: at capacity, throttle new keys until the oldest window ends.
export function createLimits(now: () => number) {
  const windows = new Map<string, Window>();

  function take(key: string, limit: number, duration = 10_000, consume = true) {
    const at = now();
    let row = windows.get(key);
    if (!row || row.expires <= at) {
      if (!row && windows.size >= 32_768) return false;
      if (!consume) return true;
      row = { expires: at + duration, count: 0 };
      windows.set(key, row);
    }
    if (row.count >= limit) return false;
    if (consume) row.count++;
    return true;
  }

  function allow(subject: string, type: Command['type'], host: boolean) {
    switch (type) {
      case 'text': return take(`text:${subject}`, 30);
      case 'signal': return take(`signal:${subject}`, host ? 1200 : 120);
      case 'end': case 'leave': return true;
      case 'create': return take(`create:${subject}`, 6, 60_000);
      case 'join': case 'resume': return take(`enter:${subject}`, 30);
      default: return take(`control:${subject}`, host ? 120 : 30);
    }
  }

  function sweep() {
    const at = now();
    for (const [key, row] of windows) if (row.expires <= at) windows.delete(key);
  }

  return {
    allow, sweep, clear: () => windows.clear(),
    // A genuine class may connect from one address. Charge only failed code
    // lookups, never successful joins or cryptographically verified retries.
    canGuess: (ip: string) => take(`miss:${ip}`, 20, 60_000, false),
    miss: (ip: string) => take(`miss:${ip}`, 20, 60_000),
  };
}
