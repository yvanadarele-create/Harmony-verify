import { RUBRIC, rubricContentHash } from "../agent/rubric.ts";
import { loadConfig } from "../config.ts";
import { createLogger } from "../lib/log.ts";
import { createDb } from "./pool.ts";
import { migrate, migrationStatus } from "./migrate.ts";
import { upsertRubricVersion } from "./repositories.ts";

/**
 * Database operations an operator runs by hand.
 *
 *   migrate    apply pending migrations            (needs the owner role)
 *   status     list migrations and whether applied
 *   bootstrap  give harmony_app a password so the API can connect
 *   seed       publish the current rubric version  (needs the owner role)
 *
 * migrate, bootstrap and seed use ADMIN_DATABASE_URL when it is set, because
 * the application role deliberately cannot create tables or roles.
 */

const log = createLogger();

async function main(): Promise<void> {
  const command = process.argv[2] ?? "status";
  const config = loadConfig();
  const url = config.adminDatabaseUrl ?? config.databaseUrl;
  const db = createDb(url, log, 2);

  try {
    switch (command) {
      case "migrate": {
        const result = await migrate(db.pool, log);
        log.info("migrate finished", {
          applied: result.applied.length,
          alreadyApplied: result.alreadyApplied,
          names: result.applied.map((a) => `${a.version}_${a.name}`),
        });
        break;
      }

      case "status": {
        const rows = await migrationStatus(db.pool);
        for (const r of rows) {
          process.stdout.write(`${r.applied ? "applied" : "PENDING"}  ${r.version}_${r.name}\n`);
        }
        break;
      }

      case "bootstrap": {
        const password = process.env["APP_DB_PASSWORD"];
        if (!password) {
          throw new Error(
            "Set APP_DB_PASSWORD to the password the API will use, then rerun. " +
              "It is read from the environment and never written to a file by this command.",
          );
        }
        await db.withSystem(async (tx) => {
          // Quoting a password into DDL is unavoidable (roles take no bind
          // parameters), so it is escaped explicitly rather than interpolated.
          const quoted = `'${password.replace(/'/g, "''")}'`;
          await tx.query(`ALTER ROLE harmony_app WITH LOGIN PASSWORD ${quoted}`);
        });
        log.info("bootstrap finished", {
          role: "harmony_app",
          next: "Point DATABASE_URL at this role. Keep ADMIN_DATABASE_URL for migrations only.",
        });
        break;
      }

      case "seed": {
        // Reference data is read-only to the application role now, so a seed
        // run on the wrong connection fails with "permission denied for table
        // rubrics" and nothing else. Said plainly here instead, because the
        // cause is a missing environment variable and not a broken database.
        const writable = await db.withSystem((tx) =>
          tx.query<{ ok: boolean }>(
            `SELECT has_table_privilege(current_user, 'rubrics', 'INSERT') AS ok`,
          ),
        );
        if (!(writable.rows[0] as { ok: boolean }).ok) {
          throw new Error(
            `The role this command connected as cannot write reference data, by design: ` +
              `rubrics, rubric_versions and model_profiles are read-only to the application. ` +
              `Set ADMIN_DATABASE_URL to the owner role's connection string and rerun. ` +
              `DATABASE_URL should stay pointed at the application role.`,
          );
        }

        const id = await db.withSystem((tx) =>
          upsertRubricVersion(tx, {
            key: RUBRIC.key,
            name: RUBRIC.name,
            description: RUBRIC.description,
            version: RUBRIC.version,
            definition: RUBRIC,
            contentHash: rubricContentHash(),
          }),
        );
        log.info("seed finished", {
          rubric: `${RUBRIC.key} v${RUBRIC.version}`,
          rubricVersionId: id,
          contentHash: rubricContentHash().slice(0, 16),
        });
        break;
      }

      default:
        process.stderr.write(`Unknown command "${command}". Use migrate, status, bootstrap or seed.\n`);
        process.exitCode = 2;
    }
  } finally {
    await db.close();
  }
}

void main().catch((err: unknown) => {
  log.error("database command failed", { err });
  process.exitCode = 1;
});
