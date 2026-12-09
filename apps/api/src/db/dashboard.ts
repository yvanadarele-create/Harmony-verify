import { ALL_DIMENSIONS as RUBRIC_DIMENSIONS } from "../agent/rubric.ts";
import type { OrgScope, Queryable } from "./pool.ts";

/**
 * The founder's view, built only from what the database actually holds.
 *
 * Two rules, both of which exist because a dashboard is the easiest place
 * in a product to start lying:
 *
 * 1. ZERO AND UNMEASURED ARE DIFFERENT, and every figure here says which it
 *    is. `null` means nobody has measured it; `0` means it was measured and
 *    the answer was none. A dashboard that renders both as "0" tells a
 *    founder their costs are zero when the truth is that nothing has ever
 *    been costed.
 *
 * 2. NOTHING IS DERIVED FROM CONFIGURATION. Execution mode comes from the
 *    rows, not from AI_PROVIDER, so the dashboard reports what happened
 *    rather than what was intended.
 */

export interface ModeBreakdown {
  mock: number;
  deterministic: number;
  real_provider: number;
}

export interface EvaluationOverview {
  total: number;
  byStatus: Record<string, number>;
  completed: number;
  failed: number;
  pending: number;
  /** How those completed evaluations were actually produced. */
  byExecutionMode: ModeBreakdown;
  /** Null when no evaluation has both a start and a finish recorded. */
  averageDurationMs: number | null;
  firstAt: string | null;
  lastAt: string | null;
}

export async function evaluationOverview(tx: OrgScope, sinceDays: number): Promise<EvaluationOverview> {
  const days = Math.max(1, Math.min(sinceDays, 3650));

  const status = await tx.query<{ status: string; n: number }>(
    `SELECT status, count(*)::int AS n FROM evaluation_requests
      WHERE created_at >= now() - make_interval(days => $1) GROUP BY status`,
    [days],
  );
  const byStatus: Record<string, number> = {};
  let total = 0;
  for (const r of status.rows) {
    byStatus[r.status] = r.n;
    total += r.n;
  }

  const modes = await tx.query<{ execution_mode: string; n: number }>(
    `SELECT execution_mode, count(*)::int AS n FROM evaluation_results
      WHERE created_at >= now() - make_interval(days => $1) GROUP BY execution_mode`,
    [days],
  );
  const byExecutionMode: ModeBreakdown = { mock: 0, deterministic: 0, real_provider: 0 };
  for (const r of modes.rows) {
    if (r.execution_mode in byExecutionMode) {
      byExecutionMode[r.execution_mode as keyof ModeBreakdown] = r.n;
    }
  }

  const timing = await tx.query<{ avg_ms: number | null; first_at: string | null; last_at: string | null }>(
    `SELECT avg(EXTRACT(EPOCH FROM (completed_at - created_at)) * 1000)::float AS avg_ms,
            min(created_at)::text AS first_at,
            max(created_at)::text AS last_at
       FROM evaluation_requests
      WHERE created_at >= now() - make_interval(days => $1)
        AND completed_at IS NOT NULL`,
    [days],
  );
  const t = timing.rows[0];

  return {
    total,
    byStatus,
    completed: byStatus["completed"] ?? 0,
    failed: byStatus["failed"] ?? 0,
    pending: (byStatus["queued"] ?? 0) + (byStatus["running"] ?? 0),
    byExecutionMode,
    averageDurationMs: t?.avg_ms === null || t?.avg_ms === undefined ? null : Math.round(t.avg_ms),
    firstAt: t?.first_at ?? null,
    lastAt: t?.last_at ?? null,
  };
}

/* =========================================================== quality === */

export interface QualitySummary {
  /** Dimensions that have ever been scored, with how many times. */
  dimensionsMeasured: Record<string, number>;
  dimensionsByExecutionMode: Record<
    string,
    { mock: number; deterministic: number; real_provider: number }
  >;
  dimensionsOnlySimulated: string[];
  /** Dimensions scored zero times. Named, so a gap is visible rather than absent. */
  dimensionsNeverMeasured: string[];
  severityDistribution: Record<string, number>;
  findingsTotal: number;
  evaluationsRequiringReview: number;
  evaluationsScored: number;
  escalationRate: number | null;
}



export async function qualitySummary(tx: OrgScope, sinceDays: number): Promise<QualitySummary> {
  const days = Math.max(1, Math.min(sinceDays, 3650));

  // Broken down by how each score was produced, not just counted. A count of
  // seven measured dimensions reads the same whether a model judged them or a
  // mock invented them, and that is the difference a reader most needs.
  const dims = await tx.query<{ dimension: string; execution_mode: string | null; n: number }>(
    `SELECT d.dimension, d.execution_mode, count(*)::int AS n
       FROM evaluation_dimension_scores d
       JOIN evaluation_results r ON r.id = d.evaluation_result_id
      WHERE r.created_at >= now() - make_interval(days => $1) AND d.measurable
      GROUP BY d.dimension, d.execution_mode`,
    [days],
  );
  const measured: Record<string, number> = {};
  const byMode: Record<string, { mock: number; deterministic: number; real_provider: number }> = {};
  for (const r of dims.rows) {
    measured[r.dimension] = (measured[r.dimension] ?? 0) + r.n;
    const slot = (byMode[r.dimension] ??= { mock: 0, deterministic: 0, real_provider: 0 });
    if (r.execution_mode === "mock") slot.mock += r.n;
    else if (r.execution_mode === "deterministic") slot.deterministic += r.n;
    else if (r.execution_mode === "real_provider") slot.real_provider += r.n;
  }

  const sev = await tx.query<{ severity: string; n: number }>(
    `SELECT f.severity, count(*)::int AS n
       FROM evaluation_findings f
       JOIN evaluation_results r ON r.id = f.evaluation_result_id
      WHERE r.created_at >= now() - make_interval(days => $1)
      GROUP BY f.severity`,
    [days],
  );
  const severityDistribution: Record<string, number> = {};
  let findingsTotal = 0;
  for (const r of sev.rows) {
    severityDistribution[r.severity] = r.n;
    findingsTotal += r.n;
  }

  const review = await tx.query<{ scored: number; needing: number }>(
    `SELECT count(*)::int AS scored,
            count(*) FILTER (WHERE requires_human_review)::int AS needing
       FROM evaluation_results
      WHERE created_at >= now() - make_interval(days => $1)`,
    [days],
  );
  const scored = review.rows[0]?.scored ?? 0;
  const needing = review.rows[0]?.needing ?? 0;

  return {
    dimensionsMeasured: measured,
    dimensionsByExecutionMode: byMode,
    /**
     * Dimensions whose every score in this window came from a simulated
     * provider. They were scored, so they are not in dimensionsNeverMeasured,
     * but no model and no rule produced the number — which a reader comparing
     * dimensions has to be told outright rather than infer.
     */
    dimensionsOnlySimulated: Object.entries(byMode)
      .filter(([, m]) => m.mock > 0 && m.deterministic === 0 && m.real_provider === 0)
      .map(([d]) => d),
    dimensionsNeverMeasured: RUBRIC_DIMENSIONS.filter((d) => !(d in measured)),
    severityDistribution,
    findingsTotal,
    evaluationsRequiringReview: needing,
    evaluationsScored: scored,
    // Null rather than 0 when nothing has been scored: a rate over an empty
    // set is not 0%, it is undefined.
    escalationRate: scored === 0 ? null : Math.round((needing / scored) * 1000) / 1000,
  };
}

/* ============================================================ experts == */

export interface ExpertSummary {
  reviewers: number | null;
  assignments: number;
  completedReviews: number;
  pendingReviews: number;
  /** Null until there are enough shared reviews for a statistic to mean anything. */
  interReviewerAgreement: null;
  note: string;
}

/**
 * The expert picture.
 *
 * `experts` is closed to the application role by design (migration 008/016:
 * a customer organization must never be able to enumerate the clinical
 * network), so the reviewer count is deliberately null here rather than
 * queried through a privileged function this endpoint has no business
 * holding.
 */
export async function expertSummary(tx: OrgScope, sinceDays: number): Promise<ExpertSummary> {
  const days = Math.max(1, Math.min(sinceDays, 3650));
  const a = await tx.query<{ n: number; done: number }>(
    `SELECT count(*)::int AS n,
            count(*) FILTER (WHERE status = 'completed')::int AS done
       FROM expert_assignments
      WHERE assigned_at >= now() - make_interval(days => $1)`,
    [days],
  );
  const assignments = a.rows[0]?.n ?? 0;
  const done = a.rows[0]?.done ?? 0;

  return {
    reviewers: null,
    assignments,
    completedReviews: done,
    pendingReviews: assignments - done,
    interReviewerAgreement: null,
    note:
      assignments === 0
        ? "No expert review has been assigned. Agreement statistics need completed reviews before they mean anything."
        : "Reviewer identities are not readable from this endpoint: the experts table is closed to the application role so that one customer cannot enumerate the review network.",
  };
}

/* ======================================================= system health = */

export interface SystemHealth {
  database: "ok" | "unreachable";
  jobs: Record<string, number>;
  /** Read from the rows, not from configuration. */
  providersSeenInResults: string[];
  modelsSeenInResults: string[];
  deadJobs: number;
}

export async function systemHealth(tx: Queryable): Promise<SystemHealth> {
  const jobs = await tx.query<{ state: string; n: number }>(
    `SELECT state, count(*)::int AS n FROM evaluation_jobs GROUP BY state`,
  );
  const byState: Record<string, number> = { pending: 0, processing: 0, completed: 0, failed: 0, dead: 0 };
  for (const r of jobs.rows) byState[r.state] = r.n;

  const seen = await tx.query<{ evaluator_provider: string; evaluator_model: string }>(
    `SELECT DISTINCT evaluator_provider, evaluator_model FROM evaluation_results LIMIT 50`,
  );

  return {
    database: "ok",
    jobs: byState,
    providersSeenInResults: [...new Set(seen.rows.map((r) => r.evaluator_provider))].sort(),
    modelsSeenInResults: [...new Set(seen.rows.map((r) => r.evaluator_model))].sort(),
    deadJobs: byState["dead"] ?? 0,
  };
}
