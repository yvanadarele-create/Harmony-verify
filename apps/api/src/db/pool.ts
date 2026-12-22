import pg from "pg";
import type { Logger } from "../lib/log.ts";
import { LEARN_ORGANIZATION_ID } from "../learn/platform.ts";

// An empty or malformed id would make harmony_current_user() NULL, which is
// safe (nothing private visible) but hides a bug. Refuse it at the boundary.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The database boundary.
 *
 * Everything the application does to Postgres goes through `withOrg` or
 * `withSystem`. That is deliberate: `withOrg` opens a transaction and sets the
 * tenant for its lifetime before the caller's first query runs, so a handler
 * physically cannot read another organization's rows even if its SQL forgets
 * to filter. `withSystem` is the unscoped escape hatch, used by migrations,
 * sign-in (which has no organization yet) and the worker's claim step.
 */

export type Row = Record<string, unknown>;

export interface Queryable {
  query<T extends Row = Row>(text: string, values?: readonly unknown[]): Promise<{ rows: T[]; rowCount: number }>;
}

/** A connection whose tenant is pinned. The type exists so a repository can
 *  state in its signature that it must be given a scoped transaction. */
export interface OrgScope extends Queryable {
  readonly organizationId: string;
}

/** A connection pinned to the learning platform AND to one person. Learners'
 *  own rows are isolated by person, not by tenant. */
export interface LearnerScope extends OrgScope {
  readonly userId: string;
}

export interface Db {
  withOrg<T>(organizationId: string, fn: (tx: OrgScope) => Promise<T>): Promise<T>;
  /**
   * Runs as one learner: sets the platform organization and harmony.user_id
   * for the transaction, so the database decides which work and which paid
   * content this person may see, whatever the handler's SQL says.
   */
  withLearner<T>(userId: string, fn: (tx: LearnerScope) => Promise<T>): Promise<T>;
  withSystem<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  healthy(): Promise<boolean>;
  close(): Promise<void>;
  readonly pool: pg.Pool;
}

// Numeric columns arrive as strings by default so that arbitrary precision is
// not silently lost. Our numerics are scores and token counts, all well inside
// a double, and a score that arrives as "82.50" breaks arithmetic downstream.
pg.types.setTypeParser(1700, (v: string) => (v === null ? null : Number.parseFloat(v)));
// bigint: our only use is token and millicent counters, far below 2^53.
pg.types.setTypeParser(20, (v: string) => (v === null ? null : Number.parseInt(v, 10)));

export function createDb(connectionString: string, log: Logger, max = 10): Db {
  const pool = new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: "harmony-api",
  });

  pool.on("error", (err) => log.error("idle database client errored", { err }));

  async function run<T>(fn: (tx: Queryable, client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const tx: Queryable = {
        query: async (text, values) => {
          const r = await client.query(text, values as unknown[]);
          return { rows: r.rows, rowCount: r.rowCount ?? 0 };
        },
      };
      const out = await fn(tx, client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* the connection is already gone; the pool will discard it */
      }
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    pool,

    async withOrg(organizationId, fn) {
      return run(async (tx, client) => {
        // set_config with a parameter rather than string interpolation: the id
        // comes from a session, and SET LOCAL takes no bind parameters.
        await client.query("SELECT set_config('harmony.organization_id', $1, true)", [organizationId]);
        return fn(Object.assign(Object.create(null), tx, { organizationId }) as OrgScope);
      });
    },

    async withLearner(userId, fn) {
      if (!UUID.test(userId)) throw new Error("withLearner needs a user id");
      return run(async (tx, client) => {
        await client.query(
          "SELECT set_config('harmony.organization_id', $1, true), set_config('harmony.user_id', $2, true)",
          [LEARN_ORGANIZATION_ID, userId],
        );
        return fn(
          Object.assign(Object.create(null), tx, { organizationId: LEARN_ORGANIZATION_ID, userId }) as LearnerScope,
        );
      });
    },

    async withSystem(fn) {
      return run((tx) => fn(tx));
    },

    async healthy() {
      try {
        const c = await pool.connect();
        try {
          await c.query("SELECT 1");
          return true;
        } finally {
          c.release();
        }
      } catch {
        return false;
      }
    },

    async close() {
      await pool.end();
    },
  };
}
