/**
 * Adam's domain types.
 *
 * The thing to understand about this product is that honest detection and
 * confident detection are different businesses. Almost nothing in a pixel
 * reliably survives re-encoding, so the signals worth building on first are
 * the ones that are *declared*: provenance manifests, generator metadata, and
 * the IPTC digital source type that the major generators now write. Those are
 * verifiable facts about a file rather than a model's opinion of it.
 *
 * A signal here therefore always carries where it was read from. A verdict is
 * assembled from signals; it is never asserted directly.
 */

/** What Adam was asked to look at. */
export type ContentKind = "image" | "video" | "audio" | "statement";

/**
 * The four outcomes, and the only four. Each says what the evidence supports,
 * never what the content "is".
 */
export const OUTCOMES = [
  "evidence-of-generation",
  "possible-indicators",
  "no-indicators-found",
  "insufficient-evidence",
] as const;

export type Outcome = (typeof OUTCOMES)[number];

/** How much weight one signal carries on its own. */
export const SIGNAL_STRENGTHS = ["conclusive", "strong", "weak", "informational"] as const;

export type SignalStrength = (typeof SIGNAL_STRENGTHS)[number];

/**
 * A single observation. `locator` says where in the file it was read so a
 * reader can check it themselves, which is the whole point of the product.
 */
export interface Signal {
  /** Stable id, so a result can be explained and compared across versions. */
  readonly code: string;
  readonly strength: SignalStrength;
  /** One sentence, for a person. */
  readonly summary: string;
  /** Where this was read from: "JPEG APP11 segment at offset 2", etc. */
  readonly locator: string;
  /** The raw value observed, where printing it is safe and useful. */
  readonly observed?: string;
  /**
   * Whether this points toward generation/manipulation, away from it, or
   * neither. Absence of a signal is not evidence of authenticity, so
   * "reassuring" never on its own produces a clean verdict.
   */
  readonly direction: "toward" | "away" | "neutral";
}

/** A check Adam could not perform, and why. Reported, never silently dropped. */
export interface NotChecked {
  readonly check: string;
  readonly reason: string;
}

/**
 * How much weight the verdict carries, and the reasoning behind that.
 *
 * A word, never a percentage: a number would imply a measured error rate
 * across a labelled corpus, and none has been run. `basis` carries the
 * reasoning so a reader can argue with it.
 */
export interface Confidence {
  readonly level: "high" | "moderate" | "low" | "none";
  readonly basis: string;
}

export interface VerificationResult {
  readonly kind: ContentKind;
  readonly outcome: Outcome;
  readonly confidence: Confidence;
  /** One paragraph a non-expert can act on. Assembled, not written by a model. */
  readonly summary: string;
  readonly signals: readonly Signal[];
  readonly notChecked: readonly NotChecked[];
  /** What this result does not establish. Always populated. */
  readonly limits: readonly string[];
  readonly detectorVersion: string;
}

/** Raised when a submission is not something Adam can read at all. */
export class UnsupportedContent extends Error {
  readonly detected: string;
  constructor(detected: string, supported: readonly string[]) {
    super(
      `Adam cannot read this file. It looks like ${detected}, and the formats it can ` +
        `currently parse are ${supported.join(", ")}.`,
    );
    this.name = "UnsupportedContent";
    this.detected = detected;
  }
}

export const DETECTOR_VERSION = "adam.provenance@1.0.0";

/** An image whose picture was examined too. Names the model that examined it. */
export const imageDetectorVersion = (modelId: string): string => `adam.image@2.0.0+${modelId}`;
