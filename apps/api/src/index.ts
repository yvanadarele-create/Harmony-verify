import { describeConfig, loadConfig, MissingConfig } from "./config.ts";
import { createDb } from "./db/pool.ts";
import { createRateLimiter } from "./http/rate-limit.ts";
import { startServer } from "./http/server.ts";
import { createWorker } from "./jobs/worker.ts";
import { createLogger } from "./lib/log.ts";
import { createProvider, ProviderNotConfigured } from "./providers/index.ts";

/**
 * Entry point. API and worker in one process.
 *
 * Splitting them later means deleting one of the two blocks below and running
 * this file twice with different flags — nothing else in the codebase assumes
 * they share a process.
 */
async function main(): Promise<void> {
  const log = createLogger();

  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof MissingConfig) {
      log.error("cannot start", { message: err.message });
      process.exitCode = 78; // EX_CONFIG
      return;
    }
    throw err;
  }

  log.info("starting", describeConfig(config));

  const db = createDb(config.databaseUrl, log);
  if (!(await db.healthy())) {
    log.error("cannot start: the database is not reachable", { hint: "Check DATABASE_URL and that Postgres is running." });
    await db.close();
    process.exitCode = 75; // EX_TEMPFAIL
    return;
  }

  const deps = {
    db,
    config,
    log,
    limiter: createRateLimiter({ max: config.rateLimit.max, windowMs: config.rateLimit.windowMs }),
  };

  const { close: closeServer } = startServer(deps);

  let worker: { stop(): Promise<void> } | null = null;
  if (config.worker.enabled) {
    try {
      worker = createWorker({ db, config, log, provider: createProvider(config) });
      log.info("worker started", { provider: config.ai.provider, model: config.ai.model });
    } catch (err) {
      if (err instanceof ProviderNotConfigured) {
        // The API still serves. Evaluations queue up and run once a provider
        // is configured, which is better than refusing to boot.
        log.warn("worker not started: no AI provider configured", { message: err.message });
      } else {
        throw err;
      }
    }
  }

  const shutdown = async (signal: string): Promise<void> => {
    log.info("shutting down", { signal });
    await closeServer().catch((err) => log.error("server close failed", { err }));
    if (worker) await worker.stop().catch((err) => log.error("worker stop failed", { err }));
    await db.close().catch((err) => log.error("pool close failed", { err }));
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

void main().catch((err: unknown) => {
  // Last resort: structured, so it is greppable alongside everything else.
  process.stdout.write(
    `${JSON.stringify({ t: new Date().toISOString(), level: "error", msg: "fatal", err: String(err) })}\n`,
  );
  process.exit(1);
});
