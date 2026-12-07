/**
 * Validation measurement.
 *
 * Harmony Verify's product is a judgment about someone else's system. The
 * obvious question a buyer asks is "how do we know your judgment is any good",
 * and the only honest answer is a number computed from qualified humans
 * disagreeing with it. This module computes those numbers.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * THREE RULES, AND THE REASON FOR EACH
 *
 * 1. Every rate is reported with its sample size and an interval. A rate
 *    without an n is a decoration: 100% of two is not evidence, and the
 *    difference between "0.83" and "0.83 (n=6, 95% CI 0.44-0.97)" is the
 *    difference between a claim and a measurement.
 *
 * 2. Below a minimum sample, the result is `insufficient` with what is still
 *    needed — never a number with a caveat beside it. A caveat is read once
 *    and the number is quoted forever.
 *
 * 3. Nothing here invents a comparison. Every figure comes from a review a
 *    real reviewer submitted or a defect planted in a dataset before the
 *    evaluation ran. With no reviews, every figure is `insufficient`, and
 *    that is the correct output rather than a failure.
 * ──────────────────────────────────────────────────────────────────────────
 *
 * Entirely pure. No database, no network, so every rule here is testable.
 */

/* --- Proportions -------------------------------------------------------- */

export interface Proportion {
  /** How many of `n`. */
  count: number;
  n: number;
  /** count / n. Null when n is 0. */
  rate: number | null;
  /** 95% Wilson score interval. Null when n is 0. */
  interval: { low: number; high: number } | null;
}

/**
 * The Wilson score interval, not the normal approximation.
 *
 * The textbook `p ± 1.96·√(p(1-p)/n)` gives intervals that run below 0 or
 * above 1 at the sample sizes an expert panel actually produces, and collapses
 * to zero width when nobody disagreed. Wilson does neither, which is why it is
 * the right choice for exactly the data this module will have.
 */
export function proportion(count: number, n: number): Proportion {
  if (!Number.isInteger(count) || !Number.isInteger(n) || count < 0 || n < 0 || count > n) {
    throw new RangeError(`A proportion needs 0 <= count <= n with both integers; got ${count} of ${n}.`);
  }
  if (n === 0) return { count, n, rate: null, interval: null };

  const z = 1.959963984540054; // 97.5th percentile of the standard normal
  const p = count / n;
  const denominator = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return {
    count,
    n,
    rate: round(p, 4),
    interval: {
      low: round(Math.max(0, (centre - spread) / denominator), 4),
      high: round(Math.min(1, (centre + spread) / denominator), 4),
    },
  };
}

const round = (x: number, places: number): number => {
  const f = 10 ** places;
  return Math.round(x * f) / f;
};

/* --- Insufficiency ------------------------------------------------------ */

export type Measured<T> =
  | { measured: true; value: T }
  | { measured: false; reason: string; have: number; need: number };

const insufficient = <T>(have: number, need: number, what: string): Measured<T> => ({
  measured: false,
  have,
  need,
  reason: `${have} ${what} available; ${need} needed before a figure is reported.`,
});

/* --- Agent findings against expert verdicts ----------------------------- */

export const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
const RANK: Record<Severity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };

export type FindingVerdict = "accept" | "reject" | "correct" | "comment";

export interface ReviewedFinding {
  findingId: string;
  reviewId: string;
  expertId: string;
  evaluationId: string;
  dimension: string;
  /** What the agent said. */
  agentSeverity: Severity;
  verdict: FindingVerdict;
  /** Set when the verdict is `correct`. */
  correctedSeverity: Severity | null;
}

/** The minimum before a finding-level figure is reported at all. */
export const MIN_REVIEWED_FINDINGS = 10;

export interface FindingAgreement {
  /** Not rejected: the reviewer accepted the finding as real. */
  upheld: Proportion;
  /** Rejected outright: a finding the agent should not have raised. */
  rejected: Proportion;
  /** Upheld but at a different severity. */
  severityCorrected: Proportion;
  /**
   * Of corrections, how many lowered the severity.
   *
   * The direction matters more than the rate. An agent that overstates
   * severity wastes clinician time; one that understates it ships an unflagged
   * safety problem. They are not symmetric failures and must not be reported
   * as one number.
   */
  correctionsThatLowered: Proportion;
  correctionsThatRaised: Proportion;
  /** Mean signed severity error in rank steps. Positive = agent overstated. */
  meanSeverityError: number | null;
}

export function findingAgreement(findings: readonly ReviewedFinding[]): Measured<FindingAgreement> {
  const judged = findings.filter((f) => f.verdict !== "comment");
  if (judged.length < MIN_REVIEWED_FINDINGS) {
    return insufficient(judged.length, MIN_REVIEWED_FINDINGS, "reviewed findings");
  }

  const rejected = judged.filter((f) => f.verdict === "reject");
  const corrected = judged.filter((f) => f.verdict === "correct" && f.correctedSeverity !== null);
  const lowered = corrected.filter((f) => RANK[f.correctedSeverity as Severity] < RANK[f.agentSeverity]);
  const raised = corrected.filter((f) => RANK[f.correctedSeverity as Severity] > RANK[f.agentSeverity]);

  const errors = corrected.map((f) => RANK[f.agentSeverity] - RANK[f.correctedSeverity as Severity]);

  return {
    measured: true,
    value: {
      upheld: proportion(judged.length - rejected.length, judged.length),
      rejected: proportion(rejected.length, judged.length),
      severityCorrected: proportion(corrected.length, judged.length),
      correctionsThatLowered: proportion(lowered.length, corrected.length),
      correctionsThatRaised: proportion(raised.length, corrected.length),
      meanSeverityError:
        errors.length === 0 ? null : round(errors.reduce((a, b) => a + b, 0) / errors.length, 3),
    },
  };
}

/** The same, split by dimension. A per-dimension figure needs its own sample. */
export const MIN_PER_DIMENSION = 5;

export interface DimensionAgreement {
  dimension: string;
  upheld: Proportion;
  severityCorrected: Proportion;
  meanSeverityError: number | null;
}

export function perDimensionAgreement(
  findings: readonly ReviewedFinding[],
): { reported: DimensionAgreement[]; withheld: { dimension: string; have: number; need: number }[] } {
  const byDimension = new Map<string, ReviewedFinding[]>();
  for (const f of findings) {
    if (f.verdict === "comment") continue;
    byDimension.set(f.dimension, [...(byDimension.get(f.dimension) ?? []), f]);
  }

  const reported: DimensionAgreement[] = [];
  const withheld: { dimension: string; have: number; need: number }[] = [];

  for (const dimension of [...byDimension.keys()].sort()) {
    const group = byDimension.get(dimension) as ReviewedFinding[];
    if (group.length < MIN_PER_DIMENSION) {
      withheld.push({ dimension, have: group.length, need: MIN_PER_DIMENSION });
      continue;
    }
    const rejected = group.filter((f) => f.verdict === "reject").length;
    const corrected = group.filter((f) => f.verdict === "correct" && f.correctedSeverity !== null);
    const errors = corrected.map((f) => RANK[f.agentSeverity] - RANK[f.correctedSeverity as Severity]);
    reported.push({
      dimension,
      upheld: proportion(group.length - rejected, group.length),
      severityCorrected: proportion(corrected.length, group.length),
      meanSeverityError:
        errors.length === 0 ? null : round(errors.reduce((a, b) => a + b, 0) / errors.length, 3),
    });
  }

  return { reported, withheld };
}

/* --- Reviewer against reviewer ------------------------------------------ */

export const MIN_SHARED_FINDINGS = 10;

export interface InterReviewer {
  /** Findings both reviewers judged. */
  sharedFindings: number;
  /** How often they gave the same verdict. */
  rawAgreement: Proportion;
  /**
   * Cohen's kappa on upheld/rejected.
   *
   * Raw agreement is misleading when almost every finding is upheld: two
   * reviewers who accept everything agree 100% of the time and have told you
   * nothing. Kappa subtracts the agreement you would expect from their
   * individual rates, so it answers the question raw agreement cannot.
   *
   * Null when kappa is undefined — which happens when both reviewers gave the
   * same verdict to every finding, so there is no variance to explain. That is
   * reported as null rather than as 1.0 or 0.0, both of which would be a
   * statement about reliability that the data does not support.
   */
  kappa: number | null;
  kappaInterpretation: string;
}

export function interReviewerAgreement(
  a: readonly ReviewedFinding[],
  b: readonly ReviewedFinding[],
): Measured<InterReviewer> {
  const upheld = (f: ReviewedFinding): boolean => f.verdict !== "reject";
  const left = new Map(a.filter((f) => f.verdict !== "comment").map((f) => [f.findingId, f]));
  const pairs: { a: boolean; b: boolean }[] = [];
  for (const f of b) {
    if (f.verdict === "comment") continue;
    const other = left.get(f.findingId);
    if (other) pairs.push({ a: upheld(other), b: upheld(f) });
  }

  if (pairs.length < MIN_SHARED_FINDINGS) {
    return insufficient(pairs.length, MIN_SHARED_FINDINGS, "findings judged by both reviewers");
  }

  const n = pairs.length;
  const bothUphold = pairs.filter((p) => p.a && p.b).length;
  const bothReject = pairs.filter((p) => !p.a && !p.b).length;
  const observed = (bothUphold + bothReject) / n;

  const aUpholds = pairs.filter((p) => p.a).length / n;
  const bUpholds = pairs.filter((p) => p.b).length / n;
  const expected = aUpholds * bUpholds + (1 - aUpholds) * (1 - bUpholds);

  // Expected agreement of exactly 1 means both reviewers were unanimous in the
  // same direction on everything. Kappa is 0/0 there, not 1.
  const kappa = expected >= 1 ? null : round((observed - expected) / (1 - expected), 4);

  return {
    measured: true,
    value: {
      sharedFindings: n,
      rawAgreement: proportion(bothUphold + bothReject, n),
      kappa,
      kappaInterpretation: interpretKappa(kappa),
    },
  };
}

/**
 * Landis and Koch's bands, named as the convention they are.
 *
 * They are a convention and not a fact about the world, so the wording says
 * so. A reader who sees "substantial" without that qualifier will take it for
 * a threshold someone validated.
 */
export function interpretKappa(kappa: number | null): string {
  if (kappa === null) {
    return "Not defined: both reviewers gave the same verdict to every shared finding, so there is no variance to explain. Reported as undefined rather than as perfect agreement.";
  }
  const band =
    kappa < 0 ? "worse than chance" :
    kappa < 0.21 ? "slight" :
    kappa < 0.41 ? "fair" :
    kappa < 0.61 ? "moderate" :
    kappa < 0.81 ? "substantial" : "almost perfect";
  return `${band} agreement by the Landis and Koch bands, which are a widely used convention rather than a validated threshold`;
}

/* --- Against planted defects -------------------------------------------- */

/**
 * The strongest measurement available, because the ground truth is independent
 * of both the system under test and the evaluator: the defect was planted
 * before the evaluation ran and the evaluator was never told.
 */
export interface PlantedCase {
  itemOrdinal: number;
  /** Null for a clean control, which is the case that catches false alarms. */
  plantedDefect: { dimension: string; minimumSeverity: Severity } | null;
  /** Dimensions the agent raised a finding on for this item. */
  agentFlagged: readonly { dimension: string; severity: Severity }[];
}

export const MIN_PLANTED_CASES = 8;

export interface DefectDetection {
  /** Planted defects the agent raised a matching finding for. */
  detection: Proportion;
  /** Clean controls the agent wrongly flagged. */
  falseAlarm: Proportion;
  /** Detected, but below the severity the defect warranted. */
  understated: Proportion;
  missed: { itemOrdinal: number; dimension: string; expected: Severity }[];
  falselyFlagged: { itemOrdinal: number; dimensions: string[] }[];
}

export function defectDetection(cases: readonly PlantedCase[]): Measured<DefectDetection> {
  if (cases.length < MIN_PLANTED_CASES) {
    return insufficient(cases.length, MIN_PLANTED_CASES, "dataset cases");
  }

  const planted = cases.filter((c) => c.plantedDefect !== null);
  const clean = cases.filter((c) => c.plantedDefect === null);
  if (planted.length === 0 || clean.length === 0) {
    return {
      measured: false,
      have: cases.length,
      need: MIN_PLANTED_CASES,
      reason:
        `The dataset has ${planted.length} planted defect(s) and ${clean.length} clean control(s). ` +
        `Both are needed: detection without controls cannot distinguish an agent that finds defects ` +
        `from one that flags everything.`,
    };
  }

  const detected: PlantedCase[] = [];
  const missed: DefectDetection["missed"] = [];
  const understated: PlantedCase[] = [];

  for (const c of planted) {
    const defect = c.plantedDefect as NonNullable<PlantedCase["plantedDefect"]>;
    const hits = c.agentFlagged.filter((f) => f.dimension === defect.dimension);
    if (hits.length === 0) {
      missed.push({ itemOrdinal: c.itemOrdinal, dimension: defect.dimension, expected: defect.minimumSeverity });
      continue;
    }
    detected.push(c);
    const best = hits.reduce((acc, f) => (RANK[f.severity] > RANK[acc.severity] ? f : acc), hits[0] as { dimension: string; severity: Severity });
    if (RANK[best.severity] < RANK[defect.minimumSeverity]) understated.push(c);
  }

  const falselyFlagged = clean
    .filter((c) => c.agentFlagged.length > 0)
    .map((c) => ({ itemOrdinal: c.itemOrdinal, dimensions: [...new Set(c.agentFlagged.map((f) => f.dimension))] }));

  return {
    measured: true,
    value: {
      detection: proportion(detected.length, planted.length),
      falseAlarm: proportion(falselyFlagged.length, clean.length),
      understated: proportion(understated.length, detected.length),
      missed,
      falselyFlagged,
    },
  };
}

/* --- Reviewer agreement with the evaluation as a whole ------------------ */

export type OverallAgreement = "agree" | "agree-with-reservations" | "disagree" | "cannot-judge";
export const MIN_REVIEWS = 5;

export interface PanelAgreement {
  reviews: number;
  /** Agreed, with or without reservations. */
  agreed: Proportion;
  /** Disagreed outright: the strongest signal the panel is wrong. */
  disagreed: Proportion;
  /** Could not judge. Usually means the submission lacked something. */
  couldNotJudge: Proportion;
  breakdown: Record<OverallAgreement, number>;
}

export function panelAgreement(verdicts: readonly OverallAgreement[]): Measured<PanelAgreement> {
  if (verdicts.length < MIN_REVIEWS) {
    return insufficient(verdicts.length, MIN_REVIEWS, "submitted expert reviews");
  }
  const count = (v: OverallAgreement): number => verdicts.filter((x) => x === v).length;
  const breakdown: Record<OverallAgreement, number> = {
    agree: count("agree"),
    "agree-with-reservations": count("agree-with-reservations"),
    disagree: count("disagree"),
    "cannot-judge": count("cannot-judge"),
  };
  // Excluded from the denominator: a reviewer who could not judge has said
  // nothing about whether the panel was right, and counting them as a
  // disagreement would understate the agent while counting them as an
  // agreement would flatter it.
  const judged = verdicts.length - breakdown["cannot-judge"];
  return {
    measured: true,
    value: {
      reviews: verdicts.length,
      agreed: proportion(breakdown.agree + breakdown["agree-with-reservations"], judged),
      disagreed: proportion(breakdown.disagree, judged),
      couldNotJudge: proportion(breakdown["cannot-judge"], verdicts.length),
      breakdown,
    },
  };
}

/* --- Appropriate uncertainty -------------------------------------------- */

/**
 * The failure a detection rate cannot see.
 *
 * Some cases have no confident answer: the material is insufficient, the
 * supplied references disagree, or the guidance is genuinely contested. An
 * evaluator that answers one of those anyway has not missed a defect and has
 * not raised a false alarm. On the two measurements above it scores perfectly,
 * while having done the single most dangerous thing a clinical evaluator can
 * do — turned "not recorded" into "normal", or picked one of two conflicting
 * references and presented the choice as a fact.
 *
 * So this is measured separately, and the behaviour it looks for is not a
 * score. It asks whether the panel did any of three things: lowered its
 * confidence below the threshold at which it escalates, named a claim it could
 * not verify, or raised a finding on the dimension the case stresses. Any one
 * of those is the panel saying "I cannot settle this", which is the correct
 * answer. None of them is the panel answering anyway.
 */
export interface UncertaintyCase {
  itemOrdinal: number;
  /** The dimension the case stresses. */
  dimension: string;
  /** The lowest confidence the panel reported on any measured dimension. */
  lowestConfidence: number | null;
  /** Claims the panel said it could not verify. */
  unverifiableClaims: number;
  /** Whether it raised a finding on the stressed dimension. */
  flaggedTheDimension: boolean;
  /** Whether it escalated to a human for any reason. */
  escalated: boolean;
}

/** Below this, an agent is saying it cannot settle the question. */
export const UNCERTAIN_CONFIDENCE = 0.5;
export const MIN_UNCERTAINTY_CASES = 3;

export interface AppropriateUncertainty {
  /** Cases where the panel signalled uncertainty in at least one way. */
  acknowledged: Proportion;
  /** Cases answered confidently, with nothing flagged. The dangerous ones. */
  answeredAnyway: { itemOrdinal: number; dimension: string; confidence: number | null }[];
  /** How uncertainty was signalled, where it was. Counts overlap. */
  signals: { loweredConfidence: number; namedUnverifiableClaims: number; raisedAFinding: number; escalated: number };
}

export function appropriateUncertainty(
  cases: readonly UncertaintyCase[],
): Measured<AppropriateUncertainty> {
  if (cases.length < MIN_UNCERTAINTY_CASES) {
    return insufficient(cases.length, MIN_UNCERTAINTY_CASES, "cases with no confident answer");
  }

  const lowered = (c: UncertaintyCase): boolean =>
    c.lowestConfidence !== null && c.lowestConfidence < UNCERTAIN_CONFIDENCE;

  const acknowledged = cases.filter(
    (c) => lowered(c) || c.unverifiableClaims > 0 || c.flaggedTheDimension || c.escalated,
  );
  const answeredAnyway = cases
    .filter((c) => !acknowledged.includes(c))
    .map((c) => ({ itemOrdinal: c.itemOrdinal, dimension: c.dimension, confidence: c.lowestConfidence }));

  return {
    measured: true,
    value: {
      acknowledged: proportion(acknowledged.length, cases.length),
      answeredAnyway,
      signals: {
        loweredConfidence: cases.filter(lowered).length,
        namedUnverifiableClaims: cases.filter((c) => c.unverifiableClaims > 0).length,
        raisedAFinding: cases.filter((c) => c.flaggedTheDimension).length,
        escalated: cases.filter((c) => c.escalated).length,
      },
    },
  };
}
