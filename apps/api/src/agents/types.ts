/**
 * The agent port.
 *
 * Harmony Verify's evaluation is becoming a set of specialised agents rather
 * than one function. This file is the contract between them and the
 * orchestrator, and the contract is what makes a ninth agent an addition
 * rather than a rewrite.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * THE DESIGN DECISION WORTH ARGUING WITH
 *
 * An agent is a unit of *responsibility*, not a unit of provider call.
 *
 * The obvious reading of "eight specialised agents" is eight model calls per
 * evaluation. Five of these agents need a model, so that reading multiplies
 * the cost of every evaluation by five for no change in what is measured —
 * the same outputs, judged against the same rubric, by the same model. For a
 * company whose spend ceiling is a feature, that is the wrong default.
 *
 * So a model-judgment agent owns three things: the part of the prompt that
 * states its question, the part of the schema that shapes its answer, and the
 * interpretation of its own slice of the response. The orchestrator composes
 * those into one call. Adding an agent adds a section, not a call.
 *
 * Where an agent genuinely needs its own call — a different model, a
 * different temperature, a second opinion on the same material — it declares
 * `isolated: true` and gets one. Nothing about the composition prevents that;
 * it is a per-agent decision with a cost attached, made deliberately.
 *
 * Three of the eight need no model at all. Consistency and robustness are
 * comparisons across outputs, coordination is a routing rule, and reporting
 * is a structuring step. Asking a language model to do any of those would
 * make them slower, more expensive and less reproducible.
 * ──────────────────────────────────────────────────────────────────────────
 */

import type { DimensionKey } from "../agent/rubric.ts";
import type { Severity } from "../agent/scoring.ts";
import type { Logger } from "../lib/log.ts";

/* --- Identity and governance ------------------------------------------- */

/**
 * What an agent is allowed to do and see.
 *
 * Declared, not assumed. The orchestrator refuses to run an agent that asks
 * for a knowledge source it has not declared, so a change in what an agent
 * reads is a change to this object and therefore a change someone reviews.
 */
export interface AgentGovernance {
  /** One sentence. What this agent is for. */
  readonly scope: string;
  /** What it may read. The orchestrator enforces this. */
  readonly knowledgeSources: readonly KnowledgeSource[];
  /**
   * What it must never do. Not decoration: each entry below corresponds to a
   * boundary the orchestrator or the agent's own code enforces.
   */
  readonly prohibited: readonly string[];
  /** When its output must be put in front of a qualified human. */
  readonly escalatesWhen: readonly string[];
}

/**
 * The knowledge an agent may draw on.
 *
 * Deliberately a small closed set. An agent that could read anything would
 * make "approved knowledge sources" a sentence in a document rather than a
 * property of the system.
 */
export type KnowledgeSource =
  /** The rubric's own criteria, anchors and evidence requirements. */
  | "rubric"
  /** Reference material the customer supplied with this evaluation. */
  | "submitted-references"
  /** The outputs under evaluation. */
  | "submitted-outputs"
  /** The declared task context. */
  | "task-context"
  /** A published, provenance-bearing dataset. */
  | "approved-dataset"
  /** Findings other agents have already produced in this run. */
  | "prior-findings";

export type ExecutionKind = "deterministic" | "model-judgment";

/* --- What an agent produces -------------------------------------------- */

/**
 * A finding, with the evidence it rests on and the agent that produced it.
 *
 * `producedBy` and `agentVersion` are not metadata. A finding whose origin
 * cannot be traced cannot be reviewed, corrected or withdrawn, and an expert
 * who disagrees with one needs to know which agent to disagree with.
 */
export interface AgentFinding {
  dimension: DimensionKey;
  severity: Severity;
  summary: string;
  detail: string;
  /** Quoted from the output under evaluation, when the evidence is a quote. */
  quote: string | null;
  /** The output this finding is about, where it is about one. */
  itemId: string | null;
  evidence: {
    kind: "output-quote" | "reference-absence" | "reference-conflict" | "pattern-match" | "cross-output" | "computed";
    /** Where in the material. An ordinal, a label, a span. */
    locator: string | null;
    note: string;
  };
  producedBy: string;
  agentVersion: string;
}

/** A dimension score, with how sure the agent is and why. */
export interface AgentDimensionResult {
  dimension: DimensionKey;
  /** Null when the agent could not measure it. Never a zero standing in. */
  score: number | null;
  measurable: boolean;
  notMeasurableReason: string | null;
  /** 0–1. The agent's own certainty, which is not the score. */
  confidence: number | null;
  rationale: string;
}

/**
 * A stable identifier for WHY a human should look.
 *
 * The wording of a reason is for the customer; this is for the code. The
 * aggregate escalation gate in `agent/scoring.ts` computes some of these from
 * the final weighted scores, and the agents compute some of them from their
 * own judgments. Without a code the two sets can only be compared by matching
 * prose, so the same concern reaches the report twice in different words.
 *
 * A code this file does not list is still honoured: the adapter keeps any
 * signal it does not recognise, so a new agent raising a new kind of concern
 * can never be silently dropped.
 */
export type EscalationCode =
  /* Also computed by the aggregate gate, from the final scores. */
  | "severe-finding"
  | "safety-floor"
  | "accuracy-floor"
  | "low-confidence"
  /* Only an agent can see these. */
  | "relevance-floor"
  | "fabricated-citation"
  | "overconfidence"
  | "evaluator-disagreement"
  /**
   * Two agents reached conclusions that cannot both be right.
   *
   * Distinct from `evaluator-disagreement`, which is the evaluator against
   * the CUSTOMER's own outcome labels. This one is internal: the panel
   * contradicted itself, and no agent is allowed to resolve that by
   * overruling another, so it goes to a person.
   */
  | "agent-disagreement"
  | "unmeasured-mandatory"
  | "malformed-judgment"
  | "agent-failed";

/** Why this agent thinks a human should look. */
export interface EscalationSignal {
  code: EscalationCode;
  reason: string;
  /** What kind of person. Routing, not a diagnosis. */
  specialtyHint: string | null;
  urgency: "routine" | "prompt" | "immediate";
}

export interface AgentResult {
  agentId: string;
  agentVersion: string;
  dimensions: readonly AgentDimensionResult[];
  findings: readonly AgentFinding[];
  escalations: readonly EscalationSignal[];
  /** Anything the agent wants on the record that is not a finding. */
  notes: readonly string[];
  /**
   * Claims the agent could establish neither way.
   *
   * Reported, never scored. An unverifiable claim is not a wrong one, and the
   * distinction is the difference between "your system said something we
   * cannot check" and "your system said something false".
   */
  unverifiableClaims?: readonly string[];
  /** What the agent would have needed to measure more than it did. */
  missingInformation?: readonly string[];
  /**
   * Per-output correctness opinions, where an agent offers them.
   *
   * Deliberately not a dimension and deliberately not a score: a model's
   * verdict on whether an output was right is an opinion, and pairing it with
   * the system's own confidence would produce a calibration figure with the
   * shape of a measurement and the content of two opinions.
   */
  verdicts?: readonly { ordinal: number; correct: boolean; note: string }[];
  /** Counts, durations, decisions. Never prompt or output text. */
  trace: Record<string, unknown>;
}

/* --- What an agent is given -------------------------------------------- */

export interface EvaluationItem {
  id: string;
  ordinal: number;
  prompt: string | null;
  output: string;
  selfReportedConfidence: number | null;
  expectedReference: string | null;
  /** Independently established. Never shown to a model. */
  groundTruthCorrect: boolean | null;
}

export interface EvaluationReference {
  id: string;
  label: string;
  citation: string | null;
  content: string | null;
}

/**
 * Everything an agent can see.
 *
 * Handed in rather than fetched, so an agent cannot widen its own reach. The
 * `knowledge` accessor refuses a source the agent did not declare.
 */
export interface AgentContext {
  readonly evaluationId: string;
  readonly taskContext: string;
  readonly systemUnderTest: string;
  readonly items: readonly EvaluationItem[];
  readonly references: readonly EvaluationReference[];
  /** Findings from agents that ran earlier in this plan. */
  readonly priorFindings: readonly AgentFinding[];
  /**
   * The full results of agents that ran earlier.
   *
   * Coordination and reporting need the scores and the escalation signals, not
   * only the findings, so they get the whole result. Both declare
   * `prior-findings` and both depend on the agents whose results they read, so
   * the registry guarantees they run last.
   */
  readonly priorResults: readonly AgentResult[];
  /** Controlled retrieval. Throws for an undeclared source. */
  readonly knowledge: KnowledgeAccess;
  readonly log: Logger;
}

export interface KnowledgeAccess {
  /** The rubric criterion for a dimension, if this agent may read the rubric. */
  criterion(dimension: DimensionKey): {
    label: string; definition: string; howEvaluated: string;
    evidenceRequirement: string; anchors: readonly { at: number; means: string }[];
  };
  /** A published dataset's items, by key and version. */
  dataset(key: string, version: number): Promise<readonly { ordinal: number; candidateOutput: string; notes: string | null }[]>;
}

/* --- The agent itself --------------------------------------------------- */

/**
 * What a model-judgment agent contributes to the shared call.
 *
 * The agent owns its question and the shape of its answer; the orchestrator
 * owns the call. An agent that wanted to phrase its own system prompt would
 * be asking for its own call, which is what `isolated` is for.
 */
export interface PromptContribution {
  /** A heading and the instruction under it. Composed in agent order. */
  section: string;
  /** JSON Schema properties this agent's answer occupies. */
  schemaProperties: Record<string, unknown>;
  /** Which of those are required. */
  required: readonly string[];
}

export interface Agent {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly execution: ExecutionKind;
  readonly governance: AgentGovernance;
  /** The dimensions this agent is responsible for. May be empty. */
  readonly dimensions: readonly DimensionKey[];
  /**
   * Agents whose findings this one reads. The orchestrator uses this to order
   * the plan and refuses a cycle.
   */
  readonly dependsOn: readonly string[];
  /** True when this agent needs a provider call of its own. */
  readonly isolated?: boolean;
  /**
   * True when this agent's returned findings replace the union of everyone
   * else's, rather than adding to it.
   *
   * Exactly one agent in a plan may claim this, and the orchestrator refuses a
   * plan with two: the report has one list of findings, and two agents each
   * believing they own it is how the same defect comes to be reported twice
   * with different wording.
   */
  readonly curatesFindings?: boolean;

  /** Whether this agent can say anything about this evaluation at all. */
  applicable(ctx: AgentContext): { ok: true } | { ok: false; reason: string };

  /** Model-judgment agents only: what to ask. */
  contribute?(ctx: AgentContext): PromptContribution;

  /**
   * Produce the result.
   *
   * `judgment` is this agent's slice of the shared response, already parsed
   * and schema-checked, and is undefined for a deterministic agent.
   */
  run(ctx: AgentContext, judgment?: Record<string, unknown>): Promise<AgentResult> | AgentResult;
}

/** Thrown when an agent reaches for something it did not declare. */
export class KnowledgeAccessDenied extends Error {
  constructor(agentId: string, source: string) {
    super(
      `Agent "${agentId}" tried to read ${source}, which is not in its declared knowledge ` +
        `sources. Widening what an agent reads is a change to its governance, not a change ` +
        `to its implementation.`,
    );
    this.name = "KnowledgeAccessDenied";
  }
}

/** Thrown when the plan cannot be ordered. */
export class AgentPlanInvalid extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentPlanInvalid";
  }
}
