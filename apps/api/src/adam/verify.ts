/**
 * Signals in, one of four outcomes out.
 *
 * The rule that matters is the asymmetry. A declared generation marker is
 * conclusive, because the producer wrote it. The absence of every marker is
 * nearly worthless, because a screenshot removes all of them — so there is
 * deliberately no path from "found nothing" to "this is genuine". The best
 * available outcome is "no indicators in the checks performed", and the
 * summary says which checks those were.
 *
 * Nothing here calls a model. The verdict is a function of the signals, so
 * the same file always produces the same result and the reasoning can be
 * read off the signal list rather than taken on trust.
 */

import { readProvenance } from "./detectors/provenance.ts";
import { DETECTOR_VERSION, type ContentKind, type Outcome, type Signal, type VerificationResult } from "./types.ts";

const LIMITS: readonly string[] = [
  "This does not establish who created the content.",
  "This does not establish whether what the content depicts is true.",
  "Absence of a marker is not evidence of authenticity: re-encoding, screenshotting or saving from a messaging app removes all of it.",
];

function decide(signals: readonly Signal[]): Outcome {
  const toward = signals.filter((s) => s.direction === "toward");
  if (toward.some((s) => s.strength === "conclusive")) return "evidence-of-generation";
  if (toward.some((s) => s.strength === "strong")) return "evidence-of-generation";
  if (toward.some((s) => s.strength === "weak")) return "possible-indicators";
  // Something was read, and none of it pointed anywhere.
  if (signals.length > 0) return "no-indicators-found";
  return "insufficient-evidence";
}

function describe(outcome: Outcome, signals: readonly Signal[]): string {
  const toward = signals.filter((s) => s.direction === "toward");
  switch (outcome) {
    case "evidence-of-generation": {
      const top = toward.find((s) => s.strength === "conclusive") ?? toward[0];
      return (
        `Evidence suggests this was generated or machine-edited. ${top?.summary ?? ""} ` +
        `Everything found is listed below with where it was read from, so you can check it.`
      );
    }
    case "possible-indicators":
      return (
        "Possible indicators were found, none of them conclusive. What was found is listed below. " +
        "Treat this as a reason to look further rather than as an answer."
      );
    case "no-indicators-found":
      return (
        "No indicators were found in the checks Adam performed. This is not a clean bill of health: " +
        "the checks read what the file declares about itself, and a file that has been re-encoded or " +
        "screenshotted declares nothing. It means these particular checks found nothing, no more."
      );
    case "insufficient-evidence":
      return (
        "There is not enough to work with. Adam could not read anything from this submission that " +
        "bears on the question, so it is not going to guess."
      );
  }
}

/** Verify an uploaded image. The only modality with a working detector today. */
export function verifyImage(bytes: Buffer): VerificationResult {
  const reading = readProvenance(bytes);

  if (!reading.readable) {
    return {
      kind: "image",
      outcome: "insufficient-evidence",
      summary:
        "Adam could not open this file as an image, so none of its checks ran. " +
        "JPEG, PNG and WebP are the formats it can currently read.",
      signals: [],
      notChecked: reading.notChecked,
      limits: LIMITS,
      detectorVersion: DETECTOR_VERSION,
    };
  }

  const outcome = decide(reading.signals);
  return {
    kind: "image",
    outcome,
    summary: describe(outcome, reading.signals),
    signals: reading.signals,
    notChecked: reading.notChecked,
    limits: LIMITS,
    detectorVersion: DETECTOR_VERSION,
  };
}

/**
 * The modalities with no detector yet.
 *
 * These return a result rather than throwing, because "we cannot check this
 * yet" is a legitimate answer that the product should be able to give — and
 * because returning a shaped result keeps the one place that could be tempted
 * to invent an outcome honest by construction.
 */
export function notYetSupported(kind: ContentKind, reason: string): VerificationResult {
  return {
    kind,
    outcome: "insufficient-evidence",
    summary: `Adam cannot verify ${kind} yet. ${reason}`,
    signals: [],
    notChecked: [{ check: `${kind} analysis`, reason }],
    limits: LIMITS,
    detectorVersion: DETECTOR_VERSION,
  };
}

/** Why each unbuilt modality is unbuilt. Stated once, used everywhere. */
export const MODALITY_STATUS: Readonly<Record<ContentKind, { supported: boolean; note: string }>> = {
  image: {
    supported: true,
    note: "Provenance and generator metadata are read from the file. No pixel-level model runs yet.",
  },
  video: {
    supported: false,
    note: "No video detector is integrated. Container and provenance parsing for video is not built, and no vendor is connected.",
  },
  audio: {
    supported: false,
    note: "No audio detector is integrated. Assessing synthetic speech needs a model Adam does not have, and no vendor is connected.",
  },
  statement: {
    supported: false,
    note: "Checking a claim means resolving its sources and comparing them to what is asserted. That needs a retrieval pipeline and a model, neither of which is connected.",
  },
};
