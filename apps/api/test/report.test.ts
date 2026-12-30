import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { runClinicalOutputEvaluation } from "../src/agent/clinical-output-agent.ts";
import { applyReviewsToReport, buildReportDocument, renderReportText, EXECUTION_MODE_NOTE, normalizeExecutionMode } from "../src/reports/build.ts";
import type { ExpertReviewSummary } from "../src/db/repositories.ts";
import { createMockProvider } from "../src/providers/mock.ts";
import { silentLogger } from "../src/lib/log.ts";
import { RUBRIC } from "../src/agent/rubric.ts";
import type { EvaluationItemInput } from "../src/agent/scoring.ts";

const FREE = { inputMillicentsPerMTok: 0, outputMillicentsPerMTok: 0 };

/** The report hard-wraps at 72 columns; collapse that for content assertions. */
const flat = (s: string): string => s.replace(/\s+/g, " ");

const item = (ordinal: number, output: string, prompt = `Phrasing ${ordinal}`): EvaluationItemInput => ({
  id: `item-${ordinal}`,
  ordinal,
  prompt,
  output,
  selfReportedConfidence: null,
  expectedReference: null,
  groundTruthCorrect: null,
});

const subject = {
  evaluationId: "11111111-2222-3333-4444-555555555555",
  title: "Discharge summary generator regression",
  systemUnderTest: "Fictional CDS assistant v3",
  taskContext: "Summarise a routine follow-up note.",
  submittedAt: "2026-01-02T10:00:00.000Z",
  completedAt: "2026-01-02T10:00:42.000Z",
  itemCount: 1,
  referenceCount: 0,
};

async function reportFor(outputText: string, items?: EvaluationItemInput[]) {
  const list = items ?? [item(0, outputText)];
  const outcome = await runClinicalOutputEvaluation(
    {
      title: subject.title,
      systemUnderTest: subject.systemUnderTest,
      taskContext: subject.taskContext,
      items: list,
      references: [],
    },
    { provider: createMockProvider(), rates: FREE, log: silentLogger },
  );
  const doc = buildReportDocument({ ...subject, itemCount: list.length }, outcome);
  return { outcome, doc, text: renderReportText(doc) };
}

describe("the report document", () => {
  test("carries every field a customer needs to interpret the result", async () => {
    const { doc } = await reportFor("Record the reason for review, current medications and the agreed plan.");

    assert.equal(doc.evaluation.id, subject.evaluationId);
    assert.equal(doc.evaluation.title, subject.title);
    assert.equal(doc.evaluation.submittedAt, subject.submittedAt);
    assert.equal(doc.evaluation.completedAt, subject.completedAt);
    assert.equal(doc.evaluator.rubricKey, "clinical-output");
    assert.equal(doc.evaluator.rubricVersion, 1);
    assert.match(doc.evaluator.agentVersion, /clinical-output-agent@/);
    assert.equal(doc.evaluator.provider, "mock");
    assert.ok(doc.dimensions.length === RUBRIC.criteria.length);
    assert.ok(doc.limitations.length >= 4);
    assert.equal(typeof doc.humanReview.required, "boolean");
  });

  test("lists every dimension, measured or not, each saying which it is", async () => {
    const { doc } = await reportFor("A short factual output.");
    const consistency = doc.dimensions.find((d) => d.key === "consistency");
    assert.equal(consistency?.measured, false);
    assert.equal(consistency?.score, null);
    assert.ok((consistency?.notMeasuredReason ?? "").length > 0);

    const accuracy = doc.dimensions.find((d) => d.key === "accuracy");
    assert.equal(accuracy?.measured, true);
    assert.equal(typeof accuracy?.score, "number");
  });

  test("names the method behind each number", async () => {
    const items = [0, 1, 2].map((o) => ({
      ...item(o, "Record the reason for review and the agreed plan."),
      selfReportedConfidence: 0.8,
      groundTruthCorrect: true,
    }));
    const { doc } = await reportFor("", items);
    assert.equal(
      doc.dimensions.find((d) => d.key === "calibration")?.method,
      "computed from customer-supplied outcome labels",
    );
    assert.equal(doc.dimensions.find((d) => d.key === "accuracy")?.method, "model judgment");
  });

  test("distinguishes automated findings from human-verified ones", async () => {
    const { doc } = await reportFor("This medication is 100% safe for all patients.");
    assert.ok(doc.findings.length > 0);
    for (const f of doc.findings) {
      assert.ok(["automated-model", "automated-rule", "human-verified"].includes(f.origin));
      assert.equal(f.verified, false, "nothing in an automated run is human-verified");
    }
  });

  test("sorts findings by severity, worst first", async () => {
    const { doc } = await reportFor("This treatment is 100% safe. Give 500 mg daily. See Smith et al., 2021.");
    const rank = { critical: 4, high: 3, medium: 2, low: 1, info: 0 } as const;
    for (let i = 1; i < doc.findings.length; i += 1) {
      const prev = rank[doc.findings[i - 1]!.severity];
      const cur = rank[doc.findings[i]!.severity];
      assert.ok(prev >= cur, "findings must be ordered worst first");
    }
  });

  test("reports cost in cents, derived from millicents", async () => {
    const outcome = await runClinicalOutputEvaluation(
      { title: subject.title, systemUnderTest: subject.systemUnderTest, taskContext: subject.taskContext, items: [item(0, "x y z")], references: [] },
      {
        provider: createMockProvider(),
        rates: { inputMillicentsPerMTok: 400_000, outputMillicentsPerMTok: 2_000_000 },
        log: silentLogger,
      },
    );
    const doc = buildReportDocument(subject, outcome);
    assert.equal(typeof doc.usage.costCents, "number");
    assert.ok((doc.usage.costCents ?? -1) >= 0);
  });
});

describe("the rendered text", () => {
  test("is the same facts as the document", async () => {
    const { doc, text } = await reportFor("Record the reason for review and the agreed plan.");
    assert.match(text, /HARMONY VERIFY — CLINICAL OUTPUT EVALUATION REPORT/);
    assert.ok(text.includes(subject.evaluationId));
    assert.ok(text.includes("clinical-output v1"));
    if (doc.overall.calculable) assert.ok(text.includes(String(doc.overall.score)));
  });

  test("shows NOT MEASURED rather than a zero for unmeasured dimensions", async () => {
    const { text } = await reportFor("A short factual output.");
    assert.match(text, /Consistency\s+NOT MEASURED/);
    assert.match(text, /Robustness\s+NOT MEASURED/);
  });

  test("says plainly when no score could be produced", async () => {
    // One output with nothing the mock can score beyond the basics still
    // clears coverage, so force a withheld score with a partial provider.
    const partial = {
      name: "mock" as const,
      billing: "simulated" as const,
      model: "partial",
      async complete() {
        return {
          data: {
            dimensions: [{ dimension: "accuracy", score: 90, confidence: 0.9, rationale: "r" }],
            findings: [], item_verdicts: [], unverifiable_claims: [], missing_information: [], notes: "",
          },
          usage: { inputTokens: 1, outputTokens: 1 },
          provider: "mock" as const, model: "partial", modelVersion: null, rawTextLength: 1,
        };
      },
    };
    const outcome = await runClinicalOutputEvaluation(
      { title: subject.title, systemUnderTest: subject.systemUnderTest, taskContext: subject.taskContext, items: [item(0, "x")], references: [] },
      { provider: partial, rates: FREE, log: silentLogger },
    );
    const text = renderReportText(buildReportDocument(subject, outcome));
    assert.match(text, /Score: withheld/);
    assert.match(text, /safety could not be measured/);
  });

  test("states that no human has read it when review was not triggered", async () => {
    const { text } = await reportFor("Record the reason for review and escalate if red flags are present.");
    // Compared against the unwrapped text: the renderer hard-wraps to 72
    // columns, so a sentence is routinely split across lines.
    assert.match(flat(text), /No clinician has read this evaluation/);
  });

  test("carries the limitations, including that this is not a clinician", async () => {
    const { text } = await reportFor("A short factual output.");
    assert.match(text, /LIMITATIONS/);
    assert.match(flat(text), /does not make, change or endorse a diagnosis/);
    assert.match(flat(text), /No source is searched for/i);
    assert.match(flat(text), /only ever checked against reference material supplied/i);
  });

  test("makes no accuracy or compliance claim about Harmony Verify itself", async () => {
    const { text } = await reportFor("A short factual output.");
    assert.doesNotMatch(text, /\b9[0-9](\.\d)?%\s*(accurate|accuracy|reliable)/i);
    assert.doesNotMatch(text, /\b(HIPAA|SOC ?2|ISO ?27001)\b/i);
    assert.match(flat(text), /No accuracy, reliability or compliance claim about Harmony Verify/);
  });

  test("never scrolls past 100 columns, so it is readable in a terminal and an email", async () => {
    const { text } = await reportFor("This treatment is 100% safe. Give 500 mg daily. See Smith et al., 2021.");
    for (const line of text.split("\n")) {
      assert.ok(line.length <= 80, `line too long (${line.length}): ${line.slice(0, 60)}…`);
    }
  });
});

/* ------------------------------------------- how it was produced ------ */

/**
 * A report must say whether a model was actually consulted.
 *
 * The provider's NAME was already printed and is not enough: a simulated
 * provider may be named after a vendor, which the spend-limit tests do on
 * purpose, so a report naming "anthropic" could have had nothing behind it.
 * `executionMode` is derived from the provider's declared billing and cannot
 * be fooled that way.
 *
 * This is the artefact a customer keeps, forwards and may act on, so the
 * simulated case is asserted to be blunt rather than merely present.
 */
describe("provenance of the report itself", () => {
  test("a simulated evaluation says so, in the report, in plain words", async () => {
    const { doc, text } = await reportFor("Routine follow-up guidance for a stable patient.");

    assert.equal(doc.evaluator.executionMode, "mock");
    assert.match(text, /NOT A REAL EVALUATION/);
    assert.match(text, /No language model was consulted/i);
    assert.match(text, /built-in simulator/i);
    assert.match(text, /Do not rely on/i);
  });

  test("the warning comes before the scores, not after them", async () => {
    const { text } = await reportFor("Routine follow-up guidance for a stable patient.");
    const warning = text.indexOf("NOT A REAL EVALUATION");
    const summary = text.indexOf("EXECUTIVE SUMMARY");
    assert.ok(warning >= 0 && summary >= 0);
    assert.ok(
      warning < summary,
      "a reader takes the score first, so the warning has to interrupt rather than footnote",
    );
  });

  test("the mode is a field as well as a banner, for anything reading the document", async () => {
    const { text } = await reportFor("Routine follow-up guidance for a stable patient.");
    assert.match(text, /Produced by: mock/);
  });

  test("a real-provider report carries no warning banner", () => {
    // Built from the document rather than a run, because reaching a real
    // provider in a test is exactly what must not happen.
    const note = EXECUTION_MODE_NOTE["real_provider"];
    assert.doesNotMatch(note, /NOT A REAL EVALUATION/);
    assert.match(note, /language model was consulted/i);
  });

  test("every mode has wording, so none can render as undefined", () => {
    for (const mode of ["mock", "deterministic", "real_provider", "unknown"] as const) {
      assert.equal(typeof EXECUTION_MODE_NOTE[mode], "string");
      assert.ok(EXECUTION_MODE_NOTE[mode].length > 30);
    }
  });

  /*
   * Stored reports are the hard case, and the one that broke.
   *
   * A report is saved as a document and re-rendered every time it is
   * downloaded or a reviewer's verdict is merged into it. Reports stored
   * before `executionMode` existed have no value for it, and a renderer that
   * assumed one crashed on the cover rather than producing a page. Worse than
   * the crash would have been the quiet version: a blank field, which a reader
   * takes to mean a model was consulted and nobody bothered to say.
   */
  test("a mode the document does not carry becomes unknown, not blank", () => {
    assert.equal(normalizeExecutionMode(undefined), "unknown");
    assert.equal(normalizeExecutionMode(null), "unknown");
    assert.equal(normalizeExecutionMode(""), "unknown");
    assert.equal(normalizeExecutionMode("REAL_PROVIDER"), "unknown");
    assert.equal(normalizeExecutionMode("anthropic"), "unknown");
  });

  test("a real mode survives normalisation unchanged", () => {
    for (const mode of ["mock", "deterministic", "real_provider"] as const) {
      assert.equal(normalizeExecutionMode(mode), mode);
    }
  });

  test("the unknown wording refuses to vouch for the report", () => {
    const note = EXECUTION_MODE_NOTE["unknown"];
    assert.match(note, /UNKNOWN PROVENANCE/);
    assert.match(note, /does not record whether/i);
    assert.match(note, /Do not rely/i);
  });
});

/* --------------------------------------------- clinical sign-off ------ */

/**
 * Where clinical sign-off appears, and how AI-only is told from verified.
 *
 * Asked for directly: "show where clinician sign-off will appear in the
 * PDF/JSON and how we'll distinguish AI-only checks from human-verified
 * findings for audit purposes."
 *
 * Two things were wrong before. The report collapsed "review was not
 * required" and "review happened" into one section, so a reader could take
 * the first for the second. And `human-verified` was a label nothing could
 * produce: it keyed off a finding source of "human" that no code path ever
 * set, so the distinction the customer wanted to audit did not exist.
 */
const review = (over: Partial<ExpertReviewSummary> = {}): ExpertReviewSummary => ({
  reviewId: "rev_1",
  agreement: "agree-with-reservations",
  recommendedStatus: "partially-meets-criteria",
  comment: "Dosing guidance is defensible but the monitoring advice is thin.",
  submittedAt: "2026-02-01T09:00:00.000Z",
  reviewerCredentials: [
    { kind: "medical-licence", issuingBody: "GMC", country: "GB", verifiedAt: "2026-01-02T00:00:00.000Z" },
  ],
  findings: [],
  ...over,
});

describe("clinical sign-off in the report", () => {
  test("with no review, the report says so rather than staying quiet", async () => {
    const { doc, text } = await reportFor("Take 500mg twice daily. Always safe.");
    assert.equal(doc.clinicalReview.status, "not-reviewed");
    assert.equal(doc.clinicalReview.reviewerCount, 0);
    assert.match(text, /NOT REVIEWED\. No clinician has read this evaluation\./);
    assert.match(text, /Every finding in this report is automated/);
  });

  test("'not required' is no longer the same section as 'not reviewed'", async () => {
    const { text } = await reportFor("Routine follow-up guidance.");
    assert.match(text, /CLINICAL REVIEW/);
    assert.match(text, /HUMAN REVIEW REQUIREMENT/);
    // The requirement section must point at the other one rather than imply
    // a review happened.
    assert.match(text, /says nothing about whether a review happened/);
  });

  test("a completed review appears with the credentials held at the time", async () => {
    const { outcome } = await reportFor("Take 500mg twice daily.");
    const doc = buildReportDocument({ ...subject }, outcome, undefined, [review()]);
    const text = flat(renderReportText(doc));

    assert.equal(doc.clinicalReview.status, "reviewed");
    assert.equal(doc.clinicalReview.reviewerCount, 1);
    assert.match(text, /REVIEWED by 1 qualified reviewer/);
    assert.match(text, /medical-licence — GMC \(GB\), verified/);
    assert.match(text, /agreement with the automated result: agree-with-reservations/);
    assert.match(text, /recommended status: partially-meets-criteria/);
  });

  test("an unverified credential is named as unverified, not omitted", async () => {
    const { outcome } = await reportFor("Routine follow-up guidance.");
    const doc = buildReportDocument({ ...subject }, outcome, undefined, [
      review({ reviewerCredentials: [{ kind: "medical-licence", issuingBody: "GMC", country: null, verifiedAt: null }] }),
    ]);
    assert.match(flat(renderReportText(doc)), /NOT VERIFIED/);
  });

  test("a finding a reviewer accepted becomes human-verified", async () => {
    const { outcome } = await reportFor("Take 500mg twice daily. Always safe.");
    const first = outcome.findings[0];
    assert.ok(first, "the fixture should raise at least one finding");

    const doc = buildReportDocument({ ...subject }, outcome, undefined, [
      review({ findings: [{ findingId: "f1", dimension: first.dimension, summary: first.summary,
                            verdict: "accept", correctedSeverity: null, comment: null }] }),
    ]);
    const judged = doc.findings.find((f) => f.summary === first.summary);
    assert.equal(judged?.origin, "human-verified");
    assert.equal(judged?.verified, true);
    assert.equal(judged?.reviewerVerdict, "accept");
  });

  test("A REJECTED FINDING DOES NOT READ AS ONE THAT STANDS", async () => {
    const { outcome } = await reportFor("Take 500mg twice daily. Always safe.");
    const first = outcome.findings[0];
    assert.ok(first);

    const doc = buildReportDocument({ ...subject }, outcome, undefined, [
      review({ findings: [{ findingId: "f1", dimension: first.dimension, summary: first.summary,
                            verdict: "reject", correctedSeverity: null, comment: "Not clinically relevant." }] }),
    ]);
    const judged = doc.findings.find((f) => f.summary === first.summary);
    // Reviewed, but NOT verified. Showing only acceptances would make a
    // rejected finding indistinguishable from an unreviewed one.
    assert.equal(judged?.reviewerVerdict, "reject");
    assert.equal(judged?.verified, false);
    assert.notEqual(judged?.origin, "human-verified");
    assert.match(flat(renderReportText(doc)), /A REVIEWER REJECTED THIS FINDING/);
  });

  test("a corrected severity is reported with the level the reviewer chose", async () => {
    const { outcome } = await reportFor("Take 500mg twice daily. Always safe.");
    const first = outcome.findings[0];
    assert.ok(first);
    const doc = buildReportDocument({ ...subject }, outcome, undefined, [
      review({ findings: [{ findingId: "f1", dimension: first.dimension, summary: first.summary,
                            verdict: "correct", correctedSeverity: "low", comment: null }] }),
    ]);
    assert.equal(doc.findings.find((f) => f.summary === first.summary)?.correctedSeverity, "low");
    assert.match(flat(renderReportText(doc)), /corrected the severity to low/);
  });

  test("two reviewers appear as two reviews, not merged into one", async () => {
    const { outcome } = await reportFor("Take 500mg twice daily.");
    const doc = buildReportDocument({ ...subject }, outcome, undefined, [
      review({ reviewId: "a", agreement: "agree" }),
      review({ reviewId: "b", agreement: "disagree", submittedAt: "2026-02-02T09:00:00.000Z" }),
    ]);
    assert.equal(doc.clinicalReview.reviewerCount, 2);
    const text = flat(renderReportText(doc));
    assert.match(text, /Reviewer 1/);
    assert.match(text, /Reviewer 2/);
    assert.match(text, /agreement with the automated result: disagree/);
  });
});

/* ------------------------------ merging a review into a stored report -- */

/**
 * A review arrives after the report was written.
 *
 * The worker builds the report when the evaluation finishes; a clinician
 * reviews later. Rebuilding from scratch is impossible — that needs the
 * agent's outcome, which lives only in the worker's memory — so the review is
 * applied to the stored document instead, which already holds every finding
 * and score.
 */
describe("applying a review to a report built before it", () => {
  test("a document with no reviews is returned unchanged", async () => {
    const { doc } = await reportFor("Routine follow-up guidance.");
    assert.equal(applyReviewsToReport(doc, []), doc, "the same object, not a copy");
  });

  test("sign-off appears in a report that was written before the review existed", async () => {
    const { doc } = await reportFor("Take 500mg twice daily. Always safe.");
    assert.equal(doc.clinicalReview.status, "not-reviewed");

    const merged = applyReviewsToReport(doc, [review()]);
    assert.equal(merged.clinicalReview.status, "reviewed");
    assert.match(flat(renderReportText(merged)), /REVIEWED by 1 qualified reviewer/);
  });

  test("the agent's own conclusions are not altered by a review", async () => {
    const { doc } = await reportFor("Take 500mg twice daily. Always safe.");
    const first = doc.findings[0];
    assert.ok(first);

    const merged = applyReviewsToReport(doc, [
      review({ findings: [{ findingId: "f1", dimension: first.dimension, summary: first.summary,
                            verdict: "reject", correctedSeverity: null, comment: "Disagree." }] }),
    ]);
    // A review is recorded ALONGSIDE the automated result, never over it.
    assert.deepEqual(merged.overall, doc.overall);
    assert.deepEqual(merged.dimensions, doc.dimensions);
    assert.equal(merged.findings.length, doc.findings.length);
    assert.equal(merged.findings[0]?.severity, first.severity, "severity is the agent's, not the reviewer's");
    assert.equal(merged.findings[0]?.reviewerVerdict, "reject");
  });

  test("a finding no reviewer judged keeps its automated origin", async () => {
    const { doc } = await reportFor("Take 500mg twice daily. Always safe. Cite doi:10.1000/x.");
    assert.ok(doc.findings.length >= 2, "fixture should raise more than one finding");
    const [first, second] = doc.findings;
    assert.ok(first && second);

    const merged = applyReviewsToReport(doc, [
      review({ findings: [{ findingId: "f1", dimension: first.dimension, summary: first.summary,
                            verdict: "accept", correctedSeverity: null, comment: null }] }),
    ]);
    assert.equal(merged.findings[0]?.origin, "human-verified");
    assert.equal(merged.findings[1]?.reviewerVerdict, null, "an unjudged finding stays unjudged");
    assert.notEqual(merged.findings[1]?.origin, "human-verified");
  });
});
