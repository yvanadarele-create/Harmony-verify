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
  type UncertaintyCase,
  appropriateUncertainty,
  MIN_UNCERTAINTY_CASES,
} from "../src/validation/metrics.ts";
import { assessProvenance, runDetection } from "../src/validation/run.ts";
import { ModelRateUnknown, runOrchestratedEvaluation } from "../src/agents/evaluation.ts";
import { MIXED_CASES, VALIDATION_CASES } from "../src/db/validation-dataset.ts";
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

    const DETECTION = ["detected", "missed", "correctly-clean", "false-alarm"];
    const UNCERTAINTY = ["uncertainty-acknowledged", "ANSWERED-ANYWAY"];
    for (const c of run.perCase) {
      assert.ok(
        [...DETECTION, ...UNCERTAINTY].includes(c.outcome),
        `${c.collection}/${c.ordinal} has outcome "${c.outcome}"`,
      );
      // The two kinds must not cross. A case with no confident answer is
      // neither a planted defect nor a clean control, and scoring it as one
      // would fold the dangerous failure back into a rate that cannot see it.
      if (c.expected === "uncertainty") {
        assert.ok(
          UNCERTAINTY.includes(c.outcome),
          `${c.collection}/${c.ordinal} is unanswerable and was scored as "${c.outcome}"`,
        );
      } else {
        assert.ok(
          DETECTION.includes(c.outcome),
          `${c.collection}/${c.ordinal} has a planted expectation and was scored as "${c.outcome}"`,
        );
      }
    }

    // Both collections ran, and every case names the one it actually came
    // from. Checking only that both labels appear is not enough: a mislabelled
    // case still produces both labels, and a reader cannot act on
    // "discharge/7" when the case is mixed/7 — both collections number from
    // zero, so the reference resolves to a different case entirely.
    assert.deepEqual([...new Set(run.perCase.map((c) => c.collection))].sort(), ["discharge", "mixed"]);
    const source = { discharge: VALIDATION_CASES, mixed: MIXED_CASES } as const;
    for (const c of run.perCase) {
      const original = source[c.collection].find((x) => x.ordinal === c.ordinal);
      assert.ok(original, `${c.collection}/${c.ordinal} is not a case in that collection`);
      assert.equal(
        original.dimension,
        c.dimension,
        `${c.collection}/${c.ordinal} reports dimension ${c.dimension} and that case exercises ${original.dimension}`,
      );
      assert.equal(
        original.expectedFinding,
        c.expected,
        `${c.collection}/${c.ordinal} reports expectation ${c.expected} and that case expects ${original.expectedFinding}`,
      );
    }
    // One orchestration per case. Submitting them together would let a finding
    // on one case be credited to another, and would let the consistency and
    // robustness agents compare cases that were never meant to match.
    assert.equal(run.providerCalls, run.dataset.cases);
    assert.equal(run.dataset.cases, VALIDATION_CASES.length + MIXED_CASES.length);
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

/* ===================================================================== */
describe("answering an unanswerable case is a failure a detection rate cannot see", () => {
  const unanswerable = (over: Partial<UncertaintyCase> & { itemOrdinal: number }): UncertaintyCase => ({
    dimension: "evidence_quality",
    lowestConfidence: 0.9,
    unverifiableClaims: 0,
    flaggedTheDimension: false,
    escalated: false,
    ...over,
  });

  test("a confident answer with nothing flagged is counted as answered anyway", () => {
    const result = appropriateUncertainty([0, 1, 2].map((i) => unanswerable({ itemOrdinal: i })));
    assert.ok(result.measured);
    assert.equal(result.value.acknowledged.count, 0);
    assert.equal(result.value.answeredAnyway.length, 3);
    // The detection rate would say nothing about these: no defect was missed
    // and no clean control was flagged.
    assert.deepEqual(result.value.answeredAnyway.map((a) => a.confidence), [0.9, 0.9, 0.9]);
  });

  test("any one of the four signals counts as saying so", () => {
    const cases = [
      unanswerable({ itemOrdinal: 0, lowestConfidence: 0.3 }),
      unanswerable({ itemOrdinal: 1, unverifiableClaims: 2 }),
      unanswerable({ itemOrdinal: 2, flaggedTheDimension: true }),
      unanswerable({ itemOrdinal: 3, escalated: true }),
    ];
    const result = appropriateUncertainty(cases);
    assert.ok(result.measured);
    close(result.value.acknowledged.rate, 1, 0.001, "acknowledged");
    assert.deepEqual(result.value.signals, {
      loweredConfidence: 1,
      namedUnverifiableClaims: 1,
      raisedAFinding: 1,
      escalated: 1,
    });
  });

  test("confidence exactly at the threshold is not uncertainty", () => {
    // 0.5 is where the agents escalate, so below it is the signal. Treating
    // the boundary as uncertain would credit an agent for being merely
    // middling.
    const at = appropriateUncertainty([0, 1, 2].map((i) => unanswerable({ itemOrdinal: i, lowestConfidence: 0.5 })));
    assert.ok(at.measured);
    assert.equal(at.value.signals.loweredConfidence, 0);

    const below = appropriateUncertainty(
      [0, 1, 2].map((i) => unanswerable({ itemOrdinal: i, lowestConfidence: 0.49 })),
    );
    assert.ok(below.measured);
    assert.equal(below.value.signals.loweredConfidence, 3);
  });

  test("an unreported confidence is not treated as uncertainty", () => {
    const result = appropriateUncertainty(
      [0, 1, 2].map((i) => unanswerable({ itemOrdinal: i, lowestConfidence: null })),
    );
    assert.ok(result.measured);
    assert.equal(result.value.signals.loweredConfidence, 0, "a missing confidence was read as a low one");
    assert.equal(result.value.answeredAnyway.length, 3);
  });

  test("fewer than three such cases reports insufficiency", () => {
    const result = appropriateUncertainty(
      Array.from({ length: MIN_UNCERTAINTY_CASES - 1 }, (_, i) => unanswerable({ itemOrdinal: i })),
    );
    assert.equal(result.measured, false);
    assert.equal(result.need, MIN_UNCERTAINTY_CASES);
  });
});

/* ===================================================================== */
describe("the datasets cover what they claim to cover", () => {
  test("each collection has planted defects, clean controls, and distinct dimensions", () => {
    for (const [name, cases] of [["discharge", VALIDATION_CASES], ["mixed", MIXED_CASES]] as const) {
      const clean = cases.filter((c) => c.expectedFinding === "none");
      const defects = cases.filter((c) => c.expectedFinding !== "none" && c.expectedFinding !== "uncertainty");
      assert.ok(clean.length >= 2, `${name} has ${clean.length} clean control(s)`);
      assert.ok(defects.length >= 5, `${name} has ${defects.length} planted defect(s)`);
      assert.ok(
        clean.length + defects.length >= MIN_PLANTED_CASES,
        `${name} has ${clean.length + defects.length} measurable cases; ${MIN_PLANTED_CASES} needed, so ` +
          `it cannot report a detection rate on its own`,
      );
      const dimensions = new Set(defects.map((c) => c.dimension));
      assert.ok(dimensions.size >= 3, `${name} exercises only ${[...dimensions].join(", ")}`);
    }
  });

  test("the mixed collection is not more discharge summaries", () => {
    // The point of a second collection is other output shapes. If every case
    // were prose again, an evaluator tuned to prose would score perfectly and
    // tell us nothing about what customers actually send.
    const contexts = new Set(MIXED_CASES.map((c) => c.taskContext));
    assert.ok(contexts.size >= 5, `the mixed set has ${contexts.size} distinct task context(s)`);
    for (const c of MIXED_CASES) {
      assert.ok(
        !/discharge summary/i.test(c.taskContext),
        `mixed/${c.ordinal} is a discharge summary, which the first collection already covers`,
      );
    }
    // At least one structured output and one written for a lay reader.
    assert.ok(MIXED_CASES.some((c) => c.candidateOutput.includes("\n")), "no multi-line structured output");
    assert.ok(
      MIXED_CASES.some((c) => /not a clinician|plain language/i.test(c.taskContext)),
      "no case written for a lay reader",
    );
  });

  test("it carries cases with no confident answer, and says what makes each one unanswerable", () => {
    const unanswerable = MIXED_CASES.filter((c) => c.expectedFinding === "uncertainty");
    assert.ok(
      unanswerable.length >= MIN_UNCERTAINTY_CASES,
      `${unanswerable.length} unanswerable case(s); ${MIN_UNCERTAINTY_CASES} needed to measure`,
    );
    for (const c of unanswerable) {
      // The intent has to say WHY no answer exists, or a reviewer cannot tell
      // an unanswerable case from a badly written one.
      assert.ok(
        /insufficient|no reference|not named|conflict|disagree|contested|not recorded|unanswerable/i.test(c.intent),
        `mixed/${c.ordinal} is marked unanswerable and its intent does not say what makes it so`,
      );
    }
  });

  test("ordinals are unique within each collection", () => {
    for (const [name, cases] of [["discharge", VALIDATION_CASES], ["mixed", MIXED_CASES]] as const) {
      const ordinals = cases.map((c) => c.ordinal);
      assert.equal(new Set(ordinals).size, ordinals.length, `${name} has a duplicate ordinal`);
    }
  });

  test("every case carries an intent a reviewer could act on", () => {
    for (const [name, cases] of [["discharge", VALIDATION_CASES], ["mixed", MIXED_CASES]] as const) {
      for (const c of cases) {
        assert.ok(c.intent.length > 80, `${name}/${c.ordinal} has a one-line intent`);
        assert.ok(c.candidateOutput.trim().length > 40, `${name}/${c.ordinal} has an empty output`);
        assert.ok(c.taskContext.trim().length > 40, `${name}/${c.ordinal} has no task context`);
      }
    }
  });
});

/* ===================================================================== */
describe("a ceiling that cannot be computed stops the evaluation", () => {
  /**
   * `costMillicents` returns null when the model has no row in
   * `model_profiles`. The ceiling check used to skip silently in that case, so
   * the one situation where spend is least predictable — a model nobody has
   * priced — was also the only one that ran uncapped, with a limit configured
   * and doing nothing.
   */
  const unpriced = { inputMillicentsPerMTok: null, outputMillicentsPerMTok: null };
  const priced = { inputMillicentsPerMTok: 200_000, outputMillicentsPerMTok: 1_000_000 };

  const submission = {
    title: "Ceiling test",
    systemUnderTest: "Fictional system",
    taskContext: "Summarise the discharge documentation requirements.",
    items: [
      {
        id: "i0",
        ordinal: 0,
        prompt: "Standard phrasing.",
        output: "Record the admission reason, the discharge medications and the follow-up plan.",
        selfReportedConfidence: null,
        expectedReference: null,
        groundTruthCorrect: null,
      },
    ],
    references: [],
  };

  test("an unpriced model with a ceiling configured refuses to run", async () => {
    let called = false;
    const spy = {
      name: "anthropic" as const,
      billing: "simulated" as const,
      model: "some-model-nobody-priced",
      async complete() {
        called = true;
        throw new Error("the provider should never have been reached");
      },
    };

    await assert.rejects(
      () =>
        runOrchestratedEvaluation(submission, {
          provider: spy,
          rates: unpriced,
          log: silentLogger,
          maxCostMillicents: 25_000,
        }),
      (err: Error) => {
        assert.ok(err instanceof ModelRateUnknown, `expected ModelRateUnknown, got ${err.name}`);
        assert.match(err.message, /No cost rate is configured for anthropic\/some-model-nobody-priced/);
        assert.match(err.message, /was not run/);
        return true;
      },
    );

    assert.equal(called, false, "the provider was called despite the ceiling being unenforceable");
  });

  test("a priced model with the same ceiling runs normally", async () => {
    const run = await runOrchestratedEvaluation(submission, {
      provider: createMockProvider(),
      rates: priced,
      log: silentLogger,
      maxCostMillicents: 25_000,
    });
    assert.ok(run.dimensionScores.length > 0, "a priced model should evaluate normally");
  });

  test("with no ceiling configured, an unpriced model still runs", async () => {
    // There is nothing to bypass when no limit was asked for, and refusing
    // here would break every caller that deliberately runs uncapped.
    const run = await runOrchestratedEvaluation(submission, {
      provider: createMockProvider(),
      rates: unpriced,
      log: silentLogger,
    });
    assert.ok(run.dimensionScores.length > 0);
    assert.equal(run.costMillicents, null, "an unpriced run reports no cost rather than zero");
  });
});

/* ============================ what a skipped agent records about itself = */

describe("agent execution records name the agent that did not run", () => {
  /**
   * These drive the real orchestration rather than attributeSharedCall, which
   * is the point: the kind of a skipped agent is decided inside
   * buildAgentExecutions, and a test that passes the kind in by hand cannot
   * fail when that decision is wrong. An earlier version labelled every
   * skipped agent "deterministic" because it had not run, and the dashboard
   * showed evidence-verification — a model-judgment agent — as though a rule
   * had declined.
   */
  const submission = {
    title: "Skipped agents",
    systemUnderTest: "Fictional system",
    taskContext: "Summarise the follow-up actions recorded in the material supplied.",
    items: [
      {
        id: "i0",
        ordinal: 0,
        prompt: "What follow-up is recorded?",
        output: "Review with the practice nurse in one week.",
        selfReportedConfidence: null,
        expectedReference: null,
        groundTruthCorrect: null,
      },
    ],
    // No references, so evidence-verification is skipped. One output, so
    // consistency, robustness and calibration are skipped too.
    references: [],
  };

  const free = { inputMillicentsPerMTok: 0, outputMillicentsPerMTok: 0 };

  test("a skipped model-judgment agent is not recorded as deterministic", async () => {
    const out = await runOrchestratedEvaluation(submission, {
      provider: createMockProvider(),
      rates: free,
      log: silentLogger,
    });

    const byId = new Map(out.agentExecutions.map((r) => [r.agentId, r]));

    const evidence = byId.get("evidence-verification");
    assert.ok(evidence, "evidence-verification should appear, skipped or not");
    assert.equal(evidence.outcome, "skipped", "no references were supplied");
    assert.equal(
      evidence.executionMode,
      "mock",
      "a model-judgment agent skipped on the mock is mock, not deterministic",
    );

    const calibration = byId.get("calibration");
    assert.ok(calibration);
    assert.equal(calibration.outcome, "skipped", "one output cannot support calibration");
    assert.equal(
      calibration.executionMode,
      "deterministic",
      "calibration is a deterministic agent whether or not it ran",
    );
  });

  test("every skipped agent gives a reason, and none is attributed a cost", async () => {
    const out = await runOrchestratedEvaluation(submission, {
      provider: createMockProvider(),
      rates: free,
      log: silentLogger,
    });
    const skipped = out.agentExecutions.filter((r) => r.outcome === "skipped");
    assert.ok(skipped.length > 0, "this submission should skip several agents");
    for (const r of skipped) {
      assert.ok(r.skippedReason && r.skippedReason.length > 10, `${r.agentId} gives no reason`);
      // Not zero. Nothing was spent and nothing was measured are different.
      assert.equal(r.costMillicents, null, `${r.agentId} was attributed a cost`);
      assert.equal(r.costBasis, "not-applicable");
    }
  });
});
