/**
 * What Adam checks, why, and what it cannot establish.
 *
 * The product's first version answered one question — "does this file declare
 * that a machine made it?" — and reported a single outcome. That is a
 * detector. Verification is a different thing: it asks whether a claim is
 * supported, whether a source is credible, whether content has been altered,
 * and what remains unknown. Those are separate questions with separate
 * answers, and collapsing them into one number is the failure mode this
 * module exists to prevent.
 *
 * THREE RULES ARE ENFORCED BY THE TYPES, not by convention.
 *
 * 1. THERE IS NO UNIVERSAL SCORE. A framework produces an evidence
 *    assessment, an authenticity assessment and a synthetic-origin finding,
 *    and they are different fields. "Probably genuine" and "well supported"
 *    are not the same claim and must never average with each other.
 *
 * 2. A MISSING SIGNAL IS NOT A FINDING AGAINST THE CONTENT. Every criterion
 *    declares what evidence it needs; without it the criterion is
 *    `not-assessable`, which contributes nothing in either direction. Social
 *    platforms strip metadata from every image they serve, and an absence
 *    that common cannot be allowed to read as suspicion.
 *
 * 3. A CRITERION CAN VETO. Weighted averages hide one catastrophic result
 *    behind nine good ones. A criterion marked `canVeto` that comes back
 *    `failed` forces the overall classification regardless of the weights.
 */

/**
 * The three things a verification reports, kept apart.
 *
 * "Well evidenced", "unaltered" and "not machine-made" are different claims
 * with different consequences, and a customer acting on one needs to do
 * something different from a customer acting on another.
 */
export type Dimension = "support" | "authenticity" | "synthetic-origin";

/** How a criterion is actually assessed. Nothing here is aspirational. */
export type Method =
  /** Bytes are read directly: container structure, metadata records. */
  | "container-parse"
  /** A documented marker is present or absent. No inference. */
  | "declared-marker"
  /** Statistical or signal-level analysis of the content itself. */
  | "signal-analysis"
  /** A language model is asked a question about the content. */
  | "model-judgment"
  /** An external index, API or corpus is queried. */
  | "source-retrieval"
  /** A qualified person looks. */
  | "human-review";

/**
 * Whether the method behind a criterion exists yet.
 *
 * On the criterion rather than in a separate document, so the catalogue
 * cannot drift from the implementation: the API serves this field, and a
 * criterion claiming `implemented` with no `implementedBy` fails validation.
 */
export type CriterionStatus = "implemented" | "partial" | "not-built";

export interface Criterion {
  readonly key: string;
  readonly label: string;
  /** What is being asked, in one sentence a customer would understand. */
  readonly definition: string;
  /** Why a verification that skipped this would be weaker. */
  readonly whyItMatters: string;
  /** What must be available before this can be assessed at all. */
  readonly evidenceRequired: string;
  readonly method: Method;
  /**
   * Which of the three separate outputs this criterion feeds.
   *
   * The field exists so the separation is structural rather than a
   * convention someone remembers. A criterion about whether a file was
   * edited cannot contribute to whether a claim is true, because they are
   * read from different lists.
   */
  readonly contributesTo: Dimension;
  /** What this criterion cannot establish even when it runs perfectly. */
  readonly limitations: readonly string[];
  /** What a pass, a concern and a failure mean here specifically. */
  readonly scoring: {
    readonly supported: string;
    readonly concern: string;
    readonly failed: string;
  };
  /**
   * Share of this framework's weighted assessment, 0–1.
   *
   * Weights are reasons, not preferences: `weightRationale` says why this
   * criterion carries the share it does, and the framework validator refuses
   * a set that does not sum to 1.
   */
  readonly weight: number;
  readonly weightRationale: string;
  /** Conditions under which this criterion must return inconclusive. */
  readonly inconclusiveWhen: readonly string[];
  /**
   * A failure here forces the overall result regardless of the other
   * criteria. Reserved for findings that cannot be outweighed.
   */
  readonly canVeto: boolean;
  readonly status: CriterionStatus;
  /** The module that performs it. Null only when status is `not-built`. */
  readonly implementedBy: string | null;
}

/* ================================================== how a criterion lands = */

export type CriterionVerdict =
  | "supported"
  /** Something was found that weakens confidence without settling it. */
  | "concern"
  | "failed"
  /** Assessed, and the evidence does not point either way. */
  | "inconclusive"
  /** The evidence this criterion needs was not available. Not a negative. */
  | "not-assessable";

export interface CriterionResult {
  readonly criterion: string;
  readonly verdict: CriterionVerdict;
  /** One sentence for a person. */
  readonly summary: string;
  /** Ids of the evidence records that produced this. Never empty when assessed. */
  readonly evidenceIds: readonly string[];
  /** Why it could not be assessed. Required when `not-assessable`. */
  readonly notAssessableReason: string | null;
}

/* ===================================================== the classifications = */

/**
 * How well the available evidence supports the claim.
 *
 * Deliberately says nothing about authenticity or about who made the
 * content. A genuine photograph can illustrate a false claim; a synthetic
 * image can illustrate a true one.
 */
export type SupportClassification =
  | "supported-by-available-evidence"
  | "mostly-supported"
  | "partially-supported"
  | "contradicted-by-available-evidence"
  | "insufficient-evidence"
  | "inconclusive";

/** Whether the artefact itself appears intact and in its original context. */
export type AuthenticityClassification =
  | "no-authenticity-concerns-identified"
  | "authenticity-concerns-identified"
  | "insufficient-evidence"
  | "inconclusive";

/**
 * Whether a machine produced it. A SEPARATE finding, always.
 *
 * It is reported beside the other two and never folded into them, because a
 * customer acting on "this is AI-generated" and a customer acting on "this
 * claim is unsupported" need to do different things.
 */
export type SyntheticOriginFinding =
  | "evidence-consistent-with-synthetic-generation"
  | "possible-synthetic-generation"
  | "no-significant-synthetic-indicators-detected"
  | "inconclusive";

/* ============================================================ frameworks = */

export type Modality = "statement" | "image" | "audio" | "video";

export interface Framework {
  readonly key: Modality;
  readonly version: number;
  readonly title: string;
  /** What a verification under this framework does and does not attempt. */
  readonly scope: string;
  readonly criteria: readonly Criterion[];
  /**
   * Things this framework will never claim, whatever the evidence.
   *
   * Published to the customer with every result. These are product
   * commitments, not disclaimers: "Adam can make mistakes" tells a customer
   * nothing, whereas "Adam does not identify a speaker from their voice"
   * tells them exactly which question to take elsewhere.
   */
  readonly neverClaims: readonly string[];
}

/* =========================================================== validation == */

export class FrameworkInvalid extends Error {
  readonly problems: readonly string[];
  constructor(key: string, problems: readonly string[]) {
    super(`Framework "${key}" is not valid: ${problems.join("; ")}`);
    this.name = "FrameworkInvalid";
    this.problems = problems;
  }
}

/**
 * Checks a framework against the rules this module exists to enforce.
 *
 * Run at module load, so a framework that violates one of them cannot ship:
 * the process fails to start rather than serving a catalogue that is wrong
 * about itself.
 */
export function validateFramework(f: Framework): void {
  const problems: string[] = [];

  if (f.criteria.length === 0) problems.push("it has no criteria");

  const keys = new Set<string>();
  for (const c of f.criteria) {
    if (keys.has(c.key)) problems.push(`duplicate criterion key "${c.key}"`);
    keys.add(c.key);

    if (c.weight < 0 || c.weight > 1) problems.push(`"${c.key}" has weight ${String(c.weight)}, outside 0–1`);
    if (c.weightRationale.trim() === "") problems.push(`"${c.key}" has a weight with no stated reason`);
    // A criterion that cannot say what it fails to establish has not been
    // thought through, and its limitations are published to customers.
    if (c.limitations.length === 0) problems.push(`"${c.key}" declares no limitations`);
    if (c.inconclusiveWhen.length === 0) problems.push(`"${c.key}" declares no inconclusive conditions`);
    if (c.status !== "not-built" && c.implementedBy === null) {
      problems.push(`"${c.key}" claims status "${c.status}" but names no implementation`);
    }
    if (c.status === "not-built" && c.implementedBy !== null) {
      problems.push(`"${c.key}" is not built but names an implementation`);
    }
  }

  // Floating point: weights are authored as two-decimal figures, so a
  // tolerance of half a thousandth is generous and still catches a set that
  // genuinely does not add up.
  const total = f.criteria.reduce((n, c) => n + c.weight, 0);
  if (Math.abs(total - 1) > 0.0005) {
    problems.push(`weights sum to ${total.toFixed(4)}, not 1`);
  }

  if (f.neverClaims.length === 0) {
    problems.push("it states nothing it will never claim, which every verification product must");
  }

  if (problems.length > 0) throw new FrameworkInvalid(f.key, problems);
}
