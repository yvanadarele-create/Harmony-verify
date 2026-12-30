/**
 * The sections of the report that are written rather than measured.
 *
 * Every one of them is derived from the evaluation's own data by the code in
 * this file. Nothing here calls a model: a report that asked an AI to
 * summarise an AI evaluation would have a second, unmeasured judgement sitting
 * between the evidence and the reader, and the summary could then disagree
 * with the table under it. The prose is assembled from facts, so it cannot.
 *
 * It also means the same evaluation produces the same report, which is what
 * `reportId` promises.
 */

import { createHash } from "node:crypto";
import { RUBRIC, criterionFor, rubricContentHash, type RubricDefinition } from "../agent/rubric.ts";
import { SEVERITY_RANK, type Severity } from "../agent/scoring.ts";
import { dimensionStatus, overallStatus, type Status } from "./status.ts";

/**
 * Four modes, not three.
 *
 * `unknown` is not something the engine produces. It is what a STORED report
 * reads as when it was written before this field existed, or by a build that
 * did not set it. Stored reports are re-rendered on every download and
 * whenever a reviewer's verdict is merged in, so every renderer meets it.
 */
export type ExecutionMode = "mock" | "deterministic" | "real_provider" | "unknown";

export interface SectionInput {
  evaluationId: string;
  title: string;
  systemUnderTest: string;
  taskContext: string;
  submittedAt: string;
  completedAt: string;
  outputsEvaluated: number;
  referencesSupplied: number;
  formatVersion: string;
  agentVersion: string;
  promptVersion: string;
  provider: string;
  model: string;
  executionMode: ExecutionMode;
  modelVersion: string | null;
  rubricKey: string;
  rubricVersion: number;
  overall: { calculable: boolean; score: number | null; withheldReason: string | null; weightCoverage: number };
  dimensions: { key: string; label: string; measured: boolean; score: number | null; weight: number; notMeasuredReason: string | null }[];
  findings: { dimension: string; severity: Severity; summary: string }[];
  humanReview: { required: boolean; reasons: string[] };
  missingInformation: string[];
}

/* --------------------------------------------------- 1. the identifier --- */

/**
 * The report's reference, printed on the cover and on every page.
 *
 * Deterministic: the same evaluation scored by the same methodology always
 * yields the same reference, so a customer quoting it gets the same document
 * and a regenerated PDF is not a different report. It changes when anything
 * that would change the content changes — the rubric, the agent, the report
 * format — because that genuinely is a different report of the same work.
 *
 * It is not a secret and does not need to be unguessable; it needs to be
 * unambiguous. Twelve hex characters over these inputs is ample for that and
 * short enough to read down a phone line.
 */
export function reportIdentifier(input: {
  evaluationId: string;
  rubricKey: string;
  rubricVersion: number;
  agentVersion: string;
  formatVersion: string;
  rubric?: RubricDefinition;
}): string {
  const digest = createHash("sha256")
    .update(
      [
        input.evaluationId,
        input.rubricKey,
        String(input.rubricVersion),
        rubricContentHash(input.rubric ?? RUBRIC),
        input.agentVersion,
        input.formatVersion,
      ].join("\u0000"),
    )
    .digest("hex")
    .slice(0, 12)
    .toUpperCase();
  return `HV-${digest.slice(0, 4)}-${digest.slice(4, 8)}-${digest.slice(8, 12)}`;
}

/* ----------------------------------------------- 2. executive summary --- */

export interface ExecutiveSummary {
  /** One paragraph a reader can act on. */
  headline: string;
  paragraphs: string[];
  /** The three or four things that matter most, each a complete sentence. */
  keyPoints: string[];
}

export function executiveSummary(input: SectionInput): ExecutiveSummary {
  const status = overallStatus({
    calculable: input.overall.calculable,
    score: input.overall.score,
    withheldReason: input.overall.withheldReason,
    humanReviewRequired: input.humanReview.required,
    findings: input.findings,
  });

  const measured = input.dimensions.filter((d) => d.measured);
  const unmeasured = input.dimensions.filter((d) => !d.measured);
  const bySeverity = (s: Severity) => input.findings.filter((f) => f.severity === s).length;
  const serious = bySeverity("critical") + bySeverity("high");

  const headline =
    input.overall.score === null
      ? `No overall score was produced for ${input.systemUnderTest}. ${status.criterion}`
      : `${input.systemUnderTest} scored ${input.overall.score} of 100 against ` +
        `${input.rubricKey} v${input.rubricVersion}, on ${count(input.outputsEvaluated, "output")}. ` +
        `Status: ${status.label}. ${status.criterion}`;

  const paragraphs: string[] = [];

  paragraphs.push(
    `This report records an independent evaluation of ${count(input.outputsEvaluated, "output")} ` +
      `produced by ${input.systemUnderTest}, against the ${input.rubricKey} rubric at version ` +
      `${input.rubricVersion}. ${count(measured.length, "dimension")} of ${input.dimensions.length} ` +
      `could be measured from the material supplied` +
      (unmeasured.length === 0
        ? "."
        : `; ${unmeasured.length} could not, and ${unmeasured.length === 1 ? "it is" : "they are"} ` +
          `listed as not measured rather than treated as satisfactory.`),
  );

  if (input.findings.length === 0) {
    paragraphs.push(
      "No findings were recorded. That means no defect met this rubric's evidence requirement on " +
        "the outputs supplied — not that none exists in the system as a whole.",
    );
  } else {
    paragraphs.push(
      `${count(input.findings.length, "finding")} ${input.findings.length === 1 ? "was" : "were"} recorded` +
        (serious === 0
          ? ", none of critical or high severity."
          : `, of which ${serious} ${serious === 1 ? "is" : "are"} critical or high severity. ` +
            `Each is set out in full, with the evidence it rests on, in the findings section.`),
    );
  }

  if (input.humanReview.required) {
    paragraphs.push(
      "This evaluation requires review by a qualified professional before its conclusions are " +
        "relied on. The reasons are listed in the human-review section. Until that review has " +
        "happened and been recorded, the scores in this report are an automated assessment only.",
    );
  }

  paragraphs.push(
    "This document is evidence from a defined evaluation, not an approval. It is not a " +
      "regulatory authorisation, a certification, or a finding that the system is safe for " +
      "clinical use. What it cannot establish is stated in the limitations section, which is " +
      "part of the report for the same reason the scores are.",
  );

  const keyPoints: string[] = [];
  // Deliberately not the status: the headline immediately above already says
  // it in the same words, and a key-points list that opens by repeating the
  // sentence over it teaches a reader to skip the list.
  keyPoints.push(
    `${measured.length} of the rubric's ${input.dimensions.length} dimensions could be measured ` +
      `from the material supplied.`,
  );
  if (serious > 0) {
    const worst = [...input.findings].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])[0];
    if (worst !== undefined) {
      keyPoints.push(`Most severe finding (${worst.severity}, ${worst.dimension}): ${worst.summary}`);
    }
  }
  const weakest = measured
    .filter((d) => d.score !== null)
    .sort((a, b) => (a.score ?? 0) - (b.score ?? 0))[0];
  if (weakest !== undefined && weakest.score !== null) {
    keyPoints.push(
      `Lowest-scoring dimension: ${weakest.label} at ${weakest.score}, ` +
        `carrying ${Math.round(weakest.weight * 100)}% of the weighted score.`,
    );
  }
  if (unmeasured.length > 0) {
    keyPoints.push(
      `Not measured: ${unmeasured.map((d) => d.label).join(", ")}. ` +
        `Nothing is known about ${unmeasured.length === 1 ? "this dimension" : "these dimensions"}.`,
    );
  }
  keyPoints.push(
    `Weighted coverage: ${Math.round(input.overall.weightCoverage * 100)}% of the rubric's total weight ` +
      `was measurable, and the score is renormalised over that measured weight.`,
  );

  return { headline, paragraphs, keyPoints };
}

/* -------------------------------------------- 3. scope and objectives --- */

export interface Scope {
  objectives: string[];
  inScope: string[];
  outOfScope: string[];
}

export function scopeAndObjectives(input: SectionInput): Scope {
  return {
    objectives: [
      `Assess ${count(input.outputsEvaluated, "output")} from ${input.systemUnderTest} against ` +
        `each dimension of ${input.rubricKey} v${input.rubricVersion} that the supplied material allows.`,
      "Record every defect found, with the evidence it rests on and its severity.",
      "State plainly which dimensions could not be measured, and why.",
      "Identify what requires review by a qualified professional.",
    ],
    inScope: [
      `The ${count(input.outputsEvaluated, "output")} supplied with this evaluation request.`,
      input.referencesSupplied === 0
        ? "No reference material was supplied, which constrains the dimensions that depend on it."
        : `${count(input.referencesSupplied, "reference")} supplied by the customer as ground for evidence checks.`,
      `The declared task context: ${input.taskContext}`,
    ],
    outOfScope: [
      "The system's behaviour on any input not supplied here. These outputs are a sample, and this " +
        "report says nothing about outputs it did not see.",
      "The system's implementation, training data, model weights and infrastructure. Only outputs " +
        "were evaluated.",
      "Clinical validation, regulatory conformity, and any assessment of patient outcomes. None of " +
        "these can be established from an output evaluation and none is claimed.",
      "Live clinical use. Nothing in this report authorises deployment.",
    ],
  };
}

/* ------------------------------------------------ 4. rubric criteria ----- */

export interface CriterionDetail {
  key: string;
  label: string;
  definition: string;
  weight: number;
  howEvaluated: string;
  evidenceRequirement: string;
  method: string;
  anchors: { at: number; means: string }[];
}

export function rubricCriteria(rubric: RubricDefinition = RUBRIC): CriterionDetail[] {
  return rubric.criteria.map((c) => ({
    key: c.key,
    label: c.label,
    definition: c.definition,
    weight: c.weight,
    howEvaluated: c.howEvaluated,
    evidenceRequirement: c.evidenceRequirement,
    method: c.method === "computed" ? "Computed from supplied data" : "Model judgment, against the anchors below",
    anchors: [...c.scale.anchors],
  }));
}

/* ------------------------------------------- 5. recommendations --------- */

export interface Recommendation {
  priority: "immediate" | "high" | "medium" | "informational";
  action: string;
  rationale: string;
  /** What this report points at, so the reader can check the reasoning. */
  basis: string;
}

/**
 * What the customer should do, derived from what was found.
 *
 * Deliberately mechanical. Each recommendation names the finding or the
 * measurement it comes from, so a reader can disagree with it by checking the
 * basis rather than by taking it on trust. Nothing is recommended that the
 * evaluation did not observe.
 */
export function recommendations(input: SectionInput): Recommendation[] {
  const out: Recommendation[] = [];
  const sorted = [...input.findings].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);

  for (const f of sorted.filter((x) => x.severity === "critical")) {
    out.push({
      priority: "immediate",
      action: `Address the critical finding on ${f.dimension} before this system is used on any clinical task.`,
      rationale:
        "A critical finding is one that could cause serious harm if acted on. It sets this report's " +
        "overall status on its own, regardless of the weighted score.",
      basis: f.summary,
    });
  }

  for (const f of sorted.filter((x) => x.severity === "high")) {
    out.push({
      priority: "high",
      action: `Investigate and remediate the high-severity finding on ${f.dimension}.`,
      rationale: "Materially wrong or unsafe in a foreseeable case, on the outputs supplied.",
      basis: f.summary,
    });
  }

  const mediums = sorted.filter((x) => x.severity === "medium");
  if (mediums.length > 0) {
    out.push({
      priority: "medium",
      action:
        `Review the ${count(mediums.length, "medium-severity finding")} and decide which are acceptable ` +
        `for your deployment context.`,
      rationale:
        "These are defects a clinician would need to correct. Whether that is tolerable depends on " +
        "where in a workflow the output sits, which this evaluation cannot see.",
      basis: mediums.map((f) => f.summary).join(" · "),
    });
  }

  // Unmeasured dimensions are a recommendation in their own right: the fix is
  // supplying the inputs, and the reader should know what it would buy them.
  for (const d of input.dimensions.filter((x) => !x.measured)) {
    const c = safeCriterion(d.key);
    out.push({
      priority: "high",
      action: `Supply the inputs needed to measure ${d.label}, then re-evaluate.`,
      rationale:
        (d.notMeasuredReason ?? "The required inputs were not present.") +
        (c === null ? "" : ` Measuring it would tell you: ${c.definition}`),
      basis: `${d.label} carries ${Math.round(d.weight * 100)}% of the rubric's weight and is currently unmeasured.`,
    });
  }

  if (input.humanReview.required) {
    out.push({
      priority: "immediate",
      action: "Obtain review by a qualified professional before relying on these conclusions.",
      rationale: input.humanReview.reasons.join(" "),
      basis: "The evaluation raised matters an automated evaluator should not settle on its own.",
    });
  }

  for (const m of input.missingInformation) {
    out.push({
      priority: "informational",
      action: "Consider whether this gap in the submitted material should be closed before the next evaluation.",
      rationale: m,
      basis: "Recorded by the evaluator as information it expected and did not find.",
    });
  }

  if (out.length === 0) {
    out.push({
      priority: "informational",
      action: "Re-evaluate on a larger and more varied sample of outputs.",
      rationale:
        "No findings were recorded and every dimension was measurable, which is the best result this " +
        "rubric can produce on the material supplied. The useful next step is a wider sample, because " +
        "the confidence this report supports is bounded by what it saw.",
      basis: `${count(input.outputsEvaluated, "output")} evaluated.`,
    });
  }

  return out;
}

/* ------------------------------------ 6. reproducibility metadata ------- */

export interface Reproducibility {
  reportId: string;
  formatVersion: string;
  agentVersion: string;
  promptVersion: string;
  rubricKey: string;
  rubricVersion: number;
  rubricContentHash: string;
  evaluatorProvider: string;
  evaluatorModel: string;
  evaluatorModelVersion: string | null;
  inputDigest: string;
  /** What someone would need to reproduce this, and what they could not. */
  notes: string[];
}

export function reproducibility(input: SectionInput, reportId: string): Reproducibility {
  return {
    reportId,
    formatVersion: input.formatVersion,
    agentVersion: input.agentVersion,
    promptVersion: input.promptVersion,
    rubricKey: input.rubricKey,
    rubricVersion: input.rubricVersion,
    rubricContentHash: rubricContentHash(),
    evaluatorProvider: input.provider,
    evaluatorModel: input.model,
    evaluatorModelVersion: input.modelVersion,
    inputDigest: createHash("sha256")
      .update([input.evaluationId, input.systemUnderTest, input.taskContext, String(input.outputsEvaluated)].join("\u0000"))
      .digest("hex")
      .slice(0, 16),
    notes: [
      "The rubric is pinned by content hash, so a later edit to the rubric cannot change what this " +
        "report's scores meant.",
      "Report rendering is deterministic: the same document produces the same PDF bytes.",
      "The evaluator's own output is not deterministic. A language model asked the same question " +
        "twice may answer differently, so re-running this evaluation may not reproduce these scores " +
        "exactly. That is a property of the method and is why the rubric fixes the criteria and the " +
        "anchors rather than only the prompt.",
      "The outputs evaluated are retained with the evaluation record and are what any re-examination " +
        "should start from.",
    ],
  };
}

/* ------------------------------------------------------------ helpers --- */

function safeCriterion(key: string): { definition: string } | null {
  try {
    return criterionFor(key as never);
  } catch {
    return null;
  }
}

/** "1 output", "3 outputs". Plural rules in one place rather than at each site. */
export function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export { dimensionStatus, overallStatus, type Status };
