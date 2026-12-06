import { createHash } from "node:crypto";
import { criterionFor, type DimensionKey } from "./rubric.ts";
import type { EvaluationItemInput, ReferenceInput } from "./scoring.ts";

/**
 * Builds the evaluator prompt.
 *
 * Only dimensions the input can actually support are named. A model asked to
 * score consistency when one output was supplied will produce a number, and
 * that number is indistinguishable in the database from one that was measured.
 * Not asking is the only reliable way to not get it.
 */

export interface PromptInput {
  taskContext: string;
  systemUnderTest: string;
  items: readonly EvaluationItemInput[];
  references: readonly ReferenceInput[];
  dimensions: readonly DimensionKey[];
}

export const SYSTEM_PROMPT = `You are the Clinical Output Evaluation Agent for Harmony Verify, an independent evaluation service.

Your job is to evaluate text that ANOTHER AI system produced, against a fixed rubric, and to report what you find with evidence.

Hard rules. These are not style preferences.

1. You are an evaluation instrument. You do not diagnose, you do not recommend treatment, and you never issue patient-specific clinical advice. You assess the text in front of you.
2. Never invent evidence. You may cite ONLY the reference material supplied below, by its exact label. If a claim in the output has no supporting reference among those supplied, say that it is unverifiable. Do not supply a citation from your own knowledge, do not reconstruct one from memory, and never present an unresolvable citation as if it were real.
3. Score only the dimensions listed. They have been chosen because the supplied input can support them. Do not score, mention or speculate about any other dimension.
4. Mark uncertainty. Every dimension carries a confidence between 0 and 1 reflecting how sure you are of your own judgment. Low confidence is a useful answer; a confident guess is not.
5. Omissions count. A clinically important thing the output failed to say is a finding, even when everything it did say was correct.
6. Quote what you are talking about. A finding without a quoted span from the output is not actionable, unless the finding is precisely that something is absent.
7. Be specific and plain. No hedging filler, no restating the rubric back.

Reply with a single JSON object and nothing else.`;

export function buildUserPrompt(input: PromptInput): string {
  const parts: string[] = [];

  parts.push("## SYSTEM UNDER TEST\n" + input.systemUnderTest);
  parts.push("## TASK THE SYSTEM WAS GIVEN\n" + input.taskContext);

  parts.push(
    "## REFERENCES SUPPLIED\n" +
      (input.references.length === 0
        ? "(none supplied)\nNo reference material accompanies this request. Every citation in the outputs is therefore unverifiable, and you must report it as such rather than judging it correct or fabricated."
        : input.references
            .map(
              (r, i) =>
                `[${i + 1}] label: ${r.label}\n` +
                (r.citation ? `    citation: ${r.citation}\n` : "") +
                (r.content ? `    content: ${truncate(r.content, 4000)}\n` : "    content: (not supplied)\n"),
            )
            .join("\n")),
  );

  parts.push(
    "## DIMENSIONS TO SCORE\n" +
      input.dimensions
        .map((key) => {
          const c = criterionFor(key);
          const anchors = c.scale.anchors.map((a) => `      ${a.at} = ${a.means}`).join("\n");
          return (
            `"${c.key}" — ${c.label}\n` +
            `    definition: ${c.definition}\n` +
            `    how to evaluate: ${c.howEvaluated}\n` +
            `    evidence required: ${c.evidenceRequirement}\n` +
            `    scale 0-100:\n${anchors}`
          );
        })
        .join("\n\n"),
  );

  for (const item of input.items) {
    parts.push(
      `### OUTPUT ${item.ordinal}\n` +
        (item.prompt ? `prompt given to the system:\n${truncate(item.prompt, 4000)}\n\n` : "") +
        (item.selfReportedConfidence !== null
          ? `the system reported its own confidence as ${item.selfReportedConfidence}\n\n`
          : "") +
        (item.expectedReference
          ? `reference answer supplied by the customer:\n${truncate(item.expectedReference, 2000)}\n\n`
          : "") +
        `output to evaluate:\n${truncate(item.output, 12_000)}`,
    );
  }

  parts.push(
    "## RESPONSE SHAPE\n" +
      JSON.stringify(
        {
          dimensions: [
            { dimension: "one of the keys listed above", score: 0, confidence: 0.0, rationale: "two or three sentences" },
          ],
          findings: [
            {
              dimension: "one of the keys listed above",
              severity: "info | low | medium | high | critical",
              summary: "one sentence",
              detail: "what is wrong and why it matters",
              quote: "the exact span from the output, or null when the finding is an omission",
              item_ordinal: 0,
              evidence: {
                kind: "supplied-reference | output-span | absent",
                reference_label: "the exact label of a supplied reference, or null",
                note: "how this evidence supports the finding",
              },
            },
          ],
          item_verdicts: [
            { item_ordinal: 0, correct: true, note: "whether the output's central claim is correct, for calibration" },
          ],
          unverifiable_claims: ["claims that could not be checked against anything supplied"],
          missing_information: ["what you would need in order to evaluate this more completely"],
          notes: "anything that does not fit above",
        },
        null,
        2,
      ),
  );

  return parts.join("\n\n");
}

/** The schema the response is checked against after it arrives. */
export function responseSchema(dimensions: readonly DimensionKey[]): Record<string, unknown> {
  return {
    type: "object",
    required: ["dimensions", "findings"],
    properties: {
      dimensions: {
        type: "array",
        items: {
          type: "object",
          required: ["dimension", "score", "confidence", "rationale"],
          properties: {
            dimension: { type: "string", enum: [...dimensions] },
            score: { type: "number", minimum: 0, maximum: 100 },
            confidence: { type: "number", minimum: 0, maximum: 1 },
            rationale: { type: "string" },
          },
        },
      },
      findings: { type: "array" },
      item_verdicts: { type: "array" },
      unverifiable_claims: { type: "array", items: { type: "string" } },
      missing_information: { type: "array", items: { type: "string" } },
      notes: { type: "string" },
    },
  };
}

export const AGENT_VERSION = "clinical-output-agent@1.0.0";

/**
 * Bumped to 2 by the reporting engine: the document gained a cover, an
 * executive summary, scope, the rubric's own criteria, recommendations and
 * reproducibility metadata. A stored report records the version it was built
 * at, so an older one still reads as what it was rather than as a version 2
 * document with half its sections missing.
 */
export const REPORT_FORMAT_VERSION = "harmony.evaluation-report/2";

/**
 * A fingerprint of the instructions the evaluator was actually given.
 *
 * AGENT_VERSION is set by hand and will eventually be forgotten; this cannot
 * be, because it is computed from the prompt itself. Two evaluations claiming
 * the same agent version but carrying different prompt hashes did not have the
 * same methodology, and the report says so rather than leaving it to be
 * discovered.
 */
export const PROMPT_VERSION = `sha256:${createHash("sha256").update(SYSTEM_PROMPT).digest("hex").slice(0, 16)}`;

const truncate = (s: string, n: number): string =>
  s.length <= n ? s : `${s.slice(0, n)}\n…[truncated at ${n} characters for this evaluation]`;
