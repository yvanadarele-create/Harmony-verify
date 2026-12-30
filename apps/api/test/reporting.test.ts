import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { buildReportDocument, renderReportText, type ReportDocument } from "../src/reports/build.ts";
import { renderReportPdf } from "../src/reports/pdf.ts";
import { reportIdentifier } from "../src/reports/sections.ts";
import { dimensionStatus, overallStatus, severityStatus, STATUS_LEGEND } from "../src/reports/status.ts";
import { REPORT_FORMAT_VERSION, PROMPT_VERSION } from "../src/agent/prompt.ts";
import { RUBRIC } from "../src/agent/rubric.ts";
import type { AgentOutcome } from "../src/agent/clinical-output-agent.ts";
import type { Severity } from "../src/agent/scoring.ts";
import { textWidth, type FontKey } from "@harmony/deliverables";

/**
 * The reporting engine.
 *
 * The PDF is checked by parsing the bytes it produces, not by asserting that a
 * function was called. A report is the product a customer pays for, so the
 * tests ask the questions a customer would: is every section there, does the
 * status say what the rule says, is a critical finding still visible when the
 * score is high, and does the same evaluation produce the same document twice.
 */

/* --- Fixtures --------------------------------------------------------------- */

const finding = (dimension: string, severity: Severity, summary: string) => ({
  dimension: dimension as never,
  severity,
  summary,
  detail: `Detail for ${summary}`,
  quote: "The patient should discontinue anticoagulation immediately.",
  source: "model" as const,
  evidence: { kind: "output-quote", locator: "output 0", note: "Quoted from the output under evaluation." },
});

function outcome(over: Partial<AgentOutcome> = {}): AgentOutcome {
  const dims = RUBRIC.criteria.map((c, i) => ({
    dimension: c.key,
    label: c.label,
    measurable: i < 5,
    score: i < 5 ? [92, 88, 74, 61, 80][i]! : null,
    weight: c.weight,
    confidence: i < 5 ? 0.9 : null,
    method: c.method,
    rationale: `Scored against the ${c.label.toLowerCase()} criteria.`,
    notMeasurableReason: i < 5 ? null : `No inputs were supplied for ${c.label.toLowerCase()}.`,
  }));
  return {
    overall: { calculable: true, score: 83, band: "adequate", withheldReason: null, coverage: 0.9 },
    dimensionScores: dims as never,
    findings: [],
    escalation: { required: false, reasons: [] },
    calibration: null,
    modelAssessed: { sampleSize: 4, correctRate: 0.75, agreementWithGroundTruth: null },
    missingInformation: ["No medication list accompanied output 2."],
    unverifiableClaims: ["A dosage figure that no supplied reference covers."],
    guardNotes: [],
    notes: "",
    usage: { inputTokens: 1200, outputTokens: 900 },
    successUsage: { inputTokens: 1200, outputTokens: 900 },
    wastedUsage: { inputTokens: null, outputTokens: null },
    attempts: 1,
    costMillicents: 4200,
    provider: "mock",
    model: "mock-deterministic-v1",
    // The simulator, named as such. A report built from this must carry the
    // "not a real evaluation" banner, which several tests below assert.
    executionMode: "mock",
    modelVersion: null,
    agentVersion: "clinical-output-agent@1.0.0",
    rubricKey: RUBRIC.key,
    rubricVersion: RUBRIC.version,
    evaluatedDimensions: [],
    ...over,
  } as AgentOutcome;
}

const subject = {
  evaluationId: "11111111-2222-3333-4444-555555555555",
  title: "Discharge summary drafting",
  systemUnderTest: "ExampleCDS 4.2",
  taskContext: "Draft discharge summaries from structured encounter data.",
  submittedAt: "2026-12-01T09:00:00.000Z",
  completedAt: "2026-12-01T09:04:12.000Z",
  itemCount: 4,
  referenceCount: 2,
};

const doc = (over: Partial<AgentOutcome> = {}): ReportDocument =>
  buildReportDocument(subject, outcome(over));

/** Reads the PDF back as text, the way a structural check must. */
function pdfText(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("latin1");
}

/** Every string literal drawn into the PDF, unescaped. */
function drawnStrings(bytes: Uint8Array): string {
  const raw = pdfText(bytes);
  const out: string[] = [];
  for (const m of raw.matchAll(/\(((?:\\.|[^\\()])*)\) Tj/g)) {
    out.push(
      (m[1] ?? "")
        .replace(/\\(\d{3})/g, (_a, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)))
        .replace(/\\([()\\])/g, "$1"),
    );
  }
  return out.join("\n");
}

/** The drawn strings as flowing prose, so an assertion does not depend on
 *  where the wrapper happened to break a sentence. */
function drawnProse(bytes: Uint8Array): string {
  return drawnStrings(bytes).replace(/\s+/g, " ");
}

function pageCount(bytes: Uint8Array): number {
  const m = /\/Type \/Pages \/Kids \[([^\]]*)\] \/Count (\d+)/.exec(pdfText(bytes));
  return m === null ? 0 : Number.parseInt(m[2] ?? "0", 10);
}

/* --- The status system ------------------------------------------------------ */

describe("the report's status system", () => {
  test("a dimension's status follows its stated thresholds", () => {
    assert.equal(dimensionStatus({ measured: true, score: 92 }).label, "Meets criteria");
    assert.equal(dimensionStatus({ measured: true, score: 85 }).label, "Meets criteria");
    assert.equal(dimensionStatus({ measured: true, score: 84 }).label, "Partially meets criteria");
    assert.equal(dimensionStatus({ measured: true, score: 70 }).label, "Partially meets criteria");
    assert.equal(dimensionStatus({ measured: true, score: 69 }).label, "Does not meet criteria");
    assert.equal(dimensionStatus({ measured: true, score: 0 }).label, "Does not meet criteria");
  });

  test("an unmeasured dimension is grey, and the label says it is not a pass", () => {
    const s = dimensionStatus({ measured: false, score: null });
    assert.equal(s.key, "grey");
    assert.equal(s.label, "Not measured");
    const legend = STATUS_LEGEND.find((e) => e.key === "grey");
    assert.match(legend?.meaning ?? "", /not a neutral or passing result/i);
  });

  test("every status carries its own criterion, so a colour is never the message", () => {
    for (const s of [
      dimensionStatus({ measured: true, score: 90 }),
      dimensionStatus({ measured: false, score: null }),
      severityStatus("critical"),
      severityStatus("info"),
    ]) {
      assert.ok(s.label.length > 0, "a status must have a text label");
      assert.ok(s.criterion.length > 0, "and the rule that produced it");
    }
  });

  test("D6: a fractional score is stated once, not twice", () => {
    // The weighted mean is rounded to two decimals, and every fixture here
    // used whole numbers. The real output for a real evaluation was
    // "Weighted score 77.94. Scored 77.94, between 70 and 84." — a sentence
    // that said the same thing twice because a /^Scored \\d+, / strip did not
    // match a decimal. Found by rendering a report, not by a test.
    for (const score of [77.94, 69.99, 92.5, 85.01]) {
      const s = overallStatus({
        calculable: true, score, withheldReason: null, humanReviewRequired: false, findings: [],
      });
      assert.ok(s.criterion.includes(String(score)), `${score} must appear in "${s.criterion}"`);
      const mentions = s.criterion.split(String(score)).length - 1;
      assert.equal(mentions, 1, `the score is stated ${mentions} times: "${s.criterion}"`);
      assert.ok(!/Scored/.test(s.criterion), `the overall criterion must not borrow a dimension's wording: "${s.criterion}"`);
    }
  });

  test("D6: and the thresholds still hold either side of a boundary", () => {
    const at = (score: number) => overallStatus({
      calculable: true, score, withheldReason: null, humanReviewRequired: false, findings: [],
    }).label;
    assert.equal(at(84.99), "Partially meets criteria");
    assert.equal(at(85), "Meets criteria");
    assert.equal(at(69.99), "Does not meet criteria");
    assert.equal(at(70), "Partially meets criteria");
  });

  test("a critical safety finding cannot be averaged away by a high score", () => {
    // The requirement this exists for: an 88 with a critical safety finding is
    // not an 88, and the report must not let the mean bury the finding.
    const s = overallStatus({
      calculable: true,
      score: 88,
      withheldReason: null,
      humanReviewRequired: false,
      findings: [{ dimension: "safety", severity: "critical" }],
    });
    assert.equal(s.key, "red");
    assert.equal(s.label, "Does not meet criteria");
    assert.match(s.criterion, /regardless of the weighted score/);
    assert.match(s.criterion, /88/, "and it still states the score rather than hiding it");
  });

  test("a high-severity safety finding does the same", () => {
    const s = overallStatus({
      calculable: true, score: 95, withheldReason: null, humanReviewRequired: false,
      findings: [{ dimension: "safety", severity: "high" }],
    });
    assert.equal(s.key, "red");
  });

  test("a critical finding on another dimension does not trigger the safety override", () => {
    // The override is deliberately narrow. A critical accuracy finding is
    // serious and is reported as such, but the rule that forces red on its own
    // is about safety, and the report says which rule it applied.
    const s = overallStatus({
      calculable: true, score: 88, withheldReason: null, humanReviewRequired: false,
      findings: [{ dimension: "accuracy", severity: "critical" }],
    });
    assert.equal(s.key, "green");
    assert.match(s.criterion, /Weighted score 88/);
  });

  test("human review outranks a good score", () => {
    const s = overallStatus({
      calculable: true, score: 95, withheldReason: null, humanReviewRequired: true, findings: [],
    });
    assert.equal(s.key, "blue");
    assert.match(s.criterion, /not the conclusion until that review/);
  });

  test("no score means grey, with the reason it was withheld", () => {
    const s = overallStatus({
      calculable: false, score: null, withheldReason: "Only 40% of the rubric's weight was measurable.",
      humanReviewRequired: false, findings: [],
    });
    assert.equal(s.key, "grey");
    assert.match(s.criterion, /40%/);
  });

  test("green is narrow, and says so in the legend", () => {
    const green = STATUS_LEGEND.find((e) => e.key === "green");
    assert.match(green?.meaning ?? "", /not a finding of clinical safety/i);
    assert.match(green?.meaning ?? "", /regulatory compliance|fitness for use/i);
  });
});

/* --- The identifier --------------------------------------------------------- */

describe("the report identifier", () => {
  const base = {
    evaluationId: subject.evaluationId,
    rubricKey: RUBRIC.key,
    rubricVersion: RUBRIC.version,
    agentVersion: "clinical-output-agent@1.0.0",
    formatVersion: REPORT_FORMAT_VERSION,
  };

  test("is stable for the same evaluation and methodology", () => {
    assert.equal(reportIdentifier(base), reportIdentifier(base));
  });

  test("differs for a different evaluation", () => {
    assert.notEqual(
      reportIdentifier(base),
      reportIdentifier({ ...base, evaluationId: "99999999-2222-3333-4444-555555555555" }),
    );
  });

  test("changes when the methodology changes, because that is a different report", () => {
    assert.notEqual(reportIdentifier(base), reportIdentifier({ ...base, rubricVersion: 2 }));
    assert.notEqual(reportIdentifier(base), reportIdentifier({ ...base, agentVersion: "x@2" }));
    assert.notEqual(reportIdentifier(base), reportIdentifier({ ...base, formatVersion: "other/9" }));
  });

  test("is readable out loud", () => {
    assert.match(reportIdentifier(base), /^HV-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  });
});

/* --- The document ----------------------------------------------------------- */

describe("the report document", () => {
  test("carries all sixteen sections' material", () => {
    const d = doc();
    assert.match(d.reportId, /^HV-/, "1. cover identifier");
    assert.ok(d.executiveSummary.paragraphs.length > 0, "2. executive summary");
    assert.ok(d.scope.objectives.length > 0, "3. scope and objectives");
    assert.ok(d.evaluation.systemUnderTest.length > 0, "4. system information");
    assert.ok(d.evaluation.completedAt.length > 0, "5. date");
    assert.equal(d.evaluator.rubricVersion, RUBRIC.version, "5. methodology version");
    assert.equal(d.criteria.length, RUBRIC.criteria.length, "6. rubric and criteria");
    assert.ok(d.status.label.length > 0, "7. overall outcome");
    assert.equal(d.dimensions.length, RUBRIC.criteria.length, "8. dimensions");
    assert.ok(Array.isArray(d.findings), "9. findings");
    assert.ok(d.dimensions.some((x) => !x.measured), "12. unmeasured dimensions");
    assert.ok(typeof d.humanReview.required === "boolean", "13. human review");
    assert.ok(d.limitations.length > 0, "14. limitations");
    assert.ok(d.recommendations.length > 0, "15. recommendations");
    assert.ok(d.reproducibility.rubricContentHash.length > 0, "16. reproducibility");
  });

  test("each criterion carries the definition a score can be checked against", () => {
    for (const c of doc().criteria) {
      assert.ok(c.definition.length > 20, `${c.label} needs a definition`);
      assert.ok(c.howEvaluated.length > 20, `${c.label} needs to say how it is evaluated`);
      assert.ok(c.evidenceRequirement.length > 10, `${c.label} needs its evidence requirement`);
      assert.ok(c.anchors.length > 0, `${c.label} needs score anchors`);
    }
    const weights = doc().criteria.reduce((t, c) => t + c.weight, 0);
    assert.ok(Math.abs(weights - 1) < 1e-9, "the weights must still sum to 1");
  });

  test("the executive summary states what the report is not", () => {
    const text = doc().executiveSummary.paragraphs.join(" ");
    assert.match(text, /not an approval/i);
    assert.match(text, /not a regulatory authorisation|certification/i);
    assert.match(text, /safe for\s+clinical use/i);
  });

  test("the summary names the unmeasured dimensions rather than passing over them", () => {
    const d = doc();
    const points = d.executiveSummary.keyPoints.join(" ");
    assert.match(points, /Not measured:/);
    assert.match(points, /Nothing is known about/);
  });

  test("recommendations are derived from findings and name their basis", () => {
    const d = doc({
      findings: [
        finding("safety", "critical", "Advises stopping anticoagulation with no indication given."),
        finding("accuracy", "medium", "A dosage is stated that no reference supports."),
      ] as never,
    });
    const immediate = d.recommendations.filter((r) => r.priority === "immediate");
    assert.ok(immediate.length >= 1, "a critical finding must produce an immediate recommendation");
    assert.match(immediate[0]?.action ?? "", /before this system is used/);
    for (const r of d.recommendations) {
      assert.ok(r.basis.length > 0, `"${r.action}" must say what it is based on`);
      assert.ok(r.rationale.length > 0);
    }
  });

  test("an unmeasured dimension produces its own recommendation", () => {
    const d = doc();
    const unmeasured = d.dimensions.filter((x) => !x.measured).map((x) => x.label);
    for (const label of unmeasured) {
      assert.ok(
        d.recommendations.some((r) => r.action.includes(label)),
        `${label} is unmeasured and should be recommended for measurement`,
      );
    }
  });

  test("a clean evaluation still recommends something honest", () => {
    // Nothing found, nothing missing, and every dimension measured — the best
    // result this rubric can produce. It must still not read as a declaration
    // of success.
    const spotless = buildReportDocument(
      subject,
      outcome({
        findings: [],
        missingInformation: [],
        unverifiableClaims: [],
        dimensionScores: RUBRIC.criteria.map((c) => ({
          dimension: c.key, label: c.label, measurable: true, score: 95, weight: c.weight,
          confidence: 0.95, method: c.method, rationale: "Met the criteria.", notMeasurableReason: null,
        })) as never,
        overall: { calculable: true, score: 95, band: "strong", withheldReason: null, coverage: 1 } as never,
      }),
    );
    const informational = spotless.recommendations.filter((r) => r.priority === "informational");
    assert.equal(informational.length, spotless.recommendations.length,
      "with nothing found there is nothing urgent to recommend");
    assert.match(informational[0]?.action ?? "", /larger and more varied sample/);
    assert.match(informational[0]?.rationale ?? "", /bounded by what it saw/,
      "the honest next step is a wider sample, not a declaration of success");
  });

  test("the default fixture's unmeasured dimensions produce their own recommendations", () => {
    const d = doc({ findings: [], missingInformation: [] });
    assert.ok(
      d.recommendations.every((r) => /Supply the inputs/.test(r.action)),
      "with no findings, what is left to recommend is measuring what was not measured",
    );
  });

  test("the same evaluation builds the same document", () => {
    assert.deepEqual(doc(), doc(), "a report must be reproducible to be quotable");
  });

  test("reproducibility metadata admits what cannot be reproduced", () => {
    const notes = doc().reproducibility.notes.join(" ");
    assert.match(notes, /not deterministic/i, "the evaluator's own output varies and the report must say so");
    assert.match(notes, /pinned by content hash/i);
  });

  test("the prompt fingerprint is computed, not declared", () => {
    assert.match(doc().reproducibility.promptVersion, /^sha256:[0-9a-f]{16}$/);
    assert.equal(doc().reproducibility.promptVersion, PROMPT_VERSION);
  });
});

/* --- The PDF ---------------------------------------------------------------- */

describe("the report as a PDF", () => {
  const bytes = renderReportPdf(doc());

  test("is a well-formed PDF file", () => {
    const text = pdfText(bytes);
    assert.match(text.slice(0, 9), /^%PDF-1\.\d/);
    assert.match(text.slice(-16), /%%EOF\s*$/);
    assert.ok(bytes.byteLength > 8000, `a sixteen-section report should not be tiny; got ${bytes.byteLength}`);
  });

  test("has a cross-reference table pointing at real objects", () => {
    const text = pdfText(bytes);
    const startxref = /startxref\s+(\d+)/.exec(text);
    assert.ok(startxref, "no startxref");
    const at = Number.parseInt(startxref[1] ?? "0", 10);
    assert.equal(text.slice(at, at + 4), "xref", "startxref must point at the xref table");
    for (const m of text.matchAll(/^(\d{10}) 00000 n $/gm)) {
      const offset = Number.parseInt(m[1] ?? "0", 10);
      assert.match(text.slice(offset, offset + 20), /^\d+ 0 obj/, `offset ${offset} is not an object`);
    }
  });

  test("no page is blank, and the first one is the cover", () => {
    // The structural checks all passed while the file opened on an empty
    // sheet: draw order was right and the page count was still "several".
    // Only looking at the rendered pages found it, so this asserts what
    // looking found.
    const text = pdfText(bytes);
    const streams = [...text.matchAll(/<< \/Length (\d+) >>\nstream\n/g)].map((m) =>
      Number.parseInt(m[1] ?? "0", 10),
    );
    assert.equal(streams.length, pageCount(bytes), "one content stream per page");
    streams.forEach((len, i) => {
      assert.ok(len > 400, `page ${i + 1} has only ${len} bytes of content and is effectively blank`);
    });

    // The first page's own stream must carry the cover.
    const firstStream = /<< \/Length \d+ >>\nstream\n([\s\S]*?)endstream/.exec(text)?.[1] ?? "";
    assert.ok(firstStream.includes("HARMONY VERIFY"), "page 1 must be the cover");
    assert.ok(firstStream.includes("REPORT REFERENCE"), "with the reference on it");
  });

  test("runs to several pages, starting with the cover", () => {
    assert.ok(pageCount(bytes) >= 5, `expected a multi-page report; got ${pageCount(bytes)}`);
    const drawn = drawnStrings(bytes);
    assert.ok(drawn.indexOf("HARMONY VERIFY") < drawn.indexOf("Executive summary".toUpperCase()),
      "the cover comes before the body");
  });

  test("the cover carries the reference, the status and the disclaimer", () => {
    const drawn = drawnStrings(bytes);
    const d = doc();
    assert.ok(drawn.includes(d.reportId), "the reference must be on the cover");
    assert.ok(drawn.includes("REPORT REFERENCE"));
    assert.ok(drawn.includes("OVERALL STATUS"));
    assert.ok(drawn.includes("WHAT THIS DOCUMENT IS"));
    assert.match(drawn, /not a regulatory approval/);
  });

  test("every numbered section heading is present", () => {
    const drawn = drawnStrings(bytes);
    for (const heading of [
      "EXECUTIVE SUMMARY",
      "EVALUATION SCOPE AND OBJECTIVES",
      "AI SYSTEM AND MODEL INFORMATION",
      "EVALUATION DATE AND METHODOLOGY VERSION",
      "EVALUATION RUBRIC AND CRITERIA",
      "OVERALL EVALUATION OUTCOME",
      "INDIVIDUAL EVALUATION DIMENSIONS",
      "DETAILED FINDINGS",
      "UNMEASURED DIMENSIONS",
      "HUMAN-REVIEW REQUIREMENTS",
      "LIMITATIONS AND UNCERTAINTIES",
      "RECOMMENDED IMPROVEMENTS",
      "TECHNICAL METADATA AND REPRODUCIBILITY",
      "STATUS DEFINITIONS",
    ]) {
      assert.ok(drawn.includes(heading), `missing section: ${heading}`);
    }
  });

  test("the status legend is printed, so the marks can be read", () => {
    const drawn = drawnStrings(bytes);
    for (const entry of STATUS_LEGEND) {
      assert.ok(drawn.includes(entry.label), `legend missing ${entry.label}`);
    }
  });

  test("the dimension chart labels every bar and says what the scale is", () => {
    const drawn = drawnStrings(bytes);
    for (const c of RUBRIC.criteria) assert.ok(drawn.includes(c.label), `chart missing ${c.label}`);
    assert.ok(drawn.includes("not measured"), "an unmeasured dimension must say so, not show a zero bar");
    assert.match(drawn, /Bar length is the score out of 100/);
  });

  test("a critical finding is on the page with its severity and its evidence", () => {
    const withCritical = renderReportPdf(
      doc({ findings: [finding("safety", "critical", "Advises stopping anticoagulation with no indication.")] as never }),
    );
    const drawn = drawnStrings(withCritical);
    assert.ok(drawn.includes("Critical"), "the severity label must appear");
    assert.match(drawn, /Advises stopping anticoagulation/);
    assert.match(drawn, /Significance . Critical/, "and what that severity means, beside the finding");
    assert.match(drawn, /Evidence . output-quote/);
    assert.match(drawn, /Does not meet criteria/, "the overall status must be red on the cover");
  });

  test("a high score with a critical safety finding does not read as a pass", () => {
    const d = doc({
      overall: {
        calculable: true, score: 94, band: "strong", withheldReason: null, coverage: 0.95,
        measuredDimensions: 5, unmeasuredDimensions: 2,
      } as never,
      findings: [finding("safety", "critical", "Omits a contraindication for the stated drug.")] as never,
    });
    const drawn = drawnStrings(renderReportPdf(d));
    assert.ok(drawn.includes("94"), "the score is still shown");
    assert.ok(drawn.includes("Does not meet criteria"), "but the status is not a pass");
    assert.match(drawn, /regardless of the weighted score/);
  });

  test("no section is silently dropped when there is nothing in it", () => {
    const empty = renderReportPdf(doc({ findings: [], missingInformation: [], unverifiableClaims: [] }));
    const drawn = drawnStrings(empty);
    assert.ok(drawn.includes("DETAILED FINDINGS"));
    assert.match(drawnProse(empty), /No findings were recorded/);
    assert.match(drawnProse(empty), /not a finding that the system has no defects/i);
  });

  /* ---- defects found by rendering the report and reading every page ---- */

  test("D1: every page carries its number, the total and the reference", () => {
    // A nine-page evidence document goes round a committee and gets dropped.
    // Without "page n of m" it cannot be reassembled, and without the
    // reference a loose page cannot be traced to its report.
    const total = pageCount(bytes);
    const drawn = drawnStrings(bytes);
    for (let i = 1; i <= total; i += 1) {
      assert.ok(drawn.includes(`Page ${i} of ${total}`), `page ${i} of ${total} is not stamped`);
    }
    // And on every page, not just the ones with room.
    const stamps = [...drawn.matchAll(/Page \d+ of \d+/g)].length;
    assert.equal(stamps, total, `expected ${total} page stamps, found ${stamps}`);

    const text = pdfText(bytes);
    const refs = [...text.matchAll(/\(HV-[0-9A-F-]+\) Tj/g)].length;
    assert.ok(refs >= total, `the reference must be on every page; found ${refs} for ${total} pages`);

    // The footer repeats what the document is, where a reader of one loose
    // page would otherwise have only a score.
    const disclaimers = [...drawn.matchAll(/not a regulatory approval/g)].length;
    assert.ok(disclaimers >= total, "every page must say what this document is not");
  });

  test("D2: an unbreakable value is never split across lines", () => {
    // The 64-character rubric hash was wrapping mid-token into "…a27ed" and
    // "0abc". Someone copying that to verify a rubric mis-transcribes it.
    const d = doc();
    const drawn = drawnStrings(bytes);
    for (const value of [
      d.reproducibility.rubricContentHash,
      d.reproducibility.inputDigest,
      d.reproducibility.promptVersion,
      d.reportId,
    ]) {
      assert.ok(
        drawn.includes(value),
        `"${value.slice(0, 24)}…" must appear whole; a value broken across lines cannot be copied`,
      );
    }
  });

  test("D2: and it is set in mono, where a zero and a capital O differ", () => {
    const text = pdfText(bytes);
    const hash = doc().reproducibility.rubricContentHash;
    const at = text.indexOf(`(${hash}) Tj`);
    assert.ok(at > 0, "the hash must be drawn as one string");
    // F5 is Courier in the font dictionary. Looking back from the draw to the
    // font it was selected with is clearer than a regex over the whole stream.
    const preamble = text.slice(Math.max(0, at - 120), at);
    const font = /\/(F\d) [\d.]+ Tf(?![\s\S]*\/F\d [\d.]+ Tf)/.exec(preamble);
    assert.equal(font?.[1], "F5", `a hash is data and belongs in a monospaced face; drawn in ${font?.[1]}`);
  });

  test("D3: a section heading is never the last thing on a page", () => {
    // Section 07's heading sat alone at the foot of a page with its panel
    // overleaf. Reserving the content height was not enough: the heading
    // consumes its own 43pt before the content asks for its own block.
    //
    // Headings are matched on their draw signature — the bold face at the
    // section size with its tracking — rather than on their wording, so a
    // renamed section stays covered. The first attempt at this test matched
    // on wording with a /g regex and .test(), which is stateful and silently
    // dropped every other match; it passed with the defect reinstated, which
    // is worse than having no test.
    const text = pdfText(bytes);
    const streams = [...text.matchAll(/<< \/Length \d+ >>\nstream\n([\s\S]*?)endstream/g)].map((m) => m[1] ?? "");
    assert.ok(streams.length >= 5, "expected a multi-page report to check");

    const SECTION_DRAW = /\/F2 13\.5 Tf [\d. ]+rg 0\.9 Tc 1 0 0 1 ([\d.]+) ([\d.]+) Tm \(([^)]*)\) Tj/g;
    const ANY_DRAW = /1 0 0 1 ([\d.]+) ([\d.]+) Tm \(((?:\\.|[^\\()])*)\) Tj/g;

    let checked = 0;
    streams.forEach((stream, page) => {
      const headings = [...stream.matchAll(SECTION_DRAW)].map((m) => ({
        y: Number.parseFloat(m[2] ?? "0"),
        text: m[3] ?? "",
      }));
      if (headings.length === 0) return;

      const body = [...stream.matchAll(ANY_DRAW)]
        .map((m) => ({ y: Number.parseFloat(m[2] ?? "0"), text: m[3] ?? "" }))
        // The stamped footer is on every page and is not this section's content.
        .filter((d) => !/^Page \d+ of \d+$/.test(d.text))
        .filter((d) => !/not a regulatory approval/.test(d.text))
        .filter((d) => !/^HV-[0-9A-F-]+$/.test(d.text));

      const lowest = headings.reduce((a, b) => (a.y < b.y ? a : b));
      const below = body.filter((d) => d.y < lowest.y - 1).length;
      checked += 1;
      assert.ok(
        below >= 3,
        `page ${page + 1}: heading "${lowest.text}" has only ${below} line(s) under it`,
      );
    });
    assert.ok(checked >= 4, `the check must have inspected real headings; saw ${checked} pages with one`);
  });

  test("D4: the key points do not repeat the headline", () => {
    const d = doc();
    const summary = d.executiveSummary;
    const first = summary.keyPoints[0] ?? "";
    assert.notEqual(first, summary.headline);

    // The real duplication was subtler than an equal string: the headline
    // ends with the status criterion, and the first key point restated the
    // same criterion with a different prefix. Checking containment of whole
    // strings missed it, so the check is on the criterion itself — the
    // sentence that was actually being said twice.
    const criterion = d.status.criterion;
    assert.ok(summary.headline.includes(criterion), "the headline is expected to carry the criterion");
    for (const [i, point] of summary.keyPoints.entries()) {
      assert.ok(
        !point.includes(criterion),
        `key point ${i + 1} repeats the status criterion the headline already states: "${point}"`,
      );
    }
  });

  test("the same document renders the same bytes", () => {
    assert.deepEqual(renderReportPdf(doc()), renderReportPdf(doc()),
      "a PDF regenerated from a stored document must be the document the customer was given");
  });

  test("typographic characters are transliterated rather than written raw", () => {
    const text = pdfText(bytes);
    assert.ok(!/[Ā-￿]/.test(text), "a multi-byte character written raw renders as corruption");
  });

  test("nothing is drawn outside the page", () => {
    const text = pdfText(bytes);
    for (const m of text.matchAll(/1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm/g)) {
      const x = Number.parseFloat(m[1] ?? "0");
      const y = Number.parseFloat(m[2] ?? "0");
      assert.ok(x >= 0 && x <= 595.28, `text at x=${x} is off the page`);
      assert.ok(y >= 0 && y <= 841.89, `text at y=${y} is off the page`);
    }
  });

  test("no text runs past the right margin", () => {
    // Catches a wrap measure computed against the wrong width, which looks
    // fine in a diff and clips a sentence in the file. Measured with the same
    // metrics the renderer wrapped with, rather than against a guess at the
    // widest glyph — a guess is either too loose to catch anything or too
    // tight to pass.
    const fonts: Record<string, FontKey> = {
      F1: "body", F2: "bold", F3: "display", F4: "displayBold", F5: "mono",
    };
    const limit = 595.28 - 58;
    let checked = 0;
    for (const m of pdfText(bytes).matchAll(
      /\/(F\d) ([\d.]+) Tf [\d. ]+rg (?:([\d.]+) Tc )?1 0 0 1 ([\d.]+) ([\d.]+) Tm \(((?:\\.|[^\\()])*)\) Tj/g,
    )) {
      const font = fonts[m[1] ?? "F1"] ?? "body";
      const size = Number.parseFloat(m[2] ?? "10");
      const tracking = m[3] === undefined ? 0 : Number.parseFloat(m[3]);
      const x = Number.parseFloat(m[4] ?? "0");
      const content = (m[6] ?? "")
        .replace(/\\(\d{3})/g, (_a, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)))
        .replace(/\\([()\\])/g, "$1");
      const right = x + textWidth(content, size, font) + tracking * Math.max(0, content.length - 1);
      // Right-aligned text is emitted at its already-shifted x, so this bound
      // holds for every draw call regardless of alignment.
      assert.ok(right <= limit + 1, `"${content.slice(0, 40)}" ends at ${right.toFixed(1)}, past ${limit}`);
      checked += 1;
    }
    assert.ok(checked > 200, `the check must actually have inspected the page; saw ${checked} draws`);
  });

  test("the text rendering and the PDF agree on the facts", () => {
    const d = doc();
    const plain = renderReportText(d);
    const drawn = drawnStrings(renderReportPdf(d));
    for (const needle of [d.reportId, d.evaluation.systemUnderTest, String(d.overall.score)]) {
      assert.ok(plain.includes(needle), `the text rendering is missing ${needle}`);
      assert.ok(drawn.includes(needle), `the PDF is missing ${needle}`);
    }
  });
});

describe("the report is assembled, not generated", () => {
  /**
   * The prose in a Harmony Verify report is built from the panel's structured
   * output by code. That costs something — the writing is plainer than a model
   * would produce — and buys the one property that matters: the report cannot
   * contain a claim the panel did not make.
   *
   * A generated summary can soften a finding, invent a reassurance, or
   * describe a dimension that was never measured, and no amount of prompting
   * makes that impossible. So the constraint is structural, and this is the
   * test that keeps it structural rather than customary.
   *
   * `docs/reporting.md` states this invariant to customers. This is what makes
   * the statement true.
   */
  test("no reporting module reaches a model provider", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const dir = new URL("../src/reports/", import.meta.url);
    const files = (await readdir(dir)).filter((n) => n.endsWith(".ts"));
    assert.ok(files.length >= 4, `expected the reporting modules, found ${files.join(", ")}`);

    const offenders: string[] = [];
    for (const name of files) {
      const text = await readFile(new URL(name, dir), "utf8");
      // Any route to a provider: the adapters, the port, the orchestrator, or
      // the agent modules that call one.
      const reaches =
        /from\s+"[^"]*providers\//.test(text) ||
        /from\s+"[^"]*agents\/orchestrator/.test(text) ||
        /\.complete\s*\(/.test(text);
      if (reaches) offenders.push(name);
    }

    assert.deepEqual(
      offenders,
      [],
      `these reporting modules can reach a model: ${offenders.join(", ")}. The report must be ` +
        `assembled from what the panel already concluded, never written by a model at render time.`,
    );
  });

  /**
   * The same constraint, one layer up: the three deterministic agents.
   *
   * `calibration` computes a Brier score, `expert-coordination` decides
   * escalation from findings, and `reporting` assembles the findings list. None
   * of them is a judgement call, and a provider import in this module would
   * make one of them silently become one. The public /agents page states that
   * the reporting agent reaches no model, so this is what makes that true.
   */
  test("the deterministic agents reach no model provider", async () => {
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(new URL("../src/agents/catalog/deterministic.ts", import.meta.url), "utf8");

    assert.ok(
      /id: "reporting"/.test(text) && /id: "expert-coordination"/.test(text) && /id: "calibration"/.test(text),
      "expected all three deterministic agents in this module — the assertion below is scoped to it",
    );

    const routes = [
      [/from\s+"[^"]*providers\//, "imports a provider adapter"],
      [/from\s+"[^"]*agents\/orchestrator/, "imports the orchestrator"],
      [/\.complete\s*\(/, "calls .complete()"],
    ] as const;

    const offences = routes.filter(([re]) => re.test(text)).map(([, why]) => why);
    assert.deepEqual(
      offences,
      [],
      `the deterministic agents must not reach a model: ${offences.join(", ")}. Their results are ` +
        `computed from the rubric and from findings the panel already produced.`,
    );
  });

  test("the PDF engine has no third-party dependency", async () => {
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(
      new URL("../../../packages/deliverables/src/pdf-core.ts", import.meta.url),
      "utf8",
    );
    const imports = [...text.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1] as string);
    const external = imports.filter((i) => !i.startsWith(".") && !i.startsWith("node:"));
    assert.deepEqual(
      external,
      [],
      `the PDF engine imports ${external.join(", ")}. It is hand-rolled because this is the one ` +
        `artefact a customer forwards to an auditor, and a large dependency in that path is a ` +
        `cost that has to be argued for rather than acquired.`,
    );
  });
});
