import { arr, num, nullable, obj, oneOf, orElse, str, tryParse, withDefault, type Check } from "../lib/validate.ts";
import { CRITERIA, type DimensionKey } from "./rubric.ts";
import type { FindingInput, ReferenceInput, Severity } from "./scoring.ts";

/**
 * Everything that stands between a model's reply and the database.
 *
 * The model is treated as an untrusted source throughout. It can return a
 * dimension it was told not to score, a severity that is not a severity, a
 * score of 420, or — the one that matters most here — a citation to a source
 * that was never supplied. Each of those is handled explicitly below rather
 * than being allowed to become a row.
 */

const DIMENSION_KEYS = CRITERIA.map((c) => c.key) as [DimensionKey, ...DimensionKey[]];
const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
const EVIDENCE_KINDS = ["supplied-reference", "output-span", "absent"] as const;

const evidenceCheck = obj({
  kind: orElse(oneOf(EVIDENCE_KINDS), "absent" as const),
  reference_label: nullable(str({ max: 400 })),
  note: withDefault(str({ max: 4000 }), ""),
});

const findingCheck = obj({
  dimension: oneOf(DIMENSION_KEYS),
  severity: orElse(oneOf(SEVERITIES), "info" as const),
  summary: str({ min: 1, max: 1000 }),
  detail: withDefault(str({ max: 8000 }), ""),
  quote: nullable(str({ max: 4000 })),
  item_ordinal: nullable(num({ int: true, min: 0 })),
  evidence: withDefault(evidenceCheck as Check<unknown>, {
    kind: "absent" as const,
    reference_label: null,
    note: "",
  }) as Check<{ kind: (typeof EVIDENCE_KINDS)[number]; reference_label: string | null; note: string }>,
});

const dimensionCheck = obj({
  dimension: oneOf(DIMENSION_KEYS),
  // Clamped rather than rejected: a model that says 104 meant "very good",
  // and failing the whole evaluation over it would be the worse outcome.
  score: num({ min: -1000, max: 1000 }),
  confidence: withDefault(num({ min: -10, max: 10 }), 0.5),
  rationale: withDefault(str({ max: 8000 }), ""),
});

export const modelResponseCheck = obj({
  dimensions: arr(dimensionCheck, { max: 20 }),
  findings: withDefault(arr(findingCheck, { max: 200 }) as Check<unknown>, []) as Check<
    ReturnType<typeof findingCheck>[]
  >,
  item_verdicts: withDefault(
    arr(obj({
      item_ordinal: num({ int: true, min: 0 }),
        correct: orElse(oneOf(["true", "false"] as const), "false" as const),
      note: withDefault(str({ max: 2000 }), ""),
    }) as Check<unknown>, { max: 500 }) as Check<unknown>,
    [],
  ) as Check<unknown[]>,
  unverifiable_claims: withDefault(arr(str({ max: 2000 }), { max: 100 }) as Check<unknown>, []) as Check<string[]>,
  missing_information: withDefault(arr(str({ max: 2000 }), { max: 100 }) as Check<unknown>, []) as Check<string[]>,
  notes: withDefault(str({ max: 8000 }), ""),
});

export interface ParsedDimension {
  dimension: DimensionKey;
  score: number;
  confidence: number;
  rationale: string;
}

export interface ParsedEvidence {
  kind: (typeof EVIDENCE_KINDS)[number];
  referenceId: string | null;
  locator: string | null;
  note: string;
}

export interface ParsedFinding extends FindingInput {
  evidence: ParsedEvidence;
}

export interface ItemVerdict {
  ordinal: number;
  correct: boolean;
  note: string;
}

export interface ParsedResponse {
  dimensions: ParsedDimension[];
  findings: ParsedFinding[];
  verdicts: ItemVerdict[];
  unverifiableClaims: string[];
  missingInformation: string[];
  notes: string;
  /** Problems with the model's own reply, recorded on the evaluation. */
  guardNotes: string[];
}

export class ModelResponseInvalid extends Error {
  readonly issues: { path: string; message: string }[];
  constructor(issues: { path: string; message: string }[]) {
    super(`The evaluator returned a response that did not validate: ${issues.map((i) => i.path).join(", ")}`);
    this.name = "ModelResponseInvalid";
    this.issues = issues;
  }
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/**
 * @param requested the dimensions the model was asked for. Anything else it
 *        returns is dropped, so an unmeasurable dimension cannot acquire a
 *        score by the model volunteering one.
 * @param items     ordinals that exist, so a finding cannot point at output 7
 *        when three were supplied.
 * @param references the only citations that may be claimed.
 */
export function parseModelResponse(
  raw: unknown,
  requested: readonly DimensionKey[],
  items: readonly { id: string; ordinal: number }[],
  references: readonly ReferenceInput[],
): ParsedResponse {
  const parsed = tryParse(modelResponseCheck, normaliseBooleans(raw));
  if (!parsed.ok) throw new ModelResponseInvalid(parsed.issues);

  const guardNotes: string[] = [];
  const allowed = new Set<DimensionKey>(requested);
  const byOrdinal = new Map(items.map((i) => [i.ordinal, i.id]));

  const dimensions: ParsedDimension[] = [];
  for (const d of parsed.value.dimensions) {
    if (!allowed.has(d.dimension)) {
      guardNotes.push(
        `The evaluator returned a score for "${d.dimension}", which the supplied input cannot support. It was discarded.`,
      );
      continue;
    }
    if (dimensions.some((existing) => existing.dimension === d.dimension)) {
      guardNotes.push(`The evaluator scored "${d.dimension}" more than once; the first was kept.`);
      continue;
    }
    if (d.score < 0 || d.score > 100) {
      guardNotes.push(`The evaluator returned ${d.score} for "${d.dimension}"; clamped to the 0-100 scale.`);
    }
    dimensions.push({
      dimension: d.dimension,
      score: Math.round(clamp(d.score, 0, 100) * 100) / 100,
      confidence: Math.round(clamp(d.confidence, 0, 1) * 100) / 100,
      rationale: d.rationale,
    });
  }

  // Citations are matched by exact label, then case-insensitively. Anything
  // that still does not resolve is downgraded to 'absent' and reported — the
  // single most important guard in this file.
  const byLabel = new Map(references.map((r) => [r.label, r]));
  const byLowerLabel = new Map(references.map((r) => [r.label.toLowerCase().trim(), r]));

  const findings: ParsedFinding[] = [];
  for (const f of parsed.value.findings) {
    if (!allowed.has(f.dimension)) {
      guardNotes.push(
        `The evaluator raised a finding against "${f.dimension}", which was not in scope. It was discarded.`,
      );
      continue;
    }

    const claimed = f.evidence.reference_label?.trim() ?? null;
    let evidence: ParsedEvidence;

    if (f.evidence.kind === "supplied-reference" && claimed !== null) {
      const match = byLabel.get(claimed) ?? byLowerLabel.get(claimed.toLowerCase());
      if (match) {
        evidence = { kind: "supplied-reference", referenceId: match.id, locator: claimed, note: f.evidence.note };
      } else {
        guardNotes.push(
          `The evaluator cited "${claimed}", which is not among the references supplied with this request. ` +
            `The citation was not accepted; the finding is recorded with its evidence marked unverifiable.`,
        );
        evidence = {
          kind: "absent",
          referenceId: null,
          locator: null,
          note:
            `The evaluator cited "${claimed}". No reference with that label was supplied, so the citation could ` +
            `not be verified. Harmony Verify does not search for sources, and does not treat an unresolvable ` +
            `citation as real. Original note: ${f.evidence.note || "(none)"}`,
        };
      }
    } else if (f.evidence.kind === "output-span") {
      evidence = { kind: "output-span", referenceId: null, locator: f.quote, note: f.evidence.note };
    } else {
      evidence = { kind: "absent", referenceId: null, locator: null, note: f.evidence.note };
    }

    const ordinal = f.item_ordinal;
    const itemId = ordinal !== null ? (byOrdinal.get(ordinal) ?? null) : null;
    if (ordinal !== null && itemId === null) {
      guardNotes.push(`A finding referenced output ${ordinal}, which was not submitted. The link was dropped.`);
    }

    findings.push({
      dimension: f.dimension,
      severity: f.severity as Severity,
      summary: f.summary,
      detail: f.detail,
      quote: f.quote,
      itemId,
      source: "model",
      evidence,
    });
  }

  const verdicts: ItemVerdict[] = [];
  for (const v of parsed.value.item_verdicts as { item_ordinal: number; correct: string; note: string }[]) {
    if (!byOrdinal.has(v.item_ordinal)) continue;
    if (verdicts.some((e) => e.ordinal === v.item_ordinal)) continue;
    verdicts.push({ ordinal: v.item_ordinal, correct: v.correct === "true", note: v.note });
  }

  return {
    dimensions,
    findings,
    verdicts,
    unverifiableClaims: parsed.value.unverifiable_claims,
    missingInformation: parsed.value.missing_information,
    notes: parsed.value.notes,
    guardNotes,
  };
}

/** The validator has no boolean-or-string union, and models return both.
 *  Normalising here keeps that quirk out of the schema. */
function normaliseBooleans(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const src = raw as Record<string, unknown>;
  const verdicts = src["item_verdicts"];
  if (!Array.isArray(verdicts)) return raw;
  return {
    ...src,
    item_verdicts: verdicts.map((v) => {
      if (typeof v !== "object" || v === null) return v;
      const o = v as Record<string, unknown>;
      return { ...o, correct: String(o["correct"] === true || o["correct"] === "true") };
    }),
  };
}
