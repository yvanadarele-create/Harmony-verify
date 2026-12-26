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

import { CURRENCIES, formatAmount, isZeroDecimal, minorUnitsPerMajor } from "../src/billing/money.ts";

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
