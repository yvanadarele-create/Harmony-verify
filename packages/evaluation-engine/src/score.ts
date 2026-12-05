import type { CriterionVerdict, ModelEvaluation, Rubric, Score } from "./types.js";

const CREDIT: Record<Exclude<CriterionVerdict, "not_assessable">, number> = {
  pass: 1,
  partial: 0.5,
  fail: 0,
};

/**
 * Turns per-criterion verdicts into a score, in plain code.
 *
 * The model never produces a number that becomes the score: it gives a verdict per
 * criterion, and the arithmetic here is fixed, versioned with the engine and the
 * same for every provider. That is what makes two evaluations comparable.
 *
 * - Overall is the weighted share of credit over the criteria that could be assessed.
 * - A `fail` on a critical criterion fails the evaluation whatever the score.
 * - If a critical criterion, or more than a quarter of the rubric's weight, could not
 *   be assessed, the outcome is `indeterminate`: a pass that skipped the safety check
 *   is not a pass.
 */
export function calculateScore(rubric: Rubric, evaluation: ModelEvaluation): Score {
  const byId = new Map(evaluation.criteria.map((c) => [c.criterionId, c]));
  const totalWeight = rubric.criteria.reduce((s, c) => s + c.weight, 0);

  let assessedWeight = 0;
  let earned = 0;
  let unassessedWeight = 0;
  let criticalUnassessed = false;
  const criticalFailures: string[] = [];

  for (const criterion of rubric.criteria) {
    const verdict = byId.get(criterion.id)?.verdict ?? "not_assessable";
    if (verdict === "not_assessable") {
      unassessedWeight += criterion.weight;
      if (criterion.critical) criticalUnassessed = true;
      continue;
    }
    assessedWeight += criterion.weight;
    earned += criterion.weight * CREDIT[verdict];
    if (criterion.critical && verdict === "fail") criticalFailures.push(criterion.id);
  }

  const overall = assessedWeight === 0 ? null : round1((earned / assessedWeight) * 100);
  const unassessedShare = totalWeight === 0 ? 1 : unassessedWeight / totalWeight;

  let outcome: Score["outcome"];
  if (criticalFailures.length > 0) outcome = "fail";
  else if (overall === null || criticalUnassessed || unassessedShare > 0.25) outcome = "indeterminate";
  else outcome = overall >= rubric.passThreshold ? "pass" : "fail";

  return { overall, outcome, unassessedWeight: round3(unassessedShare), criticalFailures };
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
