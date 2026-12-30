import type { Complexity, RiskLevel, Specialty } from "@harmony/shared";

/**
 * Pricing, implemented to the formulas in the Ultimate Build Prompt.
 *
 * Everything is integer cents and every output carries a breakdown, so a disputed
 * invoice or an expert querying a payout can be reconstructed line by line months
 * later. The multipliers are deliberately exported: these numbers are explicitly
 * "validate before locking in", and tuning them should be a one-line change, not a
 * hunt through the codebase.
 */

/* --- Seniority ---------------------------------------------------------- */

export const SENIORITY = ["junior", "standard", "senior"] as const;
export type Seniority = (typeof SENIORITY)[number];

/** TIER_BASE, in cents. */
export const TIER_BASE_CENTS: Record<Seniority, number> = {
  junior: 500,
  standard: 2_000,
  senior: 6_000,
};

/**
 * High complexity or High risk → senior. Medium complexity → standard.
 * Otherwise junior-eligible.
 *
 * This is also the guard behind the open question "are junior reviewers only
 * eligible for low-complexity/low-risk cases" — by construction, they are.
 */
export function inferSeniority(complexity: Complexity, risk: RiskLevel): Seniority {
  if (complexity === "high" || risk === "high") return "senior";
  if (complexity === "medium" || risk === "medium") return "standard";
  return "junior";
}

/** True when a junior reviewer may take this case at all. */
export const juniorEligible = (complexity: Complexity, risk: RiskLevel): boolean =>
  inferSeniority(complexity, risk) === "junior";

/* --- Multipliers -------------------------------------------------------- */

export type SpecialtyDemand = "low" | "standard" | "high";

/** Which specialties command a premium. Everything unlisted is standard demand. */
export const SPECIALTY_DEMAND: Record<Specialty, SpecialtyDemand> = {
  "general-medicine": "low",
  oncology: "high",
  cardiology: "high",
  radiology: "high",
  neurology: "standard",
  other: "standard",
};

export const SPECIALTY_MULT: Record<SpecialtyDemand, number> = {
  low: 0.7,
  standard: 1.0,
  high: 1.5,
};

export const COMPLEXITY_MULT: Record<Complexity, number> = {
  low: 1,
  medium: 1.5,
  high: 2.5,
};

export const RISK_MULT: Record<RiskLevel, number> = {
  low: 1,
  medium: 1.2,
  high: 1.5,
};

export const PAYOUT_FLOOR_CENTS = 200; // $2
export const PAYOUT_CEILING_CENTS = 50_000; // $500

/* --- 6.1 Expert payout -------------------------------------------------- */

export interface PayoutInput {
  specialty: Specialty;
  complexity: Complexity;
  risk: RiskLevel;
  /** Override the inferred tier — an admin reassigning a case, for example. */
  seniority?: Seniority;
}

export interface PayoutResult {
  payoutCents: number;
  seniority: Seniority;
  /** Before the floor and ceiling were applied — shows when a clamp bound. */
  rawCents: number;
  clamped: "floor" | "ceiling" | null;
  breakdown: string[];
}

export function expertPayout(input: PayoutInput): PayoutResult {
  const seniority = input.seniority ?? inferSeniority(input.complexity, input.risk);
  const base = TIER_BASE_CENTS[seniority];
  const demand = SPECIALTY_DEMAND[input.specialty];
  const sMult = SPECIALTY_MULT[demand];
  const cMult = COMPLEXITY_MULT[input.complexity];
  const rMult = RISK_MULT[input.risk];

  const rawCents = Math.round(base * sMult * cMult * rMult);
  const payoutCents = clamp(rawCents, PAYOUT_FLOOR_CENTS, PAYOUT_CEILING_CENTS);
  const clamped =
    rawCents < PAYOUT_FLOOR_CENTS ? "floor" : rawCents > PAYOUT_CEILING_CENTS ? "ceiling" : null;

  const breakdown = [
    `Tier ${seniority}: ${money(base)}`,
    `Specialty ${input.specialty} (${demand} demand): ×${sMult}`,
    `Complexity ${input.complexity}: ×${cMult}`,
    `Risk ${input.risk}: ×${rMult}`,
    clamped === "floor"
      ? `Raised to the ${money(PAYOUT_FLOOR_CENTS)} floor (from ${money(rawCents)})`
      : clamped === "ceiling"
        ? `Capped at the ${money(PAYOUT_CEILING_CENTS)} ceiling (from ${money(rawCents)})`
        : `Expert payout: ${money(payoutCents)}`,
  ];

  return { payoutCents, seniority, rawCents, clamped, breakdown };
}

/* --- 6.2 Customer price ------------------------------------------------- */

/** Expert keeps 55%; Harmony's 45% funds matching, QA, infrastructure and support. */
export const EXPERT_SHARE = 0.55;
export const PRICE_FLOOR_CENTS = 1_000; // $10
export const DOUBLE_REVIEW_MULT = 1.8;
export const BATCH_DISCOUNT = 0.9;

export type ReviewMode = "single" | "double";

export interface PriceInput extends PayoutInput {
  reviewMode?: ReviewMode;
  /** Number of outputs in this submission. >1 earns the volume discount. */
  count?: number;
}

export interface PriceResult {
  priceCents: number;
  /** Per-review price before batch multiplication — what a simulator shows. */
  unitPriceCents: number;
  payout: PayoutResult;
  /** Harmony's gross margin on this sale, in cents. */
  marginCents: number;
  currency: "USD";
  breakdown: string[];
}

export function customerPrice(input: PriceInput): PriceResult {
  const payout = expertPayout(input);
  const mode = input.reviewMode ?? "single";
  const count = Math.max(1, Math.trunc(input.count ?? 1));

  let unit = Math.max(PRICE_FLOOR_CENTS, Math.round(payout.payoutCents / EXPERT_SHARE));
  const breakdown = [
    ...payout.breakdown,
    `Price = payout ÷ ${EXPERT_SHARE} (expert keeps ${pct(EXPERT_SHARE)}): ${money(unit)}`,
  ];

  if (mode === "double") {
    unit = Math.round(unit * DOUBLE_REVIEW_MULT);
    breakdown.push(`Double review (two independent experts): ×${DOUBLE_REVIEW_MULT} → ${money(unit)}`);
  }

  let priceCents = unit;
  if (count > 1) {
    priceCents = Math.round(unit * count * BATCH_DISCOUNT);
    breakdown.push(`Batch of ${count} with ${pct(1 - BATCH_DISCOUNT)} volume discount: ${money(priceCents)}`);
  }

  // Two experts are paid on a double review, so margin must account for both.
  const totalPayout = payout.payoutCents * (mode === "double" ? 2 : 1) * count;
  const marginCents = priceCents - totalPayout;

  breakdown.push(`Total: ${money(priceCents)} · expert cost ${money(totalPayout)} · margin ${money(marginCents)}`);

  return { priceCents, unitPriceCents: unit, payout, marginCents, currency: "USD", breakdown };
}

/* --- 6.3 Continuous monitoring ------------------------------------------ */

/* Removed deliberately, not lost.
 *
 * This section priced continuous monitoring at a $500/month base plus a volume
 * component, with multipliers for risk, audit-grade evidence, system type and
 * latency. The website sold it from that function.
 *
 * The feature does not exist. There is no scheduler, no recurring evaluation
 * and no alerting anywhere in apps/api, so the price was for something nobody
 * could deliver. It is removed rather than left behind a flag, because a
 * pricing function that still computes a number is a pricing function that
 * finds its way back onto a page.
 *
 * Monitoring remains on the roadmap. When it is built it should be priced as a
 * plan feature — a scheduled re-run of an evaluation the customer has already
 * paid for — rather than as a separate product with its own base fee. The job
 * queue it needs already exists in apps/api/src/jobs.
 */

/* --- 6.4 Dataset licensing ---------------------------------------------- */

export const RESALE_MULTIPLIER = 2.5;

export const PACKAGE_TIERS = {
  starter: { examples: 50, discount: 1.0 },
  growth: { examples: 500, discount: 0.7 },
  enterprise: { examples: 10_000, discount: 0.4 },
} as const;

export type PackageTier = keyof typeof PACKAGE_TIERS;

export interface DatasetInput {
  /** Blended average payout across junior/standard/senior for this specialty. */
  avgExpertPayoutCents: number;
  tier: PackageTier;
  resaleMultiplier?: number;
  /** Override the tier's example count for a bespoke package. */
  examples?: number;
}

export interface DatasetResult {
  unitPriceCents: number;
  examples: number;
  totalCents: number;
  currency: "USD";
  breakdown: string[];
}

export function datasetPrice(input: DatasetInput): DatasetResult {
  const multiplier = input.resaleMultiplier ?? RESALE_MULTIPLIER;
  const tier = PACKAGE_TIERS[input.tier];
  const examples = input.examples ?? tier.examples;

  const unitPriceCents = Math.round(input.avgExpertPayoutCents * multiplier);
  const totalCents = Math.round(unitPriceCents * examples * tier.discount);

  return {
    unitPriceCents,
    examples,
    totalCents,
    currency: "USD",
    breakdown: [
      `Blended expert payout: ${money(input.avgExpertPayoutCents)}`,
      `Resale multiplier ×${multiplier} → unit price ${money(unitPriceCents)}`,
      `${input.tier} package: ${examples.toLocaleString("en-US")} examples × ${tier.discount} discount`,
      `Total: ${money(totalCents)}`,
    ],
  };
}

/** Blended average payout across the three tiers, for dataset pricing. */
export function blendedPayoutCents(specialty: Specialty, complexity: Complexity = "medium", risk: RiskLevel = "medium"): number {
  const tiers = SENIORITY.map(
    (seniority) => expertPayout({ specialty, complexity, risk, seniority }).payoutCents,
  );
  return Math.round(tiers.reduce((a, b) => a + b, 0) / tiers.length);
}

/* --- SLA ---------------------------------------------------------------- */

const BASE_SLA_HOURS: Record<Complexity, number> = { low: 24, medium: 48, high: 72 };
const RISK_SLA_FACTOR: Record<RiskLevel, number> = { low: 1, medium: 0.6, high: 0.3 };
export const MIN_SLA_HOURS = 2;

/** Turnaround in hours. Higher risk compresses it; never below the floor. */
export function slaHours(complexity: Complexity, risk: RiskLevel, mode: ReviewMode = "single"): number {
  const raw = BASE_SLA_HOURS[complexity] * RISK_SLA_FACTOR[risk] * (mode === "double" ? 1.5 : 1);
  return Math.max(MIN_SLA_HOURS, Math.round(raw));
}

export const etaFrom = (now: Date, hours: number): Date =>
  new Date(now.getTime() + hours * 3_600_000);

/* --- Helpers ------------------------------------------------------------ */

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export const money = (cents: number): string =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const pct = (ratio: number): string => `${Math.round(ratio * 100)}%`;

/* --- 7. Clinical advisors ------------------------------------------------
 *
 * The model above pays an expert for every case, because an expert used to
 * review every case. Evaluations are now run by agents, and clinicians train
 * and check those agents: they write the checklist for their specialty and
 * audit a sample of what the agents decided. That is a different job, so it
 * has its own pay, below. customerPrice() is deliberately untouched: the
 * website's prices are generated from it, and changing what a customer is
 * charged is a separate decision from changing what an advisor is paid.
 *
 * Three rules make the money and the discipline line up:
 *   1. Pay is per CHECKED CASE, not per hour, and only for a finished batch
 *      whose hidden test cases (answers known in advance) were answered right.
 *   2. A fixed share of every payment goes into an expert fund the moment it
 *      is received; audits are paid from that fund.
 *   3. One strike is a warning; a second removes the advisor.
 */

export const ADVISOR_LEVELS = ["level-1", "level-2", "level-3"] as const;
export type AdvisorLevel = (typeof ADVISOR_LEVELS)[number];

/** The website's admission bar: three years of post-qualification practice. */
export const ADVISOR_MIN_YEARS = 3;

/** What one checked case pays, before the specialty multiplier, in cents. */
export const ADVISOR_CASE_PAY_CENTS: Record<AdvisorLevel, number> = {
  "level-1": 500, //  $5 — practising doctor, 3–7 years
  "level-2": 1_200, // $12 — specialist, 8–15 years, board certified
  "level-3": 2_500, // $25 — professor or department head, or 15+ years
};

export interface AdvisorProfile {
  yearsPostQualification: number;
  boardCertified: boolean;
  /** Full or associate professor, or head of a clinical department. */
  professorOrHead: boolean;
}

/** Null means not admitted: fewer than three years of practice. */
export function advisorLevelFor(p: AdvisorProfile): AdvisorLevel | null {
  const years = Number.isFinite(p.yearsPostQualification) ? p.yearsPostQualification : 0;
  if (years < ADVISOR_MIN_YEARS) return null;
  if (p.professorOrHead || years >= 15) return "level-3";
  if (p.boardCertified && years >= 8) return "level-2";
  return "level-1";
}

export function advisorCasePay(level: AdvisorLevel, specialty: Specialty): number {
  const mult = SPECIALTY_MULT[SPECIALTY_DEMAND[specialty]];
  return Math.round(ADVISOR_CASE_PAY_CENTS[level] * mult);
}

export interface BatchInput {
  level: AdvisorLevel;
  specialty: Specialty;
  casesAssigned: number;
  casesCompleted: number;
  testCasesAssigned: number;
  testCasesCorrect: number;
}

export interface BatchResult {
  payCents: number;
  paid: boolean;
  /** True when the batch counts against the advisor (rule 3). */
  strike: boolean;
  reason: string;
}

/**
 * A batch pays in full or not at all. Every case must be finished and every
 * hidden test case answered right; anything less earns nothing and a strike,
 * because the test cases are the only evidence the work was actually read.
 */
export function advisorBatchPay(b: BatchInput): BatchResult {
  const assigned = Math.max(0, Math.trunc(b.casesAssigned));
  if (assigned === 0) return { payCents: 0, paid: false, strike: false, reason: "No cases assigned." };
  if (b.testCasesAssigned < 1) {
    return { payCents: 0, paid: false, strike: false, reason: "Refused: a batch needs at least one hidden test case." };
  }
  if (b.casesCompleted < assigned) {
    return { payCents: 0, paid: false, strike: true,
      reason: `Not paid: ${b.casesCompleted} of ${assigned} cases finished.` };
  }
  if (b.testCasesCorrect < b.testCasesAssigned) {
    return { payCents: 0, paid: false, strike: true,
      reason: `Not paid: ${b.testCasesCorrect} of ${b.testCasesAssigned} test cases answered right.` };
  }
  const payCents = advisorCasePay(b.level, b.specialty) * assigned;
  return { payCents, paid: true, strike: false, reason: `Paid ${money(payCents)} for ${assigned} checked cases.` };
}

export const ADVISOR_STRIKE_LIMIT = 2;
export type AdvisorStanding = "active" | "warned" | "removed";

export function advisorStanding(strikes: number): AdvisorStanding {
  if (strikes >= ADVISOR_STRIKE_LIMIT) return "removed";
  return strikes >= 1 ? "warned" : "active";
}

/* --- 8. Where each payment goes ---------------------------------------- */

export const PAYMENT_SPLIT = {
  expertFund: 0.2,
  aiAndHosting: 0.1,
  marketingAndPartnerships: 0.2,
  reserveAndTaxes: 0.2,
  founderAndGrowth: 0.3,
} as const;
export type PaymentBucket = keyof typeof PAYMENT_SPLIT;

/** Splits a payment into whole cents that always add back up to it; rounding goes to the reserve. */
export function splitPayment(cents: number): Record<PaymentBucket, number> {
  const total = Math.max(0, Math.trunc(cents));
  const out = {} as Record<PaymentBucket, number>;
  let used = 0;
  for (const k of Object.keys(PAYMENT_SPLIT) as PaymentBucket[]) {
    out[k] = Math.floor(total * PAYMENT_SPLIT[k]);
    used += out[k];
  }
  out.reserveAndTaxes += total - used;
  return out;
}

/**
 * The share of evaluations an advisor at this level can check before audits
 * cost more than the expert fund holds. A senior oncologist checking every
 * tenth $10 case would cost $3.75 a case against a $2 fund: this is the number
 * that says to check fewer of them, or to price that specialty higher.
 */
export function maxCheckRate(level: AdvisorLevel, specialty: Specialty, evaluationPriceCents: number): number {
  const fund = Math.floor(Math.max(0, evaluationPriceCents) * PAYMENT_SPLIT.expertFund);
  return Math.min(1, fund / advisorCasePay(level, specialty));
}
