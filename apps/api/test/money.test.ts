/**
 * What an integer amount means, per currency.
 *
 * The CFA franc has no hundredth. Every column and field in this service is
 * called `amountCents`, and that name is a standing invitation to divide by
 * 100 — which prints "60.00 XOF" for an amount meant to be six thousand
 * francs, and would have shipped that way to the one market this company
 * actually sells from.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  CURRENCIES,
  formatAmount,
  fromProviderAmount,
  isZeroDecimal,
  minorUnitsPerMajor,
  toProviderAmount,
} from "../src/billing/money.ts";

describe("what an amount means in each currency", () => {
  test("the franc has no hundredth, and the others do", () => {
    assert.equal(minorUnitsPerMajor("XOF"), 1);
    assert.equal(isZeroDecimal("XOF"), true);
    for (const c of ["USD", "NGN", "GHS", "ZAR", "KES"]) {
      assert.equal(minorUnitsPerMajor(c), 100, `${c} should be a hundredth currency`);
      assert.equal(isZeroDecimal(c), false);
    }
  });

  test("six thousand francs reads as six thousand, not sixty", () => {
    assert.equal(formatAmount(6000, "XOF"), "6,000 XOF");
    assert.notEqual(formatAmount(6000, "XOF"), "60.00 XOF");
    // And not invented precision either: a franc has no decimal part.
    assert.ok(!formatAmount(6000, "XOF").includes("."), "a franc amount was given decimals");
  });

  test("a dollar amount still reads as dollars and cents", () => {
    assert.equal(formatAmount(1000, "USD"), "10.00 USD");
    assert.equal(formatAmount(1, "USD"), "0.01 USD");
    assert.equal(formatAmount(150_000, "NGN"), "1500.00 NGN");
  });

  test("an unknown currency is treated as a hundredth one, not as zero-decimal", () => {
    // The safe direction: guessing "no subdivision" for a currency that has
    // one would multiply every displayed price by a hundred.
    assert.equal(minorUnitsPerMajor("EUR"), 100);
    assert.equal(formatAmount(2500, "EUR"), "25.00 EUR");
  });

  test("every currency the service accepts has a ratio", () => {
    for (const c of CURRENCIES) {
      assert.ok(minorUnitsPerMajor(c) >= 1, `${c} has no ratio`);
    }
    assert.ok(CURRENCIES.includes("XOF"), "XOF is not an accepted currency");
  });
});

/* ======================================== what the provider is handed == */

/**
 * The exact numbers, read off a real authorization page.
 *
 * On 26 December 2026 a live checkout for Adam image verification — 6,000 XOF
 * in the catalogue — was opened with `amount: 6000` and Paystack's own page
 * rendered "Pay XOF 60". So Paystack counts hundredths for every currency it
 * supports, including the franc, which has no hundredth in circulation.
 *
 * These tests exist because the failure mode is the worst one available to
 * this codebase: a hundredfold error at the moment money moves, in whichever
 * direction the mistake is made. The numbers below are not derived from the
 * implementation — they are what the provider showed.
 */
describe("the amount handed to the payment provider", () => {
  test("six thousand francs is sent as six hundred thousand", () => {
    assert.equal(toProviderAmount(6000, "XOF"), 600_000);
    assert.notEqual(toProviderAmount(6000, "XOF"), 6000, "this is the bug that showed XOF 60");
  });

  test("the whole franc catalogue converts to the figure the customer should see", () => {
    const catalogue: [number, number][] = [
      [6_000, 600_000],       // Adam image
      [9_000, 900_000],       // Adam video
      [15_000, 1_500_000],    // Adam audio, and 500 API calls
      [30_000, 3_000_000],    // one evaluation, and 1,000 API calls
      [900_000, 90_000_000],  // the pilot of fifty
      [1_500_000, 150_000_000], // three hundred a month
    ];
    for (const [minor, provider] of catalogue) {
      assert.equal(toProviderAmount(minor, "XOF"), provider, `${String(minor)} XOF`);
    }
  });

  test("a dollar amount is unchanged, because its minor unit is already the hundredth", () => {
    assert.equal(toProviderAmount(1000, "USD"), 1000);
    assert.equal(toProviderAmount(2900, "NGN"), 2900);
  });

  test("what the provider reports comes back in our own units", () => {
    assert.equal(fromProviderAmount(600_000, "XOF"), 6_000);
    assert.equal(fromProviderAmount(1000, "USD"), 1000);
  });

  /**
   * The round trip is what the settlement guard depends on.
   *
   * A payment settles only if what Paystack says was paid equals what the
   * catalogue quoted. If the two conversions disagree by any factor, every
   * genuine franc payment reads as an over- or underpayment and is refused —
   * so the customer pays and gets nothing, which is worse than refusing to
   * take the money in the first place.
   */
  test("converting out and back returns the original amount", () => {
    for (const currency of CURRENCIES) {
      for (const minor of [1, 50, 6_000, 1_500_000]) {
        assert.equal(
          fromProviderAmount(toProviderAmount(minor, currency), currency),
          minor,
          `${String(minor)} ${currency} did not survive the round trip`,
        );
      }
    }
  });

  test("a provider amount that is not a whole number of our units throws", () => {
    // 50 hundredths of a franc is half a franc, which cannot exist. Rounding
    // it would hide a disagreement about the currency's shape.
    assert.throws(() => fromProviderAmount(50, "XOF"), /whole number/);
    assert.throws(() => toProviderAmount(1.5, "USD"), /whole number/);
  });
});
