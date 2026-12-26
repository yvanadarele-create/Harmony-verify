import { test } from "node:test";
import assert from "node:assert/strict";
import {
  advisorLevelFor, advisorCasePay, advisorBatchPay, advisorStanding,
  splitPayment, PAYMENT_SPLIT, maxCheckRate, customerPrice,
} from "../src/index.ts";

test("admission and levels follow years, certification and rank", () => {
  assert.equal(advisorLevelFor({ yearsPostQualification: 2, boardCertified: true, professorOrHead: true }), null);
  assert.equal(advisorLevelFor({ yearsPostQualification: 4, boardCertified: false, professorOrHead: false }), "level-1");
  assert.equal(advisorLevelFor({ yearsPostQualification: 9, boardCertified: false, professorOrHead: false }), "level-1");
  assert.equal(advisorLevelFor({ yearsPostQualification: 9, boardCertified: true, professorOrHead: false }), "level-2");
  assert.equal(advisorLevelFor({ yearsPostQualification: 5, boardCertified: false, professorOrHead: true }), "level-3");
  assert.equal(advisorLevelFor({ yearsPostQualification: 16, boardCertified: false, professorOrHead: false }), "level-3");
  assert.equal(advisorLevelFor({ yearsPostQualification: NaN, boardCertified: true, professorOrHead: true }), null);
});

test("case pay applies the specialty multiplier", () => {
  assert.equal(advisorCasePay("level-1", "general-medicine"), 350);
  assert.equal(advisorCasePay("level-2", "neurology"), 1200);
  assert.equal(advisorCasePay("level-3", "oncology"), 3750);
});

test("a batch pays in full only when finished and every test case is right", () => {
  const base = { level: "level-2" as const, specialty: "cardiology" as const, casesAssigned: 20,
    casesCompleted: 20, testCasesAssigned: 3, testCasesCorrect: 3 };
  assert.deepEqual(advisorBatchPay(base).payCents, 36_000);
  const unfinished = advisorBatchPay({ ...base, casesCompleted: 19 });
  assert.equal(unfinished.payCents, 0); assert.equal(unfinished.strike, true);
  const missed = advisorBatchPay({ ...base, testCasesCorrect: 2 });
  assert.equal(missed.payCents, 0); assert.equal(missed.strike, true);
  const noTests = advisorBatchPay({ ...base, testCasesAssigned: 0, testCasesCorrect: 0 });
  assert.equal(noTests.paid, false); assert.equal(noTests.strike, false);
});

test("one strike warns, two remove", () => {
  assert.equal(advisorStanding(0), "active");
  assert.equal(advisorStanding(1), "warned");
  assert.equal(advisorStanding(2), "removed");
});

test("the payment split adds up to 100% and to the cent", () => {
  const sum = Object.values(PAYMENT_SPLIT).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
  for (const cents of [1000, 999, 1, 0, 123457]) {
    const parts = splitPayment(cents);
    assert.equal(Object.values(parts).reduce((a, b) => a + b, 0), cents);
  }
  assert.equal(splitPayment(1000).expertFund, 200);
});

test("the check rate keeps audits inside the expert fund", () => {
  assert.equal(maxCheckRate("level-1", "general-medicine", 1000), 200 / 350 > 1 ? 1 : 200 / 350);
  const senior = maxCheckRate("level-3", "oncology", 1000);
  assert.ok(senior > 0.05 && senior < 0.06);
  assert.ok(senior * advisorCasePay("level-3", "oncology") <= 200);
});

test("customer prices are unchanged by the advisor model", () => {
  assert.equal(customerPrice({ specialty: "general-medicine", complexity: "low", risk: "low" }).priceCents, 1000);
  assert.equal(customerPrice({ specialty: "oncology", complexity: "high", risk: "high" }).priceCents,
    Math.round(Math.min(50000, Math.round(6000 * 1.5 * 2.5 * 1.5)) / 0.55));
});
