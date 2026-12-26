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
 * THE ONE THING THIS FILE CANNOT DECIDE. Whether the provider expects XOF in
 * francs or in hundredths of a franc is the provider's convention, not ours.
 * We send minor units as defined below — francs — which is the ordinary
 * treatment of a zero-decimal currency. Before a price in XOF is shown to a
 * customer, that has to be confirmed against a real authorization page: open
 * a checkout for a known amount and read what the provider's page displays.
 * It is a one-minute check and it is not optional, because the failure it
 * guards against is charging someone a hundred times the price.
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
export function formatAmount(minor: number, currency: string): string {
  const per = minorUnitsPerMajor(currency);
  if (per === 1) {
    return `${Math.round(minor).toLocaleString("en-US")} ${currency}`;
  }
  return `${(minor / per).toFixed(2)} ${currency}`;
}
