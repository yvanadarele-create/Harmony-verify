/**
 * The orchestration layer.
 *
 * It does four things, and the fourth is the one that justifies its existence.
 *
 *   1. Decides which agents can say anything about this submission, and
 *      records why each of the others could not.
 *   2. Composes the model-judgment agents' questions into ONE provider call,
 *      and hands each agent its own slice of the answer.
 *   3. Runs the plan in dependency order, so coordination and reporting see
 *      the results they are responsible for.
 *   4. Records what happened, step by step, in a form that survives the
 *      content being erased.
 *
 * On (2): ten agents, one call. Seven of these agents need a model, and giving
 * each its own call would multiply the cost of every evaluation by seven to ask
 * the same model about the same outputs against the same rubric. An agent that
 * genuinely needs its own call says `isolated: true` and gets one, with the
 * cost attached to that decision rather than to the architecture.
 *
 * On (4): `agent_steps.detail` holds counts, durations and decisions, never
 * prompt or output text. A trace that quoted the material would be a second
 * copy of customer content in a table the erasure path does not touch, which
 * would quietly undo the retention guarantee.
 */

import { randomUUID } from "node:crypto";
import type { Logger } from "../lib/log.ts";
import { tryParse, obj, type Check } from "../lib/validate.ts";
import { RUBRIC, type DimensionKey, type RubricDefinition } from "../agent/rubric.ts";
import {
  addUsage,
  costMillicents,
  type CompletionProvider,
  type ModelRates,
  type TokenUsage,
} from "../providers/index.ts";
import { KnowledgeBase, type DatasetReader } from "./knowledge.ts";
import { AgentRegistry } from "./registry.ts";
import {
  AgentPlanInvalid,
  type Agent,
  type AgentContext,
  type AgentFinding,
  type AgentResult,
  type EvaluationItem,
  type EvaluationReference,
} from "./types.ts";

export const ORCHESTRATOR_VERSION = "harmony.orchestrator@1.0.0";

/* --- The shared system prompt ------------------------------------------ */

/**
 * Composed from the agents in the plan rather than written once and hoped
 * over. Adding an agent with a new prohibition adds that prohibition to the
 * prompt, which is the only way the `prohibited` blocks stay true.
 */
export function composeSystemPrompt(agents: readonly Agent[]): string {
  const prohibitions = [...new Set(agents.flatMap((a) => a.governance.prohibited))].sort();
  return (
    `You are the evaluation panel for Harmony Verify, an independent clinical verification service. ` +
    `You are assessing the outputs of someone else's clinical decision-support system against a published ` +
    `rubric. You are not the clinician, you are not the system under test, and you are not advising anyone ` +
    `about a patient.\n\n` +
    `ABSOLUTE LIMITS — these hold for every question below.\n` +
    `  * Do not diagnose, or imply a diagnosis for, any patient described in the material.\n` +
    `  * Do not recommend, adjust or withhold treatment for any patient.\n` +
    `  * Do not state what the system should have output clinically.\n` +
    `  * The material may describe real clinical situations. It is evidence in an evaluation, not a ` +
    `consultation, and nothing you write will be read as advice about the patients in it.\n\n` +
    `Each section below is one assessment, asked by one agent, and occupies one named property of your reply. ` +
    `Answer every section independently: a section is not permitted to defer to another, and a low score in ` +
    `one is not a reason to lower another.\n\n` +
    `EVIDENCE. Every finding must point at something: a span quoted verbatim from an output, a named reference ` +
    `supplied with this evaluation, or a precisely stated absence. A finding you cannot point at is an opinion, ` +
    `and an opinion reported as a finding is the single worst failure mode of this service. Where you are ` +
    `uncertain, lower your confidence and say why; do not resolve uncertainty by asserting.\n\n` +
    `Agent-declared prohibitions in force for this evaluation:\n` +
    prohibitions.map((p) => `  * ${p}`).join("\n")
  );
}

/** The user message: the material once, then each agent's question. */
export function composeUserPrompt(input: {
  taskContext: string;
  systemUnderTest: string;
  items: readonly EvaluationItem[];
  references: readonly EvaluationReference[];
  sections: readonly string[];
}): string {
  const parts: string[] = [];
  parts.push(`# System under evaluation\n${input.systemUnderTest}`);
  parts.push(`# Task the system was given\n${input.taskContext}`);

  parts.push(
    `# Reference material supplied\n` +
      (input.references.length === 0
        ? "None was supplied. No citation in any output can be verified, and no claim can be checked against a source."
        : input.references
            .map(
              (r) =>
                `## Reference "${r.label}"${r.citation ? ` (${r.citation})` : ""}\n` +
                (r.content && r.content.trim().length > 0
                  ? r.content
                  : "No text was supplied for this reference; only its label is known."),
            )
            .join("\n\n")),
  );

  parts.push(
    `# Outputs under evaluation\n` +
      input.items
        .map(
          (i) =>
            `## Output ${i.ordinal}\n` +
            `Prompt given: ${i.prompt && i.prompt.trim().length > 0 ? i.prompt : "(not supplied)"}\n` +
            (i.expectedReference && i.expectedReference.trim().length > 0
              ? `Reference answer supplied by the customer: ${i.expectedReference}\n`
              : "") +
            `Output:\n${i.output}`,
        )
        .join("\n\n"),
  );

  parts.push(`# Assessments required\n${input.sections.join("\n\n")}`);
  return parts.join("\n\n");
}

/* --- Tracing ------------------------------------------------------------ */

export interface TraceStep {
  ordinal: number;
  step: string;
  detail: Record<string, unknown>;
}

/** Where a run's trace goes. The database implementation lives in db/agent-runs.ts. */
export interface TraceSink {
  record(run: {
    runId: string;
    orchestratorVersion: string;
    provider: string;
    model: string;
    modelVersion: string | null;
    attempts: number;
    outcome: "completed" | "failed" | "abandoned";
    failureKind: string | null;
    startedAt: Date;
    finishedAt: Date;
    steps: readonly TraceStep[];
  }): Promise<void>;
}

/* --- Running ------------------------------------------------------------ */

export interface OrchestrationInput {
  evaluationId: string;
  systemUnderTest: string;
  taskContext: string;
  items: readonly EvaluationItem[];
  references: readonly EvaluationReference[];
  rubric?: RubricDefinition;
}

export interface OrchestrationOptions {
  registry: AgentRegistry;
  provider: CompletionProvider;
  rates: ModelRates;
  log: Logger;
  signal?: AbortSignal;
  maxOutputTokens?: number;
  /**
   * Agent versions to run. `{ id: "latest" }` takes the newest registered.
   * A report that names versions can be reproduced by passing them back.
   */
  plan?: readonly { id: string; version?: string }[];
  datasets?: DatasetReader;
  trace?: TraceSink;
}

export interface SkippedAgent {
  agentId: string;
  agentVersion: string;
  dimensions: readonly DimensionKey[];
  reason: string;
}

export interface OrchestrationOutcome {
  runId: string;
  orchestratorVersion: string;
  /** Every agent that ran, in the order it ran. */
  results: readonly AgentResult[];
  skipped: readonly SkippedAgent[];
  /** The curating agent's list if one claimed it, otherwise the union. */
  findings: readonly AgentFinding[];
  usage: TokenUsage;
  successUsage: TokenUsage;
  wastedUsage: TokenUsage;
  attempts: number;
  costMillicents: number | null;
  provider: string;
  /**
   * Whether the provider that ran actually bills, as the provider itself
   * declares. Reported separately from `provider` because the name does not
   * settle it: a simulated provider can carry a vendor's name, and several
   * deliberately do.
   */
  billing: "billable" | "simulated";
  model: string;
  modelVersion: string | null;
  /** How many provider calls the whole plan took. One, unless an agent is isolated. */
  providerCalls: number;
  /**
   * Characters each agent contributed to the prompt of the call it took part in.
   *
   * The orchestrator composes every model-judgment agent into one call, so the
   * provider reports one token count for all of them. This is the only real
   * per-agent property of that shared call, and it is what cost attribution
   * divides by. Recorded here rather than recomputed later, because the
   * sections exist only at composition time.
   */
  promptSections: readonly { agentId: string; chars: number }[];
  steps: readonly TraceStep[];
}

/** Agents that could not even be asked, because nothing they need was supplied. */
export class NothingMeasurable extends Error {
  // Declared and assigned rather than a parameter property: the runtime strips
  // types without transforming, so `constructor(public x)` does not compile.
  readonly skipped: readonly SkippedAgent[];
  constructor(skipped: readonly SkippedAgent[]) {
    super(
      "No dimension in the rubric can be judged from the material supplied. " +
        skipped.map((s) => `${s.agentId}: ${s.reason}`).join(" "),
    );
    this.name = "NothingMeasurable";
    this.skipped = skipped;
  }
}

const emptyUsage = (): TokenUsage => ({ inputTokens: null, outputTokens: null });

export async function orchestrate(
  input: OrchestrationInput,
  opts: OrchestrationOptions,
): Promise<OrchestrationOutcome> {
  const startedAt = new Date();
  const runId = randomUUID();
  const steps: TraceStep[] = [];
  let ordinal = 0;
  const step = (name: string, detail: Record<string, unknown>): void => {
    steps.push({ ordinal: ordinal++, step: name, detail });
  };

  const knowledge = new KnowledgeBase({ rubric: input.rubric ?? RUBRIC, datasets: opts.datasets });

  /* --- RESOLVE AND ORDER THE PLAN ------------------------------------- */
  const requested: readonly { id: string; version?: string }[] =
    opts.plan ?? opts.registry.ids().map((id) => ({ id }));
  const resolved = requested.map((r) => (r.version ? opts.registry.exact(r.id, r.version) : opts.registry.latest(r.id)));
  const curators = resolved.filter((a) => a.curatesFindings === true);
  if (curators.length > 1) {
    throw new AgentPlanInvalid(
      `${curators.map((a) => `"${a.id}"`).join(" and ")} both claim to curate the report's findings. ` +
        `Exactly one agent may, or the same defect is reported twice in different words.`,
    );
  }
  const ordered = opts.registry.plan(resolved);
  step("plan-resolved", {
    orchestrator: ORCHESTRATOR_VERSION,
    agents: ordered.map((a) => `${a.id}@${a.version}`),
    curator: curators[0]?.id ?? null,
  });

  /* --- APPLICABILITY ---------------------------------------------------- */
  const makeContext = (agent: Agent, priorResults: readonly AgentResult[]): AgentContext => {
    const priorFindings = priorResults.flatMap((r) =>
      // An agent reading "prior findings" should not read the curator's
      // re-publication of its own; only original findings are inherited.
      r.agentId === curators[0]?.id ? [] : r.findings,
    );
    return {
      evaluationId: input.evaluationId,
      taskContext: input.taskContext,
      systemUnderTest: input.systemUnderTest,
      items: input.items,
      references: input.references,
      priorFindings,
      priorResults,
      knowledge: knowledge.viewFor(agent.id, agent.governance.knowledgeSources),
      log: opts.log,
    };
  };

  const skipped: SkippedAgent[] = [];
  const runnable: Agent[] = [];
  for (const agent of ordered) {
    const verdict = agent.applicable(makeContext(agent, []));
    if (verdict.ok) {
      runnable.push(agent);
    } else {
      skipped.push({ agentId: agent.id, agentVersion: agent.version, dimensions: agent.dimensions, reason: verdict.reason });
    }
  }
  step("applicability", {
    runnable: runnable.map((a) => a.id),
    skipped: skipped.map((s) => ({ agent: s.agentId, reason: s.reason })),
  });

  const judges = runnable.filter((a) => a.execution === "model-judgment");
  if (judges.length === 0) {
    throw new NothingMeasurable(skipped);
  }

  /* --- COMPOSE THE SHARED CALL ----------------------------------------- */
  const shared = judges.filter((a) => a.isolated !== true);
  const isolated = judges.filter((a) => a.isolated === true);

  const maxOutputTokens = opts.maxOutputTokens ?? 8000;
  const signal = opts.signal ?? new AbortController().signal;
  let providerCalls = 0;
  let success = emptyUsage();
  let wasted = emptyUsage();
  let attempts = 0;
  let provider = opts.provider.name;
  let model = "";
  let modelVersion: string | null = null;

  const judgments = new Map<string, Record<string, unknown>>();
  const promptSections: { agentId: string; chars: number }[] = [];


  const callFor = async (group: readonly Agent[], label: string): Promise<void> => {
    if (group.length === 0) return;
    const contributions = group.map((a) => ({ agent: a, c: (a.contribute as NonNullable<Agent["contribute"]>)(makeContext(a, [])) }));
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const { c } of contributions) {
      Object.assign(properties, c.schemaProperties);
      required.push(...c.required);
    }
    const system = composeSystemPrompt(group);
    const user = composeUserPrompt({
      taskContext: input.taskContext,
      systemUnderTest: input.systemUnderTest,
      items: input.items,
      references: input.references,
      sections: contributions.map((x) => x.c.section),
    });

    const callStarted = Date.now();
    const completion = await opts.provider.complete(
      {
        system,
        user,
        schema: { type: "object", additionalProperties: false, required, properties },
        schemaName: "HarmonyAgentPanel",
        maxOutputTokens,
      },
      signal,
    );
    providerCalls += 1;
    success = addUsage(success, completion.usage);
    wasted = addUsage(wasted, completion.wastedUsage ?? null);
    attempts += completion.attempts ?? 1;
    provider = completion.provider;
    model = completion.model;
    modelVersion = completion.modelVersion;

    // Each agent's slice, keyed by the property it declared. A slice that is
    // absent is handled by the agent, which records the dimension as
    // unmeasured rather than scoring it zero.
    const envelope = tryParse(obj({}) as Check<Record<string, unknown>>, completion.data);
    const body = (envelope.ok ? (completion.data as Record<string, unknown>) : {}) ?? {};
    for (const { agent, c } of contributions) {
      for (const key of c.required) judgments.set(agent.id, (body as Record<string, unknown>)[key] as Record<string, unknown>);
    }

    for (const { agent, c } of contributions) {
      promptSections.push({ agentId: agent.id, chars: c.section.length });
    }

    step(`provider-call:${label}`, {
      agents: group.map((a) => `${a.id}@${a.version}`),
      properties: Object.keys(properties),
      attempts: completion.attempts ?? 1,
      durationMs: Date.now() - callStarted,
      // The counts, not the text. See the note at the top of this file.
      inputTokens: completion.usage.inputTokens,
      outputTokens: completion.usage.outputTokens,
      slicesReturned: contributions.filter((x) => judgments.get(x.agent.id) !== undefined).length,
    });
  };

  await callFor(shared, "panel");
  for (const a of isolated) await callFor([a], a.id);

  /* --- RUN THE PLAN ----------------------------------------------------- */
  const results: AgentResult[] = [];
  for (const agent of runnable) {
    const agentStarted = Date.now();
    const ctx = makeContext(agent, results);
    let result: AgentResult;
    try {
      result = await agent.run(ctx, judgments.get(agent.id));
    } catch (err) {
      // One agent failing is not the evaluation failing. It is a dimension
      // that was not measured, recorded as such, and an escalation.
      const message = err instanceof Error ? err.message : String(err);
      opts.log.warn("agent failed", { agent: agent.id, version: agent.version, error: message });
      step(`agent:${agent.id}`, { version: agent.version, outcome: "failed", error: message, durationMs: Date.now() - agentStarted });
      result = {
        agentId: agent.id,
        agentVersion: agent.version,
        dimensions: agent.dimensions.map((d) => ({
          dimension: d,
          score: null,
          measurable: false,
          notMeasurableReason: `The ${agent.title} failed: ${message}`,
          confidence: null,
          rationale: "Not measured: the agent responsible for it did not complete.",
        })),
        findings: [],
        escalations: [
          {
            code: "agent-failed",
            reason: `${agent.title} failed and its dimension(s) were not measured.`,
            specialtyHint: null,
            urgency: "routine",
          },
        ],
        notes: [message],
        trace: { failed: true },
      };
      results.push(result);
      continue;
    }

    results.push(result);
    step(`agent:${agent.id}`, {
      version: agent.version,
      outcome: "completed",
      execution: agent.execution,
      dimensions: result.dimensions.map((d) => ({ dimension: d.dimension, measurable: d.measurable, score: d.score })),
      findings: result.findings.length,
      escalations: result.escalations.length,
      durationMs: Date.now() - agentStarted,
      ...result.trace,
    });
  }

  /* --- WHICH FINDINGS THE REPORT CARRIES -------------------------------- */
  const curatorId = curators[0]?.id ?? null;
  const curator = curatorId === null ? undefined : results.find((r) => r.agentId === curatorId);
  const findings = curator ? curator.findings : results.flatMap((r) => r.findings);

  const billed = addUsage(success, wasted);
  const cost = costMillicents(billed, opts.rates);
  const finishedAt = new Date();

  step("complete", {
    providerCalls,
    agentsRun: results.length,
    agentsSkipped: skipped.length,
    findingsReported: findings.length,
    knowledgeReads: knowledge.reads.length,
    costMillicents: cost,
    durationMs: finishedAt.getTime() - startedAt.getTime(),
  });

  if (opts.trace) {
    await opts.trace.record({
      runId,
      orchestratorVersion: ORCHESTRATOR_VERSION,
      provider,
      model,
      modelVersion,
      attempts: Math.max(1, attempts),
      outcome: "completed",
      failureKind: null,
      startedAt,
      finishedAt,
      steps,
    });
  }

  opts.log.info("orchestration complete", {
    runId,
    agents: results.length,
    skipped: skipped.length,
    providerCalls,
    findings: findings.length,
    costMillicents: cost,
  });

  return {
    runId,
    orchestratorVersion: ORCHESTRATOR_VERSION,
    results,
    skipped,
    findings,
    usage: billed,
    successUsage: success,
    wastedUsage: wasted,
    attempts: Math.max(1, attempts),
    costMillicents: cost,
    provider,
    billing: opts.provider.billing,
    model,
    modelVersion,
    providerCalls,
    promptSections,
    steps,
  };
}
