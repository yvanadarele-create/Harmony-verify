import type { ExecutionKind } from "./types.ts";

/**
 * What each agent cost, and how much of that is a measurement.
 *
 * THE CONSTRAINT THIS MODULE EXISTS TO HANDLE HONESTLY. The orchestrator
 * composes every model-judgment agent into one provider call. That is a
 * deliberate design choice — it is why adding an agent adds a question
 * rather than a bill — and it means the provider returns one token count
 * for seven agents. No amount of engineering turns one number into seven
 * measurements.
 *
 * So a per-agent money figure here is an ATTRIBUTION, and the only
 * defensible attribution is one that can be recomputed and argued with.
 * This uses each agent's share of the composed prompt, measured in
 * characters of the section it contributed. That is a real property of the
 * call, not a convention: an agent that asks a long question genuinely
 * occupies more of the input it is being billed for.
 *
 * What it is NOT: a claim about how much of the model's work each agent
 * caused. A one-line question can be the expensive one to answer. Every row
 * records `attribution_method` so a reader knows which figure they are
 * looking at, and `cost_basis` never says "measured" for a shared call.
 */

export type ExecutionMode = "mock" | "deterministic" | "real_provider";
export type CostBasis = "measured" | "attributed-share" | "not-applicable" | "unknown";

/**
 * Which mode a provider implies.
 *
 * Derived from the provider that actually ran, never from configuration:
 * configuration says what was intended and this has to record what
 * happened. A deterministic agent is `deterministic` whatever the provider
 * is, because no model was involved in its result.
 */
/**
 * Which of the three modes produced a result.
 *
 * Takes the provider's declared `billing`, not its name. The first version of
 * this compared the name against "mock" and called everything else a real
 * provider, which was wrong in a way that mattered: the spend-limit tests use
 * a mock named "anthropic" so that cost accrues without anyone paying, and
 * every row it wrote claimed a real model had been consulted. A dashboard
 * reading those rows stops reporting live-provider evaluation as pending and
 * starts implying a model was actually asked.
 *
 * A provider that reaches no vendor is simulated whatever it calls itself.
 */
export function executionModeFor(
  provider: { readonly name: string; readonly billing: "billable" | "simulated" },
  kind: ExecutionKind,
): ExecutionMode {
  if (kind === "deterministic") return "deterministic";
  return provider.billing === "billable" ? "real_provider" : "mock";
}

export interface AgentShare {
  readonly agentId: string;
  readonly agentVersion: string;
  readonly kind: ExecutionKind;
  /** Characters of the composed prompt this agent contributed. 0 for deterministic agents. */
  readonly promptChars: number;
  readonly outcome: "ok" | "skipped" | "failed";
  readonly skippedReason: string | null;
  readonly durationMs: number | null;
  readonly retries: number;
}

export interface SharedCall {
  readonly provider: string;
  /**
   * Whether this call was billable, as declared by the provider that made it.
   * Carried alongside the name because the name does not settle it: a
   * simulated provider may report any vendor's name.
   */
  readonly billing: "billable" | "simulated";
  readonly model: string;
  readonly modelVersion: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedTokens: number | null;
  readonly costMillicents: number | null;
  /** Identifies the rate card, so a later price change cannot rewrite history. */
  readonly pricingVersion: string | null;
}

export interface AgentExecutionRecord {
  agentId: string;
  agentVersion: string;
  executionMode: ExecutionMode;
  provider: string | null;
  model: string | null;
  modelVersion: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  costBasis: CostBasis;
  attributionMethod: string | null;
  attributedShare: number | null;
  pricingVersion: string | null;
  costMillicents: number | null;
  durationMs: number | null;
  retries: number;
  outcome: "ok" | "skipped" | "failed";
  skippedReason: string | null;
}

export const ATTRIBUTION_BY_PROMPT_SHARE =
  "share of the composed prompt, by characters contributed to the single shared provider call";
export const ATTRIBUTION_EQUAL =
  "equal share of the single shared provider call; no per-agent prompt sizes were recorded";

export class CostAttributionInvalid extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CostAttributionInvalid";
  }
}

/**
 * Splits one call across the agents that shared it.
 *
 * Deterministic agents take no share: they called nothing, so attributing
 * provider money to them would move real cost onto work that did not cause
 * it. They are recorded with `not-applicable` and no figure.
 *
 * The shares of the agents that DID share the call sum to 1, and that is
 * asserted rather than assumed — a rounding bug here would quietly make the
 * sum of per-agent costs disagree with the bill.
 */
export function attributeSharedCall(
  agents: readonly AgentShare[],
  call: SharedCall | null,
): AgentExecutionRecord[] {
  const records: AgentExecutionRecord[] = [];

  // Only agents that actually took part in the call can share its cost. A
  // skipped agent never reached the provider.
  const sharers = agents.filter((a) => a.kind === "model-judgment" && a.outcome !== "skipped");
  const totalChars = sharers.reduce((n, a) => n + Math.max(0, a.promptChars), 0);
  const useChars = totalChars > 0;
  const method = useChars ? ATTRIBUTION_BY_PROMPT_SHARE : ATTRIBUTION_EQUAL;

  const shareOf = (a: AgentShare): number => {
    if (sharers.length === 0) return 0;
    if (!useChars) return 1 / sharers.length;
    return Math.max(0, a.promptChars) / totalChars;
  };

  // Whether there is any provider money to attribute. A simulated call spends
  // nothing however it is named, so this asks the call, not the name.
  const realCall = call !== null && call.billing === "billable";

  for (const a of agents) {
    const mode = executionModeFor(
      { name: call?.provider ?? "mock", billing: call?.billing ?? "simulated" },
      a.kind,
    );
    const shares = a.kind === "model-judgment" && a.outcome !== "skipped";

    if (!realCall || !shares) {
      // No provider money to attribute: a deterministic agent, a skipped
      // agent, or a run on the mock. Recorded with no figure rather than a
      // zero, which a dashboard would average in as a cheap real call.
      records.push({
        agentId: a.agentId,
        agentVersion: a.agentVersion,
        executionMode: mode,
        provider: call?.provider ?? null,
        model: call?.model ?? null,
        modelVersion: call?.modelVersion ?? null,
        inputTokens: null,
        outputTokens: null,
        cachedTokens: null,
        costBasis: "not-applicable",
        attributionMethod: null,
        attributedShare: null,
        pricingVersion: null,
        costMillicents: null,
        durationMs: a.durationMs,
        retries: a.retries,
        outcome: a.outcome,
        skippedReason: a.skippedReason,
      });
      continue;
    }

    const share = shareOf(a);
    const c = call as SharedCall;
    // Usage is apportioned by the same share as the money, so tokens and
    // cost cannot tell different stories about the same row.
    const apportion = (n: number | null): number | null => (n === null ? null : Math.round(n * share));

    records.push({
      agentId: a.agentId,
      agentVersion: a.agentVersion,
      executionMode: "real_provider",
      provider: c.provider,
      model: c.model,
      modelVersion: c.modelVersion,
      inputTokens: apportion(c.inputTokens),
      outputTokens: apportion(c.outputTokens),
      cachedTokens: apportion(c.cachedTokens),
      // Never "measured": this agent did not have the call to itself.
      costBasis: c.costMillicents === null ? "unknown" : "attributed-share",
      attributionMethod: method,
      attributedShare: Math.round(share * 100000) / 100000,
      pricingVersion: c.pricingVersion,
      costMillicents: c.costMillicents === null ? null : Math.round(c.costMillicents * share),
      durationMs: a.durationMs,
      retries: a.retries,
      outcome: a.outcome,
      skippedReason: a.skippedReason,
    });
  }

  assertNoDoubleCounting(records, call);
  return records;
}

/**
 * The guard against the failure this table would otherwise invite.
 *
 * If the shares do not sum to 1, the per-agent costs either exceed the bill
 * or fall short of it, and every figure built on them — cost per agent,
 * cost per evaluation, margin — is wrong in a way nobody would notice.
 */
export function assertNoDoubleCounting(
  records: readonly AgentExecutionRecord[],
  call: SharedCall | null,
): void {
  const shared = records.filter((r) => r.attributedShare !== null);
  if (shared.length === 0) return;

  const total = shared.reduce((n, r) => n + (r.attributedShare ?? 0), 0);
  if (Math.abs(total - 1) > 0.001) {
    throw new CostAttributionInvalid(
      `Attributed shares sum to ${total.toFixed(5)}, not 1. The per-agent costs would ` +
        `${total > 1 ? "exceed" : "fall short of"} the provider bill.`,
    );
  }

  if (call?.costMillicents != null) {
    const attributed = shared.reduce((n, r) => n + (r.costMillicents ?? 0), 0);
    // Rounding to whole millicents across n agents can drift by at most n-1.
    if (Math.abs(attributed - call.costMillicents) > shared.length) {
      throw new CostAttributionInvalid(
        `Attributed cost ${String(attributed)} does not reconcile with the call's ` +
          `${String(call.costMillicents)} millicents.`,
      );
    }
  }
}
