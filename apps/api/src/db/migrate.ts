import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import type { Logger } from "../lib/log.ts";

/**
 * Forward-only SQL migrations.
 *
 * Three properties worth the fifty lines over running files by hand:
 *   * An advisory lock, so two instances starting at once do not both apply
 *     the same migration. The second waits and then finds nothing to do.
 *   * A checksum per applied file. Editing a migration that has already run is
 *     the quiet way to make two environments disagree, so it is an error.
 *   * One transaction per migration, so a half-applied file does not exist.
 */

const LOCK_KEY = 0x48524d59; // "HRMY"
const here = dirname(fileURLToPath(import.meta.url));
export const migrationsDir = join(here, "migrations");

export interface Migration {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

export async function loadMigrations(dir = migrationsDir): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const out: Migration[] = [];
  for (const file of files) {
    const match = /^(\d+)_(.+)\.sql$/.exec(file);
    if (!match) throw new Error(`Migration filename must be NNN_name.sql, got ${file}`);
    const sql = await readFile(join(dir, file), "utf8");
    out.push({
      version: Number.parseInt(match[1] as string, 10),
      name: match[2] as string,
      sql,
      checksum: createHash("sha256").update(sql).digest("hex").slice(0, 16),
    });
  }
  const seen = new Set<number>();
  for (const m of out) {
    if (seen.has(m.version)) throw new Error(`Duplicate migration version ${m.version}`);
    seen.add(m.version);
  }
  return out;
}

const SCHEMA_TABLE = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version    int PRIMARY KEY,
    name       text        NOT NULL,
    checksum   text        NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`;

export interface MigrateResult {
  applied: { version: number; name: string }[];
  alreadyApplied: number;
}

export async function migrate(pool: pg.Pool, log: Logger, dir = migrationsDir): Promise<MigrateResult> {
  const migrations = await loadMigrations(dir);
  const client = await pool.connect();
  const applied: { version: number; name: string }[] = [];

  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    await client.query(SCHEMA_TABLE);

    const { rows } = await client.query<{ version: number; name: string; checksum: string }>(
      "SELECT version, name, checksum FROM schema_migrations",
    );
    const done = new Map(rows.map((r) => [r.version, r]));

    for (const m of migrations) {
      const prior = done.get(m.version);
      if (prior) {
        if (prior.checksum !== m.checksum) {
          throw new Error(
            `Migration ${m.version}_${m.name} changed after it was applied ` +
              `(recorded ${prior.checksum}, file ${m.checksum}). ` +
              `Add a new migration instead of editing an applied one.`,
          );
        }
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(m.sql);
        await client.query(
          "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
          [m.version, m.name, m.checksum],
        );
        await client.query("COMMIT");
        applied.push({ version: m.version, name: m.name });
        log.info("migration applied", { version: m.version, name: m.name });
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${m.version}_${m.name} failed: ${(err as Error).message}`, { cause: err });
      }
    }

    return { applied, alreadyApplied: done.size };
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
    client.release();
  }
}

export async function migrationStatus(
  pool: pg.Pool,
  dir = migrationsDir,
): Promise<{ version: number; name: string; applied: boolean }[]> {
  const migrations = await loadMigrations(dir);
  const client = await pool.connect();
  try {
    await client.query(SCHEMA_TABLE);
    const { rows } = await client.query<{ version: number }>("SELECT version FROM schema_migrations");
    const done = new Set(rows.map((r) => r.version));
    return migrations.map((m) => ({ version: m.version, name: m.name, applied: done.has(m.version) }));
  } finally {
    client.release();
  }
}
