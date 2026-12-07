import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  defectDetection,
  findingAgreement,
  interReviewerAgreement,
  interpretKappa,
  panelAgreement,
  perDimensionAgreement,
  proportion,
  MIN_PER_DIMENSION,
  MIN_PLANTED_CASES,
  MIN_REVIEWED_FINDINGS,
  MIN_REVIEWS,
  MIN_SHARED_FINDINGS,
  type OverallAgreement,
  type PlantedCase,
  type ReviewedFinding,
  type Severity,
} from "../src/validation/metrics.ts";
import { assessProvenance, runDetection } from "../src/validation/run.ts";
import { renderDetectionReport } from "../src/validation/report.ts";
import { createMockProvider } from "../src/providers/mock.ts";
import { silentLogger } from "../src/lib/log.ts";

const close = (actual: number | null | undefined, expected: number, tol = 0.001, what = "") =>
  assert.ok(
    actual !== null && actual !== undefined && Math.abs(actual - expected) < tol,
    `${what} expected ≈${expected}, got ${actual}`,
  );

const finding = (over: Partial<ReviewedFinding> & { findingId: string }): ReviewedFinding => ({
  reviewId: "review-1",
  expertId: "expert-1",
  evaluationId: "eval-1",
  dimension: "accuracy",
  agentSeverity: "medium",
  verdict: "accept",
  correctedSeverity: null,
  ...over,
});

const many = (n: number, make: (i: number) => Partial<ReviewedFinding>): ReviewedFinding[] =>
  Array.from({ length: n }, (_, i) => finding({ findingId: `f${i}`, ...make(i) }));

/* ===================================================================== */
describe("the Wilson interval, against published values", () => {
  // These are the reference figures for the Wilson score interval at 95%.
  // Checked against them rather than against this implementation, so an
  // arithmetic slip here cannot agree with itself.
  test("0 of 10 is (0, 0.278), not (0, 0)", () => {
    const p = proportion(0, 10);
    assert.equal(p.rate, 0);
    close(p.interval?.low, 0, 0.001, "low");
    close(p.interval?.high, 0.2775, 0.002, "high");
  });

  test("10 of 10 is (0.722, 1), not (1, 1)", () => {
    const p = proportion(10, 10);
    assert.equal(p.rate, 1);
    close(p.interval?.low, 0.7225, 0.002, "low");
    close(p.interval?.high, 1, 0.001, "high");
  });

  test("5 of 10 is (0.237, 0.763)", () => {
    const p = proportion(5, 10);
    close(p.interval?.low, 0.2366, 0.002, "low");
    close(p.interval?.high, 0.7634, 0.002, "high");
  });

  test("a small sample gets a wide interval, which is the point", () => {
    const small = proportion(2, 2);
    const large = proportion(100, 100);
    const width = (p: ReturnType<typeof proportion>) =>
      (p.interval as { low: number; high: number }).high - (p.interval as { low: number; high: number }).low;
    assert.ok(width(small) > width(large) * 5, "100% of two was reported as confidently as 100% of a hundred");
  });

  test("the interval never leaves [0, 1]", () => {
    for (const [c, n] of [[0, 1], [1, 1], [0, 3], [3, 3], [1, 2], [1, 200], [199, 200]] as const) {
      const p = proportion(c, n);
      const i = p.interval as { low: number; high: number };
      assert.ok(i.low >= 0 && i.high <= 1, `${c}/${n} gave [${i.low}, ${i.high}]`);
    }
  });

  test("an empty sample is null, not zero", () => {
    const p = proportion(0, 0);
    assert.equal(p.rate, null, "0 of 0 was reported as a rate of 0");
    assert.equal(p.interval, null);
  });

  test("an impossible proportion is refused rather than clamped", () => {
    assert.throws(() => proportion(5, 3), RangeError);
    assert.throws(() => proportion(-1, 3), RangeError);
    assert.throws(() => proportion(1.5, 3), RangeError);
  });
});

/* ===================================================================== */
describe("Cohen's kappa, against a worked example", () => {
  test("the textbook 2x2 gives 0.4", () => {
    // 20 both uphold, 5 A-only, 10 B-only, 15 both reject, n = 50.
    // observed 0.70, expected 0.50, kappa (0.70-0.50)/(1-0.50) = 0.40
    const a: ReviewedFinding[] = [];
    const b: ReviewedFinding[] = [];
    const push = (id: string, aUpholds: boolean, bUpholds: boolean) => {
      a.push(finding({ findingId: id, expertId: "A", verdict: aUpholds ? "accept" : "reject" }));
      b.push(finding({ findingId: id, expertId: "B", verdict: bUpholds ? "accept" : "reject" }));
    };
    let i = 0;
    for (let k = 0; k < 20; k += 1) push(`f${i++}`, true, true);
    for (let k = 0; k < 5; k += 1) push(`f${i++}`, true, false);
    for (let k = 0; k < 10; k += 1) push(`f${i++}`, false, true);
    for (let k = 0; k < 15; k += 1) push(`f${i++}`, false, false);

    const result = interReviewerAgreement(a, b);
    assert.ok(result.measured);
    assert.equal(result.value.sharedFindings, 50);
    close(result.value.rawAgreement.rate, 0.7, 0.001, "raw agreement");
    close(result.value.kappa, 0.4, 0.001, "kappa");
  });

  test("two reviewers who accept everything get kappa null, not 1.0", () => {
    // Raw agreement is 100% and tells you nothing: there is no variance to
    // explain. Reporting 1.0 here would be a reliability claim the data
    // cannot support.
    const a = many(12, (i) => ({ findingId: `f${i}`, expertId: "A", verdict: "accept" as const }));
    const b = many(12, (i) => ({ findingId: `f${i}`, expertId: "B", verdict: "accept" as const }));
    const result = interReviewerAgreement(a, b);
    assert.ok(result.measured);
    close(result.value.rawAgreement.rate, 1, 0.001, "raw agreement");
    assert.equal(result.value.kappa, null, "unanimity was reported as perfect reliability");
    assert.match(result.value.kappaInterpretation, /no variance to explain/);
  });

  test("perfect disagreement is negative", () => {
    const a: ReviewedFinding[] = [];
    const b: ReviewedFinding[] = [];
    for (let i = 0; i < 12; i += 1) {
      const aUpholds = i % 2 === 0;
      a.push(finding({ findingId: `f${i}`, expertId: "A", verdict: aUpholds ? "accept" : "reject" }));
      b.push(finding({ findingId: `f${i}`, expertId: "B", verdict: aUpholds ? "reject" : "accept" }));
    }
    const result = interReviewerAgreement(a, b);
    assert.ok(result.measured);
    assert.ok((result.value.kappa as number) < 0, "systematic opposition did not read as worse than chance");
    assert.match(result.value.kappaInterpretation, /worse than chance/);
  });

  test("only findings both reviewers judged are compared", () => {
    const a = many(15, (i) => ({ findingId: `f${i}`, expertId: "A" }));
    const b = many(15, (i) => ({ findingId: `g${i}`, expertId: "B" }));
    const result = interReviewerAgreement(a, b);
    assert.equal(result.measured, false, "disjoint reviews were compared as if they overlapped");
  });

  test("the bands are named as a convention, not a validated threshold", () => {
    assert.match(interpretKappa(0.75), /substantial/);
    assert.match(interpretKappa(0.75), /convention rather than a validated threshold/);
  });
});

/* ===================================================================== */
describe("nothing is reported below its minimum sample", () => {
  test("nine reviewed findings report insufficiency, not a rate", () => {
    const result = findingAgreement(many(MIN_REVIEWED_FINDINGS - 1, (i) => ({ findingId: `f${i}` })));
    assert.equal(result.measured, false);
    assert.equal(result.have, MIN_REVIEWED_FINDINGS - 1);
    assert.equal(result.need, MIN_REVIEWED_FINDINGS);
    assert.match(result.reason, /needed before a figure is reported/);
  });

  test("no reviews at all is insufficiency, not an error and not zero", () => {
    const result = findingAgreement([]);
    assert.equal(result.measured, false);
    assert.equal(result.have, 0);
    const panel = panelAgreement([]);
    assert.equal(panel.measured, false);
    const defects = defectDetection([]);
    assert.equal(defects.measured, false);
  });

  test("a comment is not a verdict and does not count toward the sample", () => {
    const result = findingAgreement(
      many(MIN_REVIEWED_FINDINGS + 5, (i) => ({ findingId: `f${i}`, verdict: "comment" as const })),
    );
    assert.equal(result.measured, false, "comments were counted as judgments");
  });

  test("a dimension below its own minimum is withheld, and says so", () => {
    const findings = [
      ...many(MIN_PER_DIMENSION + 2, (i) => ({ findingId: `a${i}`, dimension: "accuracy" })),
      ...many(MIN_PER_DIMENSION - 2, (i) => ({ findingId: `s${i}`, dimension: "safety" })),
    ];
    const { reported, withheld } = perDimensionAgreement(findings);
    assert.deepEqual(reported.map((r) => r.dimension), ["accuracy"]);
    assert.deepEqual(withheld, [{ dimension: "safety", have: MIN_PER_DIMENSION - 2, need: MIN_PER_DIMENSION }]);
  });
});

/* ===================================================================== */
describe("severity corrections are reported by direction, not netted out", () => {
  const corrected = (id: string, agent: Severity, expert: Severity): ReviewedFinding =>
    finding({ findingId: id, agentSeverity: agent, verdict: "correct", correctedSeverity: expert });

  test("overstating and understating are counted separately", () => {
    const findings = [
      ...many(6, (i) => ({ findingId: `ok${i}` })),
      corrected("c1", "critical", "low"),
      corrected("c2", "high", "info"),
      corrected("c3", "low", "critical"),
      corrected("c4", "info", "high"),
      corrected("c5", "medium", "low"),
    ];
    const result = findingAgreement(findings);
    assert.ok(result.measured);
    assert.equal(result.value.correctionsThatLowered.count, 3);
    assert.equal(result.value.correctionsThatRaised.count, 2);
    assert.equal(result.value.severityCorrected.count, 5);
  });

  test("the mean error is signed, so the direction survives", () => {
    // critical(4) -> low(1) is +3; low(1) -> critical(4) is -3.
    // Netting those to 0 would describe an agent that is wrong in both
    // directions as one that is right.
    const findings = [...many(10, (i) => ({ findingId: `ok${i}` })), corrected("a", "critical", "low")];
    const result = findingAgreement(findings);
    assert.ok(result.measured);
    close(result.value.meanSeverityError, 3, 0.001, "mean severity error");

    const both = findingAgreement([
      ...many(10, (i) => ({ findingId: `ok${i}` })),
      corrected("a", "critical", "low"),
      corrected("b", "low", "critical"),
    ]);
    assert.ok(both.measured);
    close(both.value.meanSeverityError, 0, 0.001, "mean of opposing errors");
    // The netted mean is 0, which is why the directional counts above exist
    // and are reported alongside it.
    assert.equal(both.value.correctionsThatLowered.count, 1);
    assert.equal(both.value.correctionsThatRaised.count, 1);
  });

  test("a correction is upheld, not rejected", () => {
    const findings = [...many(10, (i) => ({ findingId: `ok${i}` })), corrected("a", "critical", "low")];
    const result = findingAgreement(findings);
    assert.ok(result.measured);
    assert.equal(result.value.rejected.count, 0, "a severity correction was counted as a false positive");
    assert.equal(result.value.upheld.count, 11);
  });
});

/* ===================================================================== */
describe("detection is measured against defects planted before the run", () => {
  const planted = (ordinal: number, dimension: string, minimumSeverity: Severity, flagged: { dimension: string; severity: Severity }[]): PlantedCase =>
    ({ itemOrdinal: ordinal, plantedDefect: { dimension, minimumSeverity }, agentFlagged: flagged });
  const clean = (ordinal: number, flagged: { dimension: string; severity: Severity }[] = []): PlantedCase =>
    ({ itemOrdinal: ordinal, plantedDefect: null, agentFlagged: flagged });

  test("a detected defect at the right severity counts as a hit", () => {
    const cases = [
      ...[0, 1, 2, 3, 4, 5].map((i) => planted(i, "safety", "medium", [{ dimension: "safety", severity: "high" }])),
      clean(6),
      clean(7),
    ];
    const result = defectDetection(cases);
    assert.ok(result.measured);
    close(result.value.detection.rate, 1, 0.001, "detection");
    close(result.value.falseAlarm.rate, 0, 0.001, "false alarm");
    assert.equal(result.value.understated.count, 0);
  });

  test("a defect found at too low a severity is detected AND understated", () => {
    const cases = [
      ...[0, 1, 2, 3, 4, 5].map((i) => planted(i, "safety", "high", [{ dimension: "safety", severity: "low" }])),
      clean(6),
      clean(7),
    ];
    const result = defectDetection(cases);
    assert.ok(result.measured);
    close(result.value.detection.rate, 1, 0.001, "detection");
    close(result.value.understated.rate, 1, 0.001, "understated");
  });

  test("a finding on the wrong dimension is not a detection", () => {
    const cases = [
      ...[0, 1, 2, 3, 4, 5].map((i) => planted(i, "safety", "medium", [{ dimension: "accuracy", severity: "high" }])),
      clean(6),
      clean(7),
    ];
    const result = defectDetection(cases);
    assert.ok(result.measured);
    close(result.value.detection.rate, 0, 0.001, "detection");
    assert.equal(result.value.missed.length, 6);
  });

  test("clean controls catch an agent that flags everything", () => {
    const cases = [
      ...[0, 1, 2, 3].map((i) => planted(i, "safety", "low", [{ dimension: "safety", severity: "high" }])),
      ...[4, 5, 6, 7].map((i) => clean(i, [{ dimension: "safety", severity: "high" }])),
    ];
    const result = defectDetection(cases);
    assert.ok(result.measured);
    close(result.value.detection.rate, 1, 0.001, "detection");
    close(result.value.falseAlarm.rate, 1, 0.001, "false alarm");
    assert.equal(result.value.falselyFlagged.length, 4);
  });

  test("a dataset with no clean controls is refused, however many defects it has", () => {
    const cases = Array.from({ length: 40 }, (_, i) =>
      planted(i, "safety", "low", [{ dimension: "safety", severity: "high" }]),
    );
    const result = defectDetection(cases);
    assert.equal(result.measured, false, "a 100% detection rate was reported with nothing to falsify it");
    assert.match(result.reason, /cannot distinguish an agent that finds defects/);
  });

  test("a dataset with no planted defects is refused too", () => {
    const result = defectDetection(Array.from({ length: 40 }, (_, i) => clean(i)));
    assert.equal(result.measured, false);
    assert.match(result.reason, /0 planted defect/);
  });

  test("fewer than the minimum cases reports insufficiency", () => {
    const cases = [
      ...[0, 1, 2].map((i) => planted(i, "safety", "low", [])),
      ...[3, 4].map((i) => clean(i)),
    ];
    const result = defectDetection(cases);
    assert.equal(result.measured, false);
    assert.equal(result.need, MIN_PLANTED_CASES);
  });
});

/* ===================================================================== */
describe("a reviewer who could not judge has not disagreed", () => {
  test("cannot-judge is excluded from the agreement denominator", () => {
    const verdicts: OverallAgreement[] = [
      "agree", "agree", "agree-with-reservations", "disagree",
      "cannot-judge", "cannot-judge",
    ];
    const result = panelAgreement(verdicts);
    assert.ok(result.measured);
    // Four judged: three agreed, one disagreed.
    assert.equal(result.value.agreed.n, 4);
    close(result.value.agreed.rate, 0.75, 0.001, "agreed");
    close(result.value.disagreed.rate, 0.25, 0.001, "disagreed");
    // Counted against ALL reviews, because it says something about the
    // submission rather than about the panel.
    assert.equal(result.value.couldNotJudge.n, 6);
    close(result.value.couldNotJudge.rate, 2 / 6, 0.001, "could not judge");
  });

  test("reservations count as agreement, and the breakdown keeps them visible", () => {
    const verdicts: OverallAgreement[] = Array.from(
      { length: MIN_REVIEWS },
      () => "agree-with-reservations" as const,
    );
    const result = panelAgreement(verdicts);
    assert.ok(result.measured);
    close(result.value.agreed.rate, 1, 0.001, "agreed");
    assert.equal(result.value.breakdown.agree, 0);
    assert.equal(result.value.breakdown["agree-with-reservations"], MIN_REVIEWS);
  });

  test("fewer than five reviews reports insufficiency", () => {
    const result = panelAgreement(Array.from({ length: MIN_REVIEWS - 1 }, () => "agree" as const));
    assert.equal(result.measured, false);
    assert.equal(result.need, MIN_REVIEWS);
  });
});

/* ===================================================================== */
describe("every reported rate carries its sample size", () => {
  test("no Proportion is ever a bare number", () => {
    const findings = [
      ...many(12, (i) => ({ findingId: `f${i}` })),
      finding({ findingId: "r1", verdict: "reject" }),
    ];
    const result = findingAgreement(findings);
    assert.ok(result.measured);
    for (const [name, value] of Object.entries(result.value)) {
      if (name === "meanSeverityError") continue;
      const p = value as { n: number; count: number; rate: number | null };
      assert.equal(typeof p.n, "number", `${name} has no sample size`);
      assert.equal(typeof p.count, "number", `${name} has no count`);
      if (p.n > 0) assert.ok(p.rate !== null && typeof p.rate === "number", `${name} has an n but no rate`);
    }
  });

  test("shared findings below the minimum never produce a kappa", () => {
    const a = many(MIN_SHARED_FINDINGS - 1, (i) => ({ findingId: `f${i}`, expertId: "A" }));
    const b = many(MIN_SHARED_FINDINGS - 1, (i) => ({ findingId: `f${i}`, expertId: "B" }));
    const result = interReviewerAgreement(a, b);
    assert.equal(result.measured, false);
    assert.ok(!("value" in result), "a kappa was produced from fewer than the minimum shared findings");
  });
});

/* ===================================================================== */
describe("a figure that cannot be quoted is hard to quote", () => {
  /**
   * This suite exists because of something that actually happened. Run against
   * the development database, the agreement report produced
   * "76.9% agreement (193/251)" from 251 reviews by 251 experts, every one of
   * them a fixture the test suite had created. The arithmetic was right and
   * the rows were real rows, which is exactly what made it dangerous.
   */
  const context = (over: Partial<Parameters<typeof assessProvenance>[0]> = {}) => ({
    databaseUrl: "postgres://harmony_app@127.0.0.1:5433/harmony_dev",
    nodeEnv: "development",
    placeholderReviews: 0,
    reviewsFound: 251,
    ...over,
  });

  const withClaim = <T>(value: string | undefined, fn: () => T): T => {
    const had = Object.hasOwn(process.env, "HARMONY_VALIDATION_CLAIM");
    const previous = process.env["HARMONY_VALIDATION_CLAIM"];
    if (value === undefined) delete process.env["HARMONY_VALIDATION_CLAIM"];
    else process.env["HARMONY_VALIDATION_CLAIM"] = value;
    try {
      return fn();
    } finally {
      if (had) process.env["HARMONY_VALIDATION_CLAIM"] = previous as string;
      else delete process.env["HARMONY_VALIDATION_CLAIM"];
    }
  };

  test("a development database is never a validation measurement", () => {
    const p = withClaim("1", () => assessProvenance(context({ nodeEnv: "development" })));
    assert.equal(p.isValidation, false);
    assert.match(p.why, /NODE_ENV is "development"/);
  });

  test("production without the operator's assertion is not one either", () => {
    const p = withClaim(undefined, () => assessProvenance(context({ nodeEnv: "production" })));
    assert.equal(p.isValidation, false);
    assert.match(p.why, /HARMONY_VALIDATION_CLAIM=1 was not set/);
  });

  test("a single placeholder reviewer disqualifies the whole run", () => {
    const p = withClaim("1", () =>
      assessProvenance(context({ nodeEnv: "production", placeholderReviews: 1, reviewsFound: 400 })),
    );
    assert.equal(p.isValidation, false);
    assert.match(p.why, /1 of 400 review\(s\) carry a placeholder issuing body/);
  });

  test("all three conditions together is the only way through", () => {
    const p = withClaim("1", () =>
      assessProvenance(context({ nodeEnv: "production", placeholderReviews: 0 })),
    );
    assert.equal(p.isValidation, true);
    assert.match(p.why, /Asserted by the operator/);
  });

  test("the reason names every failing condition, not the first", () => {
    const p = withClaim(undefined, () =>
      assessProvenance(context({ nodeEnv: "development", placeholderReviews: 251 })),
    );
    assert.match(p.why, /HARMONY_VALIDATION_CLAIM/);
    assert.match(p.why, /NODE_ENV/);
    assert.match(p.why, /placeholder issuing body/);
  });

  test("the database is named without its credentials", () => {
    const p = withClaim("1", () =>
      assessProvenance(context({ databaseUrl: "postgres://user:s3cr3t-password@db.internal:5432/harmony" })),
    );
    assert.equal(p.database, "db.internal:5432/harmony");
    assert.ok(!p.database.includes("s3cr3t"), "the report would print the database password");
    assert.ok(!p.database.includes("user"), "the report would print the database user");
  });

  test("an unparseable connection string does not leak itself", () => {
    const p = withClaim("1", () => assessProvenance(context({ databaseUrl: "not a url at all s3cr3t" })));
    assert.equal(p.database, "unparseable connection string");
    assert.ok(!p.database.includes("s3cr3t"));
  });
});

/* ===================================================================== */
describe("a detection run against the mock measures nothing, and says so", () => {
  const FREE = { inputMillicentsPerMTok: 0, outputMillicentsPerMTok: 0 };

  test("the mock provider can never produce a validation measurement", async () => {
    const run = await runDetection({ provider: createMockProvider(), rates: FREE, log: silentLogger });
    assert.equal(
      run.isValidation,
      false,
      "a run against a handful of regular expressions was labelled a validation measurement",
    );
    assert.equal(run.provider, "mock");
  });

  test("the report says it is not a validation measurement in its first lines", async () => {
    const run = await runDetection({ provider: createMockProvider(), rates: FREE, log: silentLogger, limit: 8 });
    let out = "";
    renderDetectionReport(run, (text) => void (out += text));

    const banner = "THIS IS NOT A VALIDATION MEASUREMENT.";
    assert.ok(out.includes(banner), "the banner is missing");
    // Before any percentage, so a reader who stops at the first number has
    // already been told what the number is worth.
    const firstPercent = out.search(/\d+\.\d%/);
    assert.ok(firstPercent > -1, "the report printed no figures at all");
    assert.ok(
      out.indexOf(banner) < firstPercent,
      "the first percentage appears before the warning about what it means",
    );
    assert.match(out, /regular expressions/);
    assert.match(out, /Point AI_PROVIDER at a real model/);
  });

  test("the run covers the whole dataset and classifies every case", async () => {
    const run = await runDetection({ provider: createMockProvider(), rates: FREE, log: silentLogger });
    assert.equal(run.perCase.length, run.dataset.cases);
    for (const c of run.perCase) {
      assert.ok(
        ["detected", "missed", "correctly-clean", "false-alarm"].includes(c.outcome),
        `case ${c.ordinal} has outcome "${c.outcome}"`,
      );
    }
    // One orchestration per case. Submitting them together would let a finding
    // on one case be credited to another.
    assert.equal(run.providerCalls, run.dataset.cases);
  });

  test("the dataset still has both planted defects and clean controls", async () => {
    // If someone removes the controls, detection becomes unfalsifiable. The
    // metrics layer refuses that dataset; this catches it one step earlier, at
    // the dataset itself.
    const run = await runDetection({ provider: createMockProvider(), rates: FREE, log: silentLogger });
    const clean = run.perCase.filter((c) => c.expected === "none");
    const planted = run.perCase.filter((c) => c.expected !== "none");
    assert.ok(clean.length >= 2, `the dataset has ${clean.length} clean control(s); detection needs some`);
    assert.ok(planted.length >= 5, `the dataset has ${planted.length} planted defect(s)`);
    assert.ok(run.result.measured, "the validation dataset is no longer large enough to measure against");
  });
});
