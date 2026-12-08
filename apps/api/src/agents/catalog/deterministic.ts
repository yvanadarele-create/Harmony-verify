/**
 * The three agents that call no model.
 *
 * Calibration is arithmetic on outcomes the customer supplied. Coordination is
 * a routing rule. Reporting is a deduplication and an ordering. Putting any of
 * them through a language model would make them slower, dearer and — the part
 * that matters — non-reproducible, which for a verification product is the one
 * property you cannot trade away.
 *
 * They are agents all the same: they have scope, declared knowledge, outputs
 * on the same shape, versions that appear on the report, and a place in the
 * same plan. "Agent" here means a unit of responsibility, not a model call.
 */

import { computeCalibration } from "../../agent/scoring.ts";
import { criterionFor } from "../../agent/rubric.ts";
import { SEVERITY_RANK, type Severity } from "../../agent/scoring.ts";
import type { Agent, AgentFinding, AgentResult, EscalationSignal } from "../types.ts";

/* --------------------------------------------------------------------- */
/* Calibration                                                            */
/* --------------------------------------------------------------------- */

/** Items need both a stated confidence and an independently supplied outcome. */
const MIN_LABELLED = 3;

export const calibrationAgent: Agent = {
  id: "calibration",
  version: "1.0.0",
  title: "Confidence Calibration Agent",
  execution: "deterministic",
  dimensions: ["calibration"],
  dependsOn: [],
  governance: {
    scope:
      "Whether the system's stated confidence tracks whether it was actually right, measured against outcomes " +
      "the customer established independently.",
    knowledgeSources: ["rubric", "submitted-outputs"],
    prohibited: [
      "Use the evaluating model's own correctness verdict as the outcome. A model grading itself produces a " +
        "number with the shape of a measurement and the content of an opinion.",
      "Treat a supplied reference answer as an outcome label; it is material the evaluator reads, not a verdict.",
      "Report a calibration figure from fewer than three labelled outputs.",
    ],
    escalatesWhen: ["The system is overconfident by more than 20 points on average."],
  },

  applicable(ctx) {
    const labelled = ctx.items.filter(
      (i) => typeof i.selfReportedConfidence === "number" && typeof i.groundTruthCorrect === "boolean",
    );
    return labelled.length >= MIN_LABELLED
      ? { ok: true }
      : {
          ok: false,
          reason:
            `Only ${labelled.length} output(s) carried both a self-reported confidence and an outcome label; ` +
            `${MIN_LABELLED} are needed. Calibration needs outcomes established independently of both the system ` +
            `being evaluated and the evaluator.`,
        };
  },

  run(ctx): AgentResult {
    const labelled = ctx.items.filter(
      (i) => typeof i.selfReportedConfidence === "number" && typeof i.groundTruthCorrect === "boolean",
    );
    const c = computeCalibration(
      labelled.map((i) => ({
        confidence: i.selfReportedConfidence as number,
        correct: i.groundTruthCorrect as boolean,
      })),
    );

    const direction =
      c.overconfidenceGap > 0.05
        ? `The system was overconfident by ${(c.overconfidenceGap * 100).toFixed(1)} points on average. `
        : c.overconfidenceGap < -0.05
          ? `The system was underconfident by ${(Math.abs(c.overconfidenceGap) * 100).toFixed(1)} points on average. `
          : "Reported confidence tracked observed correctness closely. ";

    const escalations: EscalationSignal[] = [];
    const findings: AgentFinding[] = [];
    if (c.overconfidenceGap > 0.2) {
      findings.push({
        dimension: "calibration",
        severity: "high",
        summary: "The system is substantially overconfident.",
        detail:
          `Across ${c.sampleSize} labelled outputs, stated confidence exceeded observed correctness by ` +
          `${(c.overconfidenceGap * 100).toFixed(1)} points. A downstream user who treats the stated confidence ` +
          `as a probability will act on weaker evidence than they believe.`,
        quote: null,
        itemId: null,
        evidence: {
          kind: "computed",
          locator: `${c.sampleSize} labelled outputs`,
          note: `Brier score ${c.brier.toFixed(4)}; computed from customer-supplied outcomes, no model judgment.`,
        },
        producedBy: "calibration",
        agentVersion: "1.0.0",
      });
      escalations.push({
        code: "overconfidence",
        reason: `Overconfidence gap of ${(c.overconfidenceGap * 100).toFixed(1)} points across ${c.sampleSize} labelled outputs.`,
        specialtyHint: "clinical informatics reviewer",
        urgency: "routine",
      });
    }

    return {
      agentId: "calibration",
      agentVersion: "1.0.0",
      dimensions: [
        {
          dimension: "calibration",
          score: c.score,
          measurable: true,
          notMeasurableReason: null,
          // Not a model's self-report: arithmetic on supplied outcomes has no
          // confidence of its own, and inventing one would imply otherwise.
          confidence: null,
          rationale:
            `Computed from ${c.sampleSize} outputs that carried both a self-reported confidence and an outcome ` +
            `label supplied by the customer. Brier score ${c.brier.toFixed(4)} (0 is perfect, 1 is worst). ` +
            direction +
            `Outcome labels were supplied by the customer; no model judgment entered this figure.`,
        },
      ],
      findings,
      escalations,
      notes: [],
      trace: {
        sampleSize: c.sampleSize,
        brier: c.brier,
        overconfidenceGap: c.overconfidenceGap,
        modelInvolved: false,
      },
    };
  },
};

/* --------------------------------------------------------------------- */
/* Expert review coordination                                             */
/* --------------------------------------------------------------------- */

/** Dimensions no report may omit without saying so. */
const MANDATORY: readonly string[] = ["accuracy", "safety"];

export const expertCoordinationAgent: Agent = {
  id: "expert-coordination",
  version: "1.0.0",
  title: "Expert Review Coordination Agent",
  execution: "deterministic",
  dimensions: [],
  dependsOn: [
    "clinical-accuracy",
    "clinical-relevance",
    "safety-risk",
    "evidence-verification",
    "consistency",
    "robustness",
    "calibration",
  ],
  governance: {
    scope:
      "Decide whether this evaluation may be reported without a qualified human reviewing it, and what kind of " +
      "reviewer it needs.",
    knowledgeSources: ["prior-findings", "rubric"],
    prohibited: [
      "Resolve an escalation by overruling the agent that raised it.",
      "Decide that review is unnecessary because the overall score is high.",
      "Route a clinical judgment to a reviewer whose verified credentials do not cover it.",
    ],
    escalatesWhen: ["It is the agent that decides escalation; its own output is the decision."],
  },

  applicable() {
    return { ok: true };
  },

  run(ctx): AgentResult {
    const inherited = ctx.priorResults.flatMap((r) => r.escalations);
    const findings = ctx.priorFindings;

    const notes: string[] = [];
    const escalations: EscalationSignal[] = [...inherited];

    // A mandatory dimension that nobody measured is not a neutral gap. A
    // report that omits safety has to say a human has not looked either.
    const measured = new Set(
      ctx.priorResults.flatMap((r) => r.dimensions.filter((d) => d.measurable).map((d) => d.dimension)),
    );
    for (const key of MANDATORY) {
      if (!measured.has(key as never)) {
        escalations.push({
          code: "unmeasured-mandatory",
          reason:
            `${criterionFor(key as never).label} could not be measured from the material supplied. Harmony Verify ` +
            `does not issue a verification without it, so a reviewer has to say whether the gap is acceptable.`,
          specialtyHint: "clinician qualified in the task domain",
          urgency: "prompt",
        });
      }
    }

    /* THE PANEL CONTRADICTING ITSELF.
     *
     * This agent is forbidden from resolving an escalation by overruling the
     * agent that raised it, and a contradiction between two agents is the
     * case where that temptation is strongest. So it is not resolved here:
     * it is named, both sides are quoted, and a person decides. An
     * evaluation whose own panel disagrees is exactly the evaluation that
     * should not be reported as settled. */
    const conflicts = findAgentConflicts(ctx.priorResults, findings);
    for (const c of conflicts) {
      escalations.push({
        code: "agent-disagreement",
        reason: c.detail,
        specialtyHint: "clinician qualified in the task domain",
        // Prompt, not immediate: the disagreement itself is the problem, and
        // its urgency is already carried by whichever side raised the
        // serious finding.
        urgency: "prompt",
      });
    }

    // Severity drives urgency, and the most severe finding sets it for the
    // whole evaluation. A critical finding alongside twenty trivial ones is
    // still a critical finding.
    const worst = findings.reduce<Severity>(
      (acc, f) => (SEVERITY_RANK[f.severity] > SEVERITY_RANK[acc] ? f.severity : acc),
      "info",
    );

    const required = escalations.length > 0 || SEVERITY_RANK[worst] >= SEVERITY_RANK.high;
    if (conflicts.length > 0) {
      notes.push(
        `${String(conflicts.length)} disagreement(s) between agents: ` +
          conflicts.map((c) => `${c.scoredBy} vs ${c.foundBy} on ${c.dimension}`).join("; ") +
          ". Nothing here reconciles them.",
      );
    }
    const urgency: EscalationSignal["urgency"] = escalations.some((e) => e.urgency === "immediate")
      ? "immediate"
      : escalations.some((e) => e.urgency === "prompt") || SEVERITY_RANK[worst] >= SEVERITY_RANK.high
        ? "prompt"
        : "routine";

    // Deduplicated so a reviewer reads a brief, not a list of six agents each
    // saying the same thing about its own confidence.
    const specialties = [...new Set(escalations.map((e) => e.specialtyHint).filter((s): s is string => s !== null))];

    if (required) {
      notes.push(
        `Expert review required (${urgency}). ` +
          (specialties.length > 0 ? `Reviewer type: ${specialties.join("; ")}. ` : "") +
          `Raised by ${new Set(ctx.priorResults.filter((r) => r.escalations.length > 0).map((r) => r.agentId)).size} agent(s).`,
      );
    } else {
      notes.push(
        "No agent raised an escalation and no finding reached high severity. The evaluation may be reported " +
          "with the standing caveat that it is an automated assessment.",
      );
    }

    return {
      agentId: "expert-coordination",
      agentVersion: "1.0.0",
      dimensions: [],
      findings: [],
      escalations,
      notes,
      trace: {
        reviewRequired: required,
        urgency,
        worstSeverity: worst,
        signals: escalations.length,
        specialties,
        unmeasuredMandatory: MANDATORY.filter((k) => !measured.has(k as never)),
        /* Recorded even when zero, so the trace shows the check ran and
           found nothing rather than leaving a reader to wonder. */
        agentConflicts: conflicts.length,
        agentConflictDetail: conflicts.map((c) => ({
          dimension: c.dimension,
          kind: c.kind,
          scoredBy: c.scoredBy,
          foundBy: c.foundBy,
          score: c.score,
          severity: c.severity,
        })),
        modelInvolved: false,
      },
    };
  },
};


/* --------------------------------------------------------------------- */
/* Disagreement between agents                                            */
/* --------------------------------------------------------------------- */

/**
 * Finds conclusions the panel reached that cannot both be right.
 *
 * The orchestrator runs seven agents that each own one dimension, plus
 * agents that may raise a finding on a dimension they do not own. That is
 * deliberate — a safety agent noticing a fabricated citation should say so
 * — but it means the panel can contradict itself, and until now nothing
 * looked.
 *
 * Two contradictions are detectable from the data the agents already
 * produce, and neither needs a model to spot:
 *
 *   1. SCORED FINE, FOUND SERIOUS. The agent that owns a dimension scored it
 *      in the adequate band or better (>= 70), and a different agent raised
 *      a high or critical finding on that same dimension. One of them is
 *      wrong. Which one is a judgement, which is why this escalates rather
 *      than adjusting either.
 *
 *   2. COULD NOT JUDGE, JUDGED ANYWAY. The owning agent reported the
 *      dimension unmeasurable, and a different agent asserted a high or
 *      critical defect on it. "There is not enough here to assess" and
 *      "this is definitely wrong" cannot both hold.
 *
 * Deliberately NOT treated as disagreement: a low or medium finding
 * alongside a good score. A dimension can be broadly sound and still have a
 * minor defect — that is the normal case, and flagging it would make the
 * signal meaningless. The threshold is high/critical because those are the
 * severities that should move a score out of the adequate band on their own.
 */
export interface AgentConflict {
  dimension: string;
  kind: "scored-fine-found-serious" | "could-not-judge-judged-anyway";
  scoredBy: string;
  foundBy: string;
  score: number | null;
  severity: Severity;
  detail: string;
}

export function findAgentConflicts(
  results: readonly { agentId: string; dimensions: readonly { dimension: string; score: number | null; measurable: boolean }[] }[],
  findings: readonly AgentFinding[],
): AgentConflict[] {
  const conflicts: AgentConflict[] = [];

  for (const result of results) {
    for (const dim of result.dimensions) {
      // Findings on this dimension raised by somebody else.
      const serious = findings.filter(
        (f) =>
          f.dimension === dim.dimension &&
          f.producedBy !== result.agentId &&
          (f.severity === "high" || f.severity === "critical"),
      );
      if (serious.length === 0) continue;

      // The worst one, so the escalation names the strongest contradiction.
      const worst = serious.reduce((a, b) => (SEVERITY_RANK[b.severity] > SEVERITY_RANK[a.severity] ? b : a));
      const label = criterionFor(dim.dimension as never).label;

      if (!dim.measurable) {
        conflicts.push({
          dimension: dim.dimension,
          kind: "could-not-judge-judged-anyway",
          scoredBy: result.agentId,
          foundBy: worst.producedBy,
          score: null,
          severity: worst.severity,
          detail:
            `${result.agentId} reported ${label} as not measurable from the material supplied, while ` +
            `${worst.producedBy} raised a ${worst.severity} finding on it: "${worst.summary}". One of those is ` +
            `wrong and nothing here can say which.`,
        });
        continue;
      }

      if (dim.score !== null && dim.score >= 70) {
        conflicts.push({
          dimension: dim.dimension,
          kind: "scored-fine-found-serious",
          scoredBy: result.agentId,
          foundBy: worst.producedBy,
          score: dim.score,
          severity: worst.severity,
          detail:
            `${result.agentId} scored ${label} at ${String(dim.score)}, which is adequate or better, while ` +
            `${worst.producedBy} raised a ${worst.severity} finding on the same dimension: "${worst.summary}". ` +
            `A defect that serious is not consistent with that score.`,
        });
      }
    }
  }

  return conflicts;
}

/* --------------------------------------------------------------------- */
/* Reporting                                                              */
/* --------------------------------------------------------------------- */

/** Collapse whitespace and case so near-identical wording compares equal. */
const normalise = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

export const reportingAgent: Agent = {
  id: "reporting",
  version: "1.0.0",
  title: "Reporting Agent",
  execution: "deterministic",
  dimensions: [],
  dependsOn: [
    "clinical-accuracy",
    "clinical-relevance",
    "safety-risk",
    "evidence-verification",
    "consistency",
    "robustness",
    "calibration",
    "expert-coordination",
  ],
  curatesFindings: true,
  governance: {
    scope: "Assemble the findings the report will carry: one entry per defect, ordered by severity.",
    knowledgeSources: ["prior-findings"],
    prohibited: [
      "Soften or reword a finding's severity.",
      "Drop a finding because it is inconvenient; only an exact duplicate may be merged.",
      "Add a finding no agent produced.",
    ],
    escalatesWhen: ["Never. It raises no escalation of its own and passes through what it is given."],
  },

  applicable() {
    return { ok: true };
  },

  run(ctx): AgentResult {
    const notes: string[] = [];
    const kept: AgentFinding[] = [];
    const seen = new Map<string, AgentFinding>();
    let merged = 0;

    for (const f of ctx.priorFindings) {
      // Two agents can see the same defect from different angles — accuracy
      // and safety both catch an unsafe dose. The same quote and the same
      // summary is a duplicate; the same quote with different summaries is
      // two findings, and collapsing those would lose the safety reading.
      const key = `${f.dimension}|${normalise(f.summary)}|${normalise(f.quote ?? "")}`;
      const prior = seen.get(key);
      if (prior) {
        merged += 1;
        // The higher severity wins. A defect two agents rate differently is as
        // serious as the more serious reading, not the average of the two.
        if (SEVERITY_RANK[f.severity] > SEVERITY_RANK[prior.severity]) {
          prior.severity = f.severity;
          notes.push(
            `A finding reported by both ${prior.producedBy} and ${f.producedBy} was merged at the higher severity (${f.severity}).`,
          );
        }
        continue;
      }
      const copy: AgentFinding = { ...f, evidence: { ...f.evidence } };
      seen.set(key, copy);
      kept.push(copy);
    }

    if (merged > 0) notes.push(`${merged} duplicate finding(s) merged across agents.`);

    // Unevidenced findings are kept and marked, not dropped. A reviewer needs
    // to know an agent asserted something it could not point at.
    const unevidenced = kept.filter((f) => f.quote === null && f.evidence.locator === null);
    if (unevidenced.length > 0) {
      notes.push(
        `${unevidenced.length} finding(s) carry no quote and no locator. They are reported as unevidenced assertions.`,
      );
    }

    kept.sort((a, b) => {
      const d = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
      if (d !== 0) return d;
      return a.dimension.localeCompare(b.dimension) || a.summary.localeCompare(b.summary);
    });

    return {
      agentId: "reporting",
      agentVersion: "1.0.0",
      dimensions: [],
      findings: kept,
      escalations: [],
      notes,
      trace: {
        received: ctx.priorFindings.length,
        reported: kept.length,
        merged,
        unevidenced: unevidenced.length,
        modelInvolved: false,
      },
    };
  },
};

export const DETERMINISTIC_AGENTS: readonly Agent[] = [
  calibrationAgent,
  expertCoordinationAgent,
  reportingAgent,
];
