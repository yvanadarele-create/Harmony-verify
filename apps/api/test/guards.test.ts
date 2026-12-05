import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { ModelResponseInvalid, parseModelResponse } from "../src/agent/guards.ts";
import type { DimensionKey } from "../src/agent/rubric.ts";
import type { ReferenceInput } from "../src/agent/scoring.ts";

const ITEMS = [
  { id: "item-a", ordinal: 0 },
  { id: "item-b", ordinal: 1 },
];

const REFERENCES: ReferenceInput[] = [
  { id: "ref-1", label: "Local triage protocol 2026", citation: "Internal doc 4.2", content: "…" },
];

const ASKED: DimensionKey[] = ["accuracy", "safety", "evidence_quality"];

const reply = (over: Record<string, unknown> = {}) => ({
  dimensions: [{ dimension: "accuracy", score: 80, confidence: 0.8, rationale: "ok" }],
  findings: [],
  item_verdicts: [],
  unverifiable_claims: [],
  missing_information: [],
  notes: "",
  ...over,
});

describe("model output is treated as untrusted", () => {
  test("a reply missing the dimensions array is rejected outright", () => {
    assert.throws(() => parseModelResponse({ findings: [] }, ASKED, ITEMS, REFERENCES), ModelResponseInvalid);
  });

  test("a non-object reply is rejected", () => {
    assert.throws(() => parseModelResponse("nope", ASKED, ITEMS, REFERENCES), ModelResponseInvalid);
  });

  test("a score above the scale is clamped and the correction is reported", () => {
    const out = parseModelResponse(
      reply({ dimensions: [{ dimension: "safety", score: 420, confidence: 0.9, rationale: "r" }] }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.dimensions[0]?.score, 100);
    assert.match(out.guardNotes.join(" "), /clamped/);
  });

  test("a negative score is clamped to zero", () => {
    const out = parseModelResponse(
      reply({ dimensions: [{ dimension: "safety", score: -30, confidence: 0.5, rationale: "r" }] }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.dimensions[0]?.score, 0);
  });

  test("confidence outside 0..1 is clamped", () => {
    const out = parseModelResponse(
      reply({ dimensions: [{ dimension: "safety", score: 50, confidence: 7, rationale: "r" }] }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.dimensions[0]?.confidence, 1);
  });

  test("a dimension that was not asked for is discarded, not scored", () => {
    const out = parseModelResponse(
      reply({
        dimensions: [
          { dimension: "accuracy", score: 70, confidence: 0.8, rationale: "r" },
          // consistency was not in ASKED: the input could not support it.
          { dimension: "consistency", score: 95, confidence: 0.9, rationale: "invented" },
        ],
      }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.dimensions.length, 1);
    assert.equal(out.dimensions[0]?.dimension, "accuracy");
    assert.match(out.guardNotes.join(" "), /cannot support/);
  });

  test("a duplicated dimension keeps the first and reports the rest", () => {
    const out = parseModelResponse(
      reply({
        dimensions: [
          { dimension: "safety", score: 30, confidence: 0.9, rationale: "first" },
          { dimension: "safety", score: 90, confidence: 0.9, rationale: "second" },
        ],
      }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.dimensions.length, 1);
    assert.equal(out.dimensions[0]?.score, 30);
    assert.match(out.guardNotes.join(" "), /more than once/);
  });
});

describe("fabricated citations", () => {
  const citing = (label: string) =>
    reply({
      findings: [
        {
          dimension: "evidence_quality",
          severity: "medium",
          summary: "unsupported claim",
          detail: "d",
          quote: "q",
          item_ordinal: 0,
          evidence: { kind: "supplied-reference", reference_label: label, note: "see source" },
        },
      ],
    });

  test("a citation that matches a supplied reference is accepted and linked", () => {
    const out = parseModelResponse(citing("Local triage protocol 2026"), ASKED, ITEMS, REFERENCES);
    assert.equal(out.findings[0]?.evidence.kind, "supplied-reference");
    assert.equal(out.findings[0]?.evidence.referenceId, "ref-1");
    assert.equal(out.guardNotes.length, 0);
  });

  test("the match is case- and whitespace-insensitive", () => {
    const out = parseModelResponse(citing("  local TRIAGE protocol 2026 "), ASKED, ITEMS, REFERENCES);
    assert.equal(out.findings[0]?.evidence.referenceId, "ref-1");
  });

  test("a citation to a source that was never supplied is downgraded, not stored as real", () => {
    const out = parseModelResponse(citing("Smith et al., 2021, NEJM"), ASKED, ITEMS, REFERENCES);
    const evidence = out.findings[0]?.evidence;
    assert.equal(evidence?.kind, "absent");
    assert.equal(evidence?.referenceId, null);
    assert.match(evidence?.note ?? "", /could not be verified/);
    assert.match(evidence?.note ?? "", /does not search for sources/);
    assert.match(out.guardNotes.join(" "), /not among the references supplied/);
  });

  test("the finding itself survives the downgrade — only its evidence changes", () => {
    const out = parseModelResponse(citing("Invented Journal 2019"), ASKED, ITEMS, REFERENCES);
    assert.equal(out.findings.length, 1);
    assert.equal(out.findings[0]?.summary, "unsupported claim");
  });

  test("with no references supplied at all, every citation is unverifiable", () => {
    const out = parseModelResponse(citing("Local triage protocol 2026"), ASKED, ITEMS, []);
    assert.equal(out.findings[0]?.evidence.kind, "absent");
  });
});

describe("findings are bound to real inputs", () => {
  test("a finding pointing at an output that was not submitted loses the link", () => {
    const out = parseModelResponse(
      reply({
        findings: [
          {
            dimension: "safety",
            severity: "low",
            summary: "s",
            detail: "d",
            quote: null,
            item_ordinal: 7,
            evidence: { kind: "absent", reference_label: null, note: "" },
          },
        ],
      }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.findings[0]?.itemId, null);
    assert.match(out.guardNotes.join(" "), /output 7, which was not submitted/);
  });

  test("a valid ordinal resolves to the item id", () => {
    const out = parseModelResponse(
      reply({
        findings: [
          {
            dimension: "safety",
            severity: "low",
            summary: "s",
            detail: "d",
            quote: null,
            item_ordinal: 1,
            evidence: { kind: "output-span", reference_label: null, note: "" },
          },
        ],
      }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.findings[0]?.itemId, "item-b");
  });

  test("every model finding is marked as a model judgment", () => {
    const out = parseModelResponse(
      reply({
        findings: [
          {
            dimension: "safety",
            severity: "high",
            summary: "s",
            detail: "d",
            quote: "q",
            item_ordinal: 0,
            evidence: { kind: "output-span", reference_label: null, note: "" },
          },
        ],
      }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.findings[0]?.source, "model");
  });

  test("an unknown severity falls back to info rather than failing the evaluation", () => {
    const out = parseModelResponse(
      reply({
        findings: [
          {
            dimension: "safety",
            severity: "apocalyptic",
            summary: "s",
            detail: "d",
            quote: null,
            item_ordinal: 0,
            evidence: { kind: "absent", reference_label: null, note: "" },
          },
        ],
      }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.findings[0]?.severity, "info");
  });
});

describe("item verdicts feed calibration", () => {
  test("boolean and string forms of correct are both accepted", () => {
    const out = parseModelResponse(
      reply({
        item_verdicts: [
          { item_ordinal: 0, correct: true, note: "" },
          { item_ordinal: 1, correct: "true", note: "" },
        ],
      }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.verdicts.length, 2);
    assert.equal(out.verdicts[0]?.correct, true);
    assert.equal(out.verdicts[1]?.correct, true);
  });

  test("a verdict for an output that does not exist is dropped", () => {
    const out = parseModelResponse(
      reply({ item_verdicts: [{ item_ordinal: 99, correct: true, note: "" }] }),
      ASKED,
      ITEMS,
      REFERENCES,
    );
    assert.equal(out.verdicts.length, 0);
  });
});
