import type { Config } from "../config.ts";
import type { Db } from "../db/pool.ts";
import type { Logger } from "../lib/log.ts";
import type { RateLimiter } from "./rate-limit.ts";

export interface Deps {
  db: Db;
  config: Config;
  log: Logger;
  limiter: RateLimiter;
  /** Overridable so tests can freeze time. */
  now?: () => Date;
}

export const nowOf = (d: Deps): Date => (d.now ? d.now() : new Date());
