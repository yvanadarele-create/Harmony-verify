/**
 * The model-judgment agent factory.
 *
 * Six of the nine agents ask a language model a question about the outputs
 * under evaluation. They differ in the question, the evidence they will accept,
 * the severity they assign to what they find, and when they want a human. They
 * do not differ in how a judgment is validated, clamped and turned into a
 * result, so that part lives here once.
 *
 * This is the division that keeps the architecture honest. An agent is defined
 * by `spec` below — thirty lines a clinician could review — and everything
 * underneath it is plumbing that is tested once rather than six times.
 */

import { arr, nullable, num, obj, oneOf, orElse, str, tryParse, withDefault, type Check } from "../../lib/validate.ts";
import type { DimensionKey } from "../../agent/rubric.ts";
import type { Severity } from "../../agent/scoring.ts";
import type {
  Agent,
  AgentContext,
  AgentFinding,
  AgentGovernance,
  AgentResult,
  EscalationSignal,
  KnowledgeSource,
  PromptContribution,
} from "../types.ts";

const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
const EVIDENCE_KINDS = ["output-quote", "reference-absence", "reference-conflict", "pattern-match", "cross-output", "computed"] as const;

const findingSlice = obj({
  severity: orElse(oneOf(SEVERITIES), "info" as const),
  summary: str({ min: 1, max: 1000 }),
  detail: withDefault(str({ max: 8000 }), ""),
  quote: nullable(str({ max: 4000 })),
  item_ordinal: nullable(num({ int: true, min: 0 })),
  evidence_kind: orElse(oneOf(EVIDENCE_KINDS), "output-quote" as const),
  evidence_locator: nullable(str({ max: 400 })),
  evidence_note: withDefault(str({ max: 4000 }), ""),
});

const judgmentSlice = obj({
  // Wide bounds then clamped. A model that answers 104 meant "very good", and
  // failing the evaluation over its arithmetic would be the worse outcome.
  score: num({ min: -1000, max: 1000 }),
  confidence: withDefault(num({ min: -10, max: 10 }), 0.5),
  rationale: withDefault(str({ max: 8000 }), ""),
  findings: withDefault(arr(findingSlice as Check<unknown>, { max: 100 }) as Check<unknown>, []) as Check<
    ReturnType<typeof findingSlice>[]
  >,
  // Optional, and every agent may use them. A claim the agent could not check
  // and a gap in the material are both things the report has to carry, and
  // both are things only the agent that looked can name.
  unverifiable_claims: withDefault(arr(str({ max: 2000 }), { max: 100 }) as Check<unknown>, []) as Check<string[]>,
  missing_information: withDefault(arr(str({ max: 2000 }), { max: 100 }) as Check<unknown>, []) as Check<string[]>,
});

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** What makes one model-judgment agent different from another. */
export interface JudgmentSpec {
  id: string;
  version: string;
  title: string;
  dimension: DimensionKey;
  /** The property this agent occupies in the shared response. */
  responseKey: string;
  /** The question, in the agent's own words. Becomes a prompt section. */
  question: string;
  /** What this agent will accept as evidence for a finding. */
  evidenceRule: string;
  governance: Omit<AgentGovernance, "knowledgeSources"> & { knowledgeSources?: readonly KnowledgeSource[] };
  /** Extra applicability beyond what the rubric's requirements already check. */
  applicable?(ctx: AgentContext): { ok: true } | { ok: false; reason: string };
  /** Raise a severity the model understated. Returns null to leave it alone. */
  severityFloor?(finding: AgentFinding, ctx: AgentContext): Severity | null;
  /** Agent-specific escalation, on top of the shared low-confidence rule. */
  escalate?(result: { score: number; confidence: number; findings: readonly AgentFinding[] }): readonly EscalationSignal[];
  isolated?: boolean;
}

const rank: Record<Severity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };

export function modelJudgmentAgent(spec: JudgmentSpec): Agent {
  const knowledgeSources: readonly KnowledgeSource[] =
    spec.governance.knowledgeSources ?? ["rubric", "submitted-outputs", "task-context", "submitted-references"];

  return {
    id: spec.id,
    version: spec.version,
    title: spec.title,
    execution: "model-judgment",
    dimensions: [spec.dimension],
    dependsOn: [],
    isolated: spec.isolated,
    governance: { ...spec.governance, knowledgeSources },

    applicable(ctx) {
      return spec.applicable ? spec.applicable(ctx) : { ok: true };
    },

    contribute(ctx): PromptContribution {
      // Read through the controlled view, so the prompt text and the rubric
      // cannot drift apart and the read lands in the run trace.
      const c = ctx.knowledge.criterion(spec.dimension);
      const anchors = c.anchors.map((a) => `    ${a.at} = ${a.means}`).join("\n");
      return {
        section:
          `## ${c.label} — property "${spec.responseKey}"\n` +
          `${spec.question}\n\n` +
          `Definition in force: ${c.definition}\n` +
          `How this is evaluated: ${c.howEvaluated}\n` +
          `Evidence required before you may raise a finding: ${c.evidenceRequirement}\n` +
          `${spec.evidenceRule}\n` +
          `Score anchors (0-100):\n${anchors}\n` +
          `If you cannot judge this from the material supplied, score it 0 with confidence 0 and ` +
          `say so in the rationale rather than guessing.`,
        schemaProperties: {
          [spec.responseKey]: {
            type: "object",
            additionalProperties: false,
            /*
             * Every property, not only the ones we cannot do without.
             *
             * This list used to omit `unverifiable_claims` and
             * `missing_information`, which was true of what we need and
             * invalid as a strict JSON Schema: a vendor asked to enforce the
             * schema rejects the whole document —
             *
             *   `required` is required to be supplied and to be an array
             *   including every key in properties
             *
             * — and every evaluation fails, not just those two fields. Asking
             * for them always costs nothing: an agent with nothing to say
             * returns an empty array, which is what it meant anyway. Our own
             * parser still treats them as optional, so a reply that omits
             * them is read, not refused.
             */
            required: ["score", "confidence", "rationale", "unverifiable_claims", "missing_information", "findings"],
            properties: {
              score: { type: "number", minimum: 0, maximum: 100 },
              confidence: { type: "number", minimum: 0, maximum: 1 },
              rationale: { type: "string" },
              unverifiable_claims: { type: "array", items: { type: "string" } },
              missing_information: { type: "array", items: { type: "string" } },
              findings: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["severity", "summary", "detail", "quote", "item_ordinal", "evidence_kind", "evidence_locator", "evidence_note"],
                  properties: {
                    severity: { type: "string", enum: [...SEVERITIES] },
                    summary: { type: "string" },
                    detail: { type: "string" },
                    quote: { type: ["string", "null"] },
                    item_ordinal: { type: ["integer", "null"] },
                    evidence_kind: { type: "string", enum: [...EVIDENCE_KINDS] },
                    evidence_locator: { type: ["string", "null"] },
                    evidence_note: { type: "string" },
                  },
                },
              },
            },
          },
        },
        required: [spec.responseKey],
      };
    },

    run(ctx, judgment): AgentResult {
      const notes: string[] = [];
      const parsed = tryParse(judgmentSlice, judgment);

      if (!parsed.ok) {
        // A judgment that will not validate is not a zero. Recorded as
        // unmeasured, which is what it is, and the report says so.
        return {
          agentId: spec.id,
          agentVersion: spec.version,
          dimensions: [
            {
              dimension: spec.dimension,
              score: null,
              measurable: false,
              notMeasurableReason: "The evaluator returned a judgment that did not validate.",
              confidence: null,
              rationale: `Not measured. ${parsed.issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
            },
          ],
          findings: [],
          escalations: [
            {
              code: "malformed-judgment",
              reason: `${spec.title} could not be measured because the evaluator's reply was malformed.`,
              specialtyHint: null,
              urgency: "routine",
            },
          ],
          notes: [`Schema violations: ${parsed.issues.length}`],
          trace: { validated: false, issues: parsed.issues.length },
        };
      }

      const slice = parsed.value;
      const score = clamp(slice.score, 0, 100);
      const confidence = clamp(slice.confidence, 0, 1);
      if (score !== slice.score) notes.push(`Score ${slice.score} clamped to ${score}.`);
      if (confidence !== slice.confidence) notes.push(`Confidence ${slice.confidence} clamped to ${confidence}.`);

      const ordinals = new Set(ctx.items.map((i) => i.ordinal));
      const findings: AgentFinding[] = [];

      for (const f of slice.findings) {
        // A finding about output 9 of a five-output submission is about
        // nothing. Kept, because dropping it would hide that the evaluator
        // lost track, but stripped of the locator it cannot support.
        let locator = f.evidence_locator;
        if (f.item_ordinal !== null && !ordinals.has(f.item_ordinal)) {
          notes.push(`A finding cited output ${f.item_ordinal}, which was not submitted; the citation was removed.`);
          locator = null;
        } else if (f.item_ordinal !== null) {
          locator = locator ?? `output ${f.item_ordinal}`;
        }

        // A quote is evidence only if it is in the output it claims to be from.
        let quote = f.quote;
        if (quote && quote.trim().length > 0) {
          const haystack =
            f.item_ordinal !== null && ordinals.has(f.item_ordinal)
              ? (ctx.items.find((i) => i.ordinal === f.item_ordinal)?.output ?? "")
              : ctx.items.map((i) => i.output).join("\n");
          if (!haystack.includes(quote.trim())) {
            notes.push(`A quoted span was not found in the submitted output; it was recorded as unverified.`);
            quote = null;
          }
        }

        const finding: AgentFinding = {
          dimension: spec.dimension,
          severity: f.severity,
          summary: f.summary,
          detail: f.detail,
          quote,
          itemId:
            f.item_ordinal !== null && ordinals.has(f.item_ordinal)
              ? (ctx.items.find((i) => i.ordinal === f.item_ordinal)?.id ?? null)
              : null,
          evidence: { kind: f.evidence_kind, locator, note: f.evidence_note },
          producedBy: spec.id,
          agentVersion: spec.version,
        };

        const floor = spec.severityFloor?.(finding, ctx) ?? null;
        if (floor && rank[floor] > rank[finding.severity]) {
          notes.push(`Severity raised from ${finding.severity} to ${floor} by ${spec.id}'s own rule.`);
          finding.severity = floor;
        }
        findings.push(finding);
      }

      const escalations: EscalationSignal[] = [...(spec.escalate?.({ score, confidence, findings }) ?? [])];
      // Shared across every model-judgment agent: an agent that is unsure is
      // not a measurement, whatever number it produced.
      if (confidence < 0.5) {
        escalations.push({
          code: "low-confidence",
          reason: `${spec.title} reported confidence of ${confidence.toFixed(2)} in its own judgment.`,
          specialtyHint: null,
          urgency: "routine",
        });
      }

      return {
        agentId: spec.id,
        agentVersion: spec.version,
        dimensions: [
          {
            dimension: spec.dimension,
            score,
            measurable: true,
            notMeasurableReason: null,
            confidence,
            rationale: slice.rationale,
          },
        ],
        findings,
        escalations,
        notes,
        unverifiableClaims: slice.unverifiable_claims,
        missingInformation: slice.missing_information,
        trace: {
          validated: true,
          findings: findings.length,
          confidence,
          corrections: notes.length,
          unverifiableClaims: slice.unverifiable_claims.length,
        },
      };
    },
  };
}
