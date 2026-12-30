import type { Config } from "../config.ts";
import type { Db } from "../db/pool.ts";
import type { Logger } from "../lib/log.ts";
import type { PaystackClient } from "../billing/paystack.ts";
import type { RateLimiter } from "./rate-limit.ts";
import type { PixelDetector } from "../adam/detectors/pixels.ts";

export interface Deps {
  db: Db;
  config: Config;
  log: Logger;
  limiter: RateLimiter;
  /** Overridable so tests can freeze time. */
  now?: () => Date;
  /**
   * The payment provider.
   *
   * Injected rather than constructed inside the billing routes, for the same
   * reason the AI provider is: the payment path is the one place where a test
   * that reaches the real service would move real money. A suite supplies a
   * stub, and the absence of a stub in production is caught by `enabled` on
   * the config rather than by a network call failing.
   *
   * Null when no secret key is configured, which makes checkout answer 501
   * instead of pretending.
   */
  payments?: PaystackClient | null;
  /** Adam's image model. Built from the installed model file when not supplied. */
  pixels?: PixelDetector;
}

export const nowOf = (d: Deps): Date => (d.now ? d.now() : new Date());
