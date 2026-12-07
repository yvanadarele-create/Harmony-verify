/**
 * Persisting an orchestration trace.
 *
 * `agent_runs` and `agent_steps` were added with the expert infrastructure and
 * had never been written to — schema with no writer, which is the same thing as
 * no audit trail with the paperwork to suggest otherwise. This is the writer.
 *
 * One `agent_runs` row per orchestration, carrying the panel's identity and the
 * provider that served it, and one `agent_steps` row per step the orchestrator
 * recorded: the plan it resolved, the applicability decisions, each provider
 * call, each agent, and the completion.
 *
 * What does NOT go in: prompt text, output text, reference text, or any quote
 * from the material. `agent_steps.detail` holds counts, durations and
 * decisions. The erasure path in `erase_evaluation_content` does not clear this
 * table, so content written here would outlive the retention guarantee — and a
 * retention guarantee with a hole in it is worse than none, because the
 * customer has been told otherwise. `test/agents.test.ts` asserts the trace
 * carries no submitted content, and that assertion is what keeps this true.
 */

import type { Db, OrgScope } from "./pool.ts";
import type { Logger } from "../lib/log.ts";
import type { TraceSink, TraceStep } from "../agents/orchestrator.ts";

export interface TraceTarget {
  evaluationId: string;
  organizationId: string;
  rubricVersionId: string;
  /** Whatever identifies the prompt composition that produced this run. */
  promptVersion: string;
}

/** Writes one run and its steps inside a single tenant-scoped transaction. */
export async function recordAgentRun(
  tx: OrgScope,
  target: Omit<TraceTarget, "organizationId">,
  run: Parameters<TraceSink["record"]>[0],
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO agent_runs (
       evaluation_request_id, organization_id, agent_version, prompt_version,
       rubric_version_id, provider, model, model_version, attempts,
       outcome, failure_kind, started_at, finished_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      target.evaluationId,
      tx.organizationId,
      run.orchestratorVersion,
      target.promptVersion,
      target.rubricVersionId,
      // A plan of only deterministic agents makes no provider call, so these
      // columns are NOT NULL with nothing truthful to put in them. "none" says
      // what happened rather than naming a vendor that was never contacted.
      run.provider.length > 0 ? run.provider : "none",
      run.model.length > 0 ? run.model : "none",
      run.modelVersion,
      run.attempts,
      run.outcome,
      run.failureKind,
      run.startedAt.toISOString(),
      run.finishedAt.toISOString(),
    ],
  );
  const runId = rows[0]?.id;
  if (!runId) throw new Error("agent_runs did not return an id.");

  for (const step of run.steps) {
    await tx.query(
      `INSERT INTO agent_steps (agent_run_id, organization_id, ordinal, step, detail)
       VALUES ($1, $2, $3, $4, $5)`,
      [runId, tx.organizationId, step.ordinal, step.step.slice(0, 100), JSON.stringify(step.detail)],
    );
  }
  return runId;
}

/**
 * A sink that writes to the database in its own transaction.
 *
 * Its own, deliberately: the trace says what the panel did, and it is most
 * worth having when the evaluation that follows it fails. Enlisting it in the
 * result transaction would roll the record of the work away along with the
 * work.
 *
 * A failure to write the trace is logged and swallowed. An audit record is not
 * worth failing a completed evaluation over, and the alternative — a customer
 * seeing their evaluation fail because a telemetry insert did — is worse than
 * a gap in the trace that the log explains.
 */
export function databaseTraceSink(db: Db, target: TraceTarget, log: Logger): TraceSink {
  return {
    async record(run) {
      try {
        const id = await db.withOrg(target.organizationId, (tx) =>
          recordAgentRun(tx, target, run),
        );
        log.info("agent run recorded", {
          agentRunId: id,
          evaluationId: target.evaluationId,
          steps: run.steps.length,
        });
      } catch (err) {
        log.warn("agent run could not be recorded", {
          evaluationId: target.evaluationId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };
}

/** For the API: the trace of an evaluation's runs, newest first. */
export async function agentRunsFor(
  tx: OrgScope,
  evaluationId: string,
): Promise<
  {
    id: string;
    orchestratorVersion: string;
    provider: string;
    model: string;
    attempts: number;
    outcome: string;
    startedAt: string;
    finishedAt: string;
    steps: TraceStep[];
  }[]
> {
  const { rows } = await tx.query<{
    id: string;
    agent_version: string;
    provider: string;
    model: string;
    attempts: number;
    outcome: string;
    started_at: Date;
    finished_at: Date;
  }>(
    `SELECT id, agent_version, provider, model, attempts, outcome, started_at, finished_at
       FROM agent_runs
      WHERE evaluation_request_id = $1
      ORDER BY started_at DESC`,
    [evaluationId],
  );

  const out = [];
  for (const r of rows) {
    const { rows: steps } = await tx.query<{ ordinal: number; step: string; detail: Record<string, unknown> }>(
      `SELECT ordinal, step, detail FROM agent_steps WHERE agent_run_id = $1 ORDER BY ordinal`,
      [r.id],
    );
    out.push({
      id: r.id,
      orchestratorVersion: r.agent_version,
      provider: r.provider,
      model: r.model,
      attempts: r.attempts,
      outcome: r.outcome,
      startedAt: r.started_at.toISOString(),
      finishedAt: r.finished_at.toISOString(),
      steps: steps.map((s) => ({ ordinal: s.ordinal, step: s.step, detail: s.detail })),
    });
  }
  return out;
}
