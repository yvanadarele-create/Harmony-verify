import { agentCostSummary, costTotals } from "../../db/agent-cost.ts";
import {
  evaluationOverview,
  expertSummary,
  qualitySummary,
  systemHealth,
} from "../../db/dashboard.ts";
import { AGENTS } from "../../agents/index.ts";
import { VALIDATION_CASES, MIXED_CASES, VALIDATION_DATASET_VERSION } from "../../db/validation-dataset.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import type { Router } from "../router.ts";
import type { Deps } from "../deps.ts";

/**
 * The operational dashboard.
 *
 * Every figure comes from a row. Where nothing has been measured the field
 * is null and a `notMeasured` list says which, because a founder reading
 * "£0.00 spent" needs to know whether that means the system is cheap or
 * that nothing has ever been costed.
 *
 * Scoped to the caller's organization like every other route: the
 * underlying queries run inside withOrg, so row-level security applies and
 * this is not an admin backdoor across tenants.
 */
export function registerDashboardRoutes(router: Router, deps: Deps): void {
  router.get("/v1/dashboard", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "organization:read");
    const days = clamp(Number.parseInt(ctx.query.get("days") ?? "30", 10), 1, 3650, 30);

    const data = await deps.db.withOrg(p.organizationId, async (tx) => {
      // Sequential, not Promise.all: these share one pooled client inside a
      // transaction and a client runs one query at a time.
      const overview = await evaluationOverview(tx, days);
      const quality = await qualitySummary(tx, days);
      const agents = await agentCostSummary(tx, days);
      const totals = await costTotals(tx, days);
      const experts = await expertSummary(tx, days);
      const health = await systemHealth(tx);
      return { overview, quality, agents, totals, experts, health };
    });

    /* What has not been measured, named rather than rendered as zero. */
    const notMeasured: string[] = [];
    if (data.totals.totalCostMillicents === null) {
      notMeasured.push(
        "Provider cost: no evaluation has run on a real provider, so there is no cost to report. " +
          "This is not £0 spent; it is nothing measured.",
      );
    }
    if (data.overview.byExecutionMode.real_provider === 0) {
      notMeasured.push(
        "Live-provider evaluation: PENDING — API credentials and funding required. " +
          "Every result in this window was produced by a deterministic stand-in.",
      );
    }
    if (data.quality.dimensionsNeverMeasured.length > 0) {
      notMeasured.push(
        `Rubric dimensions never scored in this window: ${data.quality.dimensionsNeverMeasured.join(", ")}.`,
      );
    }
    if (data.quality.dimensionsOnlySimulated.length > 0) {
      notMeasured.push(
        `Scored only by a simulated provider, so these numbers measure nothing about clinical ` +
          `performance: ${data.quality.dimensionsOnlySimulated.join(", ")}. They show the ` +
          `pipeline runs end to end and produces a figure of the right shape.`,
      );
    }
    if (data.experts.assignments === 0) {
      notMeasured.push(
        "Expert validation: no review has been assigned, so no agreement or reliability statistic exists.",
      );
    }

    sendData(ctx.res, 200, {
      generatedAt: new Date().toISOString(),
      windowDays: days,

      overview: data.overview,
      quality: {
        ...data.quality,
        dataset: {
          // Read from the dataset module, so the figure cannot drift from it.
          cases: VALIDATION_CASES.length + MIXED_CASES.length,
          collections: 2,
          version: VALIDATION_DATASET_VERSION,
        },
      },

      agents: {
        registered: AGENTS.ids().length,
        perAgent: data.agents,
        note:
          "Per-agent cost is an attribution of a shared provider call, not a measurement: the " +
          "orchestrator composes every model-judgment agent into one call. Each row carries the " +
          "basis it was produced on.",
      },

      cost: {
        ...data.totals,
        note:
          "totalCostMillicents is null when no costed execution has run. A null is not a zero.",
      },

      experts: data.experts,
      health: data.health,

      /* The honest part of the dashboard, and the reason it is a top-level
         field rather than a footnote. */
      notMeasured,
      liveProviderEvaluation:
        data.overview.byExecutionMode.real_provider > 0
          ? "ACTIVE"
          : "PENDING — API credentials and funding required",
    });
  });
}

const clamp = (n: number, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
