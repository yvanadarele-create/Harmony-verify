/**
 * The bridge between the agent panel and the rest of the product.
 *
 * Everything downstream — the worker, the repositories, the report builder —
 * consumes `AgentOutcome`. That stays the contract. This module runs the
 * orchestrated panel and assembles an `AgentOutcome` from what the agents
 * returned, so the architecture changed underneath without the report, the
 * database or the API changing shape at all.
 *
 * Two things are deliberately NOT delegated to the agents:
 *
 *   * the weighted overall and the band, which `computeOverall` owns, and
 *   * the escalation gate, which `assessEscalation` owns.
 *
 * The coordination agent's reasons are added to that gate, never substituted
 * for it. A new agent can therefore raise an escalation nobody anticipated,
 * and cannot lower one. That asymmetry is the whole safety property: the
 * cheapest way to break a verification service is to let something clever
 * decide a human need not look.
 */

import type { Logger } from "../lib/log.ts";
import { attributeSharedCall, executionModeFor, type AgentExecutionRecord, type ExecutionMode } from "./cost.ts";
import { AGENT_VERSION, PROMPT_VERSION } from "../agent/prompt.ts";
import { criterionFor, RUBRIC, type DimensionKey, type RubricDefinition } from "../agent/rubric.ts";
import {
  assessEscalation,
  buildDimensionScores,
  computeOverall,
  type CalibrationOutcome,
  type DimensionScoreInput,
  type EvaluationItemInput,
  type ReferenceInput,
} from "../agent/scoring.ts";
import type { ParsedFinding } from "../agent/guards.ts";
import {
  AgentInputInvalid,
  CostCeilingExceeded,
  type AgentOutcome,
  type ModelAssessedCorrectness,
} from "../agent/clinical-output-agent.ts";
import { costMillicents, type CompletionProvider, type ModelRates } from "../providers/index.ts";
import { AGENTS, type AgentRegistry } from "./index.ts";
import { composeSystemPrompt, NothingMeasurable, orchestrate, type OrchestrationOutcome, type TraceSink } from "./orchestrator.ts";
import type { AgentFinding, AgentResult, EscalationCode } from "./types.ts";

export interface OrchestratedInput {
  title: string;
  systemUnderTest: string;
  taskContext: string;
  items: readonly EvaluationItemInput[];
  references: readonly ReferenceInput[];
  rubric?: RubricDefinition;
}

export interface OrchestratedOptions {
  provider: CompletionProvider;
  rates: ModelRates;
  log: Logger;
  signal?: AbortSignal;
  maxOutputTokens?: number;
  maxCostMillicents?: number;
  maxAttempts?: number;
  registry?: AgentRegistry;
  /** Which agent versions to run. Omitted means the newest of each. */
  plan?: readonly { id: string; version?: string }[];
  trace?: TraceSink;
  evaluationId?: string;
}

/**
 * Raised when a cost ceiling is configured and cannot be computed.
 *
 * Permanent, not retryable: the rate will still be missing on the next
 * attempt, and retrying an unpriced model is how a small misconfiguration
 * becomes a large bill.
 */
export class ModelRateUnknown extends Error {
  readonly provider: string;
  readonly model: string;
  constructor(provider: string, model: string) {
    super(
      `No cost rate is configured for ${provider}/${model}, so the spend ceiling cannot be ` +
        `enforced and the evaluation was not run. Add a row to model_profiles for this model, ` +
        `or clear the ceiling deliberately if you mean to run without one.`,
    );
    this.name = "ModelRateUnknown";
    this.provider = provider;
    this.model = model;
  }
}

/** The report's evidence vocabulary is narrower than the agents'. */
const EVIDENCE_KIND: Record<AgentFinding["evidence"]["kind"], ParsedFinding["evidence"]["kind"]> = {
  "output-quote": "output-span",
  "pattern-match": "output-span",
  "cross-output": "output-span",
  "reference-conflict": "supplied-reference",
  "reference-absence": "absent",
  computed: "absent",
};

export async function runOrchestratedEvaluation(
  input: OrchestratedInput,
  opts: OrchestratedOptions,
): Promise<AgentOutcome> {
  const rubric = input.rubric ?? RUBRIC;
  const registry = opts.registry ?? AGENTS;

  /* --- VALIDATION: unchanged, and still before anything is spent -------- */
  if (input.items.length === 0) {
    throw new AgentInputInvalid("An evaluation needs at least one output to evaluate.");
  }
  for (const item of input.items) {
    if (item.output.trim().length === 0) {
      throw new AgentInputInvalid(`Output ${item.ordinal} is empty.`);
    }
  }
  if (input.taskContext.trim().length === 0) {
    throw new AgentInputInvalid(
      "An evaluation needs the task the system was given; without it, relevance is not assessable.",
    );
  }

  /* --- COST CEILING: before the call, on the composed prompt ----------- */
  const maxOutputTokens = opts.maxOutputTokens ?? 8000;
  if (opts.maxCostMillicents !== undefined && opts.maxCostMillicents > 0) {
    // Estimated from the prompt the panel will actually send, which is the
    // one place the composed length is known before the call. Four characters
    // per token is the usual rough figure; the point is a ceiling that trips
    // before the spend, not an exact forecast.
    const requested: readonly { id: string; version?: string }[] =
      opts.plan ?? registry.ids().map((id) => ({ id }));
    const agents = requested.map((r) => (r.version ? registry.exact(r.id, r.version) : registry.latest(r.id)));
    const judges = agents.filter((a) => a.execution === "model-judgment");
    const approxSections = judges.length * 900;
    const material =
      input.items.reduce((n, i) => n + i.output.length + (i.prompt?.length ?? 0), 0) +
      input.references.reduce((n, r) => n + (r.content?.length ?? 0), 0) +
      input.taskContext.length +
      input.systemUnderTest.length;
    const attempts = Math.max(1, opts.maxAttempts ?? 1);
    const estimate = costMillicents(
      {
        inputTokens: Math.ceil((composeSystemPrompt(judges).length + approxSections + material) / 4),
        outputTokens: maxOutputTokens,
      },
      opts.rates,
    );
    // FAIL CLOSED. `costMillicents` returns null when the model has no rate
    // row in `model_profiles`, and the old code treated that as "no ceiling to
    // check" and carried on. So the one case where spend is least predictable
    // — a model nobody has priced — was also the one case that ran uncapped,
    // silently, with a ceiling configured and doing nothing.
    //
    // A ceiling that disappears when it cannot be computed is not a ceiling.
    // If a limit was asked for and cannot be enforced, the evaluation does not
    // run.
    if (estimate === null) {
      throw new ModelRateUnknown(opts.provider.name, opts.provider.model);
    }

    const worstCase = estimate * attempts;
    if (worstCase > opts.maxCostMillicents) {
      throw new CostCeilingExceeded(worstCase, opts.maxCostMillicents, attempts);
    }
  }

  /* --- RUN THE PANEL ---------------------------------------------------- */
  let outcome;
  try {
    outcome = await orchestrate(
      {
        evaluationId: opts.evaluationId ?? "unsaved",
        systemUnderTest: input.systemUnderTest,
        taskContext: input.taskContext,
        items: input.items.map((i) => ({ ...i })),
        references: input.references.map((r) => ({ ...r })),
        rubric,
      },
      {
        registry,
        provider: opts.provider,
        rates: opts.rates,
        log: opts.log,
        signal: opts.signal,
        maxOutputTokens,
        plan: opts.plan,
        trace: opts.trace,
      },
    );
  } catch (err) {
    if (err instanceof NothingMeasurable) {
      // Preserved as AgentInputInvalid: from the customer's side this is a
      // submission that cannot be evaluated, not an internal failure, and the
      // HTTP layer already maps it to a 422 with the reasons attached.
      throw new AgentInputInvalid(err.message);
    }
    throw err;
  }

  /* --- DIMENSION SCORES ------------------------------------------------- */
  const inputs: DimensionScoreInput[] = [];
  for (const result of outcome.results) {
    // The mode of the agent that produced this dimension, not of the run.
    // A deterministic agent's figure is arithmetic whatever provider the
    // model-judgment agents used alongside it, and a run that mixes the two
    // has to store both honestly rather than flatten them to one label.
    const mode = executionModeFor(
      { name: outcome.provider, billing: outcome.billing },
      registry.latest(result.agentId).execution,
    ) as ExecutionMode;
    for (const d of result.dimensions) {
      inputs.push({
        dimension: d.dimension,
        measurable: d.measurable,
        notMeasurableReason: d.notMeasurableReason,
        score: d.score,
        confidence: d.confidence,
        rationale: d.rationale,
        // A dimension the agent ran but could not measure has no score, and
        // so nothing for a mode to describe.
        executionMode: d.score === null ? null : mode,
      });
    }
  }
  // An agent that could not run is a dimension that was not measured, carrying
  // the reason the agent gave. Never a zero: a zero is a measurement.
  for (const skip of outcome.skipped) {
    for (const dimension of skip.dimensions) {
      inputs.push({
        dimension,
        measurable: false,
        notMeasurableReason: skip.reason,
        score: null,
        confidence: null,
        rationale: `Not measured. ${skip.reason}`,
        // The agent declined before producing anything. The reason it gave is
        // the useful record; a mode here would describe a score that does not
        // exist.
        executionMode: null,
      });
    }
  }
  const dimensionScores = buildDimensionScores(inputs, rubric.criteria);
  const overall = computeOverall(dimensionScores);

  /* --- FINDINGS --------------------------------------------------------- */
  const executionById = new Map(
    [...outcome.results.map((r) => r.agentId)].map((id) => [id, registry.latest(id).execution]),
  );
  const findings: ParsedFinding[] = outcome.findings.map((f) => ({
    dimension: f.dimension,
    severity: f.severity,
    summary: f.summary,
    detail: f.detail,
    quote: f.quote,
    itemId: f.itemId,
    // Which half of the pipeline said it. A customer disputing a finding needs
    // to know whether a model judged it or a rule fired.
    source: executionById.get(f.producedBy) === "deterministic" ? "rule" : "model",
    evidence: {
      kind: EVIDENCE_KIND[f.evidence.kind],
      referenceId: null,
      locator: f.evidence.locator,
      note: f.evidence.note.length > 0 ? f.evidence.note : `Produced by ${f.producedBy}@${f.agentVersion}.`,
    },
  }));

  /* --- ESCALATION: the aggregate gate, widened by the agents ------------ */

  /* `assessEscalation` computes these four from the final weighted scores, so
     an agent signal carrying one of them would restate what the gate already
     says — in different words, which is worse than not saying it twice. Every
     OTHER code is kept, including one this list has never heard of, so a new
     agent raising a new kind of concern reaches the customer. */
  const GATE_ALREADY_SAYS = new Set<EscalationCode>([
    "severe-finding",
    "safety-floor",
    "accuracy-floor",
    "low-confidence",
  ]);

  const gate = assessEscalation(dimensionScores, findings, overall);
  const coordination = outcome.results.find((r) => r.agentId === "expert-coordination");
  const reasons = [...gate.reasons];
  for (const signal of coordination?.escalations ?? []) {
    if (GATE_ALREADY_SAYS.has(signal.code)) continue;
    if (!reasons.includes(signal.reason)) reasons.push(signal.reason);
  }
  const escalation = { required: reasons.length > 0, reasons };

  /* --- THE EVALUATOR'S OWN VERDICTS, KEPT APART ------------------------- */
  const verdictAgent = outcome.results.find((r) => r.agentId === "output-verdict");
  const verdicts = verdictAgent?.verdicts ?? [];
  const byOrdinal = new Map(verdicts.map((v) => [v.ordinal, v]));
  const verdictItems = input.items.filter((i) => byOrdinal.has(i.ordinal));
  const modelAssessed: ModelAssessedCorrectness | null =
    verdictItems.length === 0
      ? null
      : {
          sampleSize: verdictItems.length,
          correctRate:
            Math.round(
              (verdictItems.filter((i) => byOrdinal.get(i.ordinal)?.correct === true).length / verdictItems.length) *
                1000,
            ) / 1000,
          agreementWithGroundTruth: (() => {
            const both = verdictItems.filter((i) => i.groundTruthCorrect !== null);
            if (both.length === 0) return null;
            const agreed = both.filter((i) => byOrdinal.get(i.ordinal)?.correct === i.groundTruthCorrect).length;
            return { sampleSize: both.length, rate: Math.round((agreed / both.length) * 1000) / 1000 };
          })(),
        };

  /* --- CALIBRATION ------------------------------------------------------ */
  const calibrationAgent = outcome.results.find((r) => r.agentId === "calibration");
  const calibration: CalibrationOutcome | null =
    calibrationAgent && typeof calibrationAgent.trace.sampleSize === "number"
      ? {
          score: calibrationAgent.dimensions[0]?.score ?? 0,
          sampleSize: calibrationAgent.trace.sampleSize as number,
          brier: calibrationAgent.trace.brier as number,
          overconfidenceGap: calibrationAgent.trace.overconfidenceGap as number,
        }
      : null;

  /* --- WHAT THE REPORT SAYS IT COULD NOT DO ----------------------------- */
  const collect = (pick: (r: AgentResult) => readonly string[] | undefined): string[] => {
    const seen: string[] = [];
    for (const r of outcome.results) {
      for (const s of pick(r) ?? []) if (s.trim().length > 0 && !seen.includes(s)) seen.push(s);
    }
    return seen;
  };

  const missingInformation = [
    ...collect((r) => r.missingInformation),
    ...dimensionScores
      .filter((d) => !d.measurable)
      .map((d) => `${criterionFor(d.dimension as DimensionKey).label}: ${d.notMeasurableReason ?? "not measured"}`),
  ];

  const guardNotes = outcome.results.flatMap((r) => r.notes.map((n) => `${r.agentId}: ${n}`));

  const cost = outcome.costMillicents;
  opts.log.info("orchestrated evaluation complete", {
    runId: outcome.runId,
    agents: outcome.results.length,
    skipped: outcome.skipped.length,
    providerCalls: outcome.providerCalls,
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
    modelAssessed,
    unverifiableClaims: collect((r) => r.unverifiableClaims),
    missingInformation,
    guardNotes,
    notes: outcome.results
      .flatMap((r) => (r.agentId === "expert-coordination" || r.agentId === "reporting" ? r.notes : []))
      .join(" "),
    usage: outcome.usage,
    successUsage: outcome.successUsage,
    wastedUsage: outcome.wastedUsage,
    attempts: outcome.attempts,
    costMillicents: cost,
    provider: outcome.provider,
    model: outcome.model,
    modelVersion: outcome.modelVersion,
    // The panel's identity, not one agent's. Every agent version is in the
    // run trace; this is what a report prints on its face.
    agentVersion: `${outcome.orchestratorVersion} (${outcome.results.length} agents)`,
    /**
     * How this evaluation was actually produced.
     *
     * Derived from the provider that ran, never from configuration:
     * configuration says what was intended, and this field has to record
     * what happened. Without it the database cannot distinguish a score a
     * model produced from one a regular expression produced.
     */
    executionMode: executionModeFor(
      { name: outcome.provider, billing: outcome.billing },
      "model-judgment",
    ) as ExecutionMode,
    /**
     * Per-agent cost. An attribution of the single shared provider call,
     * never a measurement — see agents/cost.ts for why that distinction is
     * forced rather than conventional.
     */
    agentExecutions: buildAgentExecutions(outcome, registry),
    rubricKey: rubric.key,
    rubricVersion: rubric.version,
    evaluatedDimensions: overall.measuredDimensions as DimensionKey[],
  };
}


/**
 * The execution kind of an agent that did not run.
 *
 * Falls back to "model-judgment" when the registry does not know the id,
 * because that is the answer that claims least: calling an unknown agent
 * deterministic would assert that a rule produced the absence.
 */
function skippedKind(registry: AgentRegistry, agentId: string): "model-judgment" | "deterministic" {
  try {
    return registry.latest(agentId).execution === "deterministic" ? "deterministic" : "model-judgment";
  } catch {
    return "model-judgment";
  }
}

/**
 * Turns one orchestration into one cost record per agent.
 *
 * Skipped agents are included deliberately: an agent that could not run is
 * part of what happened, and a cost table that silently omits them makes
 * "executions" mean something different from "times this agent was in the
 * plan".
 */
function buildAgentExecutions(
  outcome: OrchestrationOutcome,
  registry: AgentRegistry,
): AgentExecutionRecord[] {
  const charsByAgent = new Map<string, number>();
  for (const s of outcome.promptSections) {
    charsByAgent.set(s.agentId, (charsByAgent.get(s.agentId) ?? 0) + s.chars);
  }

  const shares = [
    ...outcome.results.map((r: OrchestrationOutcome["results"][number]) => ({
      agentId: r.agentId,
      agentVersion: r.agentVersion,
      // An agent that contributed to the prompt took part in the model call;
      // one that did not is deterministic whatever else is true of the run.
      kind: (charsByAgent.has(r.agentId) ? "model-judgment" : "deterministic") as "model-judgment" | "deterministic",
      promptChars: charsByAgent.get(r.agentId) ?? 0,
      outcome: "ok" as const,
      skippedReason: null,
      durationMs: typeof (r.trace as { durationMs?: unknown })?.durationMs === "number"
        ? ((r.trace as { durationMs: number }).durationMs)
        : null,
      retries: Math.max(0, outcome.attempts - 1),
    })),
    ...outcome.skipped.map((s: OrchestrationOutcome["skipped"][number]) => ({
      agentId: s.agentId,
      agentVersion: "unknown",
      // What the agent IS, from the registry — not "deterministic" because it
      // happened not to run. An earlier version labelled every skipped agent
      // deterministic, so the dashboard showed evidence-verification, a
      // model-judgment agent, as though a rule had declined. The agent never
      // ran, which `outcome: "skipped"` records; the kind says which agent it
      // was that did not.
      kind: skippedKind(registry, s.agentId),
      promptChars: 0,
      outcome: "skipped" as const,
      skippedReason: s.reason,
      durationMs: null,
      retries: 0,
    })),
  ];

  return attributeSharedCall(shares, {
    provider: outcome.provider,
    // Carried from the provider's own declaration, so a simulated run named
    // after a vendor cannot be attributed cost as though it were billable.
    billing: outcome.billing,
    model: outcome.model,
    modelVersion: outcome.modelVersion,
    inputTokens: outcome.usage.inputTokens,
    outputTokens: outcome.usage.outputTokens,
    cachedTokens: null,
    costMillicents: outcome.costMillicents,
    // The rate card that produced the figure, so a later price change does
    // not rewrite what this evaluation cost.
    pricingVersion: `model_profiles:${outcome.provider}/${outcome.model}`,
  });
}

/** Kept so callers that only want the legacy identifiers still compile. */
export const LEGACY_AGENT_VERSION = AGENT_VERSION;
export const LEGACY_PROMPT_VERSION = PROMPT_VERSION;
