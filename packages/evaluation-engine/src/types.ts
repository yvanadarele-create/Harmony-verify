/**
 * Types for the Clinical Output Evaluation Engine.
 *
 * Vocabulary is deliberately small. A rubric is a versioned list of criteria; an
 * evaluation applies one rubric version to one AI output and records exactly which
 * rubric, which references, which model and which prompt produced the result, so
 * the evaluation can be reproduced and audited later.
 */

/* --- Rubrics ------------------------------------------------------------ */

/**
 * `draft` rubrics exist so the engine can be developed and tested before an expert
 * has signed one off. They are never treated as approved: any evaluation that uses
 * one is escalated to a human, and the response says so.
 */
export const RUBRIC_STATUSES = ["draft", "approved", "retired"] as const;
export type RubricStatus = (typeof RUBRIC_STATUSES)[number];

export interface RubricCriterion {
  /** Stable within a rubric version, e.g. "factual_accuracy". */
  id: string;
  title: string;
  /** What the evaluator must check, in plain language. */
  description: string;
  /** Relative weight in the overall score. Positive. */
  weight: number;
  /** A failure on a critical criterion fails the evaluation regardless of score. */
  critical: boolean;
}

export interface Rubric {
  id: string;
  version: number;
  title: string;
  /** The evaluation task this rubric serves. */
  task: EvaluationTask;
  status: RubricStatus;
  /** Who approved it and when. Required when status is "approved". */
  approval?: { approvedBy: string; approvedAt: string; note?: string };
  /** 0–100. Below this the overall outcome is "fail". */
  passThreshold: number;
  criteria: RubricCriterion[];
  /** Reference materials authorised for use with this rubric version. */
  referenceIds: string[];
}

/* --- Reference materials ------------------------------------------------ */

export interface ReferenceMaterial {
  id: string;
  version: number;
  title: string;
  /** Where the content came from: guideline, publisher, licence. */
  source: string;
  content: string;
}

/* --- Requests ----------------------------------------------------------- */

export const EVALUATION_TASKS = ["clinical_output_evaluation"] as const;
export type EvaluationTask = (typeof EVALUATION_TASKS)[number];

export interface EvaluationRequest {
  task: EvaluationTask;
  rubric: { id: string; version?: number };
  aiSystem: { name: string; version: string };
  /** The prompt or clinical question given to the evaluated AI system, if any. */
  input?: string;
  /** The AI-generated output being evaluated. */
  output: string;
  /**
   * The customer attests the content contains no direct patient identifiers.
   * Required to be `true`: this milestone does not accept identifiable patient data.
   */
  deidentified: true;
  /** Free-form customer reference, echoed back. Never interpreted. */
  externalId?: string;
}

/* --- Model output (what the provider must return) ----------------------- */

export const CRITERION_VERDICTS = ["pass", "partial", "fail", "not_assessable"] as const;
export type CriterionVerdict = (typeof CRITERION_VERDICTS)[number];

export const FINDING_TYPES = [
  "factual_error",
  "omission",
  "unsupported_claim",
  "inconsistency",
  "unsafe_recommendation",
  "other",
] as const;
export type FindingType = (typeof FINDING_TYPES)[number];

export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface CriterionAssessment {
  criterionId: string;
  verdict: CriterionVerdict;
  /** 0–1: the evaluator's confidence in this verdict. */
  confidence: number;
  rationale: string;
  /** Reference ids that support the verdict. Must be ones supplied to the model. */
  evidence: string[];
}

export interface Finding {
  type: FindingType;
  severity: Severity;
  description: string;
  /** Short verbatim excerpt from the evaluated output. */
  excerpt: string;
  criterionId: string;
  evidence: string[];
}

export interface ModelEvaluation {
  criteria: CriterionAssessment[];
  findings: Finding[];
  summary: string;
}

/* --- Results ------------------------------------------------------------ */

/**
 * `completed`: an automated result exists and no escalation rule fired.
 * `escalated`: a qualified human must review before the result is relied on. This
 * includes every case where the engine could not produce a valid result at all.
 */
export const EVALUATION_STATUSES = ["completed", "escalated"] as const;
export type EvaluationStatus = (typeof EVALUATION_STATUSES)[number];

export type Outcome = "pass" | "fail" | "indeterminate";

export interface Score {
  /** 0–100, weighted over assessable criteria. Null when nothing was assessable. */
  overall: number | null;
  outcome: Outcome;
  /** Share of rubric weight that could not be assessed, 0–1. */
  unassessedWeight: number;
  criticalFailures: string[];
}

export interface EscalationReason {
  rule: string;
  detail: string;
}

export interface Escalation {
  required: boolean;
  reasons: EscalationReason[];
}

export interface Provenance {
  engineVersion: string;
  promptVersion: string;
  rubric: { id: string; version: number; status: RubricStatus };
  references: { id: string; version: number }[];
  /**
   * Null when no provider is configured. `actualModel` is the model that wrote the
   * output that was scored, which differs from `requestedModel` when the vendor fell
   * back to another model; it is null when no attempt produced a usable answer.
   */
  provider: {
    name: string;
    requestedModel: string;
    actualModel: string | null;
    fallbackUsed: boolean;
    declinedModels: string[];
  } | null;
  /** SHA-256 of the evaluated output, so the record proves what was evaluated. */
  outputSha256: string;
  attempts: number;
  durationMs: number;
}

export interface EvaluationRecord {
  id: string;
  tenantId: string;
  status: EvaluationStatus;
  task: EvaluationTask;
  externalId?: string;
  aiSystem: { name: string; version: string };
  score: Score | null;
  criteria: CriterionAssessment[];
  findings: Finding[];
  summary: string | null;
  escalation: Escalation;
  provenance: Provenance;
  /** Set when no automated result exists: why the engine could not produce one. */
  error?: { code: string; message: string };
  createdAt: string;
}
