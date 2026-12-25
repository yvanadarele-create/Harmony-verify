import { hostname } from "node:os";
import { AgentInputInvalid, CostCeilingExceeded } from "../agent/clinical-output-agent.ts";
import { ModelRateUnknown, runOrchestratedEvaluation } from "../agents/evaluation.ts";
import { PROMPT_VERSION } from "../agent/prompt.ts";
import { databaseTraceSink } from "../db/agent-runs.ts";
import { RUBRIC } from "../agent/rubric.ts";
import { ModelResponseInvalid } from "../agent/guards.ts";
import type { Db } from "../db/pool.ts";
import {
  claimJob,
  completeJob,
  failJob,
  findEvaluationForUpdate,
  findModelProfile,
  findResult,
  loadEvaluationItems,
  loadEvaluationReferences,
  addWastedSpend,
  recordAudit,
  saveReport,
  saveResult,
  setEvaluationStatus,
  spendToday,
  type ClaimedJob,
} from "../db/repositories.ts";
import { recordAgentExecutions } from "../db/agent-cost.ts";
import { createProviderResolver } from "../providers/for-organization.ts";
import type { Logger } from "../lib/log.ts";
import { buildReportDocument, renderReportText } from "../reports/build.ts";
import { refreshReport } from "./report-refresh.ts";
import {
  costMillicents,
  ProviderAttemptsExhausted,
  withResilience,
  type CompletionProvider,
} from "../providers/index.ts";
import type { Config } from "../config.ts";
import { runRetentionSweep, type RetentionSweepResult } from "./retention.ts";
import { formatMillicents } from "../lib/money.ts";

/**
 * The job worker.
 *
 * It runs in the same process as the API for now, which is the right shape at
 * this size: one deployment, one log stream, no cross-service contract to keep
 * in sync. It is written so that separating it later is a change to
 * `src/index.ts` and nothing else — the loop takes its dependencies as
 * arguments and shares no state with the HTTP layer.
 *
 * The important property is recovery. A job is claimed with a lock and a
 * timestamp; if this process dies mid-evaluation the row stays in 'processing'
 * until the stale window passes, and the next worker picks it up. Nothing has
 * to be cleaned up by hand and nothing is lost.
 */

export interface WorkerHandle {
  stop(): Promise<void>;
  /** Runs one tick. Exposed so tests can drive it without a timer. */
  tick(): Promise<"idle" | "worked">;
  /** Runs the retention sweep now. Exposed so tests need not wait an hour. */
  sweep(): Promise<RetentionSweepResult>;
  readonly id: string;
}

export interface WorkerDeps {
  db: Db;
  config: Config;
  log: Logger;
  /**
   * The deployment's own provider, if it has one.
   *
   * Null is a supported state, not a degraded one. A deployment may carry no
   * key of its own and serve customers entirely on their own credentials —
   * that is what bring-your-own-key is for. Refusing to start the worker in
   * that case meant the whole queue stopped: no evaluations, and no report
   * refreshes either, while the customer's stored key sat there unused.
   */
  provider: CompletionProvider | null;
}

export function createWorker(deps: WorkerDeps): WorkerHandle {
  const id = `${hostname()}:${process.pid}:${Math.random().toString(36).slice(2, 8)}`;
  const log = deps.log.child({ worker: id });
  const platform = deps.provider === null ? null : withResilience(deps.provider, {
    timeoutMs: deps.config.ai.timeoutMs,
    maxAttempts: deps.config.ai.maxAttempts,
    log,
    // Retries must finish inside the window after which another worker treats
    // this job as abandoned. Three 60-second attempts plus backoff is over
    // three minutes against a five-minute window — close enough that a slower
    // vendor would have two workers running the same evaluation. Three
    // quarters of the window leaves room for the transaction that follows.
    overallTimeoutMs: Math.floor(deps.config.worker.staleAfterSeconds * 1000 * 0.75),
  });

  /**
   * The customer's own key, if they have stored one. Shared with the
   * conversational route rather than written twice: see
   * src/providers/for-organization.ts for why.
   */
  const providerFor = createProviderResolver({
    db: deps.db,
    config: deps.config,
    log,
    platform,
    overallTimeoutMs: Math.floor(deps.config.worker.staleAfterSeconds * 1000 * 0.75),
  });

  let stopped = false;
  let running: Promise<void> | null = null;

  async function tick(): Promise<"idle" | "worked"> {
    const job = await deps.db.withSystem((tx) =>
      claimJob(tx, id, deps.config.worker.staleAfterSeconds),
    );
    if (!job) return "idle";

    log.info("job claimed", { jobId: job.id, kind: job.kind, attempt: job.attempts });

    // A report refresh needs no model, so it is handled before a provider is
    // resolved. Resolving one first would make a deployment with no usable
    // credential unable to record a clinician's sign-off, which has nothing
    // to do with a model.
    if (job.kind === "report-refresh") {
      try {
        const outcome = await refreshReport(job, deps.db, log);
        log.info("job completed", { jobId: job.id, kind: job.kind, outcome });
      } catch (err) {
        await handleFailure(job, err, deps, platform, log);
      }
      return "worked";
    }

    // Resolved before the try so that the failure path bills against the same
    // model the attempt would have used, not the platform's.
    const resolved = await providerFor(job.organizationId);

    if (resolved.kind === "unusable") {
      log.error("stored provider credential could not be opened", {
        jobId: job.id,
        provider: resolved.providerName,
      });
      await handleFailure(job, new CredentialUnusable(resolved.providerName), deps, platform, log);
      return "worked";
    }

    const running = resolved.provider ?? platform;

    // No key of the deployment's own and none of the organization's either.
    // Failed rather than left queued: a job that waits forever tells the
    // customer nothing, and the reason here is a configuration fact that
    // will not change by retrying.
    if (running === null) {
      log.error("no model provider for this organization", {
        jobId: job.id,
        organizationId: job.organizationId,
      });
      await handleFailure(job, new NoProviderForOrganization(), deps, null, log);
      return "worked";
    }

    if (resolved.kind === "byok") {
      log.info("running on the organization's own provider key", {
        jobId: job.id,
        provider: running.name,
        model: running.model,
      });
    }

    try {
      // processJob marks the job complete inside the same transaction that
      // writes the result, so there is no window between the two.
      const outcome = await processJob(job, deps, running, resolved.kind === "byok", log);
      log.info("job completed", { jobId: job.id, outcome });
    } catch (err) {
      await handleFailure(job, err, deps, running, log);
    }
    return "worked";
  }

  /**
   * The retention sweep, run on an idle tick rather than on a timer.
   *
   * Erasing content is not urgent to the minute and must never compete with
   * evaluating, which is what a customer is waiting for — so it happens only
   * when there is no work in the queue, and at most once an hour.
   */
  let lastSweep = 0;
  async function maybeSweep(): Promise<void> {
    if (!deps.config.retention.purgeEnabled) return;
    const hour = 3_600_000;
    if (Date.now() - lastSweep < hour) return;
    lastSweep = Date.now();
    try {
      await runRetentionSweep({ db: deps.db, config: deps.config, log });
    } catch (err) {
      // A failed sweep must not stop the worker evaluating. It is logged at
      // error because content past its retention date still being here is
      // exactly what this is meant to prevent.
      log.error("retention sweep failed", { err });
    }
  }

  async function loop(): Promise<void> {
    while (!stopped) {
      try {
        const outcome = await tick();
        if (outcome === "idle") {
          await maybeSweep();
          await sleep(deps.config.worker.pollIntervalMs);
        }
      } catch (err) {
        // A failure in the loop itself (the database went away) must not kill
        // the worker; back off and try again.
        log.error("worker loop error", { err });
        await sleep(Math.max(2000, deps.config.worker.pollIntervalMs));
      }
    }
  }

  running = loop();

  return {
    id,
    tick,
    sweep: () => runRetentionSweep({ db: deps.db, config: deps.config, log }),
    async stop() {
      stopped = true;
      await running;
      log.info("worker stopped");
    },
  };
}

/**
 * The organization's daily provider spend is exhausted.
 *
 * Permanent for this attempt rather than retried: retrying inside the same day
 * would fail identically, and the customer needs to see the reason rather than
 * three silent attempts. A new submission after the window rolls over is a new
 * job and starts clean.
 */
export class SpendLimitExceeded extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpendLimitExceeded";
  }
}

/**
 * The organization stored a provider key, and it will not open.
 *
 * Distinct from having stored nothing, and deliberately not recoverable by
 * falling back to the platform's key: the customer asked for their account to
 * be used, so running the evaluation on someone else's is the wrong answer
 * even though it would succeed. Permanent, because the next attempt decrypts
 * the same bytes with the same ring and fails identically.
 */
/**
 * No provider at all: the deployment has no key and this organization has
 * stored none. Permanent until configuration changes, so retrying is waste.
 */
export class NoProviderForOrganization extends Error {
  constructor() {
    super(
      "No model provider is configured. Add your own provider key in the workspace, " +
        "or set one on the deployment.",
    );
    this.name = "NoProviderForOrganization";
  }
}

export class CredentialUnusable extends Error {
  // Declared rather than a constructor parameter property: the tests run under
  // --experimental-strip-types, which refuses that syntax even though tsc
  // accepts it.
  readonly providerName: string;
  constructor(providerName: string) {
    super(`The stored ${providerName} credential could not be opened.`);
    this.name = "CredentialUnusable";
    this.providerName = providerName;
  }
}

type JobOutcome = "evaluated" | "already-evaluated" | "orphaned" | "not-runnable";

/**
 * Runs one job.
 *
 * Two properties this has to hold, and previously did not:
 *
 *   **Atomic completion.** The result, the report, the evaluation's status and
 *   the job's own completion commit together. Before, the job was completed in
 *   a separate transaction, so a worker dying in between left the job in
 *   `processing`; the stale-reclaim then reran a finished evaluation, paid for
 *   a second model call, and ended with the evaluation marked `failed`.
 *
 *   **Idempotence.** A job for an evaluation that already has a result does no
 *   work at all. That is the same crash window seen from the other side: the
 *   reclaim is correct behaviour, so the rerun has to be harmless rather than
 *   prevented.
 */
async function processJob(
  job: ClaimedJob,
  deps: WorkerDeps,
  provider: CompletionProvider,
  /**
   * True when this evaluation runs on the organization's own provider key.
   *
   * Both spend ceilings below exist to cap what HARMONY VERIFY pays. When the
   * customer is paying their vendor directly there is no bill here to cap, so
   * applying them means refusing to run an evaluation on the strength of a
   * number about someone else's money. The customer's own cap is the one in
   * their vendor console, which they set and we cannot see.
   */
  ownKey: boolean,
  log: Logger,
): Promise<JobOutcome> {
  const loaded = await deps.db.withOrg(job.organizationId, async (tx) => {
    // FOR UPDATE. The cancel route takes this same lock, so the two no longer
    // decide from stale reads: whichever arrives second sees the first one's
    // committed decision instead of overwriting it.
    const evaluation = await findEvaluationForUpdate(tx, job.evaluationRequestId);
    if (!evaluation) return { kind: "orphaned" as const };

    // Has this already been done? If a previous attempt committed its result
    // and then died before completing the job, there is nothing left to do and
    // nothing to pay for.
    const existing = await findResult(tx, evaluation.id);
    if (existing) {
      await completeJob(tx, job.id);
      if (evaluation.status !== "completed") {
        // The result landed but the status did not, or a later attempt moved
        // it. Either way the evaluation is finished.
        await setEvaluationStatus(tx, evaluation.id, "completed");
      }
      return { kind: "already-evaluated" as const };
    }

    // A cancelled evaluation must not be revived by a job that outlived it.
    if (evaluation.status === "cancelled" || evaluation.status === "failed") {
      await completeJob(tx, job.id);
      return { kind: "not-runnable" as const, status: evaluation.status };
    }

    await setEvaluationStatus(tx, evaluation.id, "running");
    // In order, not Promise.all: both run on the one pooled client this
    // transaction holds, and a client executes one query at a time. pg
    // serialises them while warning it will throw in pg@9, so the parallelism
    // was never real and the warning was the only thing between this and a
    // breakage on the next upgrade.
    const items = await loadEvaluationItems(tx, evaluation.id);
    const references = await loadEvaluationReferences(tx, evaluation.id);
    return { kind: "run" as const, evaluation, items, references };
  });

  if (loaded.kind === "orphaned") {
    log.warn("job references an evaluation that no longer exists", { jobId: job.id });
    await deps.db.withOrg(job.organizationId, (tx) => completeJob(tx, job.id));
    return "orphaned";
  }
  if (loaded.kind === "already-evaluated") {
    log.info("job skipped: this evaluation already has a result", { jobId: job.id });
    return "already-evaluated";
  }
  if (loaded.kind === "not-runnable") {
    log.info("job skipped: the evaluation is no longer runnable", { jobId: job.id, status: loaded.status });
    return "not-runnable";
  }

  // With no provider there is no model to price the wasted attempt against,
  // and nothing was spent, so the rates are genuinely absent rather than zero.
  const rates = provider === null
    ? { inputMillicentsPerMTok: null, outputMillicentsPerMTok: null }
    : await deps.db.withSystem(async (tx) => {
        const profile = await findModelProfile(tx, provider.name, provider.model);
        return {
          inputMillicentsPerMTok: profile?.inputMillicentsPerMTok ?? null,
          outputMillicentsPerMTok: profile?.outputMillicentsPerMTok ?? null,
        };
      });

  // The spend ceiling, immediately before the only line in this file that
  // costs money. Cost has been recorded since the first evaluation and was
  // never once read back, so the whole defence was a per-evaluation estimate:
  // a submission loop, or an evaluation whose real token count ran past the
  // forecast, had nothing in front of it.
  //
  // Two things happen here. An organization already at its ceiling fails
  // permanently, with a message that says so. One below it has its per-
  // evaluation ceiling lowered to what is actually left, so the day's total
  // cannot be overshot by a single large evaluation either.
  const budget = await deps.db.withOrg(job.organizationId, async (tx) => {
    const spend = await spendToday(tx);
    const limit = spend.limitMillicents ?? deps.config.ai.orgDailySpendLimitCents * 1000;
    return { limit, spent: spend.spentMillicents, remaining: limit - spend.spentMillicents };
  });

  if (!ownKey && budget.remaining <= 0) {
    throw new SpendLimitExceeded(
      `This organization has reached its daily evaluation spend limit of ` +
        `${formatMillicents(budget.limit)} (${formatMillicents(budget.spent)} used). ` +
        `Nothing was evaluated and nothing was charged. The limit resets at 00:00 UTC.`,
    );
  }

  // The agent panel. Ten agents, one provider call: the model-judgment agents
  // compose their questions into a single request rather than each paying for
  // its own, and the deterministic ones call no model at all. See
  // src/agents/types.ts for why an agent is a unit of responsibility rather
  // than a unit of provider call.
  /*
   * The agents this submission is allowed to run, decided when it was
   * accepted and stored on the row. Null means all of them, which is every
   * submission made by a signed-in person and every key without a scope.
   *
   * Read from the evaluation rather than from the key: the key is long gone
   * by the time this runs, and re-reading it would let a later revocation
   * change what an already accepted submission does.
   */
  const plan = loaded.evaluation.agentScope
    ? loaded.evaluation.agentScope.map((id) => ({ id }))
    : undefined;

  const outcome = await runOrchestratedEvaluation(
    {
      title: loaded.evaluation.title,
      systemUnderTest: loaded.evaluation.systemUnderTest,
      taskContext: loaded.evaluation.taskContext,
      items: loaded.items,
      references: loaded.references,
      rubric: RUBRIC,
    },
    {
      provider,
      rates,
      log,
      plan,
      // undefined, not a number: runOrchestratedEvaluation skips the
      // pre-flight estimate entirely rather than being handed a ceiling it
      // cannot compute. That estimate is what refuses a model with no
      // model_profiles row, and refusing to spend the customer's own money on
      // their own model because we have not priced it is not a safety
      // property. Cost is still recorded below where a rate is known.
      maxCostMillicents: ownKey
        ? undefined
        : Math.min(deps.config.ai.maxCostCents * 1000, budget.remaining),
      // So the pre-flight ceiling forecasts what the retry loop can actually
      // spend, rather than one attempt of it.
      maxAttempts: deps.config.ai.maxAttempts,
      evaluationId: loaded.evaluation.id,
      // Writes agent_runs and agent_steps in its own transaction, so the
      // record of the work survives a failure to save the work.
      trace: databaseTraceSink(
        deps.db,
        {
          evaluationId: loaded.evaluation.id,
          organizationId: job.organizationId,
          rubricVersionId: loaded.evaluation.rubricVersionId,
          promptVersion: PROMPT_VERSION,
        },
        log,
      ),
    },
  );

  // Result, report, status and the job's own completion in one transaction.
  // A customer never sees a completed evaluation whose report is missing, and
  // a crash can no longer leave a finished evaluation looking unfinished.
  await deps.db.withOrg(job.organizationId, async (tx) => {
    const labelToId = new Map(loaded.references.map((r) => [r.label, r.id]));
    await saveResult(tx, loaded.evaluation.id, loaded.evaluation.rubricVersionId, outcome, labelToId);

    /* One cost record per agent, in the same transaction as the result.
       Separately would let an evaluation exist with no account of what it
       cost — the exact gap this table was added to close. */
    await recordAgentExecutions(tx, loaded.evaluation.id, null, outcome.agentExecutions);

    // An evaluation that succeeded on its third attempt was billed three
    // times. saveResult records the whole figure as this evaluation's cost, so
    // the wasted portion is noted separately for the audit trail — subtracting
    // it from the ledger would double-count it against the daily ceiling.
    if (outcome.attempts > 1) {
      log.info("evaluation needed more than one provider call", {
        evaluationId: loaded.evaluation.id,
        attempts: outcome.attempts,
        wastedInputTokens: outcome.wastedUsage.inputTokens,
        wastedOutputTokens: outcome.wastedUsage.outputTokens,
      });
    }

    const completedAt = new Date().toISOString();
    const doc = buildReportDocument(
      {
        evaluationId: loaded.evaluation.id,
        title: loaded.evaluation.title,
        systemUnderTest: loaded.evaluation.systemUnderTest,
        taskContext: loaded.evaluation.taskContext,
        submittedAt: loaded.evaluation.createdAt,
        completedAt,
        itemCount: loaded.items.length,
        referenceCount: loaded.references.length,
      },
      outcome,
    );
    await saveReport(tx, loaded.evaluation.id, doc, renderReportText(doc));
    await setEvaluationStatus(tx, loaded.evaluation.id, "completed");
    await recordAudit(tx, {
      actorType: "system",
      actorId: "worker",
      action: "evaluation.complete",
      targetType: "evaluation",
      targetId: loaded.evaluation.id,
      outcome: "allowed",
      metadata: {
        overallCalculable: outcome.overall.calculable,
        requiresHumanReview: outcome.escalation.required,
        provider: outcome.provider,
        model: outcome.model,
      },
    });
    await completeJob(tx, job.id);
  });

  return "evaluated";
}

async function handleFailure(
  job: ClaimedJob,
  err: unknown,
  deps: WorkerDeps,
  // Null when the failure IS that there was no provider: there is then no
  // model to bill the wasted attempt against, which is itself correct.
  provider: CompletionProvider | null,
  log: Logger,
): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);

  // Looked up here rather than threaded in from processJob: this path is also
  // reached when processJob threw before it got as far as reading them.
  //
  // With no provider there is no model to price the wasted attempt against,
  // and nothing was spent, so the rates are genuinely absent rather than zero.
  const rates = provider === null
    ? { inputMillicentsPerMTok: null, outputMillicentsPerMTok: null }
    : await deps.db.withSystem(async (tx) => {
        const profile = await findModelProfile(tx, provider.name, provider.model);
        return {
          inputMillicentsPerMTok: profile?.inputMillicentsPerMTok ?? null,
          outputMillicentsPerMTok: profile?.outputMillicentsPerMTok ?? null,
        };
      });
  // An input that will never become valid, or a ceiling that will always be
  // exceeded, is not worth three attempts.
  // A failure that will recur identically is not worth three job attempts on
  // top of the provider's own three. A wrong API key is the clearest case:
  // nine billed-or-refused calls and nine log lines say no more than one.
  const exhausted = err instanceof ProviderAttemptsExhausted ? err : null;
  const finalKind =
    exhausted !== null && (exhausted.lastKind === "auth" || exhausted.lastKind === "invalid-request");
  const permanent =
    err instanceof AgentInputInvalid ||
    err instanceof CostCeilingExceeded ||
    // No provider at all. The class declared `permanent = true` and nothing
    // read it, so the job was retried three times for a fact that cannot
    // change between attempts: a flag nobody reads looks exactly like a
    // guard until you watch the log.
    err instanceof NoProviderForOrganization ||
    // The rate will still be missing next time; retrying an unpriced model is
    // how a small misconfiguration becomes a large bill.
    err instanceof ModelRateUnknown ||
    err instanceof SpendLimitExceeded ||
    err instanceof ModelResponseInvalid ||
    err instanceof CredentialUnusable ||
    finalKind;

  log.error("job failed", { jobId: job.id, attempt: job.attempts, permanent, err });

  await deps.db.withOrg(job.organizationId, async (tx) => {
    // Before anything else: what did this cost? A failed evaluation writes no
    // result, so without this the provider calls it paid for would never reach
    // any cost figure, and the organization's daily ceiling would not know the
    // money had gone.
    if (exhausted !== null) {
      const spent = costMillicents(exhausted.wastedUsage, rates);
      if (spent !== null && spent > 0) {
        await addWastedSpend(tx, job.evaluationRequestId, spent);
        log.warn("recorded provider spend on a failed evaluation", {
          evaluationId: job.evaluationRequestId,
          attempts: exhausted.attempts,
          millicents: spent,
        });
      }
    }

    const outcome = permanent
      ? await failJob(tx, { ...job, attempts: job.maxAttempts }, message)
      : await failJob(tx, job, message);

    if (outcome.state === "dead") {
      // A dead job is never silently dropped: the evaluation is marked failed
      // so the customer sees a reason rather than a request stuck on 'queued'.
      await setEvaluationStatus(tx, job.evaluationRequestId, "failed", customerFacing(err, message));
      await recordAudit(tx, {
        actorType: "system",
        actorId: "worker",
        action: "evaluation.failed",
        targetType: "evaluation",
        targetId: job.evaluationRequestId,
        outcome: "error",
        reason: message.slice(0, 500),
      });
    }
  });
}

/** Our own validation messages are useful to a customer; a vendor's or a
 *  driver's are not, and may carry internals. */
function customerFacing(err: unknown, message: string): string {
  if (err instanceof AgentInputInvalid) return message;
  if (err instanceof CostCeilingExceeded) return message;
  if (err instanceof SpendLimitExceeded) return message;
  if (err instanceof NoProviderForOrganization) {
    /*
     * The one failure in this list the customer can fix in a minute, and it
     * used to fall through to "our team has the details" — which is true, and
     * useless: our team's detail is that THEY have not added a key. A message
     * that hides the one actionable fact is worse than no message, because it
     * sends someone to support for something no one else can do for them.
     */
    return (
      "No model provider is configured for your organization, so nothing was scored. " +
      "Add a model provider key under Workspace → Model provider, then resubmit this " +
      "evaluation. Nothing was charged."
    );
  }
  if (err instanceof CredentialUnusable) {
    return (
      "The model-provider key stored for your organization could not be used, so nothing was " +
      "scored. This evaluation was not run on any other account. Please store the key again " +
      "under Settings, then resubmit."
    );
  }
  if (err instanceof ModelResponseInvalid) {
    // Not "three times": this is raised by the agent's own schema check, which
    // runs after the provider wrapper has returned and is therefore attempted
    // once. The adapter retries a reply that is not JSON at all; a reply that
    // is JSON of the wrong shape reaches here on the first try. Saying three
    // would be telling a customer something that did not happen.
    return "The evaluator returned a response that did not match the expected structure. Nothing was scored. Please resubmit.";
  }
  if (err instanceof ProviderAttemptsExhausted) {
    // What kind of failure it was, in terms that mean something to the person
    // reading it, and never the vendor's own message — which may name a model,
    // an account or an internal limit.
    const failed: ProviderAttemptsExhausted = err;
    switch (failed.lastKind) {
      case "auth":
        return (
          "The evaluation service could not authenticate with its model provider. " +
          "This is a configuration fault on our side, not a problem with your submission. " +
          "Nothing was scored; our team has been notified."
        );
      case "rate-limited":
        return (
          `The model provider rate-limited this evaluation across ${failed.attempts} attempts. ` +
          "Nothing was scored. Please resubmit shortly."
        );
      case "malformed-response":
        return (
          `The evaluator returned an unusable response on ${failed.attempts} attempts. ` +
          "Nothing was scored. Please resubmit."
        );
      case "timeout":
      case "transport":
      case "server":
        return (
          `The model provider was unreachable across ${failed.attempts} attempts. ` +
          "Nothing was scored and the evaluation can be resubmitted."
        );
      default:
        return "The evaluation could not be completed. Our team has the details; please quote this evaluation id.";
    }
  }
  return "The evaluation could not be completed. Our team has the details; please quote this evaluation id.";
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
