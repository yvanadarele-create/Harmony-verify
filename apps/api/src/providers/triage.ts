import type { AiProvider, AiSuggestion } from "@harmony/ai-engine";
import { LEVELS, SPECIALTIES, type Complexity, type RiskLevel, type Specialty } from "@harmony/shared";
import { arr, num, nullable, obj, orElse, str, tryParse, withDefault } from "../lib/validate.ts";
import type { CompletionProvider } from "./types.ts";

/**
 * One vendor adapter, two ports.
 *
 * `@harmony/ai-engine` already defines `AiProvider` for verification triage,
 * with rules that predate this service: rules run first and always produce a
 * usable analysis, and the model may only adjust it. Nothing about that should
 * change — but there is no reason for the platform to configure a vendor twice.
 *
 * So this wraps whichever `CompletionProvider` the API is configured with and
 * presents it through that existing port. `refineAnalysis` then keeps its own
 * guarantees — the 0.8 acceptance threshold, the hard timeout, the rule that a
 * model may raise risk but never lower it — and the verification engine does
 * not learn that an HTTP service exists.
 */

const SPECIALTY_VALUES = SPECIALTIES as readonly string[];
const LEVEL_VALUES = LEVELS as readonly string[];

const suggestionCheck = obj({
  // orElse rather than a strict enum: a model returning an unrecognised
  // specialty should leave the field unset, not fail triage altogether.
  specialty: orElse(nullable(str({ max: 40 })), null),
  complexity: orElse(nullable(str({ max: 20 })), null),
  risk: orElse(nullable(str({ max: 20 })), null),
  // Required, not defaulted. refineAnalysis gates entirely on confidence, so
  // a reply without one cannot be acted on — treating it as 0 by default would
  // hide a broken provider behind a plausible-looking "no change" result.
  confidence: num({ min: 0, max: 1 }),
  notes: withDefault(str({ max: 2000 }), ""),
  matched: withDefault(arr(str({ max: 200 }), { max: 20 }), []),
});

const SCHEMA = {
  type: "object",
  required: ["confidence"],
  properties: {
    specialty: { type: ["string", "null"], enum: [...SPECIALTIES, null] },
    complexity: { type: ["string", "null"], enum: [...LEVELS, null] },
    risk: { type: ["string", "null"], enum: [...LEVELS, null] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    notes: { type: "string" },
  },
} as const;

const SYSTEM = `You are a triage assistant for Harmony Verify.

A deterministic rules engine has already classified a verification request. Your
job is to say whether that classification looks wrong, and how confident you are.

Rules:
1. You may suggest a HIGHER complexity or risk. You may never suggest a lower one.
   Being too careful costs money; being too relaxed costs patients.
2. Leave a field out when you have nothing to add. An omitted field is a useful
   answer and a guessed one is not.
3. confidence is between 0 and 1 and must reflect your actual certainty.

Reply with a single JSON object.`;

/** Presents an evaluation-side provider through the triage port. */
export function asTriageProvider(inner: CompletionProvider, timeoutMs = 4000): AiProvider {
  return {
    name: `${inner.name}:${inner.model}`,

    async suggest(input): Promise<AiSuggestion> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const completion = await inner.complete(
          {
            system: SYSTEM,
            user:
              `## RULES ENGINE RESULT\n${JSON.stringify(
                {
                  specialty: input.baseline.specialty,
                  complexity: input.baseline.complexity,
                  risk: input.baseline.risk,
                },
                null,
                2,
              )}\n\n## REQUEST CONTENT\n${input.content.slice(0, 12_000)}`,
            schema: SCHEMA as unknown as Record<string, unknown>,
            schemaName: "TriageSuggestion",
            maxOutputTokens: 1000,
          },
          controller.signal,
        );

        const parsed = tryParse(suggestionCheck, completion.data);
        // A malformed reply becomes zero confidence rather than an exception:
        // refineAnalysis then keeps the deterministic result, which is exactly
        // what should happen when the model is not making sense.
        if (!parsed.ok) return { confidence: 0, notes: "The provider returned an unusable triage suggestion." };

        const out: AiSuggestion = { confidence: parsed.value.confidence };
        if (parsed.value.specialty && SPECIALTY_VALUES.includes(parsed.value.specialty)) {
          out.specialty = parsed.value.specialty as Specialty;
        }
        if (parsed.value.complexity && LEVEL_VALUES.includes(parsed.value.complexity)) {
          out.complexity = parsed.value.complexity as Complexity;
        }
        if (parsed.value.risk && LEVEL_VALUES.includes(parsed.value.risk)) {
          out.risk = parsed.value.risk as RiskLevel;
        }
        if (parsed.value.notes) out.notes = parsed.value.notes;
        return out;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
