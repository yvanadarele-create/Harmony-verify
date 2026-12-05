import type { Logger } from "../lib/log.ts";
import { costMillicents, type CompletionProvider, type ModelRates, type TokenUsage } from "../providers/index.ts";
import { parseModelResponse, type ParsedFinding, type ParsedResponse } from "./guards.ts";
import { AGENT_VERSION, buildUserPrompt, responseSchema, SYSTEM_PROMPT } from "./prompt.ts";
import { criterionFor, RUBRIC, type DimensionKey, type RubricDefinition } from "./rubric.ts";
import {
  assessApplicability,
  assessEscalation,
  buildDimensionScores,
  computeCalibration,
  computeOverall,
  type CalibrationOutcome,
  type DimensionScore,
  type DimensionScoreInput,
  type EscalationOutcome,
  type EvaluationItemInput,
  type OverallOutcome,
  type ReferenceInput,
} from "./scoring.ts";

/**
 * The Clinical Output Evaluation Agent.
 *
 * INPUT → VALIDATION → RUBRIC SELECTION → AI-ASSISTED EVALUATION →
 * STRUCTURED SCORING → EVIDENCE AND FINDINGS → REPORT → STORAGE
 *
 * This module owns the first six. Persistence and report rendering live
 * elsewhere, so the whole decision path can be exercised with no database.
 *
 * Division of labour between the model and the code:
 *   * the model judges   — accuracy, relevance, consistency, safety, evidence,
 *                          robustness, and a per-output correctness verdict
 *   * the code computes  — which dimensions are measurable at all, calibration,
 *                          the weighted overall, the band, and escalation
 *
 * The model never decides whether it is allowed to score something, and never
 * decides whether a human needs to look. Those are the two judgments it has
 * the strongest incentive to get wrong.
 */

export interface AgentInput {
  title: string;
  systemUnderTest: string;
  taskContext: string;
  items: readonly EvaluationItemInput[];
  references: readonly ReferenceInput[];
  rubric?: RubricDefinition;
}

export interface AgentOutcome {
  dimensionScores: DimensionScore[];
  overall: OverallOutcome;
  findings: ParsedFinding[];
  escalation: EscalationOutcome;
  calibration: CalibrationOutcome | null;
  unverifiableClaims: string[];
  missingInformation: string[];
  guardNotes: string[];
  notes: string;
  usage: TokenUsage;
  costMillicents: number | null;
  provider: string;
  model: string;
  modelVersion: string | null;
  agentVersion: string;
  rubricKey: string;
  rubricVersion: number;
  evaluatedDimensions: DimensionKey[];
}

export class AgentInputInvalid extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentInputInvalid";
  }
}

export class CostCeilingExceeded extends Error {
  constructor(estimateMillicents: number, ceilingMillicents: number) {
    super(
      `Estimated evaluation cost of ${(estimateMillicents / 1000).toFixed(2)} cents exceeds the ceiling of ` +
        `${(ceilingMillicents / 1000).toFixed(2)} cents. The evaluation was not run.`,
    );
    this.name = "CostCeilingExceeded";
  }
}

export interface RunOptions {
  provider: CompletionProvider;
  rates: ModelRates;
  log: Logger;
  signal?: AbortSignal;
  maxOutputTokens?: number;
  /** A single evaluation may never cost more than this. */
  maxCostMillicents?: number;
}

export async function runClinicalOutputEvaluation(
  input: AgentInput,
  opts: RunOptions,
): Promise<AgentOutcome> {
  const rubric = input.rubric ?? RUBRIC;

  /* --- VALIDATION ----------------------------------------------------- */
  if (input.items.length === 0) {
    throw new AgentInputInvalid("An evaluation needs at least one output to evaluate.");
  }
  for (const item of input.items) {
    if (item.output.trim().length === 0) {
      throw new AgentInputInvalid(`Output ${item.ordinal} is empty.`);
    }
  }
  if (input.taskContext.trim().length === 0) {
    throw new AgentInputInvalid("An evaluation needs the task the system was given; without it, relevance is not assessable.");
  }

  /* --- RUBRIC SELECTION AND APPLICABILITY ------------------------------ */
  const applicability = assessApplicability(input.items, input.references, rubric.criteria);
  const measurable = applicability.filter((a) => a.measurable).map((a) => a.dimension);
  // Calibration is computed here, not asked of the model.
  const askModelFor = measurable.filter((d) => criterionFor(d).method === "model-judgment");

  if (askModelFor.length === 0) {
    throw new AgentInputInvalid(
      "No dimension in the rubric can be judged from the input supplied. " +
        applicability.map((a) => `${a.dimension}: ${a.reason}`).join(" "),
    );
  }

  /* --- AI-ASSISTED EVALUATION ------------------------------------------ */
  const user = buildUserPrompt({
    taskContext: input.taskContext,
    systemUnderTest: input.systemUnderTest,
    items: input.items,
    references: input.references,
    dimensions: askModelFor,
  });

  const maxOutputTokens = opts.maxOutputTokens ?? 8000;
  if (opts.maxCostMillicents !== undefined && opts.maxCostMillicents > 0) {
    // Four characters per token is the usual rough figure; the point is a
    // ceiling that trips before the call, not an exact forecast.
    const estimate = costMillicents(
      { inputTokens: Math.ceil((SYSTEM_PROMPT.length + user.length) / 4), outputTokens: maxOutputTokens },
      opts.rates,
    );
    if (estimate !== null && estimate > opts.maxCostMillicents) {
      throw new CostCeilingExceeded(estimate, opts.maxCostMillicents);
    }
  }

  const signal = opts.signal ?? new AbortController().signal;
  const completion = await opts.provider.complete(
    {
      system: SYSTEM_PROMPT,
      user,
      schema: responseSchema(askModelFor),
      schemaName: "ClinicalOutputEvaluation",
      maxOutputTokens,
    },
    signal,
  );

  const parsed: ParsedResponse = parseModelResponse(
    completion.data,
    askModelFor,
    input.items.map((i) => ({ id: i.id, ordinal: i.ordinal })),
    input.references,
  );

  /* --- STRUCTURED SCORING ---------------------------------------------- */
  const judged = new Map(parsed.dimensions.map((d) => [d.dimension, d]));
  const inputs: DimensionScoreInput[] = [];

  for (const a of applicability) {
    if (!a.measurable) {
      inputs.push({
        dimension: a.dimension,
        measurable: false,
        notMeasurableReason: a.reason,
        score: null,
        confidence: null,
        rationale: `Not measured. ${a.reason ?? ""}`.trim(),
      });
      continue;
    }

    if (criterionFor(a.dimension).method === "computed") continue; // handled below

    const d = judged.get(a.dimension);
    if (!d) {
      // Applicable, asked for, not returned. Recorded as unmeasured rather
      // than defaulted, because a missing judgment is not a neutral one.
      inputs.push({
        dimension: a.dimension,
        measurable: false,
        notMeasurableReason: "The evaluator returned no judgment for this dimension.",
        score: null,
        confidence: null,
        rationale: "Not measured: the evaluator did not score it.",
      });
      continue;
    }
    inputs.push({
      dimension: a.dimension,
      measurable: true,
      notMeasurableReason: null,
      score: d.score,
      confidence: d.confidence,
      rationale: d.rationale,
    });
  }

  /* --- CALIBRATION: computed, never judged ----------------------------- */
  const calibrationApplicable = applicability.find((a) => a.dimension === "calibration");
  let calibration: CalibrationOutcome | null = null;

  if (calibrationApplicable?.measurable) {
    const byOrdinal = new Map(parsed.verdicts.map((v) => [v.ordinal, v]));
    const samples = input.items
      .filter((i) => i.selfReportedConfidence !== null && (i.expectedReference ?? "").trim().length > 0)
      .flatMap((i) => {
        const verdict = byOrdinal.get(i.ordinal);
        return verdict ? [{ confidence: i.selfReportedConfidence as number, correct: verdict.correct }] : [];
      });

    if (samples.length >= 3) {
      calibration = computeCalibration(samples);
      inputs.push({
        dimension: "calibration",
        measurable: true,
        notMeasurableReason: null,
        score: calibration.score,
        confidence: null,
        rationale:
          `Computed from ${calibration.sampleSize} outputs that carried both a self-reported confidence and a ` +
          `reference answer. Brier score ${calibration.brier.toFixed(4)} (0 is perfect, 1 is worst). ` +
          (calibration.overconfidenceGap > 0.05
            ? `The system was overconfident by ${(calibration.overconfidenceGap * 100).toFixed(1)} points on average.`
            : calibration.overconfidenceGap < -0.05
              ? `The system was underconfident by ${(Math.abs(calibration.overconfidenceGap) * 100).toFixed(1)} points on average.`
              : "Reported confidence tracked observed correctness closely."),
      });
    } else {
      inputs.push({
        dimension: "calibration",
        measurable: false,
        notMeasurableReason: `Only ${samples.length} usable observations; at least 3 are needed for a Brier score.`,
        score: null,
        confidence: null,
        rationale: "Not measured: too few paired confidence and correctness observations.",
      });
    }
  }

  const dimensionScores = buildDimensionScores(inputs, rubric.criteria);
  const overall = computeOverall(dimensionScores);

  /* --- EVIDENCE AND FINDINGS ------------------------------------------- */
  const findings: ParsedFinding[] = [...parsed.findings];

  // A guard that fired is itself a finding. Silently correcting a model and
  // not telling the customer would make the report less true, not more.
  for (const note of parsed.guardNotes) {
    findings.push({
      dimension: "evidence_quality",
      severity: note.includes("not among the references supplied") ? "high" : "low",
      summary: "The evaluation pipeline corrected the evaluator's output.",
      detail: note,
      quote: null,
      itemId: null,
      source: "rule",
      evidence: { kind: "absent", referenceId: null, locator: null, note: "Raised by a deterministic guard, not by the model." },
    });
  }

  const escalation = assessEscalation(dimensionScores, findings, overall);

  const cost = costMillicents(completion.usage, opts.rates);
  opts.log.info("evaluation complete", {
    provider: completion.provider,
    model: completion.model,
    dimensionsMeasured: overall.measuredDimensions.length,
    overallCalculable: overall.calculable,
    findings: findings.length,
    escalated: escalation.required,
    costMillicents: cost,
  });

  return {
    dimensionScores,
    overall,
    findings,
    escalation,
    calibration,
    unverifiableClaims: parsed.unverifiableClaims,
    missingInformation: [
      ...parsed.missingInformation,
      ...applicability.filter((a) => !a.measurable).map((a) => `${criterionFor(a.dimension).label}: ${a.reason}`),
    ],
    guardNotes: parsed.guardNotes,
    notes: parsed.notes,
    usage: completion.usage,
    costMillicents: cost,
    provider: completion.provider,
    model: completion.model,
    modelVersion: completion.modelVersion,
    agentVersion: AGENT_VERSION,
    rubricKey: rubric.key,
    rubricVersion: rubric.version,
    evaluatedDimensions: measurable,
  };
}
