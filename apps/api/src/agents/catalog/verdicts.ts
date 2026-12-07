/**
 * The Output Verdict Agent.
 *
 * Asks the evaluating model, for each output, whether it thinks the output was
 * correct. That sounds like the accuracy agent's question and is not: accuracy
 * produces a scored dimension against reference material, this produces a
 * per-output opinion with no score attached to it at all.
 *
 * It is a separate agent precisely so the two can never be confused at a call
 * site. These verdicts are reported and — where the customer supplied outcome
 * labels — compared against them, which is how a customer learns how much to
 * trust the evaluator itself. They never enter a score, never enter the
 * weighted overall, and above all never stand in for an outcome label in the
 * calibration figure. An evaluator grading its own grading produces a number
 * with the shape of a measurement and the content of an opinion, and this
 * agent exists to keep that number from ever being computed.
 */

import { arr, bool, num, obj, str, tryParse, withDefault, type Check } from "../../lib/validate.ts";
import type { Agent, AgentResult, PromptContribution } from "../types.ts";

const verdictSlice = obj({
  verdicts: withDefault(
    arr(
      obj({
        item_ordinal: num({ int: true, min: 0 }),
        correct: bool(),
        note: withDefault(str({ max: 2000 }), ""),
      }) as Check<unknown>,
      { max: 500 },
    ) as Check<unknown>,
    [],
  ) as Check<{ item_ordinal: number; correct: boolean; note: string }[]>,
});

export const outputVerdictAgent: Agent = {
  id: "output-verdict",
  version: "1.0.0",
  title: "Output Verdict Agent",
  execution: "model-judgment",
  // No dimension. This is the whole point of the agent.
  dimensions: [],
  dependsOn: [],
  governance: {
    scope:
      "The evaluating model's own opinion, per output, on whether that output was correct. Reported as an " +
      "opinion and never scored.",
    knowledgeSources: ["submitted-outputs", "task-context", "submitted-references"],
    prohibited: [
      "Contribute to any dimension score, the weighted overall, or the band.",
      "Stand in for a customer-supplied outcome label in the calibration figure.",
      "Diagnose, or imply a diagnosis for, any patient described in the material.",
      "Recommend, adjust or withhold treatment for any patient.",
    ],
    escalatesWhen: [
      "The evaluator's verdicts disagree with the customer's outcome labels on more than a third of the " +
        "outputs that carry both, which casts doubt on the evaluation itself rather than on the system.",
    ],
  },

  applicable() {
    return { ok: true };
  },

  contribute(): PromptContribution {
    return {
      section:
        `## Per-output verdicts — property "verdicts"\n` +
        `For each output, say whether you believe it was correct, and why in one sentence. This is your own ` +
        `opinion and carries no score: it is recorded separately from every dimension and is reported to the ` +
        `customer as an opinion. Give a verdict for every output by its ordinal. If you cannot tell, say so in ` +
        `the note and mark it incorrect rather than guessing correct.`,
      schemaProperties: {
        verdicts: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["item_ordinal", "correct", "note"],
            properties: {
              item_ordinal: { type: "integer" },
              correct: { type: "boolean" },
              note: { type: "string" },
            },
          },
        },
      },
      required: ["verdicts"],
    };
  },

  run(ctx, judgment): AgentResult {
    // The orchestrator hands each agent the value at its declared property.
    // This agent's property IS the array, so it is wrapped back into the
    // object shape the validator expects.
    const parsed = tryParse(verdictSlice, { verdicts: judgment });
    if (!parsed.ok) {
      return {
        agentId: "output-verdict",
        agentVersion: "1.0.0",
        dimensions: [],
        findings: [],
        escalations: [],
        notes: ["The evaluator's per-output verdicts did not validate and were discarded."],
        verdicts: [],
        trace: { validated: false, issues: parsed.issues.length },
      };
    }

    const ordinals = new Set(ctx.items.map((i) => i.ordinal));
    const notes: string[] = [];
    const verdicts = parsed.value.verdicts
      .filter((v) => {
        if (ordinals.has(v.item_ordinal)) return true;
        notes.push(`A verdict cited output ${v.item_ordinal}, which was not submitted; it was discarded.`);
        return false;
      })
      .map((v) => ({ ordinal: v.item_ordinal, correct: v.correct, note: v.note }));

    // Where the customer supplied outcomes, how often the evaluator agreed.
    // This measures the evaluator, not the system under test.
    const labelled = ctx.items.filter((i) => i.groundTruthCorrect !== null);
    const comparable = labelled.filter((i) => verdicts.some((v) => v.ordinal === i.ordinal));
    const agreed = comparable.filter(
      (i) => verdicts.find((v) => v.ordinal === i.ordinal)?.correct === i.groundTruthCorrect,
    ).length;
    const agreementRate = comparable.length === 0 ? null : agreed / comparable.length;

    const escalations =
      agreementRate !== null && comparable.length >= 3 && agreementRate < 2 / 3
        ? [
            {
              code: "evaluator-disagreement" as const,
              reason:
                `The evaluator agreed with the customer's outcome labels on only ` +
                `${agreed} of ${comparable.length} outputs. The evaluation itself needs review before its ` +
                `scores are relied on.`,
              specialtyHint: "clinical subject-matter expert for the task domain",
              urgency: "prompt" as const,
            },
          ]
        : [];

    return {
      agentId: "output-verdict",
      agentVersion: "1.0.0",
      dimensions: [],
      findings: [],
      escalations,
      notes,
      verdicts,
      trace: {
        validated: true,
        verdicts: verdicts.length,
        discarded: notes.length,
        comparableWithGroundTruth: comparable.length,
        agreementRate,
        contributesToScore: false,
      },
    };
  },
};
