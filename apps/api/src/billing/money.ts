/**
 * How much of a currency an integer amount means.
 *
 * Every amount in this service is stored and sent as a whole number of the
 * currency's MINOR unit. For most currencies that is a hundredth — a cent, a
 * kobo, a pesewa — which is why the columns and fields are all called
 * `amountCents`. For XOF it is the franc itself: the CFA franc has no
 * subdivision in circulation, so there is no hundredth to count.
 *
 * WHY THIS FILE EXISTS. The name `amountCents` quietly asserts "a hundredth of
 * something", and the code acted on that assertion in two places: it divided
 * by 100 to show a price, and it sent the integer to the payment provider
 * untouched. Both are right for USD and only one can be right for XOF. A
 * price shown as "60.00" for an amount meant to be 6,000 francs is the polite
 * version of the failure; the dangerous version is charging a hundredth, or a
 * hundred times, of what either side intended.
 *
 * So the ratio is written down, once, and every place that formats or sends an
 * amount reads it from here.
 *
 * THE THING THIS FILE COULD NOT DECIDE, NOW DECIDED. Whether the provider
 * expects XOF in francs or in hundredths of a franc is the provider's
 * convention, not ours, and it had to be read off a real authorization page
 * rather than assumed. It was, on 26 December 2026: a checkout opened for
 * 6,000 XOF with `amount: 6000` rendered as **"Pay XOF 60"**.
 *
 * So Paystack counts in hundredths for EVERY currency it supports, including
 * the ones that have no hundredth in circulation. That is the provider's
 * quirk and not a fact about the franc, so it is converted at the provider
 * boundary — see toProviderAmount and fromProviderAmount below — and nothing
 * else in the service has to know about it. A price stays a whole number of
 * francs everywhere a person or a column can see it.
 */

export type Currency = "USD" | "NGN" | "GHS" | "ZAR" | "KES" | "XOF";

export const CURRENCIES: readonly Currency[] = ["USD", "NGN", "GHS", "ZAR", "KES", "XOF"];

/** Minor units in one major unit. 100 cents in a dollar; 1 franc in a franc. */
const MINOR_UNITS: Record<Currency, number> = {
  USD: 100,
  NGN: 100,
  GHS: 100,
  ZAR: 100,
  KES: 100,
  XOF: 1,
};

export function minorUnitsPerMajor(currency: string): number {
  return MINOR_UNITS[currency as Currency] ?? 100;
}

/** True for a currency with no subdivision, such as the CFA franc. */
export function isZeroDecimal(currency: string): boolean {
  return minorUnitsPerMajor(currency) === 1;
}

/**
 * An amount a person can read, in the currency's own convention.
 *
 *   formatAmount(1000, "USD") → "10.00 USD"
 *   formatAmount(6000, "XOF") → "6,000 XOF"
 *
 * Never "6000.00 XOF" and never "60.00 XOF": the first invents a precision the
 * currency does not have, and the second is wrong by two orders of magnitude.
 */
/**
 * The integer to hand the payment provider for an amount we hold in minor units.
 *
 * Paystack's `amount` is always hundredths of the major unit: 1000 is ten
 * dollars, and six thousand francs is 600000. For a currency whose minor unit
 * is already the hundredth this changes nothing; for the franc it multiplies
 * by a hundred. Getting this wrong in either direction is the worst bug this
 * codebase could ship — a hundredfold undercharge or overcharge at the moment
 * money moves — which is why it is one function, used on both sides, with
 * tests that pin the exact numbers.
 */
export function toProviderAmount(minor: number, currency: string): number {
  if (!Number.isInteger(minor)) {
    throw new RangeError(`An amount must be a whole number of minor units, not ${String(minor)}.`);
  }
  return minor * (100 / minorUnitsPerMajor(currency));
}

/**
 * The inverse: what the provider reports, in our minor units.
 *
 * A provider amount that does not convert to a whole number of minor units
 * means the two sides disagree about the currency's shape. That throws rather
 * than rounds: rounding here would turn a convention mismatch into a silent
 * few-franc discrepancy on every settlement, and the settlement guard that
 * compares what was paid against what was quoted would start passing things it
 * should refuse.
 */
export function fromProviderAmount(providerAmount: number, currency: string): number {
  const ratio = 100 / minorUnitsPerMajor(currency);
  const minor = providerAmount / ratio;
  if (!Number.isInteger(minor)) {
    throw new RangeError(
      `The provider reported ${String(providerAmount)} ${currency}, which is not a whole ` +
        "number of that currency's minor units.",
    );
  }
  return minor;
}

export function formatAmount(minor: number, currency: string): string {
  const per = minorUnitsPerMajor(currency);
  if (per === 1) {
    return `${Math.round(minor).toLocaleString("en-US")} ${currency}`;
  }
  return `${(minor / per).toFixed(2)} ${currency}`;
}
