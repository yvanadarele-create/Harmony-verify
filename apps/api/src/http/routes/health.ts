import { jobStats } from "../../db/repositories.ts";
import { sendData, sendJson } from "../respond.ts";
import type { Router } from "../router.ts";
import type { Deps } from "../deps.ts";

/**
 * Two endpoints, deliberately not one.
 *
 * /health (also served as /health/live) says the process is up and is what a
 * load balancer should watch.
 * /health/ready says the process can actually do work, which means the
 * database answers. Conflating them makes a deploy roll back because the
 * database blipped, or keeps sending traffic to a process that cannot serve it.
 */
export function registerHealthRoutes(router: Router, deps: Deps, startedAt: number): void {
  const liveness = (ctx: { res: Parameters<typeof sendData>[0] }): void => {
    sendData(ctx.res, 200, {
      status: "ok",
      service: "harmony-api",
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      time: new Date().toISOString(),
    });
  };

  router.get("/health", liveness);
  // The same handler under the name most orchestrators expect. /health is the
  // liveness probe and always was; this alias exists because someone looking
  // for /health/live and getting a 404 reasonably concludes the service has no
  // liveness endpoint, and then watches /health/ready instead — which fails
  // when the database blips and rolls back a deploy that was fine.
  router.get("/health/live", liveness);

  router.get("/health/ready", async (ctx) => {
    const dbOk = await deps.db.healthy();
    if (!dbOk) {
      sendJson(ctx.res, 503, {
        error: { code: "not_ready", message: "The database is not reachable.", details: null, requestId: ctx.requestId },
      });
      return;
    }
    const jobs = await deps.db.withSystem((tx) => jobStats(tx)).catch(() => null);
    sendData(ctx.res, 200, {
      status: "ready",
      database: "ok",
      aiProvider: deps.config.ai.provider,
      aiProviderConfigured:
        deps.config.ai.provider === "mock" ||
        (deps.config.ai.provider === "anthropic" && deps.config.ai.anthropicApiKey !== null) ||
        (deps.config.ai.provider === "openai" && deps.config.ai.openaiApiKey !== null),
      worker: deps.config.worker.enabled ? "enabled" : "disabled",
      jobs,
    });
  });
}
