import { TooManyRequests } from "../lib/errors.ts";

/**
 * A fixed-window counter, in memory.
 *
 * In one process this is exact and needs no store. It is deliberately not
 * backed by Redis: adding a datastore to count requests would be the first
 * piece of infrastructure this service does not need. When the API is run on
 * more than one instance the limit becomes per-instance, which is a known and
 * acceptable loosening — it is a brake on abuse, not an accounting system.
 */

export interface RateLimiter {
  /** Throws TooManyRequests when the caller is over the limit. */
  check(key: string): void;
  reset(): void;
  readonly size: number;
}

export function createRateLimiter(opts: {
  max: number;
  windowMs: number;
  now?: () => number;
}): RateLimiter {
  const now = opts.now ?? Date.now;
  const buckets = new Map<string, { count: number; resetAt: number }>();

  const sweep = (t: number): void => {
    if (buckets.size < 10_000) return;
    for (const [k, v] of buckets) if (v.resetAt <= t) buckets.delete(k);
  };

  return {
    check(key: string): void {
      const t = now();
      sweep(t);
      const existing = buckets.get(key);
      if (!existing || existing.resetAt <= t) {
        buckets.set(key, { count: 1, resetAt: t + opts.windowMs });
        return;
      }
      existing.count += 1;
      if (existing.count > opts.max) {
        throw new TooManyRequests(Math.max(1, Math.ceil((existing.resetAt - t) / 1000)));
      }
    },
    reset() {
      buckets.clear();
    },
    get size() {
      return buckets.size;
    },
  };
}
