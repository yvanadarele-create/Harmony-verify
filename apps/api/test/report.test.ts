import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { runClinicalOutputEvaluation } from "../src/agent/clinical-output-agent.ts";
import { buildReportDocument, renderReportText, EXECUTION_MODE_NOTE } from "../src/reports/build.ts";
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
    assert.match(flat(text), /No person has read this evaluation/);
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
    for (const mode of ["mock", "deterministic", "real_provider"] as const) {
      assert.equal(typeof EXECUTION_MODE_NOTE[mode], "string");
      assert.ok(EXECUTION_MODE_NOTE[mode].length > 30);
    }
  });
});
