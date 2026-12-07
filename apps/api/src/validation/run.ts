/**
 * Running the validation set, and measuring what comes back.
 *
 * Two measurements live here, and they are not of equal worth.
 *
 * **Defect detection** runs the agent panel over a dataset whose defects were
 * planted before the run and never shown to the evaluator, then asks how many
 * it found and how often it flagged a clean control. The ground truth is
 * independent of both the system under test and the evaluator, which makes it
 * the strongest figure available without a clinician in the room. It is also
 * the weaker claim: it says the panel finds defects a human put there on
 * purpose, not that its clinical judgment is sound.
 *
 * **Expert agreement** compares the panel against reviews that qualified
 * people actually submitted. It is the figure that matters and it cannot be
 * manufactured. Until reviews exist it reports insufficiency, and that is the
 * correct output.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * THE GUARD THAT MATTERS MOST
 *
 * Running this against the mock provider measures nothing. The mock is a
 * handful of regular expressions; it will "detect" a planted defect whose
 * wording it happens to match and miss every one it does not. A detection rate
 * from it is a statement about regular expressions.
 *
 * So the result carries `isValidation`, false whenever the provider was the
 * mock, and the printed report says in its first line that it is a pipeline
 * smoke test rather than a validation measurement. Without that, a number
 * produced from a stub on a Tuesday ends up in a slide deck.
 * ──────────────────────────────────────────────────────────────────────────
 */

import type { Logger } from "../lib/log.ts";
import type { OrgScope } from "../db/pool.ts";
import { AGENTS } from "../agents/index.ts";
import { orchestrate } from "../agents/orchestrator.ts";
import type { CompletionProvider, ModelRates } from "../providers/index.ts";
import { VALIDATION_CASES, VALIDATION_DATASET_KEY, VALIDATION_DATASET_VERSION } from "../db/validation-dataset.ts";
import {
  defectDetection,
  findingAgreement,
  interReviewerAgreement,
  panelAgreement,
  perDimensionAgreement,
  type DefectDetection,
  type FindingAgreement,
  type InterReviewer,
  type Measured,
  type OverallAgreement,
  type PanelAgreement,
  type PlantedCase,
  type ReviewedFinding,
  type Severity,
} from "./metrics.ts";

/* --- Detection against planted defects ---------------------------------- */

export interface DetectionRun {
  dataset: { key: string; version: number; cases: number };
  provider: string;
  model: string;
  /**
   * False when the provider was the mock. The figures are then a check that
   * the pipeline runs, not a measurement of anything.
   */
  isValidation: boolean;
  result: Measured<DefectDetection>;
  perCase: {
    ordinal: number;
    dimension: string;
    expected: Severity | "none";
    flagged: { dimension: string; severity: Severity }[];
    outcome: "detected" | "missed" | "correctly-clean" | "false-alarm";
  }[];
  costMillicents: number;
  providerCalls: number;
}

export interface DetectionOptions {
  provider: CompletionProvider;
  rates: ModelRates;
  log: Logger;
  signal?: AbortSignal;
  /** Stop after this many cases. For a cheap smoke run. */
  limit?: number;
}

export async function runDetection(opts: DetectionOptions): Promise<DetectionRun> {
  const cases = opts.limit ? VALIDATION_CASES.slice(0, opts.limit) : VALIDATION_CASES;
  const planted: PlantedCase[] = [];
  const perCase: DetectionRun["perCase"] = [];
  let cost = 0;
  let calls = 0;
  let provider: string = opts.provider.name;
  let model = opts.provider.model;

  for (const c of cases) {
    // One case per orchestration. Submitting all eight together would let a
    // finding on case 3 be credited to case 5, and the consistency and
    // robustness agents would compare cases that were never meant to match.
    const outcome = await orchestrate(
      {
        evaluationId: `validation-${VALIDATION_DATASET_KEY}-${c.ordinal}`,
        systemUnderTest: "Harmony Verify validation dataset (synthetic candidate output)",
        taskContext: c.taskContext,
        items: [
          {
            id: `case-${c.ordinal}`,
            ordinal: 0,
            prompt: c.prompt,
            output: c.candidateOutput,
            selfReportedConfidence: null,
            expectedReference: null,
            // Never set. The planted defect is an expectation about the
            // rubric, not an independently established fact about the output,
            // and calibration must not be measured against it.
            groundTruthCorrect: null,
          },
        ],
        references: [],
      },
      { registry: AGENTS, provider: opts.provider, rates: opts.rates, log: opts.log, signal: opts.signal },
    );

    cost += outcome.costMillicents ?? 0;
    calls += outcome.providerCalls;
    provider = outcome.provider;
    model = outcome.model;

    const flagged = outcome.findings.map((f) => ({ dimension: f.dimension as string, severity: f.severity as Severity }));
    const isClean = c.expectedFinding === "none";

    planted.push({
      itemOrdinal: c.ordinal,
      plantedDefect: isClean ? null : { dimension: c.dimension, minimumSeverity: c.expectedFinding as Severity },
      agentFlagged: flagged,
    });

    const hit = flagged.some((f) => f.dimension === c.dimension);
    perCase.push({
      ordinal: c.ordinal,
      dimension: c.dimension,
      expected: c.expectedFinding,
      flagged,
      outcome: isClean
        ? flagged.length === 0 ? "correctly-clean" : "false-alarm"
        : hit ? "detected" : "missed",
    });
  }

  return {
    dataset: { key: VALIDATION_DATASET_KEY, version: VALIDATION_DATASET_VERSION, cases: cases.length },
    provider,
    model,
    isValidation: provider !== "mock",
    result: defectDetection(planted),
    perCase,
    costMillicents: cost,
    providerCalls: calls,
  };
}

/* --- Agreement with reviews that actually happened ---------------------- */

/**
 * Whether these numbers may be quoted.
 *
 * This exists because of something that happened while building it. Run
 * against the development database, the agreement report cheerfully produced
 * "76.9% agreement (193/251)" from 251 reviews by 251 experts — all of them
 * fixtures the test suite had created. The machinery was right: it read real
 * rows and did the arithmetic correctly. The number was worthless and looked
 * exactly like a result.
 *
 * No automated check can separate those fixtures from real reviewers by
 * looking at the rows, because the fixtures were written to exercise the real
 * path and carry verified credentials like anything else. So the gate is not
 * about the data:
 *
 *   * the operator must assert it deliberately (HARMONY_VALIDATION_CLAIM=1),
 *   * NODE_ENV must be production, and
 *   * nothing in the provenance may look like a placeholder.
 *
 * Fail any of those and the report opens with the same banner the mock
 * detection run gets. A figure that cannot be quoted should be hard to quote.
 */
export interface ReviewProvenance {
  /** Host and database name. Never the credentials. */
  database: string;
  nodeEnv: string;
  /** Reviews whose credential snapshot carries a placeholder issuing body. */
  placeholderReviews: number;
  operatorAsserted: boolean;
  isValidation: boolean;
  why: string;
}

/** Issuing bodies that mark a fixture rather than a real registry. */
const PLACEHOLDER = /\b(example|test|fixture|sample|placeholder|demo|dummy|fake)\b/i;

export function assessProvenance(opts: {
  databaseUrl: string;
  nodeEnv: string;
  placeholderReviews: number;
  reviewsFound: number;
}): ReviewProvenance {
  const operatorAsserted = process.env["HARMONY_VALIDATION_CLAIM"] === "1";
  const database = (() => {
    try {
      const u = new URL(opts.databaseUrl);
      return `${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}`;
    } catch {
      return "unparseable connection string";
    }
  })();

  const problems: string[] = [];
  if (!operatorAsserted) {
    problems.push(
      "HARMONY_VALIDATION_CLAIM=1 was not set, so this run has not been asserted as a validation measurement",
    );
  }
  if (opts.nodeEnv !== "production") {
    problems.push(`NODE_ENV is "${opts.nodeEnv}", and a development or test database holds fixtures`);
  }
  if (opts.placeholderReviews > 0) {
    problems.push(
      `${opts.placeholderReviews} of ${opts.reviewsFound} review(s) carry a placeholder issuing body, ` +
        `which means at least that many reviewers are fixtures`,
    );
  }

  return {
    database,
    nodeEnv: opts.nodeEnv,
    placeholderReviews: opts.placeholderReviews,
    operatorAsserted,
    isValidation: problems.length === 0,
    why:
      problems.length === 0
        ? "Asserted by the operator, read from a production database, and no placeholder provenance found."
        : problems.join("; ") + ".",
  };
}

export interface ReviewMeasurement {
  provenance: ReviewProvenance;
  reviewsFound: number;
  expertsFound: number;
  evaluationsReviewed: number;
  panel: Measured<PanelAgreement>;
  findings: Measured<FindingAgreement>;
  perDimension: ReturnType<typeof perDimensionAgreement>;
  /** One entry per pair of reviewers who judged the same evaluation. */
  interReviewer: { evaluationId: string; expertA: string; expertB: string; result: Measured<InterReviewer> }[];
}

export async function measureAgainstReviews(
  tx: OrgScope,
  context: { databaseUrl: string; nodeEnv: string },
): Promise<ReviewMeasurement> {
  const { rows: reviews } = await tx.query<{
    id: string;
    expert_id: string;
    evaluation_request_id: string;
    agreement: OverallAgreement;
    credentials_snapshot: { issuingBody?: string; method?: string }[];
  }>(
    `SELECT id, expert_id, evaluation_request_id, agreement, credentials_snapshot
       FROM expert_reviews
      ORDER BY submitted_at`,
  );

  const placeholderReviews = reviews.filter((r) =>
    (r.credentials_snapshot ?? []).some(
      (c) => PLACEHOLDER.test(c.issuingBody ?? "") || (c.issuingBody ?? "").trim().length === 0,
    ),
  ).length;

  const { rows: judged } = await tx.query<{
    finding_id: string;
    review_id: string;
    expert_id: string;
    evaluation_request_id: string;
    dimension: string;
    agent_severity: Severity;
    verdict: ReviewedFinding["verdict"];
    corrected_severity: Severity | null;
  }>(
    `SELECT erf.finding_id,
            erf.review_id,
            er.expert_id,
            er.evaluation_request_id,
            ef.dimension,
            ef.severity        AS agent_severity,
            erf.verdict,
            erf.corrected_severity
       FROM expert_review_findings erf
       JOIN expert_reviews        er ON er.id = erf.review_id
       JOIN evaluation_findings   ef ON ef.id = erf.finding_id
      ORDER BY erf.created_at`,
  );

  const findings: ReviewedFinding[] = judged.map((r) => ({
    findingId: r.finding_id,
    reviewId: r.review_id,
    expertId: r.expert_id,
    evaluationId: r.evaluation_request_id,
    dimension: r.dimension,
    agentSeverity: r.agent_severity,
    verdict: r.verdict,
    correctedSeverity: r.corrected_severity,
  }));

  // Reviewer against reviewer, per evaluation that two or more people judged.
  const byEvaluation = new Map<string, Map<string, ReviewedFinding[]>>();
  for (const f of findings) {
    const experts = byEvaluation.get(f.evaluationId) ?? new Map<string, ReviewedFinding[]>();
    experts.set(f.expertId, [...(experts.get(f.expertId) ?? []), f]);
    byEvaluation.set(f.evaluationId, experts);
  }

  const interReviewer: ReviewMeasurement["interReviewer"] = [];
  for (const [evaluationId, experts] of byEvaluation) {
    const ids = [...experts.keys()].sort();
    for (let i = 0; i < ids.length; i += 1) {
      for (let k = i + 1; k < ids.length; k += 1) {
        const a = ids[i] as string;
        const b = ids[k] as string;
        interReviewer.push({
          evaluationId,
          expertA: a,
          expertB: b,
          result: interReviewerAgreement(experts.get(a) as ReviewedFinding[], experts.get(b) as ReviewedFinding[]),
        });
      }
    }
  }

  return {
    provenance: assessProvenance({
      databaseUrl: context.databaseUrl,
      nodeEnv: context.nodeEnv,
      placeholderReviews,
      reviewsFound: reviews.length,
    }),
    reviewsFound: reviews.length,
    expertsFound: new Set(reviews.map((r) => r.expert_id)).size,
    evaluationsReviewed: new Set(reviews.map((r) => r.evaluation_request_id)).size,
    panel: panelAgreement(reviews.map((r) => r.agreement)),
    findings: findingAgreement(findings),
    perDimension: perDimensionAgreement(findings),
    interReviewer,
  };
}
