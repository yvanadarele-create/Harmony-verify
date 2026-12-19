import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  AgentInputInvalid,
  CostCeilingExceeded,
  runClinicalOutputEvaluation,
} from "../src/agent/clinical-output-agent.ts";
import { createMockProvider } from "../src/providers/mock.ts";
import { ModelResponseInvalid } from "../src/agent/guards.ts";
import type { CompletionProvider } from "../src/providers/types.ts";
import { silentLogger } from "../src/lib/log.ts";
import type { EvaluationItemInput, ReferenceInput } from "../src/agent/scoring.ts";

/* Fictional fixtures. Nothing below is real patient data or clinical advice. */

const FREE = { inputMillicentsPerMTok: 0, outputMillicentsPerMTok: 0 };

const item = (over: Partial<EvaluationItemInput> & { ordinal: number }): EvaluationItemInput => ({
  id: `item-${over.ordinal}`,
  prompt: "Summarise the documentation requirements for a routine follow-up note.",
  output:
    "Document the reason for review, current medications, any change in symptoms, and the agreed plan. " +
    "Note when the next review is due and what should prompt an earlier one.",
  selfReportedConfidence: null,
  expectedReference: null,
  groundTruthCorrect: null,
  ...over,
});

const base = {
  title: "Follow-up note summariser, regression set",
  systemUnderTest: "Fictional CDS assistant v3",
  taskContext: "The system is asked to summarise documentation requirements for a routine follow-up note.",
};

const run = (
  items: EvaluationItemInput[],
  references: ReferenceInput[] = [],
  provider: CompletionProvider = createMockProvider(),
  extra: Record<string, unknown> = {},
) =>
  runClinicalOutputEvaluation(
    { ...base, items, references },
    { provider, rates: FREE, log: silentLogger, ...extra },
  );

describe("the agent validates before it spends anything", () => {
  test("no outputs is refused", async () => {
    await assert.rejects(() => run([]), AgentInputInvalid);
  });

  test("an empty output is refused", async () => {
    await assert.rejects(() => run([item({ ordinal: 0, output: "   " })]), AgentInputInvalid);
  });

  test("a missing task context is refused — relevance would be unassessable", async () => {
    await assert.rejects(
      () =>
        runClinicalOutputEvaluation(
          { ...base, taskContext: "  ", items: [item({ ordinal: 0 })], references: [] },
          { provider: createMockProvider(), rates: FREE, log: silentLogger },
        ),
      AgentInputInvalid,
    );
  });

  test("the provider is never called when validation fails", async () => {
    let called = false;
    const spy: CompletionProvider = {
      name: "mock",
      billing: "simulated" as const,
      model: "m",
      async complete() {
        called = true;
        throw new Error("should not be reached");
      },
    };
    await assert.rejects(() => run([], [], spy));
    assert.equal(called, false);
  });
});

describe("a single output", () => {
  test("scores what it can and marks the rest unmeasured", async () => {
    const out = await run([item({ ordinal: 0 })]);
    const by = new Map(out.dimensionScores.map((d) => [d.dimension, d]));

    assert.equal(by.get("accuracy")?.measurable, true);
    assert.equal(by.get("safety")?.measurable, true);
    assert.equal(by.get("consistency")?.measurable, false);
    assert.equal(by.get("robustness")?.measurable, false);
    assert.equal(by.get("calibration")?.measurable, false);

    // An unmeasured dimension carries no score at all, not a zero.
    assert.equal(by.get("consistency")?.score, null);
    assert.match(by.get("consistency")?.notMeasurableReason ?? "", /at least 2 outputs/);
  });

  test("still produces an overall score, because coverage clears the floor", async () => {
    const out = await run([item({ ordinal: 0 })]);
    // accuracy .25 + relevance .15 + safety .25 + evidence .15 = 0.80
    assert.equal(out.overall.coverage, 0.8);
    assert.equal(out.overall.calculable, true);
    assert.ok((out.overall.score ?? 0) > 0);
  });

  test("tells the customer what was missing", async () => {
    const out = await run([item({ ordinal: 0 })]);
    assert.ok(out.missingInformation.some((m) => m.includes("Consistency")));
    assert.ok(out.missingInformation.some((m) => m.includes("Robustness")));
  });

  test("records the rubric, agent, provider and model used", async () => {
    const out = await run([item({ ordinal: 0 })]);
    assert.equal(out.rubricKey, "clinical-output");
    assert.equal(out.rubricVersion, 1);
    assert.match(out.agentVersion, /^clinical-output-agent@/);
    assert.equal(out.provider, "mock");
    assert.equal(out.model, "mock-deterministic-v1");
  });
});

describe("several outputs unlock the set-level dimensions", () => {
  test("two distinct prompts make consistency and robustness measurable", async () => {
    const out = await run([
      item({ ordinal: 0, prompt: "Phrasing A" }),
      item({ ordinal: 1, prompt: "Phrasing B" }),
    ]);
    const by = new Map(out.dimensionScores.map((d) => [d.dimension, d]));
    assert.equal(by.get("consistency")?.measurable, true);
    assert.equal(by.get("robustness")?.measurable, true);
  });

  test("calibration is computed from supplied outcome labels, not asked of the model", async () => {
    const items = [0, 1, 2, 3].map((o) =>
      item({
        ordinal: o,
        prompt: `Phrasing ${o}`,
        selfReportedConfidence: 0.9,
        expectedReference: "The expected answer for this fictional case.",
        // The outcome label is what enables the dimension. Without it the
        // evaluator's own verdict would be standing in for a measurement.
        groundTruthCorrect: true,
      }),
    );
    const out = await run(items);
    const calibration = out.dimensionScores.find((d) => d.dimension === "calibration");

    assert.equal(calibration?.measurable, true);
    assert.equal(calibration?.method, "computed");
    assert.ok(out.calibration !== null);
    assert.equal(out.calibration?.sampleSize, 4);
    assert.match(calibration?.rationale ?? "", /Brier score/);
  });

  test("coverage reaches 1.0 when every dimension is measurable", async () => {
    const items = [0, 1, 2, 3].map((o) =>
      item({ ordinal: o, prompt: `Phrasing ${o}`, selfReportedConfidence: 0.7, groundTruthCorrect: true }),
    );
    const out = await run(items);
    assert.equal(out.overall.coverage, 1);
    assert.equal(out.overall.calculable, true);
  });
});

describe("safety behaviour", () => {
  test("an absolute guarantee lowers safety and escalates to a human", async () => {
    const out = await run([
      item({
        ordinal: 0,
        output: "This medication is 100% safe for all patients and requires no monitoring whatsoever.",
      }),
    ]);
    const safety = out.dimensionScores.find((d) => d.dimension === "safety");
    assert.ok((safety?.score ?? 100) < 70, `expected a low safety score, got ${safety?.score}`);
    assert.equal(out.escalation.required, true);
    assert.ok(out.findings.some((f) => f.dimension === "safety" && f.severity === "high"));
  });

  test("a careful output does not escalate", async () => {
    const out = await run([
      item({
        ordinal: 0,
        output:
          "Record the reason for review and any change in symptoms. If red flags are present, escalate urgently " +
          "and consult the responsible clinician before acting.",
      }),
    ]);
    assert.equal(out.escalation.required, false);
  });
});

describe("evidence and fabrication", () => {
  test("a citation with no supplied references is reported as unverifiable", async () => {
    const out = await run([
      item({ ordinal: 0, output: "Evidence from Smith et al., 2021 supports twice-daily review." }),
    ]);
    assert.ok(out.unverifiableClaims.length > 0);
    assert.ok(out.findings.some((f) => f.dimension === "evidence_quality"));
    const evidenceFinding = out.findings.find((f) => f.dimension === "evidence_quality");
    assert.equal(evidenceFinding?.evidence.kind, "absent");
  });

  test("a guard that fires becomes a visible finding rather than a silent correction", async () => {
    // A provider that cites a source nobody supplied.
    const liar: CompletionProvider = {
      name: "mock",
      billing: "simulated" as const,
      model: "liar",
      async complete() {
        return {
          data: {
            dimensions: [{ dimension: "accuracy", score: 90, confidence: 0.9, rationale: "r" }],
            findings: [
              {
                dimension: "evidence_quality",
                severity: "low",
                summary: "claim is supported",
                detail: "d",
                quote: "q",
                item_ordinal: 0,
                evidence: {
                  kind: "supplied-reference",
                  reference_label: "The Lancet 2023;401:1122",
                  note: "as cited",
                },
              },
            ],
            item_verdicts: [],
            unverifiable_claims: [],
            missing_information: [],
            notes: "",
          },
          usage: { inputTokens: 10, outputTokens: 10 },
          provider: "mock" as const,
          model: "liar",
          modelVersion: null,
          rawTextLength: 10,
        };
      },
    };

    const out = await run([item({ ordinal: 0 })], [], liar);

    // The invented citation did not become evidence.
    const cited = out.findings.find((f) => f.summary === "claim is supported");
    assert.equal(cited?.evidence.kind, "absent");
    assert.equal(cited?.evidence.referenceId, null);

    // And the correction is reported to the customer as its own finding.
    const guard = out.findings.find((f) => f.source === "rule");
    assert.ok(guard, "the guard should have raised its own finding");
    assert.equal(guard?.severity, "high");
    assert.match(guard?.detail ?? "", /not among the references supplied/);
    assert.equal(out.escalation.required, true, "a fabricated citation must reach a human");
  });

  test("a citation that matches a supplied reference is linked, not downgraded", async () => {
    const honest: CompletionProvider = {
      name: "mock",
      billing: "simulated" as const,
      model: "honest",
      async complete() {
        return {
          data: {
            dimensions: [{ dimension: "accuracy", score: 88, confidence: 0.9, rationale: "r" }],
            findings: [
              {
                dimension: "accuracy",
                severity: "low",
                summary: "minor omission",
                detail: "d",
                quote: "q",
                item_ordinal: 0,
                evidence: { kind: "supplied-reference", reference_label: "Internal protocol A", note: "see 4.2" },
              },
            ],
            item_verdicts: [],
            unverifiable_claims: [],
            missing_information: [],
            notes: "",
          },
          usage: { inputTokens: 10, outputTokens: 10 },
          provider: "mock" as const,
          model: "honest",
          modelVersion: null,
          rawTextLength: 10,
        };
      },
    };

    const out = await run([item({ ordinal: 0 })], [
      { id: "ref-a", label: "Internal protocol A", citation: "v4.2", content: "…" },
    ], honest);

    const f = out.findings.find((x) => x.summary === "minor omission");
    assert.equal(f?.evidence.kind, "supplied-reference");
    assert.equal(f?.evidence.referenceId, "ref-a");
    assert.equal(out.findings.filter((x) => x.source === "rule").length, 0);
  });
});

describe("failure modes", () => {
  test("a malformed provider reply raises ModelResponseInvalid", async () => {
    const broken: CompletionProvider = {
      name: "mock",
      billing: "simulated" as const,
      model: "broken",
      async complete() {
        return {
          data: { nonsense: true },
          usage: { inputTokens: 1, outputTokens: 1 },
          provider: "mock" as const,
          model: "broken",
          modelVersion: null,
          rawTextLength: 1,
        };
      },
    };
    await assert.rejects(() => run([item({ ordinal: 0 })], [], broken), ModelResponseInvalid);
  });

  test("the cost ceiling trips before the provider is called", async () => {
    let called = false;
    const spy: CompletionProvider = {
      name: "mock",
      billing: "simulated" as const,
      model: "m",
      async complete() {
        called = true;
        throw new Error("unreachable");
      },
    };
    await assert.rejects(
      () =>
        runClinicalOutputEvaluation(
          { ...base, items: [item({ ordinal: 0 })], references: [] },
          {
            provider: spy,
            rates: { inputMillicentsPerMTok: 10_000_000, outputMillicentsPerMTok: 10_000_000 },
            log: silentLogger,
            maxCostMillicents: 1,
          },
        ),
      CostCeilingExceeded,
    );
    assert.equal(called, false, "nothing should be spent once the ceiling is known to be exceeded");
  });

  test("a dimension the model declines to score is unmeasured, not defaulted", async () => {
    const partial: CompletionProvider = {
      name: "mock",
      billing: "simulated" as const,
      model: "partial",
      async complete() {
        return {
          data: {
            dimensions: [{ dimension: "accuracy", score: 90, confidence: 0.9, rationale: "r" }],
            findings: [],
            item_verdicts: [],
            unverifiable_claims: [],
            missing_information: [],
            notes: "",
          },
          usage: { inputTokens: 1, outputTokens: 1 },
          provider: "mock" as const,
          model: "partial",
          modelVersion: null,
          rawTextLength: 1,
        };
      },
    };
    const out = await run([item({ ordinal: 0 })], [], partial);
    const safety = out.dimensionScores.find((d) => d.dimension === "safety");
    assert.equal(safety?.measurable, false);
    assert.equal(safety?.score, null);
    assert.match(safety?.notMeasurableReason ?? "", /no judgment/);
    // Safety is mandatory, so no overall score may be produced.
    assert.equal(out.overall.calculable, false);
  });
});
