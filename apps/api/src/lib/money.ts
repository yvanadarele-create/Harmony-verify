/**
 * Money, in one place.
 *
 * Provider cost is stored in millicents — thousandths of a cent — because a
 * token price of $0.10 per million tokens is a fraction of a cent for any
 * realistic request, and rounding it to cents at each step turns a real bill
 * into zero. Integers throughout: no float ever holds a cost.
 */

/** 123_456 millicents becomes "$1.23". */
export function formatMillicents(millicents: number): string {
  return `$${(millicents / 100_000).toFixed(2)}`;
}

/** How long until the daily spend window rolls over. Never zero. */
export function secondsUntilUtcMidnight(now: Date = new Date()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}
