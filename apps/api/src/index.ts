import { createPaystackClient } from "./billing/paystack.ts";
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

  // Constructed once, here, so that the only place holding the Paystack secret
  // is this closure. A route reaches the provider through deps and never reads
  // the key: nothing below the entry point can log it by accident.
  const payments = config.billing.enabled && config.billing.paystackSecretKey !== null
    ? createPaystackClient({
        secretKey: config.billing.paystackSecretKey,
        callbackUrl: config.billing.callbackUrl,
      })
    : null;
  if (payments === null && config.billing.misspelledKeyNames.length > 0) {
    // An error, not a warning. Somebody has gone to the trouble of putting a
    // Paystack key on this deployment and it is doing nothing, which is the
    // one state where "billing is off" is certainly not what was intended.
    log.error("billing: a Paystack key is set under a name this service does not read", {
      found: config.billing.misspelledKeyNames.join(", "),
      expected: "PAYSTACK_SECRET_KEY",
      effect: "checkout answers 501 exactly as if no key had been set at all",
      fix: "rename the variable; the value does not need to change",
    });
  } else if (payments === null) {
    log.info("billing: no payment provider configured", {
      effect: "checkout answers 501; the catalogue still reports prices",
    });
  }

  const deps = {
    db,
    config,
    log,
    limiter: createRateLimiter({ max: config.rateLimit.max, windowMs: config.rateLimit.windowMs }),
    payments,
  };

  const { close: closeServer } = startServer(deps);

  let worker: { stop(): Promise<void> } | null = null;
  if (config.worker.enabled) {
    try {
      worker = createWorker({ db, config, log, provider: createProvider(config) });
      log.info("worker started", { provider: config.ai.provider, model: config.ai.model });
    } catch (err) {
      if (!(err instanceof ProviderNotConfigured)) throw err;

      // THE DEPLOYMENT HAS NO KEY OF ITS OWN. That is a supported way to run
      // — customers bring their own — so the worker still starts, resolving
      // a provider per organization at claim time.
      //
      // Not starting it meant the entire queue stopped: evaluations never
      // ran, report refreshes never ran, and a customer who had stored their
      // own key watched their work sit in "queued" forever while the key
      // they had supplied was never reached. The warning said "no AI
      // provider configured", which was true of the deployment and wrong
      // about the customer.
      if (config.ai.credentialEncryptionKeys.length > 0) {
        worker = createWorker({ db, config, log, provider: null });
        log.info("worker started with no platform provider; each job runs on its organization's own key", {
          reason: err.message,
        });
      } else {
        // No platform key and no way to store a customer's one either, so
        // nothing could run. The API still serves rather than refusing to
        // boot, and this is the honest description of the state.
        log.warn("worker not started: no provider, and bring-your-own-key is off", {
          message: err.message,
        });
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
