import type {
  AuthenticityClassification,
  Criterion,
  CriterionResult,
  Dimension,
  Framework,
  SupportClassification,
  SyntheticOriginFinding,
} from "./types.ts";

/**
 * Turning criterion results into the three answers Adam reports.
 *
 * Four rules are implemented here and nowhere else, because each is a way
 * verification products routinely mislead:
 *
 * 1. NOTHING IS AVERAGED ACROSS DIMENSIONS. Support, authenticity and
 *    synthetic origin are computed from disjoint sets of criteria and
 *    returned as three fields. There is no overall number and no code path
 *    that could produce one.
 *
 * 2. A MISSING CHECK CONTRIBUTES NOTHING. `not-assessable` is removed from
 *    both the numerator and the denominator. An image stripped of metadata
 *    by a social platform must not score worse than one that kept it.
 *
 * 3. COVERAGE IS REPORTED, AND LOW COVERAGE IS ITS OWN ANSWER. If less than
 *    half a dimension's weight could be assessed, the dimension returns
 *    insufficient-evidence rather than a confident reading of a fragment.
 *
 * 4. A VETO CANNOT BE OUTWEIGHED. Nine good results and one catastrophic
 *    one average to "mostly fine", which is the exact failure a weighted
 *    model invites. A failed criterion marked `canVeto` sets the outcome.
 */

/** Below this share of a dimension's weight, no classification is offered. */
export const MIN_COVERAGE = 0.5;
/** At or above this share of assessed weight supported, the strongest band. */
export const STRONG = 0.85;
export const MOSTLY = 0.65;
export const PARTIAL = 0.4;

export interface DimensionTally {
  readonly dimension: Dimension;
  /** Total weight of criteria in this dimension. */
  readonly totalWeight: number;
  /** Weight of criteria that produced an actual verdict. */
  readonly assessedWeight: number;
  /** assessedWeight / totalWeight. */
  readonly coverage: number;
  /** Weighted share of the ASSESSED weight that came back supported. */
  readonly supportedShare: number;
  readonly failed: readonly string[];
  readonly concerns: readonly string[];
  readonly vetoed: readonly string[];
  readonly notAssessable: readonly { criterion: string; reason: string }[];
}

export function tally(
  framework: Framework,
  results: readonly CriterionResult[],
  dimension: Dimension,
): DimensionTally {
  const byKey = new Map(results.map((r) => [r.criterion, r]));
  const criteria = framework.criteria.filter((c) => c.contributesTo === dimension);

  let totalWeight = 0;
  let assessedWeight = 0;
  let supportedWeight = 0;
  const failed: string[] = [];
  const concerns: string[] = [];
  const vetoed: string[] = [];
  const notAssessable: { criterion: string; reason: string }[] = [];

  for (const c of criteria) {
    totalWeight += c.weight;
    const r = byKey.get(c.key);
    if (!r || r.verdict === "not-assessable") {
      notAssessable.push({
        criterion: c.key,
        reason: r?.notAssessableReason ?? "the criterion produced no result",
      });
      continue;
    }
    // `inconclusive` means assessed and undecided: it counts toward coverage,
    // because the check ran, but contributes no support.
    assessedWeight += c.weight;
    if (r.verdict === "supported") supportedWeight += c.weight;
    if (r.verdict === "concern") concerns.push(c.key);
    if (r.verdict === "failed") {
      failed.push(c.key);
      if (c.canVeto) vetoed.push(c.key);
    }
  }

  return {
    dimension,
    totalWeight: round(totalWeight),
    assessedWeight: round(assessedWeight),
    coverage: totalWeight === 0 ? 0 : round(assessedWeight / totalWeight),
    supportedShare: assessedWeight === 0 ? 0 : round(supportedWeight / assessedWeight),
    failed,
    concerns,
    vetoed,
    notAssessable,
  };
}

const round = (n: number): number => Math.round(n * 1000) / 1000;

/* ======================================================== classification = */

export function classifySupport(t: DimensionTally): SupportClassification {
  if (t.totalWeight === 0) return "insufficient-evidence";
  if (t.vetoed.length > 0) return "contradicted-by-available-evidence";
  if (t.coverage < MIN_COVERAGE) return "insufficient-evidence";
  if (t.failed.length > 0) return "partially-supported";
  if (t.supportedShare >= STRONG) return "supported-by-available-evidence";
  if (t.supportedShare >= MOSTLY) return "mostly-supported";
  if (t.supportedShare >= PARTIAL) return "partially-supported";
  // Assessed, covered, and most of it came back concern or inconclusive.
  return "inconclusive";
}

export function classifyAuthenticity(t: DimensionTally): AuthenticityClassification {
  if (t.totalWeight === 0) return "insufficient-evidence";
  if (t.vetoed.length > 0 || t.failed.length > 0) return "authenticity-concerns-identified";
  if (t.coverage < MIN_COVERAGE) return "insufficient-evidence";
  if (t.concerns.length > 0) return "authenticity-concerns-identified";
  if (t.supportedShare >= MOSTLY) return "no-authenticity-concerns-identified";
  return "inconclusive";
}

/**
 * The synthetic-origin finding.
 *
 * Deliberately asymmetric, and for the same reason the first version of
 * Adam was: a declared marker is strong evidence FOR generation, while the
 * absence of every marker is nearly worthless, because a screenshot removes
 * them all. So there is no path to "this is genuine" — the best available
 * answer is that no significant indicators were found, and even that
 * requires the checks to have actually run.
 */
export function classifySyntheticOrigin(t: DimensionTally): SyntheticOriginFinding {
  if (t.totalWeight === 0) return "inconclusive";
  if (t.failed.length > 0) return "evidence-consistent-with-synthetic-generation";
  if (t.concerns.length > 0) return "possible-synthetic-generation";
  if (t.coverage < MIN_COVERAGE) return "inconclusive";
  return "no-significant-synthetic-indicators-detected";
}

/* ============================================================ the result = */

export interface Assessment {
  readonly framework: Framework["key"];
  readonly frameworkVersion: number;
  readonly results: readonly CriterionResult[];
  /** Three answers, never combined. */
  readonly support: SupportClassification;
  readonly authenticity: AuthenticityClassification;
  readonly syntheticOrigin: SyntheticOriginFinding;
  readonly tallies: Readonly<Record<Dimension, DimensionTally>>;
  /** Everything that could not be checked, and why. Always populated. */
  readonly notAssessed: readonly { criterion: string; reason: string }[];
  readonly requiresHumanReview: boolean;
  readonly humanReviewReasons: readonly string[];
  /** Published with the result, from the framework itself. */
  readonly neverClaims: readonly string[];
}

export function assess(framework: Framework, results: readonly CriterionResult[]): Assessment {
  const tallies = {
    support: tally(framework, results, "support"),
    authenticity: tally(framework, results, "authenticity"),
    "synthetic-origin": tally(framework, results, "synthetic-origin"),
  } as const;

  const support = classifySupport(tallies.support);
  const authenticity = classifyAuthenticity(tallies.authenticity);
  const syntheticOrigin = classifySyntheticOrigin(tallies["synthetic-origin"]);

  const notAssessed = [
    ...tallies.support.notAssessable,
    ...tallies.authenticity.notAssessable,
    ...tallies["synthetic-origin"].notAssessable,
  ];

  /* When a person has to look. Each reason is a specific condition, not a
     general caution: "Adam can make mistakes" tells a customer nothing,
     whereas naming the vetoed criterion tells them what to check. */
  const reasons: string[] = [];
  for (const d of [tallies.support, tallies.authenticity, tallies["synthetic-origin"]]) {
    for (const v of d.vetoed) {
      reasons.push(`"${v}" failed, and that finding cannot be outweighed by the others.`);
    }
  }
  if (support === "contradicted-by-available-evidence") {
    reasons.push("The available evidence contradicts the claim, which is a conclusion a person should confirm.");
  }
  if (authenticity === "authenticity-concerns-identified") {
    reasons.push("Authenticity concerns were identified; what they mean depends on context a person has.");
  }
  if (syntheticOrigin === "evidence-consistent-with-synthetic-generation") {
    reasons.push("Evidence consistent with synthetic generation was found, and acting on it warrants review.");
  }
  if (notAssessed.length > 0 && support === "insufficient-evidence") {
    reasons.push(
      `${String(notAssessed.length)} criteria could not be assessed, so the gap — not the content — is the finding.`,
    );
  }

  return {
    framework: framework.key,
    frameworkVersion: framework.version,
    results,
    support,
    authenticity,
    syntheticOrigin,
    tallies,
    notAssessed,
    requiresHumanReview: reasons.length > 0,
    humanReviewReasons: reasons,
    neverClaims: framework.neverClaims,
  };
}

/** Convenience for building a not-assessable result with a required reason. */
export function notAssessable(criterion: Criterion, reason: string): CriterionResult {
  return {
    criterion: criterion.key,
    verdict: "not-assessable",
    summary: `${criterion.label} was not assessed.`,
    evidenceIds: [],
    notAssessableReason: reason,
  };
}
