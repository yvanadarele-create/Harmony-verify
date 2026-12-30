import { PROMPT_VERSION, REPORT_FORMAT_VERSION } from "../agent/prompt.ts";
import {
  executiveSummary,
  recommendations,
  reportIdentifier,
  reproducibility,
  rubricCriteria,
  scopeAndObjectives,
  type CriterionDetail,
  type ExecutiveSummary,
  type Recommendation,
  type Reproducibility,
  type Scope,
  type SectionInput,
  type ExecutionMode,
} from "./sections.ts";
import { dimensionStatus, overallStatus, STATUS_LEGEND, type Status } from "./status.ts";
import { RUBRIC, type RubricDefinition } from "../agent/rubric.ts";
import type { AgentOutcome } from "../agent/clinical-output-agent.ts";
import type { ExpertReviewSummary } from "../db/repositories.ts";
import { SEVERITY_RANK, type Severity } from "../agent/scoring.ts";

/**
 * The customer-facing report.
 *
 * Produced as a structured document and a readable rendering of the same
 * facts, so the API can serve either without the two drifting apart.
 *
 * One rule runs through it: a reader must never have to guess where a number
 * came from. Every dimension says whether it was measured and how; every
 * finding says whether a model or a rule or a person produced it; and the
 * limitations section is part of the report rather than a footnote, because
 * the things this evaluation cannot tell you are as decision-relevant as the
 * things it can.
 */

export interface ReportSubject {
  evaluationId: string;
  title: string;
  systemUnderTest: string;
  taskContext: string;
  submittedAt: string;
  completedAt: string;
  itemCount: number;
  referenceCount: number;
}

export interface ReportDocument {
  formatVersion: string;
  /** Printed on the cover and every page. Deterministic for an evaluation. */
  reportId: string;
  executiveSummary: ExecutiveSummary;
  scope: Scope;
  /** The rubric's own definitions, so a reader can check a score against them. */
  criteria: CriterionDetail[];
  recommendations: Recommendation[];
  reproducibility: Reproducibility;
  /** The overall status and the rule that produced it. */
  status: Status;
  evaluation: {
    id: string;
    title: string;
    systemUnderTest: string;
    submittedAt: string;
    completedAt: string;
    outputsEvaluated: number;
    referencesSupplied: number;
  };
  evaluator: {
    agentVersion: string;
    provider: string;
    model: string;
    /**
     * Whether a model was actually consulted.
     *
     * The provider NAME is not enough and the codebase says so elsewhere: a
     * simulated provider may be named after a vendor, which is exactly what
     * the spend-limit tests do. `executionMode` comes from the provider's
     * declared billing, so it cannot be fooled by a name.
     *
     * A report is the artefact a customer keeps, forwards and may act on. One
     * produced without a model must say so on its face.
     */
    executionMode: ExecutionMode;
    modelVersion: string | null;
    rubricKey: string;
    rubricVersion: number;
  };
  overall: {
    calculable: boolean;
    score: number | null;
    band: string | null;
    withheldReason: string | null;
    weightCoverage: number;
  };
  dimensions: {
    key: string;
    label: string;
    measured: boolean;
    score: number | null;
    weight: number;
    confidence: number | null;
    method: string;
    rationale: string;
    notMeasuredReason: string | null;
    status: Status;
  }[];
  findings: {
    dimension: string;
    severity: Severity;
    summary: string;
    detail: string;
    quote: string | null;
    origin: "automated-model" | "automated-rule" | "human-verified";
    verified: boolean;
    /**
     * What a reviewer said about THIS finding, if one did.
     *
     * `reject` matters as much as `accept`: a finding a clinician rejected
     * must not read as one that stands, and showing only acceptances would
     * do exactly that. Null means no reviewer judged it.
     */
    reviewerVerdict: "accept" | "reject" | "correct" | "comment" | null;
    correctedSeverity: string | null;
    evidence: { kind: string; locator: string | null; note: string };
  }[];
  humanReview: { required: boolean; reasons: string[] };
  /**
   * Clinical sign-off: whether a qualified person has actually read this.
   *
   * ALWAYS PRESENT, including when nobody has. "Requires human review" and
   * "has been reviewed" are different facts and were previously collapsed
   * into one section, so a report could say review was not required and a
   * reader could take that for review having happened.
   *
   * The reviewer is not named, deliberately — a customer needs to know what
   * was judged and by someone holding which credentials, not which individual
   * clinician. The credentials are the snapshot taken when the review was
   * submitted, so a credential verified or revoked later cannot retroactively
   * change what a past sign-off was worth.
   */
  clinicalReview: {
    status: "not-reviewed" | "reviewed";
    reviewerCount: number;
    reviews: {
      agreement: string;
      recommendedStatus: string | null;
      submittedAt: string;
      comment: string;
      credentials: { kind: string; issuingBody: string; country: string | null; verifiedAt: string | null }[];
      findingsJudged: number;
    }[];
  };
  /** Reported apart from the scored dimensions, because it is a judgment. */
  modelAssessedCorrectness: {
    sampleSize: number;
    correctRate: number;
    agreementWithGroundTruth: { sampleSize: number; rate: number } | null;
  } | null;
  missingInformation: string[];
  unverifiableClaims: string[];
  limitations: readonly string[];
  usage: { inputTokens: number | null; outputTokens: number | null; costCents: number | null };
}

/**
 * How a reviewer's verdict is matched to the finding it judged.
 *
 * Not by id: a report is built from the agent's outcome, whose findings have
 * no database id until they are persisted, and a review can only arrive after
 * that. Dimension and summary are what both sides can see.
 *
 * Two findings identical in both would collide. That is accepted: they would
 * be indistinguishable to a reader as well, so one label for both is not a
 * misrepresentation.
 */
export function findingKey(dimension: string, summary: string): string {
  return `${dimension}\u0000${summary}`;
}

export function buildReportDocument(
  subject: ReportSubject,
  outcome: AgentOutcome,
  rubric: RubricDefinition = RUBRIC,
  reviews: readonly ExpertReviewSummary[] = [],
): ReportDocument {
  // Reviewer verdicts, keyed by the finding they judged. A finding may be
  // judged by more than one reviewer; the last submitted wins for the label,
  // and every review is listed in full below, so nothing is hidden by that.
  const verdictByFinding = new Map<string, { verdict: string; correctedSeverity: string | null }>();
  for (const review of reviews) {
    for (const f of review.findings) {
      verdictByFinding.set(findingKey(f.dimension, f.summary), {
        verdict: f.verdict,
        correctedSeverity: f.correctedSeverity,
      });
    }
  }
  const findings = [...outcome.findings].sort(
    (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity],
  );

  const sectionInput: SectionInput = {
    evaluationId: subject.evaluationId,
    title: subject.title,
    systemUnderTest: subject.systemUnderTest,
    taskContext: subject.taskContext,
    submittedAt: subject.submittedAt,
    completedAt: subject.completedAt,
    outputsEvaluated: subject.itemCount,
    referencesSupplied: subject.referenceCount,
    formatVersion: REPORT_FORMAT_VERSION,
    agentVersion: outcome.agentVersion,
    promptVersion: PROMPT_VERSION,
    provider: outcome.provider,
    model: outcome.model,
    executionMode: normalizeExecutionMode(outcome.executionMode),
    modelVersion: outcome.modelVersion,
    rubricKey: outcome.rubricKey,
    rubricVersion: outcome.rubricVersion,
    overall: {
      calculable: outcome.overall.calculable,
      score: outcome.overall.score,
      withheldReason: outcome.overall.withheldReason,
      weightCoverage: outcome.overall.coverage,
    },
    dimensions: outcome.dimensionScores.map((d) => ({
      key: d.dimension,
      label: d.label,
      measured: d.measurable,
      score: d.score,
      weight: d.weight,
      notMeasuredReason: d.notMeasurableReason,
    })),
    findings: findings.map((f) => ({ dimension: f.dimension, severity: f.severity, summary: f.summary })),
    humanReview: { required: outcome.escalation.required, reasons: outcome.escalation.reasons },
    missingInformation: outcome.missingInformation,
  };

  const reportId = reportIdentifier({
    evaluationId: subject.evaluationId,
    rubricKey: outcome.rubricKey,
    rubricVersion: outcome.rubricVersion,
    agentVersion: outcome.agentVersion,
    formatVersion: REPORT_FORMAT_VERSION,
    rubric,
  });

  return {
    formatVersion: REPORT_FORMAT_VERSION,
    reportId,
    executiveSummary: executiveSummary(sectionInput),
    scope: scopeAndObjectives(sectionInput),
    criteria: rubricCriteria(rubric),
    recommendations: recommendations(sectionInput),
    reproducibility: reproducibility(sectionInput, reportId),
    status: overallStatus({
      calculable: outcome.overall.calculable,
      score: outcome.overall.score,
      withheldReason: outcome.overall.withheldReason,
      humanReviewRequired: outcome.escalation.required,
      findings: sectionInput.findings,
    }),
    evaluation: {
      id: subject.evaluationId,
      title: subject.title,
      systemUnderTest: subject.systemUnderTest,
      submittedAt: subject.submittedAt,
      completedAt: subject.completedAt,
      outputsEvaluated: subject.itemCount,
      referencesSupplied: subject.referenceCount,
    },
    evaluator: {
      agentVersion: outcome.agentVersion,
      provider: outcome.provider,
      model: outcome.model,
      executionMode: normalizeExecutionMode(outcome.executionMode),
      modelVersion: outcome.modelVersion,
      rubricKey: outcome.rubricKey,
      rubricVersion: outcome.rubricVersion,
    },
    overall: {
      calculable: outcome.overall.calculable,
      score: outcome.overall.score,
      band: outcome.overall.band,
      withheldReason: outcome.overall.withheldReason,
      weightCoverage: outcome.overall.coverage,
    },
    dimensions: outcome.dimensionScores.map((d) => ({
      key: d.dimension,
      label: d.label,
      measured: d.measurable,
      score: d.score,
      weight: d.weight,
      confidence: d.confidence,
      method:
        d.method === "computed"
          ? "computed from customer-supplied outcome labels"
          : "model judgment",
      rationale: d.rationale,
      notMeasuredReason: d.notMeasurableReason,
      status: dimensionStatus({ measured: d.measurable, score: d.score }),
    })),
    findings: findings.map((f) => ({
      dimension: f.dimension,
      severity: f.severity,
      summary: f.summary,
      detail: f.detail,
      quote: f.quote,
      origin:
        f.source === "human" || verdictByFinding.get(findingKey(f.dimension, f.summary))?.verdict === "accept"
          ? "human-verified"
          : f.source === "rule"
            ? "automated-rule"
            : "automated-model",
      // `verified` means a person confirmed this finding stands. A rejected
      // or merely commented-on finding is reviewed, not verified.
      verified: f.source === "human" || verdictByFinding.get(findingKey(f.dimension, f.summary))?.verdict === "accept",
      reviewerVerdict:
        (verdictByFinding.get(findingKey(f.dimension, f.summary))?.verdict as
          | "accept" | "reject" | "correct" | "comment" | undefined) ?? null,
      correctedSeverity: verdictByFinding.get(findingKey(f.dimension, f.summary))?.correctedSeverity ?? null,
      evidence: { kind: f.evidence.kind, locator: f.evidence.locator, note: f.evidence.note },
    })),
    humanReview: { required: outcome.escalation.required, reasons: outcome.escalation.reasons },
    clinicalReview: {
      status: reviews.length > 0 ? "reviewed" : "not-reviewed",
      reviewerCount: reviews.length,
      reviews: reviews.map((r) => ({
        agreement: r.agreement,
        recommendedStatus: r.recommendedStatus,
        submittedAt: r.submittedAt,
        comment: r.comment,
        credentials: r.reviewerCredentials,
        findingsJudged: r.findings.length,
      })),
    },
    modelAssessedCorrectness: outcome.modelAssessed,
    missingInformation: outcome.missingInformation,
    unverifiableClaims: outcome.unverifiableClaims,
    limitations: rubric.limits,
    usage: {
      inputTokens: outcome.usage.inputTokens,
      outputTokens: outcome.usage.outputTokens,
      costCents: outcome.costMillicents === null ? null : Math.round(outcome.costMillicents / 10) / 100,
    },
  };
}

/** A plain-text rendering of exactly the same document. */

/**
 * How a report says whether a model was actually consulted.
 *
 * One sentence, in the report itself, where a reader cannot miss it. The
 * provider name was already printed, and a name is not enough: a simulated
 * provider may be named after a vendor, which the spend-limit tests do on
 * purpose. This reads the declared billing instead.
 *
 * The simulated wording is deliberately blunt. A report is forwarded, filed
 * and sometimes acted on; one produced with no model behind it has to refuse
 * to look like one that had.
 */
export type { ExecutionMode };

export const EXECUTION_MODE_NOTE: Record<ExecutionMode, string> = {
  real_provider:
    "A language model was consulted for the judgment dimensions of this evaluation.",
  deterministic:
    "No language model was consulted. Every dimension here was computed by rule.",
  mock:
    "NOT A REAL EVALUATION. No language model was consulted — this report was produced by the " +
    "built-in simulator, which reacts to the text but has no clinical knowledge. Do not rely on " +
    "any score or finding below.",
  unknown:
    "UNKNOWN PROVENANCE. This report does not record whether a language model was consulted, so " +
    "how its judgments were produced cannot be established. Do not rely on any score or finding " +
    "below without re-running the evaluation.",
};

/**
 * Anything unrecognised becomes `unknown` rather than passing through.
 *
 * A stored report is read back years after it was written. One field missing
 * must not crash the download, and must not silently render as though a model
 * had been consulted.
 */
export function normalizeExecutionMode(value: unknown): ExecutionMode {
  return value === "mock" || value === "deterministic" || value === "real_provider"
    ? value
    : "unknown";
}


/**
 * Puts clinical sign-off into a report that was built before it existed.
 *
 * A review arrives after the evaluation is finished, so the stored report
 * document — written by the worker — cannot contain it. Rebuilding from
 * scratch is not possible either: that needs the agent's outcome, which lives
 * only in the worker's memory and is not reconstructable from storage.
 *
 * The stored document already holds every finding, score and piece of
 * evidence, so the review is applied to it directly. This is a pure function
 * over the document: it adds what a reviewer said and changes nothing the
 * agent concluded. An expert review is recorded ALONGSIDE the automated
 * result, never over it, which is the same rule the database enforces.
 */
export function applyReviewsToReport(
  doc: ReportDocument,
  reviews: readonly ExpertReviewSummary[],
): ReportDocument {
  if (reviews.length === 0) return doc;

  const verdicts = new Map<string, { verdict: string; correctedSeverity: string | null }>();
  for (const review of reviews) {
    for (const f of review.findings) {
      verdicts.set(findingKey(f.dimension, f.summary), {
        verdict: f.verdict,
        correctedSeverity: f.correctedSeverity,
      });
    }
  }

  return {
    ...doc,
    findings: doc.findings.map((f) => {
      const v = verdicts.get(findingKey(f.dimension, f.summary));
      if (!v) return f;
      return {
        ...f,
        origin: v.verdict === "accept" ? ("human-verified" as const) : f.origin,
        verified: v.verdict === "accept" ? true : f.verified,
        reviewerVerdict: v.verdict as "accept" | "reject" | "correct" | "comment",
        correctedSeverity: v.correctedSeverity,
      };
    }),
    clinicalReview: {
      status: "reviewed",
      reviewerCount: reviews.length,
      reviews: reviews.map((r) => ({
        agreement: r.agreement,
        recommendedStatus: r.recommendedStatus,
        submittedAt: r.submittedAt,
        comment: r.comment,
        credentials: r.reviewerCredentials,
        findingsJudged: r.findings.length,
      })),
    },
  };
}

export function renderReportText(doc: ReportDocument): string {
  const L: string[] = [];
  const rule = (ch = "-") => L.push(ch.repeat(72));

  L.push("HARMONY VERIFY — CLINICAL OUTPUT EVALUATION REPORT");
  rule("=");
  L.push(`Reference:   ${doc.reportId}`);
  L.push(`Evaluation:  ${doc.evaluation.id}`);
  L.push(`Title:       ${doc.evaluation.title}`);
  L.push(`System:      ${doc.evaluation.systemUnderTest}`);
  L.push(`Submitted:   ${doc.evaluation.submittedAt}`);
  L.push(`Completed:   ${doc.evaluation.completedAt}`);
  L.push(`Outputs:     ${doc.evaluation.outputsEvaluated}   References supplied: ${doc.evaluation.referencesSupplied}`);
  L.push("");
  L.push(`Rubric:      ${doc.evaluator.rubricKey} v${doc.evaluator.rubricVersion}`);
  L.push(`Agent:       ${doc.evaluator.agentVersion}`);
  L.push(
    `Evaluator:   ${doc.evaluator.provider} / ${doc.evaluator.model}` +
      (doc.evaluator.modelVersion ? ` (reported as ${doc.evaluator.modelVersion})` : ""),
  );
  // Normalised at the point of READING, not only of writing, because this
  // renderer is handed stored documents: a report downloaded again after a
  // reviewer signs off is re-rendered from what the database holds, and a
  // document written before this field existed has no value for it.
  const mode = normalizeExecutionMode(doc.evaluator.executionMode);
  L.push(`Produced by: ${mode}`);
  L.push("");
  // A simulated report gets a banner rather than a field. A field is read by
  // someone checking; a banner is read by everyone.
  if (mode !== "real_provider") {
    rule("!");
    L.push(wrap(EXECUTION_MODE_NOTE[mode], 0));
    rule("!");
    L.push("");
  }

  rule("=");
  L.push("EXECUTIVE SUMMARY");
  rule();
  L.push(wrap(doc.executiveSummary.headline));
  L.push("");
  for (const para of doc.executiveSummary.paragraphs) {
    L.push(wrap(para));
    L.push("");
  }
  L.push("KEY POINTS");
  for (const point of doc.executiveSummary.keyPoints) L.push(wrap(`- ${point}`, 2));
  L.push("");

  rule("=");
  L.push("SCOPE AND OBJECTIVES");
  rule();
  L.push("Objectives");
  for (const o of doc.scope.objectives) L.push(wrap(`- ${o}`, 2));
  L.push("");
  L.push("In scope");
  for (const o of doc.scope.inScope) L.push(wrap(`- ${o}`, 2));
  L.push("");
  L.push("Not in scope");
  for (const o of doc.scope.outOfScope) L.push(wrap(`- ${o}`, 2));
  L.push("");

  rule("=");
  L.push("RUBRIC AND CRITERIA");
  rule();
  for (const c of doc.criteria) {
    L.push(`${pad(c.label, 22)} weight ${c.weight.toFixed(2)}   ${c.method}`);
    L.push(wrap(c.definition, 2));
    L.push(wrap(`How it is evaluated: ${c.howEvaluated}`, 2));
    L.push(wrap(`Evidence required: ${c.evidenceRequirement}`, 2));
    for (const a of c.anchors) L.push(wrap(`${a.at} — ${a.means}`, 4));
    L.push("");
  }

  rule("=");
  L.push("OVERALL");
  rule();
  L.push(`Status: ${doc.status.label}`);
  L.push(wrap(doc.status.criterion, 2));
  L.push("");
  if (doc.overall.calculable) {
    L.push(`Score: ${doc.overall.score} / 100   Band: ${doc.overall.band}`);
    L.push(`Based on ${(doc.overall.weightCoverage * 100).toFixed(0)}% of the rubric's total weight.`);
  } else {
    L.push("Score: withheld");
    L.push(wrap(doc.overall.withheldReason ?? ""));
  }
  L.push("");

  rule("=");
  L.push("DIMENSIONS");
  rule();
  for (const d of doc.dimensions) {
    const head = d.measured
      ? `${pad(d.label, 20)} ${String(d.score).padStart(6)} / 100   weight ${d.weight.toFixed(2)}` +
        (d.confidence !== null ? `   evaluator confidence ${d.confidence.toFixed(2)}` : "")
      : `${pad(d.label, 20)} ${"NOT MEASURED".padStart(13)}   weight ${d.weight.toFixed(2)}`;
    L.push(head);
    L.push(`${" ".repeat(2)}status: ${d.status.label}`);
    L.push(`${" ".repeat(2)}method: ${d.method}`);
    L.push(wrap(d.measured ? d.rationale : (d.notMeasuredReason ?? ""), 2));
    L.push("");
  }

  rule("=");
  L.push(`FINDINGS (${doc.findings.length})`);
  rule();
  if (doc.findings.length === 0) {
    L.push("None raised.");
  }
  for (const [i, f] of doc.findings.entries()) {
    const origin =
      f.origin === "human-verified"
        ? "verified by a qualified human reviewer"
        : f.origin === "automated-rule"
          ? "automated, deterministic rule"
          : "automated, model judgment — not human-verified";
    L.push(wrap(`${i + 1}. [${f.severity.toUpperCase()}] ${f.dimension} — ${f.summary}`, 0));
    L.push(`   origin: ${origin}`);
    if (f.reviewerVerdict) {
      const verdict =
        f.reviewerVerdict === "accept" ? "a reviewer confirmed this finding stands"
        : f.reviewerVerdict === "reject" ? "A REVIEWER REJECTED THIS FINDING"
        : f.reviewerVerdict === "correct"
          ? `a reviewer corrected the severity to ${f.correctedSeverity ?? "another level"}`
          : "a reviewer commented without accepting or rejecting it";
      L.push(wrap(`reviewer: ${verdict}`, 3));
    }
    L.push(wrap(f.detail, 3));
    if (f.quote) L.push(wrap(`quoted: "${truncate(f.quote, 300)}"`, 3));
    L.push(`   evidence: ${f.evidence.kind}${f.evidence.locator ? ` (${f.evidence.locator})` : ""}`);
    if (f.evidence.note) L.push(wrap(f.evidence.note, 3));
    L.push("");
  }

  rule("=");
  L.push("CLINICAL REVIEW");
  rule();
  // Two separate facts, kept separate: whether review was REQUIRED, and
  // whether it HAPPENED. Collapsing them let "not required" read as "fine".
  if (doc.clinicalReview.status === "not-reviewed") {
    L.push(wrap("NOT REVIEWED. No clinician has read this evaluation.", 0));
    L.push(wrap(
      "Every finding in this report is automated. Nothing here carries clinical sign-off, " +
      "whatever the scores above say.",
    ));
  } else {
    const n = doc.clinicalReview.reviewerCount;
    L.push(wrap(`REVIEWED by ${n} qualified ${n === 1 ? "reviewer" : "reviewers"}.`, 0));
    for (const [i, r] of doc.clinicalReview.reviews.entries()) {
      L.push("");
      L.push(`   Reviewer ${i + 1}  (submitted ${r.submittedAt})`);
      const creds = r.credentials.length
        ? r.credentials
            .map((c) => `${c.kind} — ${c.issuingBody}${c.country ? ` (${c.country})` : ""}` +
              (c.verifiedAt ? ", verified" : ", NOT VERIFIED"))
            .join("; ")
        : "none recorded";
      L.push(wrap(`credentials at the time of review: ${creds}`, 3));
      L.push(wrap(`agreement with the automated result: ${r.agreement}`, 3));
      if (r.recommendedStatus) L.push(wrap(`recommended status: ${r.recommendedStatus}`, 3));
      L.push(wrap(`findings judged individually: ${r.findingsJudged}`, 3));
      L.push(wrap(`comment: ${r.comment}`, 3));
    }
  }
  L.push("");

  rule("=");
  L.push("HUMAN REVIEW REQUIREMENT");
  rule();
  if (doc.humanReview.required) {
    L.push(wrap("REQUIRED. This evaluation must be reviewed by a qualified person before it is relied on.", 0));
    for (const r of doc.humanReview.reasons) L.push(wrap(`- ${r}`));
  } else {
    L.push("Not triggered by the rules in this rubric version.");
    L.push(wrap("This says nothing about whether a review happened; see CLINICAL REVIEW above."));
  }
  L.push("");

  if (doc.missingInformation.length > 0) {
    rule("=");
    L.push("MISSING INFORMATION");
    rule();
    for (const m of doc.missingInformation) L.push(wrap(`- ${m}`));
    L.push("");
  }

  if (doc.unverifiableClaims.length > 0) {
    rule("=");
    L.push("CLAIMS THAT COULD NOT BE VERIFIED");
    rule();
    for (const c of doc.unverifiableClaims) L.push(wrap(`- ${c}`));
    L.push("");
  }

  if (doc.modelAssessedCorrectness) {
    const m = doc.modelAssessedCorrectness;
    rule("=");
    L.push("THE EVALUATOR'S OWN CORRECTNESS JUDGMENTS");
    rule();
    L.push(
      wrap(
        `Across ${m.sampleSize} output(s) the evaluator judged ${(m.correctRate * 100).toFixed(0)}% correct. ` +
          `This is a model judgment, not a measurement. It is reported for information, carries no weight, ` +
          `and is not used to calculate calibration or any other score.`,
      ),
    );
    if (m.agreementWithGroundTruth) {
      L.push(
        wrap(
          `Where you supplied outcome labels (${m.agreementWithGroundTruth.sampleSize} output(s)), the ` +
            `evaluator agreed with them ${(m.agreementWithGroundTruth.rate * 100).toFixed(0)}% of the time. ` +
            `Treat that as a guide to how far its judgment on unlabelled outputs can be relied on.`,
        ),
      );
    }
    L.push("");
  }

  rule("=");
  L.push("LIMITATIONS");
  rule();
  for (const l of doc.limitations) L.push(wrap(`- ${l}`));
  L.push("");

  rule("=");
  L.push("EVALUATION COST");
  rule();
  L.push(
    `Input tokens: ${doc.usage.inputTokens ?? "unknown"}   ` +
      `Output tokens: ${doc.usage.outputTokens ?? "unknown"}   ` +
      `Cost: ${doc.usage.costCents === null ? "unknown" : `${doc.usage.costCents.toFixed(4)} cents`}`,
  );
  L.push("");

  rule("=");
  L.push("RECOMMENDED IMPROVEMENTS");
  rule();
  for (const r of doc.recommendations) {
    // Wrapped like every other prose line: an action can be a full sentence,
    // and an unwrapped one was running past the 100-column rule the rest of
    // this rendering keeps to.
    L.push(wrap(`[${r.priority.toUpperCase()}] ${r.action}`, 0));
    L.push(wrap(r.rationale, 2));
    L.push(wrap(`Based on: ${r.basis}`, 2));
    L.push("");
  }

  rule("=");
  L.push("TECHNICAL METADATA AND REPRODUCIBILITY");
  rule();
  // A value that cannot be wrapped — a 64-character hash — goes on its own
  // line under its label rather than running past the margin. Truncating it
  // would be worse: it exists to be compared.
  const metaRow = (label: string, value: string): void => {
    const oneLine = `${pad(`${label}:`, 22)}${value}`;
    if (oneLine.length <= 80) L.push(oneLine);
    else {
      L.push(`${label}:`);
      L.push(`  ${value}`);
    }
  };
  metaRow("Report reference", doc.reproducibility.reportId);
  metaRow("Report format", doc.reproducibility.formatVersion);
  metaRow("Evaluation agent", doc.reproducibility.agentVersion);
  metaRow("Prompt fingerprint", doc.reproducibility.promptVersion);
  metaRow("Rubric", `${doc.reproducibility.rubricKey} v${doc.reproducibility.rubricVersion}`);
  metaRow("Rubric content hash", doc.reproducibility.rubricContentHash);
  metaRow("Input digest", doc.reproducibility.inputDigest);
  L.push("");
  for (const note of doc.reproducibility.notes) L.push(wrap(`- ${note}`, 2));
  L.push("");

  rule("=");
  L.push("STATUS DEFINITIONS");
  rule();
  for (const entry of STATUS_LEGEND) {
    L.push(`${entry.label}`);
    L.push(wrap(entry.meaning, 2));
  }

  return L.join("\n");
}

const pad = (s: string, n: number): string => (s.length >= n ? s : s + " ".repeat(n - s.length));
const truncate = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n)}…`);

function wrap(text: string, indent = 2, width = 72): string {
  const pre = " ".repeat(indent);
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (line === "") line = w;
    else if (`${line} ${w}`.length + indent <= width) line += ` ${w}`;
    else {
      lines.push(pre + line);
      line = w;
    }
  }
  if (line !== "") lines.push(pre + line);
  return lines.join("\n");
}
