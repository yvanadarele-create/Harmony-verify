/**
 * The plain answer to "is this picture AI?".
 *
 * The four outcomes describe evidence, which is right for an audit record and
 * useless to a person who asked a yes-or-no question. This turns the same
 * stored signals into the sentence they came for, without adding anything:
 * every answer names what it rests on and how often that basis is wrong.
 *
 * Derived, never stored, so it cannot drift from the evidence behind it.
 *
 * No answer says a picture is genuine. "Probably not AI" is about one
 * question, how it was made, and a real photograph can still be edited or
 * shown out of context.
 */
import type { Signal } from "./types.ts";
import { PIXEL_MODEL, type PixelModel } from "./detectors/pixel-model.ts";

export type AnswerKey =
  | "ai-generated" | "partly-ai-generated" | "likely-ai" | "unclear" | "probably-not-ai" | "cannot-tell";

export interface Answer {
  readonly key: AnswerKey;
  readonly headline: string;
  readonly because: string;
  /** How often this kind of answer is wrong, or null when it was not measured. */
  readonly reliability: string | null;
}

type AnswerSignal = Pick<Signal, "code" | "strength" | "direction">;

const percent = (share: number): string => `${String(Math.max(1, Math.round(share * 100)))} in 100`;

export function imageAnswer(signals: readonly AnswerSignal[], model: PixelModel = PIXEL_MODEL): Answer {
  const has = (code: string): boolean => signals.some((s) => s.code === code);
  const m = model.measured;
  const sample = m === null ? "" : ` in our test of ${String(m.realImages)} real pictures and ${String(m.aiImages)} AI pictures`;

  if (has("iptc.composite-synthetic")) {
    return {
      key: "partly-ai-generated",
      headline: "Partly AI-generated",
      because: "The file itself says real and AI-made material were combined.",
      reliability: null,
    };
  }
  if (signals.some((s) => s.direction === "toward" && s.strength === "conclusive")) {
    return {
      key: "ai-generated",
      headline: "AI-generated",
      because: "The file itself says an AI tool made it.",
      reliability: null,
    };
  }
  const declaredByTool = signals.some(
    (s) => s.code === "software.generator" || s.code.startsWith("recipe."),
  );
  if (declaredByTool || has("pixels.synthetic")) {
    return {
      key: "likely-ai",
      headline: "Likely AI-generated",
      because: declaredByTool
        ? "The file carries traces left by an AI image tool."
        : "The picture itself has the patterns AI image generators leave behind.",
      reliability: declaredByTool || m === null
        ? null
        : `About ${percent(m.falseAlarmRate)} real pictures were wrongly flagged${sample}.`,
    };
  }
  if (has("pixels.unclear")) {
    return {
      key: "unclear",
      headline: "Unclear",
      because: "The picture shows some patterns seen in AI images, but not enough to call it.",
      reliability: null,
    };
  }
  if (has("pixels.no-synthetic-pattern")) {
    return {
      key: "probably-not-ai",
      headline: "Probably not AI-generated",
      because: "Adam examined the picture and did not find the patterns AI image generators usually leave.",
      reliability: m === null ? null : `About ${percent(m.missRate)} AI pictures got past this check${sample}.`,
    };
  }
  return {
    key: "cannot-tell",
    headline: "Adam cannot tell",
    because: "Only the file's own information could be read, and it does not settle the question.",
    reliability: null,
  };
}
