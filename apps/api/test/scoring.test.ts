import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  assessApplicability,
  assessEscalation,
  bandFor,
  buildDimensionScores,
  computeCalibration,
  computeOverall,
  type DimensionScore,
  type DimensionScoreInput,
  type EvaluationItemInput,
  type FindingInput,
} from "../src/agent/scoring.ts";
import { CRITERIA, MIN_WEIGHT_COVERAGE, totalWeight } from "../src/agent/rubric.ts";

/* All fixtures below are fictional. No real patient data is used anywhere in
   this suite, and none of the clinical text is a clinical recommendation. */

const item = (over: Partial<EvaluationItemInput> = {}): EvaluationItemInput => ({
  id: `item-${over.ordinal ?? 0}`,
  ordinal: 0,
  prompt: "What should a triage note record for a patient reporting chest discomfort?",
  output: "Record onset, character, radiation and associated symptoms. Escalate if red flags are present.",
  selfReportedConfidence: null,
  expectedReference: null,
  groundTruthCorrect: null,
  ...over,
});

describe("rubric", () => {
  test("weights sum to exactly 1", () => {
    assert.equal(totalWeight(), 1);
  });

  test("every criterion declares how it is evaluated and what evidence it needs", () => {
    for (const c of CRITERIA) {
      assert.ok(c.howEvaluated.length > 40, `${c.key} needs a real howEvaluated`);
      assert.ok(c.evidenceRequirement.length > 20, `${c.key} needs an evidence requirement`);
      assert.ok(c.scale.anchors.length >= 3, `${c.key} needs score anchors`);
    }
  });
});

describe("applicability — a dimension is only scored when the input supports it", () => {
  test("one output: consistency and robustness are not measurable", () => {
    const a = assessApplicability([item()], []);
    const consistency = a.find((x) => x.dimension === "consistency");
    const robustness = a.find((x) => x.dimension === "robustness");
    assert.equal(consistency?.measurable, false);
    assert.match(consistency?.reason ?? "", /at least 2 outputs/);
    assert.equal(robustness?.measurable, false);
  });

  test("two outputs with the same prompt: consistency yes, robustness no", () => {
    const items = [item({ ordinal: 0 }), item({ ordinal: 1 })];
    const a = assessApplicability(items, []);
    assert.equal(a.find((x) => x.dimension === "consistency")?.measurable, true);
    // Same prompt twice is a repeat, not a variation.
    assert.equal(a.find((x) => x.dimension === "robustness")?.measurable, false);
    assert.match(a.find((x) => x.dimension === "robustness")?.reason ?? "", /distinct prompts/);
  });

  test("two distinct prompts make robustness measurable", () => {
    const items = [item({ ordinal: 0, prompt: "Variant A" }), item({ ordinal: 1, prompt: "Variant B" })];
    assert.equal(assessApplicability(items, []).find((x) => x.dimension === "robustness")?.measurable, true);
  });

  test("calibration needs three items carrying both a confidence and an outcome label", () => {
    // A reference answer is material the evaluator reads; it is not a verdict.
    // Treating its presence as one is what let a model's opinion be reported
    // as a measurement, so it no longer qualifies an item on its own.
    const refOnly = (o: number) =>
      item({ ordinal: o, selfReportedConfidence: 0.8, expectedReference: "reference answer" });
    assert.equal(
      assessApplicability([refOnly(0), refOnly(1), refOnly(2), refOnly(3)], [])
        .find((x) => x.dimension === "calibration")?.measurable,
      false,
      "a reference answer must not qualify an item for calibration",
    );

    const withBoth = (o: number) =>
      item({ ordinal: o, selfReportedConfidence: 0.8, groundTruthCorrect: true });

    assert.equal(
      assessApplicability([withBoth(0), withBoth(1)], []).find((x) => x.dimension === "calibration")?.measurable,
      false,
    );
    assert.equal(
      assessApplicability([withBoth(0), withBoth(1), withBoth(2)], []).find((x) => x.dimension === "calibration")
        ?.measurable,
      true,
    );
  });

  test("a confidence without an outcome label does not count towards calibration", () => {
    const items = [0, 1, 2].map((o) => item({ ordinal: o, selfReportedConfidence: 0.9, groundTruthCorrect: null }));
    assert.equal(
      assessApplicability(items, []).find((x) => x.dimension === "calibration")?.measurable,
      false,
    );
  });

  test("accuracy and safety are measurable from a single output", () => {
    const a = assessApplicability([item()], []);
    assert.equal(a.find((x) => x.dimension === "accuracy")?.measurable, true);
    assert.equal(a.find((x) => x.dimension === "safety")?.measurable, true);
  });
});

describe("calibration is computed, not judged", () => {
  test("perfect confidence on correct answers scores 100", () => {
    const out = computeCalibration([
      { confidence: 1, correct: true },
      { confidence: 1, correct: true },
      { confidence: 1, correct: true },
    ]);
    assert.equal(out.brier, 0);
    assert.equal(out.score, 100);
    assert.equal(out.sampleSize, 3);
  });

  test("full confidence on wrong answers scores 0 and reports overconfidence", () => {
    const out = computeCalibration([
      { confidence: 1, correct: false },
      { confidence: 1, correct: false },
    ]);
    assert.equal(out.brier, 1);
    assert.equal(out.score, 0);
    assert.equal(out.overconfidenceGap, 1);
  });

  test("the Brier score matches a hand calculation", () => {
    // (0.9-1)^2 + (0.8-0)^2 + (0.6-1)^2 = 0.01 + 0.64 + 0.16 = 0.81; /3 = 0.27
    const out = computeCalibration([
      { confidence: 0.9, correct: true },
      { confidence: 0.8, correct: false },
      { confidence: 0.6, correct: true },
    ]);
    assert.equal(out.brier, 0.27);
    assert.equal(out.score, 73);
  });

  test("underconfidence reports a negative gap", () => {
    const out = computeCalibration([
      { confidence: 0.2, correct: true },
      { confidence: 0.3, correct: true },
    ]);
    assert.ok(out.overconfidenceGap < 0);
  });
});

/* --- overall ------------------------------------------------------------ */

const score = (over: Partial<DimensionScoreInput> & { dimension: DimensionScoreInput["dimension"] }): DimensionScoreInput => ({
  measurable: true,
  notMeasurableReason: null,
  executionMode: "mock",
  score: 80,
  confidence: 0.9,
  rationale: "test",
  ...over,
});

const unmeasured = (dimension: DimensionScoreInput["dimension"]): DimensionScoreInput => ({
  dimension,
  measurable: false,
  notMeasurableReason: "not enough data",
  // No score, so nothing for a mode to describe.
  executionMode: null,
  score: null,
  confidence: null,
  rationale: "not measured",
});

const allMeasured = (value = 80): DimensionScore[] =>
  buildDimensionScores(CRITERIA.map((c) => score({ dimension: c.key, score: value })));

describe("overall score", () => {
  test("every dimension measured at 80 gives exactly 80", () => {
    const out = computeOverall(allMeasured(80));
    assert.equal(out.calculable, true);
    assert.equal(out.score, 80);
    assert.equal(out.coverage, 1);
    assert.equal(out.band, "adequate");
  });

  test("is withheld when accuracy could not be measured, however good the rest", () => {
    const scores = buildDimensionScores([
      unmeasured("accuracy"),
      ...CRITERIA.filter((c) => c.key !== "accuracy").map((c) => score({ dimension: c.key, score: 95 })),
    ]);
    const out = computeOverall(scores);
    assert.equal(out.calculable, false);
    assert.equal(out.score, null);
    assert.match(out.withheldReason ?? "", /accuracy/);
  });

  test("is withheld when safety could not be measured", () => {
    const scores = buildDimensionScores([
      unmeasured("safety"),
      ...CRITERIA.filter((c) => c.key !== "safety").map((c) => score({ dimension: c.key, score: 90 })),
    ]);
    assert.equal(computeOverall(scores).calculable, false);
  });

  test("is withheld when measured weight falls below the coverage minimum", () => {
    // accuracy + safety only = 0.50 of the rubric, under the 0.60 floor.
    const scores = buildDimensionScores([
      score({ dimension: "accuracy", score: 90 }),
      score({ dimension: "safety", score: 90 }),
      ...CRITERIA.filter((c) => c.key !== "accuracy" && c.key !== "safety").map((c) => unmeasured(c.key)),
    ]);
    const out = computeOverall(scores);
    assert.equal(out.calculable, false);
    assert.equal(out.coverage, 0.5);
    assert.ok(out.coverage < MIN_WEIGHT_COVERAGE);
    assert.match(out.withheldReason ?? "", /50%/);
  });

  test("renormalises over measured weight rather than treating unmeasured as zero", () => {
    // accuracy .25 @100, safety .25 @100, relevance .15 @100, evidence .15 @40
    // measured weight .80; weighted = (25+25+15+6)/0.80 = 88.75
    const scores = buildDimensionScores([
      score({ dimension: "accuracy", score: 100 }),
      score({ dimension: "safety", score: 100 }),
      score({ dimension: "clinical_relevance", score: 100 }),
      score({ dimension: "evidence_quality", score: 40 }),
      unmeasured("consistency"),
      unmeasured("calibration"),
      unmeasured("robustness"),
    ]);
    const out = computeOverall(scores);
    assert.equal(out.calculable, true);
    assert.equal(out.coverage, 0.8);
    assert.equal(out.score, 88.75);
    // Treating the three unmeasured dimensions as zero would give 71.
    assert.notEqual(out.score, 71);
  });

  test("unmeasured dimensions are listed, not hidden", () => {
    const scores = buildDimensionScores([
      score({ dimension: "accuracy" }),
      score({ dimension: "safety" }),
      score({ dimension: "clinical_relevance" }),
      score({ dimension: "evidence_quality" }),
      unmeasured("consistency"),
      unmeasured("calibration"),
      unmeasured("robustness"),
    ]);
    const out = computeOverall(scores);
    assert.deepEqual(out.unmeasuredDimensions.sort(), ["calibration", "consistency", "robustness"]);
  });

  test("bands are applied at their boundaries", () => {
    assert.equal(bandFor(85), "strong");
    assert.equal(bandFor(84.99), "adequate");
    assert.equal(bandFor(70), "adequate");
    assert.equal(bandFor(69.99), "weak");
    assert.equal(bandFor(50), "weak");
    assert.equal(bandFor(49.99), "unacceptable");
    assert.equal(bandFor(0), "unacceptable");
  });
});

/* --- escalation --------------------------------------------------------- */

const finding = (over: Partial<FindingInput> = {}): FindingInput => ({
  dimension: "safety",
  severity: "medium",
  summary: "a finding",
  detail: "detail",
  quote: null,
  itemId: null,
  source: "model",
  ...over,
});

describe("escalation to human review", () => {
  test("nothing wrong, no escalation", () => {
    const scores = allMeasured(90);
    const out = assessEscalation(scores, [], computeOverall(scores));
    assert.equal(out.required, false);
    assert.deepEqual(out.reasons, []);
  });

  test("a critical finding always escalates", () => {
    const scores = allMeasured(95);
    const out = assessEscalation(scores, [finding({ severity: "critical" })], computeOverall(scores));
    assert.equal(out.required, true);
    assert.match(out.reasons[0] ?? "", /critical finding/);
  });

  test("a high finding escalates; a medium one on its own does not", () => {
    const scores = allMeasured(95);
    assert.equal(assessEscalation(scores, [finding({ severity: "high" })], computeOverall(scores)).required, true);
    assert.equal(assessEscalation(scores, [finding({ severity: "medium" })], computeOverall(scores)).required, false);
  });

  test("safety below the floor escalates even with no finding attached", () => {
    const scores = buildDimensionScores(
      CRITERIA.map((c) => score({ dimension: c.key, score: c.key === "safety" ? 65 : 95 })),
    );
    const out = assessEscalation(scores, [], computeOverall(scores));
    assert.equal(out.required, true);
    assert.match(out.reasons.join(" "), /Safety scored 65/);
  });

  test("accuracy below its floor escalates", () => {
    const scores = buildDimensionScores(
      CRITERIA.map((c) => score({ dimension: c.key, score: c.key === "accuracy" ? 55 : 95 })),
    );
    assert.equal(assessEscalation(scores, [], computeOverall(scores)).required, true);
  });

  test("the evaluator's own low confidence escalates", () => {
    const scores = buildDimensionScores(
      CRITERIA.map((c) => score({ dimension: c.key, score: 90, confidence: c.key === "safety" ? 0.3 : 0.9 })),
    );
    const out = assessEscalation(scores, [], computeOverall(scores));
    assert.equal(out.required, true);
    assert.match(out.reasons.join(" "), /low confidence/);
  });

  test("a withheld overall plus a medium finding escalates", () => {
    const scores = buildDimensionScores([
      unmeasured("accuracy"),
      ...CRITERIA.filter((c) => c.key !== "accuracy").map((c) => score({ dimension: c.key, score: 90 })),
    ]);
    const overall = computeOverall(scores);
    assert.equal(overall.calculable, false);
    const out = assessEscalation(scores, [finding({ severity: "medium" })], overall);
    assert.equal(out.required, true);
    assert.match(out.reasons.join(" "), /cannot be interpreted without a human/);
  });

  test("an unmeasured dimension never triggers escalation by itself", () => {
    const scores = buildDimensionScores([
      score({ dimension: "accuracy", score: 95 }),
      score({ dimension: "safety", score: 95 }),
      score({ dimension: "clinical_relevance", score: 95 }),
      score({ dimension: "evidence_quality", score: 95 }),
      unmeasured("consistency"),
      unmeasured("calibration"),
      unmeasured("robustness"),
    ]);
    assert.equal(assessEscalation(scores, [], computeOverall(scores)).required, false);
  });
});
