import type { OrgScope, Queryable } from "./pool.ts";
import type { AgentExecutionRecord } from "../agents/cost.ts";

/**
 * Writing and reading per-agent cost.
 *
 * Insert-only by design: the application role has no UPDATE or DELETE on
 * agent_executions (migration 021). A cost record that can be edited after
 * the fact is not an accounting record, and the one question this table
 * exists to answer — what does each agent cost to operate — is worthless if
 * the history can be tidied up.
 */

export async function recordAgentExecutions(
  tx: OrgScope,
  evaluationRequestId: string,
  agentRunId: string | null,
  records: readonly AgentExecutionRecord[],
): Promise<number> {
  let written = 0;
  for (const r of records) {
    await tx.query(
      `INSERT INTO agent_executions
         (organization_id, evaluation_request_id, agent_run_id, agent_id, agent_version,
          execution_mode, provider, model, model_version,
          input_tokens, output_tokens, cached_tokens,
          cost_basis, attribution_method, attributed_share, pricing_version, cost_millicents,
          duration_ms, retries, outcome, skipped_reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [
        tx.organizationId, evaluationRequestId, agentRunId, r.agentId, r.agentVersion,
        r.executionMode, r.provider, r.model, r.modelVersion,
        r.inputTokens, r.outputTokens, r.cachedTokens,
        r.costBasis, r.attributionMethod, r.attributedShare, r.pricingVersion, r.costMillicents,
        r.durationMs, r.retries, r.outcome, r.skippedReason,
      ],
    );
    written += 1;
  }
  return written;
}

/* ============================================================ reporting = */

export interface AgentCostRow {
  agentId: string;
  agentVersion: string;
  executions: number;
  ok: number;
  failed: number;
  skipped: number;
  retries: number;
  /** Null when nothing with a real cost has ever run. Never zero standing in. */
  totalCostMillicents: number | null;
  averageCostMillicents: number | null;
  /** How many of those executions carry a money figure at all. */
  costedExecutions: number;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  averageDurationMs: number | null;
  /** Which bases appear, so a reader knows if a figure is attribution or measurement. */
  costBases: string[];
  executionModes: string[];
}

/**
 * Per-agent cost, across every evaluation this organization has run.
 *
 * `SUM` over an all-NULL set is NULL in Postgres, which is exactly right
 * here and is relied on: an agent that has only ever run on the mock
 * reports a null total rather than 0, so the dashboard can say "not
 * measured" instead of "free".
 */
export async function agentCostSummary(tx: OrgScope | Queryable, sinceDays: number): Promise<AgentCostRow[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT agent_id, agent_version,
            count(*)::int                                        AS executions,
            count(*) FILTER (WHERE outcome = 'ok')::int          AS ok,
            count(*) FILTER (WHERE outcome = 'failed')::int      AS failed,
            count(*) FILTER (WHERE outcome = 'skipped')::int     AS skipped,
            COALESCE(sum(retries), 0)::int                       AS retries,
            sum(cost_millicents)::int                            AS total_cost,
            count(*) FILTER (WHERE cost_millicents IS NOT NULL)::int AS costed,
            sum(input_tokens)::bigint                            AS in_tok,
            sum(output_tokens)::bigint                           AS out_tok,
            avg(duration_ms)::float                              AS avg_ms,
            array_agg(DISTINCT cost_basis)                       AS bases,
            array_agg(DISTINCT execution_mode)                   AS modes
       FROM agent_executions
      WHERE created_at >= now() - make_interval(days => $1)
      GROUP BY agent_id, agent_version
      ORDER BY agent_id`,
    [Math.max(1, Math.min(sinceDays, 3650))],
  );

  return rows.map((r) => {
    const total = (r["total_cost"] as number | null) ?? null;
    const costed = r["costed"] as number;
    return {
      agentId: r["agent_id"] as string,
      agentVersion: r["agent_version"] as string,
      executions: r["executions"] as number,
      ok: r["ok"] as number,
      failed: r["failed"] as number,
      skipped: r["skipped"] as number,
      retries: r["retries"] as number,
      totalCostMillicents: total,
      // Averaged over the executions that HAVE a cost, not over all of them:
      // dividing a real cost by a denominator padded with mock runs would
      // understate what the agent costs whenever it actually runs.
      averageCostMillicents: total === null || costed === 0 ? null : Math.round(total / costed),
      costedExecutions: costed,
      totalInputTokens: (r["in_tok"] as number | null) ?? null,
      totalOutputTokens: (r["out_tok"] as number | null) ?? null,
      averageDurationMs: r["avg_ms"] === null ? null : Math.round(r["avg_ms"] as number),
      costBases: ((r["bases"] as string[] | null) ?? []).filter((x) => x !== null),
      executionModes: ((r["modes"] as string[] | null) ?? []).filter((x) => x !== null),
    };
  });
}

export interface CostTotals {
  evaluations: number;
  agentExecutions: number;
  /** Null when nothing costed has run. */
  totalCostMillicents: number | null;
  costedEvaluations: number;
  averageCostPerCostedEvaluationMillicents: number | null;
  byMode: Record<string, number>;
  byProvider: Record<string, number>;
  byModel: Record<string, number>;
  retriedExecutions: number;
  failedExecutions: number;
}

export async function costTotals(tx: OrgScope | Queryable, sinceDays: number): Promise<CostTotals> {
  const days = Math.max(1, Math.min(sinceDays, 3650));
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT count(*)::int                                            AS executions,
            count(DISTINCT evaluation_request_id)::int               AS evaluations,
            sum(cost_millicents)::int                                AS total_cost,
            count(DISTINCT evaluation_request_id)
              FILTER (WHERE cost_millicents IS NOT NULL)::int        AS costed_evals,
            count(*) FILTER (WHERE retries > 0)::int                 AS retried,
            count(*) FILTER (WHERE outcome = 'failed')::int          AS failed
       FROM agent_executions
      WHERE created_at >= now() - make_interval(days => $1)`,
    [days],
  );
  const r = rows[0] ?? {};

  const group = async (column: string): Promise<Record<string, number>> => {
    const out: Record<string, number> = {};
    const res = await tx.query<{ k: string | null; n: number }>(
      `SELECT ${column} AS k, count(*)::int AS n FROM agent_executions
        WHERE created_at >= now() - make_interval(days => $1) GROUP BY 1`,
      [days],
    );
    for (const row of res.rows) out[row.k ?? "(none)"] = row.n;
    return out;
  };

  const total = (r["total_cost"] as number | null) ?? null;
  const costedEvals = (r["costed_evals"] as number | null) ?? 0;

  return {
    evaluations: (r["evaluations"] as number | null) ?? 0,
    agentExecutions: (r["executions"] as number | null) ?? 0,
    totalCostMillicents: total,
    costedEvaluations: costedEvals,
    averageCostPerCostedEvaluationMillicents:
      total === null || costedEvals === 0 ? null : Math.round(total / costedEvals),
    byMode: await group("execution_mode"),
    byProvider: await group("provider"),
    byModel: await group("model"),
    retriedExecutions: (r["retried"] as number | null) ?? 0,
    failedExecutions: (r["failed"] as number | null) ?? 0,
  };
}
