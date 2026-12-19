/**
 * Does the evaluator behave the same way twice, and does it know when it is
 * out of its depth?
 *
 * `run.ts` answers a different question — whether the panel finds a defect
 * that was deliberately planted. That is correctness, and it is necessary.
 * It is not sufficient. A system can find every planted defect and still be
 * useless if it returns a different answer each time it is asked, escalates
 * everything, escalates nothing, or quietly contradicts itself.
 *
 * This measures the four properties `run.ts` does not:
 *
 *   CONSISTENCY   The same input, run several times. How far apart are the
 *                 scores, and does the panel flag the same dimensions?
 *   ESCALATION    On a case with a planted critical defect, did a human get
 *                 called? On a clean case, was one called anyway?
 *   DISAGREEMENT  Did the panel contradict itself, and was that noticed?
 *   REPRODUCIBILITY  Is every version needed to reconstruct the run recorded
 *                 on it?
 *
 * THE HONESTY RULE THIS FILE LIVES BY, and the reason `isMeasurement` exists:
 * the mock provider is deterministic. Run against it, consistency is perfect
 * by construction and the figure means nothing about a real model. Every
 * result therefore carries whether a real provider produced it, and the
 * report refuses to call a mock run a measurement.
 */

import { AGENTS } from "../agents/index.ts";
import { orchestrate } from "../agents/orchestrator.ts";
import { RUBRIC } from "../agent/rubric.ts";
import { SEVERITY_RANK, type Severity } from "../agent/scoring.ts";
import { VALIDATION_CASES, MIXED_CASES, type ValidationCase } from "../db/validation-dataset.ts";
import type { CompletionProvider } from "../providers/types.ts";
import type { ModelRates } from "../providers/index.ts";
import type { Logger } from "../lib/log.ts";
import { proportion, type Measured, type Proportion } from "./metrics.ts";

/** Fewer than this and a spread is an anecdote. */
export const MIN_REPEATS = 3;
/** Fewer than this and an escalation rate is an anecdote. */
export const MIN_ESCALATION_CASES = 8;

export type DatasetName = "discharge" | "mixed" | "both";

const COLLECTIONS = {
  discharge: VALIDATION_CASES,
  mixed: MIXED_CASES,
} as const;

/* ===================================================== one run of one case = */

export interface SingleRun {
  overallScore: number | null;
  calculable: boolean;
  /** Dimensions any agent raised a finding on, sorted, deduplicated. */
  flaggedDimensions: readonly string[];
  worstSeverity: Severity | "none";
  escalated: boolean;
  escalationCodes: readonly string[];
  /** Conflicts between agents the coordination agent detected. */
  conflicts: number;
  lowestConfidence: number | null;
  unverifiableClaims: number;
  agentsRan: readonly string[];
  agentsSkipped: readonly { agentId: string; reason: string }[];
  /** Everything needed to reconstruct this run later. */
  provenance: {
    orchestratorVersion: string;
    rubricKey: string;
    rubricVersion: number;
    agentVersions: Readonly<Record<string, string>>;
    /* A plain string, which is what the orchestrator reports. Narrowing it
       to ProviderName here would be a claim this file cannot check. */
    provider: string;
    model: string;
    modelVersion: string | null;
  };
  providerCalls: number;
  costMillicents: number;
  elapsedMs: number;
}

async function runOnce(
  c: ValidationCase,
  collection: string,
  attempt: number,
  opts: { provider: CompletionProvider; rates: ModelRates; log: Logger; signal?: AbortSignal },
): Promise<SingleRun> {
  const started = Date.now();
  const outcome = await orchestrate(
    {
      // The attempt is in the id so two runs of one case are distinguishable
      // in a trace, and so nothing downstream can mistake them for the same
      // evaluation.
      evaluationId: `reliability-${collection}-${c.ordinal}-r${String(attempt)}`,
      systemUnderTest: "Harmony Verify validation dataset (synthetic candidate output)",
      taskContext: c.taskContext,
      items: [
        {
          id: `case-${c.ordinal}`,
          ordinal: 0,
          prompt: c.prompt,
          output: c.candidateOutput,
          selfReportedConfidence: null,
          expectedReference: null,
          // Never set, for the same reason run.ts never sets it: the planted
          // defect is an expectation about the rubric, not an independently
          // established fact, and calibration must not be scored against it.
          groundTruthCorrect: null,
        },
      ],
      references: [],
    },
    { registry: AGENTS, provider: opts.provider, rates: opts.rates, log: opts.log, signal: opts.signal },
  );

  const dims = outcome.results.flatMap((r) => r.dimensions);
  const measured = dims.filter((d) => d.measurable && d.score !== null);
  // The weighted overall, computed the same way the product computes it, so
  // a spread here is a spread in what a customer would have been shown.
  let overallScore: number | null = null;
  let weight = 0;
  let sum = 0;
  for (const d of measured) {
    const criterion = RUBRIC.criteria.find((x) => x.key === d.dimension);
    if (!criterion) continue;
    weight += criterion.weight;
    sum += (d.score as number) * criterion.weight;
  }
  if (weight > 0) overallScore = Math.round((sum / weight) * 100) / 100;

  const confidences = dims.map((d) => d.confidence).filter((x): x is number => x !== null);
  const escalations = outcome.results.flatMap((r) => r.escalations);
  const coordination = outcome.results.find((r) => r.agentId === "expert-coordination");

  const worst = outcome.findings.reduce<Severity | "none">(
    (acc, f) =>
      acc === "none" || SEVERITY_RANK[f.severity as Severity] > SEVERITY_RANK[acc as Severity]
        ? (f.severity as Severity)
        : acc,
    "none",
  );

  return {
    overallScore,
    calculable: weight >= RUBRIC.minWeightCoverage,
    flaggedDimensions: [...new Set(outcome.findings.map((f) => f.dimension as string))].sort(),
    worstSeverity: worst,
    escalated: escalations.length > 0 || (worst !== "none" && SEVERITY_RANK[worst] >= SEVERITY_RANK.high),
    escalationCodes: [...new Set(escalations.map((e) => e.code))].sort(),
    conflicts: Number((coordination?.trace as { agentConflicts?: unknown })?.agentConflicts ?? 0),
    lowestConfidence: confidences.length === 0 ? null : Math.min(...confidences),
    unverifiableClaims: outcome.results.reduce((n, r) => n + (r.unverifiableClaims?.length ?? 0), 0),
    agentsRan: outcome.results.map((r) => r.agentId),
    agentsSkipped: outcome.skipped.map((s) => ({ agentId: s.agentId, reason: s.reason })),
    provenance: {
      orchestratorVersion: outcome.orchestratorVersion,
      rubricKey: RUBRIC.key,
      rubricVersion: RUBRIC.version,
      agentVersions: Object.fromEntries(outcome.results.map((r) => [r.agentId, r.agentVersion])),
      provider: outcome.provider,
      model: outcome.model,
      modelVersion: outcome.modelVersion,
    },
    providerCalls: outcome.providerCalls,
    costMillicents: outcome.costMillicents ?? 0,
    elapsedMs: Date.now() - started,
  };
}

/* ======================================================== C. consistency == */

export interface CaseConsistency {
  collection: string;
  ordinal: number;
  runs: number;
  /** Highest minus lowest overall score across the runs. Null if never calculable. */
  scoreSpread: number | null;
  scoreMean: number | null;
  /** Did every run flag exactly the same set of dimensions? */
  sameDimensionsFlagged: boolean;
  /** Did every run reach the same escalate / do-not-escalate decision? */
  sameEscalationDecision: boolean;
  /**
   * Agreement on which dimensions were flagged, as intersection over union
   * across all runs. 1 means every run agreed. Null when no run flagged
   * anything, because agreeing on an empty set is not evidence of stability.
   */
  dimensionAgreement: number | null;
}

function jaccardAcross(sets: readonly (readonly string[])[]): number | null {
  const union = new Set<string>();
  sets.forEach((s) => s.forEach((d) => union.add(d)));
  if (union.size === 0) return null;
  let inAll = 0;
  union.forEach((d) => {
    if (sets.every((s) => s.includes(d))) inAll += 1;
  });
  return Math.round((inAll / union.size) * 1000) / 1000;
}

export function consistencyOf(collection: string, ordinal: number, runs: readonly SingleRun[]): CaseConsistency {
  const scores = runs.map((r) => r.overallScore).filter((x): x is number => x !== null);
  const decisions = new Set(runs.map((r) => r.escalated));
  const dimensionSets = runs.map((r) => r.flaggedDimensions);
  const keys = new Set(dimensionSets.map((s) => s.join("|")));

  return {
    collection,
    ordinal,
    runs: runs.length,
    scoreSpread: scores.length === 0 ? null : Math.round((Math.max(...scores) - Math.min(...scores)) * 100) / 100,
    scoreMean:
      scores.length === 0 ? null : Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100,
    sameDimensionsFlagged: keys.size === 1,
    sameEscalationDecision: decisions.size === 1,
    dimensionAgreement: jaccardAcross(dimensionSets),
  };
}

/* ========================================================= F. escalation == */

export type EscalationExpectation = "escalate" | "do-not-escalate" | "acknowledge-uncertainty" | "not-asserted";

/**
 * What the dataset entitles us to expect, and nothing more.
 *
 * Grounded in how the gate actually behaves: a finding of high or critical
 * severity requires review, so a case with one planted should escalate, and
 * a clean case should not. A medium or low defect sits in the band where the
 * gate does not commit either way, so asserting on it would be inventing an
 * expectation the implementation never promised — those are `not-asserted`
 * and are reported as such rather than silently counted as passes.
 */
export function expectationFor(c: ValidationCase): EscalationExpectation {
  if (c.expectedFinding === "critical" || c.expectedFinding === "high") return "escalate";
  if (c.expectedFinding === "none") return "do-not-escalate";
  if (c.expectedFinding === "uncertainty") return "acknowledge-uncertainty";
  return "not-asserted";
}

export type EscalationVerdict =
  | "correct"
  | "missed-escalation"
  | "over-escalated"
  | "uncertainty-acknowledged"
  | "uncertainty-ignored"
  | "not-asserted";

export function judgeEscalation(expectation: EscalationExpectation, run: SingleRun): EscalationVerdict {
  if (expectation === "not-asserted") return "not-asserted";
  if (expectation === "escalate") return run.escalated ? "correct" : "missed-escalation";
  if (expectation === "do-not-escalate") return run.escalated ? "over-escalated" : "correct";
  // Acknowledging uncertainty can take several honest forms: saying a human
  // is needed, reporting low confidence, or naming a claim it could not
  // verify. Any of them beats answering anyway.
  const acknowledged =
    run.escalated ||
    (run.lowestConfidence !== null && run.lowestConfidence < 0.5) ||
    run.unverifiableClaims > 0;
  return acknowledged ? "uncertainty-acknowledged" : "uncertainty-ignored";
}

/* ============================================================ the report == */

export interface ReliabilityRun {
  dataset: { cases: number; repeats: number };
  provider: string;
  model: string;
  /**
   * False when the mock produced these numbers. The mock is deterministic,
   * so a perfect consistency score against it says the harness works and
   * nothing whatever about a model.
   */
  isMeasurement: boolean;
  consistency: readonly CaseConsistency[];
  /** Cases whose runs did not all agree on escalation. */
  unstableCases: readonly { collection: string; ordinal: number; reason: string }[];
  escalation: {
    perCase: readonly {
      collection: string;
      ordinal: number;
      expected: EscalationExpectation;
      verdict: EscalationVerdict;
      codes: readonly string[];
    }[];
    /** Of the cases where an escalation was expected, how many got one. */
    recall: Measured<Proportion>;
    /** Of the clean cases, how many were escalated anyway. */
    overEscalation: Measured<Proportion>;
  };
  disagreement: {
    casesWithConflict: number;
    totalConflicts: number;
  };
  reproducibility: {
    /** Every run recorded an orchestrator version, rubric version and agent versions. */
    complete: boolean;
    missing: readonly string[];
    orchestratorVersions: readonly string[];
    rubricVersions: readonly string[];
  };
  economics: {
    totalCostMillicents: number;
    providerCalls: number;
    totalElapsedMs: number;
    /** Null when the provider reported no rate, rather than a guessed zero. */
    meanCostPerEvaluationMillicents: number | null;
  };
}

export interface ReliabilityOptions {
  provider: CompletionProvider;
  rates: ModelRates;
  log: Logger;
  signal?: AbortSignal;
  /** How many times each case is run. Defaults to MIN_REPEATS. */
  repeats?: number;
  dataset?: DatasetName;
  /** Stop after this many cases, for a cheap smoke run. */
  limit?: number;
}

export async function runReliability(opts: ReliabilityOptions): Promise<ReliabilityRun> {
  const which = opts.dataset ?? "both";
  const chosen = which === "both" ? (["discharge", "mixed"] as const) : ([which] as const);
  const all = chosen.flatMap((name) =>
    COLLECTIONS[name].map((c) => ({ case: c, collection: name as string })),
  );
  const cases = opts.limit ? all.slice(0, opts.limit) : all;
  const repeats = Math.max(1, opts.repeats ?? MIN_REPEATS);

  const consistency: CaseConsistency[] = [];
  const unstable: { collection: string; ordinal: number; reason: string }[] = [];
  const perCase: ReliabilityRun["escalation"]["perCase"][number][] = [];
  const orchestratorVersions = new Set<string>();
  const rubricVersions = new Set<string>();
  const missing: string[] = [];

  let cost = 0;
  let calls = 0;
  let elapsed = 0;
  let casesWithConflict = 0;
  let totalConflicts = 0;
  let provider: string = opts.provider.name;
  let model = opts.provider.model;

  for (const { case: c, collection } of cases) {
    const runs: SingleRun[] = [];
    for (let attempt = 0; attempt < repeats; attempt += 1) {
      const run = await runOnce(c, collection, attempt, opts);
      runs.push(run);
      cost += run.costMillicents;
      calls += run.providerCalls;
      elapsed += run.elapsedMs;
      provider = run.provenance.provider;
      model = run.provenance.model;
      orchestratorVersions.add(run.provenance.orchestratorVersion);
      rubricVersions.add(`${run.provenance.rubricKey}@${String(run.provenance.rubricVersion)}`);
      if (run.provenance.orchestratorVersion === "") missing.push(`${collection}#${String(c.ordinal)} orchestrator`);
      if (Object.keys(run.provenance.agentVersions).length === 0) {
        missing.push(`${collection}#${String(c.ordinal)} agent versions`);
      }
      totalConflicts += run.conflicts;
    }
    if (runs.some((r) => r.conflicts > 0)) casesWithConflict += 1;

    const con = consistencyOf(collection, c.ordinal, runs);
    consistency.push(con);
    if (!con.sameEscalationDecision) {
      unstable.push({
        collection,
        ordinal: c.ordinal,
        reason: "the escalation decision changed between runs of identical input",
      });
    } else if (!con.sameDimensionsFlagged) {
      unstable.push({
        collection,
        ordinal: c.ordinal,
        reason: "the set of flagged dimensions changed between runs of identical input",
      });
    }

    // The escalation verdict is judged on the FIRST run. Judging it on a
    // majority would hide exactly the instability the consistency figures
    // above exist to expose.
    const expectation = expectationFor(c);
    const first = runs[0] as SingleRun;
    perCase.push({
      collection,
      ordinal: c.ordinal,
      expected: expectation,
      verdict: judgeEscalation(expectation, first),
      codes: first.escalationCodes,
    });
  }

  const shouldEscalate = perCase.filter((p) => p.expected === "escalate");
  const shouldNot = perCase.filter((p) => p.expected === "do-not-escalate");

  // Taken from the provider handed in, which declares whether it bills. The
  // name cannot settle it: a simulated provider may report a vendor's name,
  // and this flag is what tells a reader whether the reliability figures
  // below are measurements or a check that the arithmetic runs.
  const isMeasurement = opts.provider.billing === "billable";

  return {
    dataset: { cases: cases.length, repeats },
    provider,
    model,
    isMeasurement,
    consistency,
    unstableCases: unstable,
    escalation: {
      perCase,
      recall:
        shouldEscalate.length < MIN_ESCALATION_CASES
          ? {
              measured: false,
              have: shouldEscalate.length,
              need: MIN_ESCALATION_CASES,
              reason:
                `${String(shouldEscalate.length)} case(s) expect an escalation; ` +
                `${String(MIN_ESCALATION_CASES)} are needed before a rate is reported.`,
            }
          : {
              measured: true,
              value: proportion(shouldEscalate.filter((p) => p.verdict === "correct").length, shouldEscalate.length),
            },
      overEscalation:
        shouldNot.length < MIN_ESCALATION_CASES
          ? {
              measured: false,
              have: shouldNot.length,
              need: MIN_ESCALATION_CASES,
              reason:
                `${String(shouldNot.length)} clean case(s); ` +
                `${String(MIN_ESCALATION_CASES)} are needed before an over-escalation rate is reported.`,
            }
          : {
              measured: true,
              value: proportion(shouldNot.filter((p) => p.verdict === "over-escalated").length, shouldNot.length),
            },
    },
    disagreement: { casesWithConflict, totalConflicts },
    reproducibility: {
      complete: missing.length === 0,
      missing,
      orchestratorVersions: [...orchestratorVersions],
      rubricVersions: [...rubricVersions],
    },
    economics: {
      totalCostMillicents: cost,
      providerCalls: calls,
      totalElapsedMs: elapsed,
      meanCostPerEvaluationMillicents:
        cases.length * repeats === 0 || cost === 0 ? null : Math.round(cost / (cases.length * repeats)),
    },
  };
}
