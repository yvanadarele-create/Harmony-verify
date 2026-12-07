import type { Deps } from "../deps.ts";
import type { Router } from "../router.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { NotFound } from "../../lib/errors.ts";
import { findEvaluation } from "../../db/repositories.ts";
import { agentRunsFor } from "../../db/agent-runs.ts";
import { AGENTS } from "../../agents/index.ts";
import { ORCHESTRATOR_VERSION } from "../../agents/orchestrator.ts";

/**
 * The agent catalogue and the execution trace.
 *
 * Harmony Verify sells independence, and independence a customer cannot
 * inspect is a claim rather than a property. These two endpoints are what make
 * it inspectable: the first says which agents exist, what each is for, what
 * each is permitted to read and when each insists a human looks; the second
 * says which of them ran on a particular evaluation, in which order, and what
 * each decided.
 *
 * Both are read-only. The catalogue is a property of the deployment, not of
 * the organization, so it is the same for every caller — a customer comparing
 * two reports needs to know they were produced by the same panel.
 */
export function registerAgentRoutes(router: Router, deps: Deps): void {
  router.get("/v1/agents", async (ctx) => {
    // Authenticated but not organization-scoped: nothing here is tenant data.
    requirePrincipal(ctx.principal as never);

    const agents = AGENTS.ids().map((id) => {
      const a = AGENTS.latest(id);
      return {
        id: a.id,
        version: a.version,
        title: a.title,
        /**
         * `model-judgment` means a language model answers this agent's
         * question. `deterministic` means no model is involved at all, so the
         * agent's output is reproducible from its inputs.
         */
        execution: a.execution,
        dimensions: [...a.dimensions],
        dependsOn: [...a.dependsOn],
        scope: a.governance.scope,
        mayRead: [...a.governance.knowledgeSources],
        mustNot: [...a.governance.prohibited],
        escalatesWhen: [...a.governance.escalatesWhen],
        curatesReportFindings: a.curatesFindings === true,
      };
    });

    sendData(ctx.res, 200, {
      orchestrator: ORCHESTRATOR_VERSION,
      agents,
      note:
        "The model-judgment agents compose their questions into a single provider call rather than " +
        "each making one, so the number of agents does not set the cost of an evaluation. Agents marked " +
        "deterministic call no model and their output is reproducible from their inputs. No agent may " +
        "diagnose, prescribe, or state what a system should have output clinically; those limits are " +
        "listed per agent above and are repeated in the instructions the model receives.",
    });
  });

  router.get("/v1/evaluations/:id/trace", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "evaluation:read");
    const id = ctx.params["id"] as string;

    const trace = await deps.db.withOrg(p.organizationId, async (tx) => {
      // Checked first so a trace cannot confirm the existence of another
      // tenant's evaluation, even though RLS would return no rows for it.
      const evaluation = await findEvaluation(tx, id);
      if (!evaluation) return null;
      return { evaluation, runs: await agentRunsFor(tx, id) };
    });

    if (!trace) throw new NotFound("No evaluation with that id.");

    sendData(ctx.res, 200, {
      evaluationId: id,
      runs: trace.runs,
      note:
        "Each run is one orchestration of the agent panel. Steps carry counts, durations and decisions " +
        "only: no prompt text, no submitted output and no quoted material, so that erasing an " +
        "evaluation's content leaves nothing behind here. An evaluation submitted before this trace " +
        "was introduced has no runs recorded.",
    });
  });
}
