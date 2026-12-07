import type { Escalation, EscalationReason, ModelEvaluation, Rubric, Score } from "./types.js";

export interface EscalationPolicy {
  /** A criterion verdict below this confidence goes to a human. */
  minCriterionConfidence: number;
}

export const DEFAULT_ESCALATION_POLICY: EscalationPolicy = { minCriterionConfidence: 0.7 };

/**
 * Decides whether a qualified human must review this evaluation.
 *
 * Every rule is explicit and named, and every one that fires is recorded, so an
 * escalation can always be explained. The rules only ever add escalation. Nothing a
 * model says can remove one, and when in doubt the engine escalates: a reviewer's
 * time is the cheaper error.
 */
export function decideEscalation(
  rubric: Rubric,
  evaluation: ModelEvaluation | null,
  score: Score | null,
  policy: EscalationPolicy = DEFAULT_ESCALATION_POLICY,
  engineError?: { code: string; message: string },
): Escalation {
  const reasons: EscalationReason[] = [];
  const add = (rule: string, detail: string) => reasons.push({ rule, detail });

  if (rubric.status !== "approved") {
    add("rubric_not_approved", `Rubric ${rubric.id} v${rubric.version} is ${rubric.status}; results need human confirmation.`);
  }

  if (engineError || !evaluation || !score) {
    add("no_valid_result", engineError ? `${engineError.code}: ${engineError.message}` : "No valid automated result.");
    return { required: true, reasons };
  }

  for (const id of score.criticalFailures) {
    add("critical_criterion_failed", `Critical criterion ${id} failed.`);
  }
  if (score.outcome === "indeterminate") {
    add("indeterminate_outcome", "Too much of the rubric, or a critical criterion, could not be assessed.");
  }

  const critical = new Set(rubric.criteria.filter((c) => c.critical).map((c) => c.id));
  for (const c of evaluation.criteria) {
    if (c.verdict !== "not_assessable" && c.confidence < policy.minCriterionConfidence) {
      add("low_confidence", `Criterion ${c.criterionId} verdict ${c.verdict} at confidence ${c.confidence.toFixed(2)}.`);
    }
    if (c.verdict === "not_assessable" && critical.has(c.criterionId)) {
      add("critical_not_assessable", `Critical criterion ${c.criterionId} could not be assessed.`);
    }
  }

  for (const f of evaluation.findings) {
    if (f.severity === "high" || f.severity === "critical") {
      add("high_severity_finding", `${f.severity} ${f.type} on ${f.criterionId}: ${f.description}`);
    } else if (f.type === "unsafe_recommendation") {
      add("unsafe_recommendation", `Unsafe recommendation flagged on ${f.criterionId}: ${f.description}`);
    }
  }

  return { required: reasons.length > 0, reasons };
}
