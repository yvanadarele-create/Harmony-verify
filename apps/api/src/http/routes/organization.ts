import type { Deps } from "../deps.ts";
import type { Router } from "../router.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { spendToday, usageSummary } from "../../db/repositories.ts";
import { formatMillicents, secondsUntilUtcMidnight } from "../../lib/money.ts";

/**
 * What the organization can see about itself.
 *
 * This exists because of a gap the spend ceiling opened. Submissions are
 * refused with `429 spend_limit_reached` once the day's allowance is used,
 * and until now there was no way for a customer to see that coming: the only
 * way to learn the limit was to hit it. A limit nobody can observe is a
 * surprise outage, not a control.
 *
 * Everything here is read-only. The ceiling is deliberately not editable over
 * the API — `organizations` is read-only to the application role precisely so
 * that the party being limited cannot raise its own limit.
 */
export function registerOrganizationRoutes(router: Router, deps: Deps): void {
  router.get("/v1/usage", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "organization:read");

    const data = await deps.db.withOrg(p.organizationId, async (tx) => {
      const spend = await spendToday(tx);
      const summary = await usageSummary(tx);
      return { spend, summary };
    });

    const limit = data.spend.limitMillicents ?? deps.config.ai.orgDailySpendLimitCents * 1000;
    const remaining = Math.max(0, limit - data.spend.spentMillicents);

    sendData(ctx.res, 200, {
      // Millicents are the unit everything is stored in; the formatted figure
      // is alongside so nobody has to divide by 100,000 in their head and get
      // it wrong in a dashboard.
      spendToday: {
        usedMillicents: data.spend.spentMillicents,
        limitMillicents: limit,
        remainingMillicents: remaining,
        used: formatMillicents(data.spend.spentMillicents),
        limit: formatMillicents(limit),
        remaining: formatMillicents(remaining),
        limitSource: data.spend.limitMillicents === null ? "deployment-default" : "organization",
        windowResetsInSeconds: secondsUntilUtcMidnight(),
        windowResetsAt: new Date(
          Date.now() + secondsUntilUtcMidnight() * 1000,
        ).toISOString().replace(/\.\d+Z$/, "Z"),
        /** True when the next submission will be refused. */
        exhausted: remaining <= 0,
      },
      evaluations: data.summary,
      note:
        "Spend covers provider calls for this organization today, in UTC, and includes attempts " +
        "that produced no result. The ceiling is not editable over the API: it is held where the " +
        "organization being limited cannot change it.",
    });
  });
}
