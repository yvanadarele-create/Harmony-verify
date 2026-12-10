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
import {
  DETECTOR_VERSION,
  type Confidence,
  type ContentKind,
  type Outcome,
  type Signal,
  type SignalStrength,
  type VerificationResult,
} from "./types.ts";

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

/**
 * How much weight the verdict can carry, and why.
 *
 * Deliberately a word and not a percentage. A percentage would imply a
 * measured error rate across a labelled corpus, and no such corpus has been
 * run against this detector — quoting "87% confident" would be inventing the
 * one number a reader would most rely on.
 *
 * It is a function of the signals, so the same file always produces the same
 * confidence, and `basis` says in one sentence what produced it so a reader
 * can disagree with the reasoning rather than only with the word.
 *
 * Note the asymmetry, which is the point: a conclusive marker gives high
 * confidence that something WAS generated, but finding nothing never gives
 * high confidence that it was not. Absence of a marker is not evidence of
 * authenticity, and the confidence has to reflect that or it would quietly
 * turn a silence into a reassurance.
 */
export function confidenceFor(
  outcome: Outcome,
  signals: readonly { readonly direction: Signal["direction"]; readonly strength: SignalStrength }[],
): Confidence {
  const toward = signals.filter((s) => s.direction === "toward");

  if (outcome === "evidence-of-generation") {
    const conclusive = toward.filter((s) => s.strength === "conclusive").length;
    if (conclusive > 0) {
      return {
        level: "high",
        basis:
          `${conclusive} marker(s) in the file state outright that a machine produced it. ` +
          "That is a declaration read from the file, not an inference about the pixels.",
      };
    }
    return {
      level: "moderate",
      basis:
        `${toward.length} indicator(s) point toward generation without any of them being ` +
        "conclusive on its own.",
    };
  }

  if (outcome === "possible-indicators") {
    return {
      level: "low",
      basis:
        "Only weak indicators were found. They are consistent with generation and also with " +
        "ordinary editing, so they do not separate the two.",
    };
  }

  if (outcome === "no-indicators-found") {
    return {
      // Never higher than low. The checks read what the file declares about
      // itself, and a re-encoded or screenshotted file declares nothing, so
      // finding nothing is weak evidence of anything at all.
      level: "low",
      basis:
        `${signals.length} check(s) ran and none pointed toward generation — which is weak ` +
        "evidence, for the reason given above.",
    };
  }

  return {
    level: "none",
    basis: "Nothing could be read from the file, so there is no basis for any confidence.",
  };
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
      confidence: confidenceFor("insufficient-evidence", []),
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
    confidence: confidenceFor(outcome, reading.signals),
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
    confidence: confidenceFor("insufficient-evidence", []),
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
