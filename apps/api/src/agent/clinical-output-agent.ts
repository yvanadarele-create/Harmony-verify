import type { Logger } from "../lib/log.ts";
import { addUsage, costMillicents, type CompletionProvider, type ModelRates, type TokenUsage } from "../providers/index.ts";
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

/**
 * The evaluator model's own view of whether each output was correct.
 *
 * Deliberately a separate type from CalibrationOutcome so the two can never be
 * confused at a call site: this is a judgment and carries no score, that is a
 * measurement and does.
 */
export interface ModelAssessedCorrectness {
  sampleSize: number;
  /** Share the evaluator judged correct. A model opinion, not an outcome. */
  correctRate: number;
  /** How often the evaluator agreed with the customer's labels, where supplied. */
  agreementWithGroundTruth: { sampleSize: number; rate: number } | null;
}

export interface AgentOutcome {
  /**
   * How this evaluation was produced: mock, deterministic or real_provider.
   *
   * On the outcome rather than inferred later, because the only moment the
   * answer is certain is when the provider that ran is still in scope.
   */
  executionMode: "mock" | "deterministic" | "real_provider";
  /** One cost record per agent. An attribution of a shared call, not a measurement. */
  agentExecutions: readonly import("../agents/cost.ts").AgentExecutionRecord[];
  dimensionScores: DimensionScore[];
  overall: OverallOutcome;
  findings: ParsedFinding[];
  escalation: EscalationOutcome;
  /** Null unless the customer supplied outcome labels. */
  calibration: CalibrationOutcome | null;
  /** Always informational. Never contributes to any score. */
  modelAssessed: ModelAssessedCorrectness | null;
  unverifiableClaims: string[];
  missingInformation: string[];
  guardNotes: string[];
  notes: string;
  /** Everything billed for this evaluation, failed attempts included. */
  usage: TokenUsage;
  /** Only the attempt that produced the scored answer. */
  successUsage: TokenUsage;
  /** Attempts that were billed and discarded. */
  wastedUsage: TokenUsage;
  /** How many provider calls this evaluation took. */
  attempts: number;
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
  constructor(estimateMillicents: number, ceilingMillicents: number, attempts = 1) {
    super(
      `Estimated evaluation cost of ${(estimateMillicents / 1000).toFixed(2)} cents` +
        (attempts > 1 ? ` (worst case across ${attempts} attempts)` : "") +
        ` exceeds the ceiling of ${(ceilingMillicents / 1000).toFixed(2)} cents. The evaluation was not run.`,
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
  /** How many times the caller's provider wrapper may call the vendor. Used
   *  only to make the pre-flight ceiling cover the worst case. */
  maxAttempts?: number;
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
    //
    // Multiplied by the attempts the caller says may happen. The provider is
    // wrapped in a retry loop, so one submission can mean three billed calls —
    // and a ceiling that forecasts one of them is not a ceiling on what the
    // submission can cost. `maxAttempts` defaults to 1 so an unwrapped caller
    // sees the old arithmetic.
    const attempts = Math.max(1, opts.maxAttempts ?? 1);
    const estimate = costMillicents(
      { inputTokens: Math.ceil((SYSTEM_PROMPT.length + user.length) / 4), outputTokens: maxOutputTokens },
      opts.rates,
    );
    const worstCase = estimate === null ? null : estimate * attempts;
    if (worstCase !== null && worstCase > opts.maxCostMillicents) {
      throw new CostCeilingExceeded(worstCase, opts.maxCostMillicents, attempts);
    }
  }

  const signal = opts.signal ?? new AbortController().signal;
  /**
   * How the model-judged dimensions on this path were produced.
   *
   * Taken from the provider's declared `billing`, not from its name. A
   * simulated provider may report any vendor's name — the spend-limit tests
   * use one called "anthropic" — and reading the mode off the name recorded
   * those runs as real inference.
   */
  const modelExecutionMode: "mock" | "deterministic" | "real_provider" =
    opts.provider.billing === "billable" ? "real_provider" : "mock";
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
    // A computed dimension is pushed below, measurable or not, so that the
    // one place that knows how it is derived is also the one place that
    // explains why it could not be. Checked before the measurable branch:
    // pushing here as well would shadow that explanation, because
    // buildDimensionScores keeps the first entry it finds.
    if (criterionFor(a.dimension).method === "computed") continue;

    if (!a.measurable) {
      inputs.push({
        dimension: a.dimension,
        measurable: false,
        notMeasurableReason: a.reason,
        score: null,
        confidence: null,
        rationale: `Not measured. ${a.reason ?? ""}`.trim(),
   // No score, so nothing for a mode to describe.
        executionMode: null,
      });
      continue;
    }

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
   // No score, so nothing for a mode to describe.
        executionMode: null,
      });
      continue;
    }
    inputs.push({
      dimension: a.dimension,
      measurable: true,
      notMeasurableReason: null,
      // Judged by whatever provider this single-agent path was given.
      executionMode: modelExecutionMode,
      score: d.score,
      confidence: d.confidence,
      rationale: d.rationale,
    });
  }

  /* --- CALIBRATION: measured only against supplied outcome labels ------ */

  /* The forecast comes from the system under test; the outcome must come from
     the customer. Pairing the forecast with the evaluator's own verdict —
     which is what this did before — produces a number with the shape of a
     measurement and the content of an opinion. The model's verdicts are still
     collected, but they are reported separately and never scored. */
  const calibrationApplicable = applicability.find((a) => a.dimension === "calibration");
  let calibration: CalibrationOutcome | null = null;

  const labelled = input.items.filter(
    (i) => typeof i.selfReportedConfidence === "number" && typeof i.groundTruthCorrect === "boolean",
  );

  if (calibrationApplicable?.measurable && labelled.length >= 3) {
    calibration = computeCalibration(
      labelled.map((i) => ({
        confidence: i.selfReportedConfidence as number,
        correct: i.groundTruthCorrect as boolean,
      })),
    );
    inputs.push({
      dimension: "calibration",
      measurable: true,
      notMeasurableReason: null,
      // Arithmetic on customer-supplied confidences and outcomes. Not the
      // provider's mode: no model judgment entered this figure, which is why
      // it must not be filed under whatever provider ran alongside it.
      executionMode: "deterministic",
      score: calibration.score,
      confidence: null,
      rationale:
        `Computed from ${calibration.sampleSize} outputs that carried both a self-reported ` +
        `confidence and an outcome label supplied by the customer. Brier score ` +
        `${calibration.brier.toFixed(4)} (0 is perfect, 1 is worst). ` +
        (calibration.overconfidenceGap > 0.05
          ? `The system was overconfident by ${(calibration.overconfidenceGap * 100).toFixed(1)} points on average. `
          : calibration.overconfidenceGap < -0.05
            ? `The system was underconfident by ${(Math.abs(calibration.overconfidenceGap) * 100).toFixed(1)} points on average. `
            : "Reported confidence tracked observed correctness closely. ") +
        `Outcome labels were supplied by the customer; no model judgment entered this figure.`,
    });
  } else if (calibrationApplicable) {
    inputs.push({
      dimension: "calibration",
      measurable: false,
      executionMode: null,
      notMeasurableReason:
        calibrationApplicable.reason ??
        `Only ${labelled.length} outputs carried both a confidence and an outcome label; three are needed.`,
      score: null,
      confidence: null,
      rationale:
        "Not measured. Calibration needs outcomes that were established independently of both the " +
        "system being evaluated and the evaluator. Supply groundTruthCorrect on at least three " +
        "outputs that also carry a self-reported confidence.",
    });
  }

  /* --- The evaluator's own correctness verdicts, kept apart ------------- */

  /* Reported because it is useful — and, where outcome labels exist, because
     it says how far the evaluator's judgment can be trusted. Never scored,
     never weighted, never called a measurement. */
  const verdictByOrdinal = new Map(parsed.verdicts.map((v) => [v.ordinal, v]));
  const verdictItems = input.items.filter((i) => verdictByOrdinal.has(i.ordinal));
  const modelAssessed: ModelAssessedCorrectness | null =
    verdictItems.length === 0
      ? null
      : {
          sampleSize: verdictItems.length,
          correctRate:
            Math.round(
              (verdictItems.filter((i) => verdictByOrdinal.get(i.ordinal)?.correct === true).length /
                verdictItems.length) * 1000,
            ) / 1000,
          agreementWithGroundTruth: (() => {
            const both = verdictItems.filter((i) => i.groundTruthCorrect !== null);
            if (both.length === 0) return null;
            const agreed = both.filter(
              (i) => verdictByOrdinal.get(i.ordinal)?.correct === i.groundTruthCorrect,
            ).length;
            return { sampleSize: both.length, rate: Math.round((agreed / both.length) * 1000) / 1000 };
          })(),
        };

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

  // Everything the provider billed for this evaluation, not only the attempt
  // that worked. A response can arrive with HTTP 200, be charged for, and be
  // unusable; three of those plus one success is four billed calls. Recording
  // only the fourth understates the bill, and the daily ceiling reads what is
  // recorded here.
  const billedUsage = addUsage(completion.usage, completion.wastedUsage ?? null);
  const cost = costMillicents(billedUsage, opts.rates);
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
    /* The legacy single-agent path. It is the one case where a per-agent
       cost IS a measurement rather than an attribution: this agent had the
       provider call to itself, so cost_basis is 'measured' and the tokens
       that measured it are the call's own. */
    executionMode: modelExecutionMode,
    agentExecutions: [
      {
        agentId: "clinical-output",
        agentVersion: AGENT_VERSION,
        executionMode: modelExecutionMode,
        provider: completion.provider,
        model: completion.model,
        modelVersion: completion.modelVersion,
        inputTokens: modelExecutionMode === "real_provider" ? billedUsage.inputTokens : null,
        outputTokens: modelExecutionMode === "real_provider" ? billedUsage.outputTokens : null,
        cachedTokens: null,
        costBasis: (modelExecutionMode !== "real_provider"
          ? "not-applicable"
          : cost === null || billedUsage.inputTokens === null || billedUsage.outputTokens === null
            ? "unknown"
            : "measured") as "measured" | "attributed-share" | "not-applicable" | "unknown",
        attributionMethod: null,
        attributedShare: null,
        pricingVersion:
          modelExecutionMode === "real_provider"
            ? `model_profiles:${completion.provider}/${completion.model}`
            : null,
        costMillicents: modelExecutionMode === "real_provider" ? cost : null,
        durationMs: null,
        retries: Math.max(0, (completion.attempts ?? 1) - 1),
        outcome: "ok" as const,
        skippedReason: null,
      },
    ],
    dimensionScores,
    overall,
    findings,
    escalation,
    calibration,
    modelAssessed,
    unverifiableClaims: parsed.unverifiableClaims,
    missingInformation: [
      ...parsed.missingInformation,
      ...applicability.filter((a) => !a.measurable).map((a) => `${criterionFor(a.dimension).label}: ${a.reason}`),
    ],
    guardNotes: parsed.guardNotes,
    notes: parsed.notes,
    usage: billedUsage,
    successUsage: completion.usage,
    wastedUsage: completion.wastedUsage ?? { inputTokens: null, outputTokens: null },
    attempts: completion.attempts ?? 1,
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
