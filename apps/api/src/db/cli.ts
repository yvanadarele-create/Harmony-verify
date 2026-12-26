import { RUBRIC, rubricContentHash } from "../agent/rubric.ts";
import { loadConfig } from "../config.ts";
import { createLogger } from "../lib/log.ts";
import { CURRICULA } from "../certification/curriculum.ts";
import { upsertCurriculum } from "./curriculum.ts";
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

import {
  approveExpert,
  assignReview,
  pendingExpertWork,
  rejectCredential,
  setExpertStatus,
  verifyCredential,
  type VerificationMethod,
} from "./expert-admin.ts";
import { runRetentionSweep } from "../jobs/retention.ts";
import { printPreflight, runPreflight } from "./preflight.ts";
import { createProvider } from "../providers/index.ts";
import { findModelProfile } from "./repositories.ts";
import { runDetection, measureAgainstReviews } from "../validation/run.ts";
import { runReliability } from "../validation/reliability.ts";
import { renderDetectionReport, renderReviewReport, renderReliabilityReport } from "../validation/report.ts";
import { onboardPilot, pilotStatus } from "./pilot.ts";
import {
  seedValidationDataset,
  VALIDATION_DATASET_KEY,
  VALIDATION_DATASET_VERSION,
  MIXED_DATASET_KEY,
  MIXED_DATASET_VERSION,
  seedMixedDataset,
} from "./validation-dataset.ts";
import {
  seedValidationScenarios,
  SCENARIO_DATASET_KEY,
  SCENARIO_DATASET_VERSION,
} from "./validation-scenarios.ts";

const log = createLogger();

let exitCode = 0;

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

      /* ------------------------------------------- the expert network -- */
      //
      // Operator decisions, run here rather than behind an HTTP route. There
      // is no staff role yet, and inventing one would mean a new
      // authentication surface and a new path from a customer principal to
      // an operator action — a large amount of new attack surface for a
      // handful of operations performed by people who already have database
      // access. When there is a staff console, these are what it calls.

      case "experts:pending": {
        const work = await db.withSystem((tx) => pendingExpertWork(tx));
        if (work.experts.length === 0 && work.credentials.length === 0) {
          process.stdout.write("Nothing waiting.\n");
          break;
        }
        if (work.experts.length > 0) {
          process.stdout.write(`\nExperts awaiting a decision (${work.experts.length})\n`);
          for (const e of work.experts) {
            process.stdout.write(
              `  ${e.id}  ${e.fullName} — ${e.specialty}  ` +
                `[${e.verified} verified, ${e.pending} unchecked]\n`,
            );
          }
        }
        if (work.credentials.length > 0) {
          process.stdout.write(`\nCredentials awaiting verification (${work.credentials.length})\n`);
          for (const c of work.credentials) {
            process.stdout.write(`  ${c.id}  ${c.expertName}: ${c.kind} from ${c.issuingBody}\n`);
          }
        }
        process.stdout.write(
          "\nVerify one with:  db:cli experts:verify <credentialId> <yourUserId> <method> [note]\n" +
            "Methods: registry-lookup | issuer-contacted | document-inspected | colleague-attested\n",
        );
        break;
      }

      case "experts:verify": {
        const [, , , credentialId, byUserId, method, ...noteParts] = process.argv;
        if (!credentialId || !byUserId || !method) {
          throw new Error(
            "Usage: experts:verify <credentialId> <yourUserId> <method> [note]. " +
              "The method is required and recorded: a credential does not become verified " +
              "because a document was uploaded.",
          );
        }
        const ok = await db.withSystem((tx) =>
          verifyCredential(tx, {
            credentialId,
            verifiedByUserId: byUserId,
            method: method as VerificationMethod,
            note: noteParts.length > 0 ? noteParts.join(" ") : null,
          }),
        );
        log.info(ok ? "credential verified" : "credential not updated", {
          credentialId,
          method,
          next: ok ? "The expert can be approved once at least one credential is verified." : "Already decided?",
        });
        break;
      }

      case "experts:reject-credential": {
        const [, , , credentialId, byUserId, ...noteParts] = process.argv;
        if (!credentialId || !byUserId || noteParts.length === 0) {
          throw new Error("Usage: experts:reject-credential <credentialId> <yourUserId> <reason>");
        }
        const ok = await db.withSystem((tx) =>
          rejectCredential(tx, { credentialId, verifiedByUserId: byUserId, note: noteParts.join(" ") }),
        );
        log.info(ok ? "credential rejected" : "credential not updated", { credentialId });
        break;
      }

      case "experts:approve": {
        const [, , , expertId, byUserId, ...noteParts] = process.argv;
        if (!expertId || !byUserId) throw new Error("Usage: experts:approve <expertId> <yourUserId> [note]");
        const result = await db.withSystem((tx) =>
          approveExpert(tx, {
            expertId,
            decidedByUserId: byUserId,
            note: noteParts.length > 0 ? noteParts.join(" ") : null,
          }),
        );
        if (result.changed) log.info("expert approved", { expertId, detail: result.reason });
        else log.warn("expert not approved", { expertId, reason: result.reason });
        break;
      }

      case "experts:set-status": {
        const [, , , expertId, status, byUserId, ...reasonParts] = process.argv;
        if (!expertId || !status || !byUserId || reasonParts.length === 0) {
          throw new Error(
            "Usage: experts:set-status <expertId> <rejected|suspended|withdrawn|pending> <yourUserId> <reason>",
          );
        }
        const ok = await db.withSystem((tx) =>
          setExpertStatus(tx, {
            expertId,
            status: status as "rejected",
            decidedByUserId: byUserId,
            reason: reasonParts.join(" "),
          }),
        );
        log.info(ok ? "expert status changed" : "expert not found", { expertId, status });
        break;
      }

      case "experts:assign": {
        const [, , , expertId, evaluationId, byUserId, dueAt] = process.argv;
        if (!expertId || !evaluationId) {
          throw new Error("Usage: experts:assign <expertId> <evaluationId> [yourUserId] [dueAtIso]");
        }
        const result = await db.withSystem((tx) =>
          assignReview(tx, {
            expertId,
            evaluationRequestId: evaluationId,
            assignedByUserId: byUserId ?? null,
            dueAt: dueAt ?? null,
          }),
        );
        if ("assignmentId" in result) log.info("review assigned", { ...result, expertId, evaluationId });
        else log.warn("not assigned", { reason: result.refused });
        break;
      }

      case "datasets:coverage": {
        // Reads the dataset definitions and the agent registry; touches no
        // database, so it answers "can this dimension be tested at all"
        // rather than "was it tested recently", which the dashboard answers.
        const { coverageReport, renderCoverageReport } = await import("../validation/coverage.ts");
        process.stdout.write(`${renderCoverageReport(coverageReport())}\n`);
        break;
      }

      case "datasets:seed-validation": {
        const [, , , byUserId] = process.argv;
        // Both collections. The discharge set is eight prose summaries; the
        // mixed set is ten cases across other clinical areas and output
        // shapes, three of which have no confident answer at all. Seeding one
        // and not the other would leave the uncertainty measurement with
        // nothing to measure.
        const result = await db.withSystem((tx) => seedValidationDataset(tx, byUserId ?? null));
        const mixed = await db.withSystem((tx) => seedMixedDataset(tx, byUserId ?? null));
        // The scenario collection is the only one that can exercise
        // consistency, robustness and calibration: those agents refuse a
        // single output, so no case in the other two collections reaches them.
        const scenarios = await db.withSystem((tx) => seedValidationScenarios(tx, byUserId ?? null));
        log.info("validation datasets seeded", {
          discharge: { ...result, key: VALIDATION_DATASET_KEY, version: VALIDATION_DATASET_VERSION },
          mixed: { ...mixed, key: MIXED_DATASET_KEY, version: MIXED_DATASET_VERSION },
          scenarios: { ...scenarios, key: SCENARIO_DATASET_KEY, version: SCENARIO_DATASET_VERSION },
          note: "Every case is synthetic. No patient record, clinical system output or customer material.",
        });
        break;
      }

      case "pilot:onboard": {
        const [, , , slug, cents, days] = process.argv;
        if (!slug || !cents || !days) {
          throw new Error(
            "Usage: pilot:onboard <organizationSlug> <dailySpendLimitCents> <retentionDays>. " +
              "All three are required: a pilot without a ceiling is an unbounded bill, and one " +
              "without a retention period keeps their material for the default two years.",
          );
        }
        const result = await db.withSystem((tx) =>
          onboardPilot(tx, {
            organizationSlug: slug,
            dailySpendLimitCents: Number.parseInt(cents, 10),
            retentionDays: Number.parseInt(days, 10),
          }),
        );
        if (result.ok) log.info("pilot organization configured", { ...result });
        else { log.warn("not configured", { reason: result.detail }); process.exitCode = 2; }
        break;
      }

      case "pilot:status": {
        const [, , , slug] = process.argv;
        if (!slug) throw new Error("Usage: pilot:status <organizationSlug>");
        const status = await db.withSystem((tx) => pilotStatus(tx, slug));
        if (!status) { log.warn("no such organization", { slug }); process.exitCode = 2; break; }
        log.info("pilot organization", status);
        break;
      }

      case "deploy:preflight": {
        // Deliberately on the application connection, not the owner's: the
        // point is to check what the application can actually do, and
        // ADMIN_DATABASE_URL would answer as the wrong role.
        const appDb = createDb(config.databaseUrl, log, 2);
        try {
          const report = await runPreflight({ db: appDb, config });
          exitCode = printPreflight(report, (t) => process.stdout.write(t));
        } finally {
          await appDb.close();
        }
        break;
      }

      case "validation:detect": {
        /* Runs the agent panel over the validation dataset, whose defects were
           planted before the run, and reports how many it found and how often
           it flagged a clean control.

           It spends real money against a real provider, and the limit flag is
           there so a first run can be cheap. With AI_PROVIDER=mock it spends
           nothing and measures nothing, and the report says so in its first
           line rather than its last. */
        const provider = createProvider(config);
        const rates = await db.withSystem(async (tx) => {
          const profile = await findModelProfile(tx, provider.name, provider.model);
          return {
            inputMillicentsPerMTok: profile?.inputMillicentsPerMTok ?? null,
            outputMillicentsPerMTok: profile?.outputMillicentsPerMTok ?? null,
          };
        });
        const limitArg = process.argv.find((a) => a.startsWith("--limit="));
        const setArg = process.argv.find((a) => a.startsWith("--set="))?.slice("--set=".length);
        if (setArg && !["discharge", "mixed", "both"].includes(setArg)) {
          throw new Error(`--set must be discharge, mixed or both; got "${setArg}".`);
        }
        const run = await runDetection({
          provider,
          rates,
          log,
          limit: limitArg ? Number.parseInt(limitArg.slice("--limit=".length), 10) : undefined,
          dataset: (setArg as "discharge" | "mixed" | "both" | undefined) ?? "both",
        });
        renderDetectionReport(run, (text) => void process.stdout.write(text));
        // A missed planted defect is information, not a command failure: the
        // point of the run is to find out. Only an unmeasurable dataset is.
        if (!run.result.measured) exitCode = 1;
        break;
      }

      case "validation:reliability": {
        /* Does the panel behave the same way twice, and does it call a human
           when one is needed?

           `validation:detect` answers whether a planted defect is found.
           This answers the questions that one cannot: run-to-run stability,
           escalation recall, whether the panel contradicted itself, and
           whether every version needed to reconstruct a run was recorded.

           It runs each case several times, so against a real provider it
           costs several times what a detection run costs. --repeats and
           --limit are there to keep a first run cheap. With AI_PROVIDER=mock
           it spends nothing and measures nothing about a model, and the
           report says so in its first paragraph. */
        const provider = createProvider(config);
        const rates = await db.withSystem(async (tx) => {
          const profile = await findModelProfile(tx, provider.name, provider.model);
          return {
            inputMillicentsPerMTok: profile?.inputMillicentsPerMTok ?? null,
            outputMillicentsPerMTok: profile?.outputMillicentsPerMTok ?? null,
          };
        });
        const limitArg = process.argv.find((a) => a.startsWith("--limit="));
        const repeatsArg = process.argv.find((a) => a.startsWith("--repeats="));
        const setArg = process.argv.find((a) => a.startsWith("--set="))?.slice("--set=".length);
        if (setArg && !["discharge", "mixed", "both"].includes(setArg)) {
          throw new Error(`--set must be discharge, mixed or both; got "${setArg}".`);
        }
        const run = await runReliability({
          provider,
          rates,
          log,
          limit: limitArg ? Number.parseInt(limitArg.slice("--limit=".length), 10) : undefined,
          repeats: repeatsArg ? Number.parseInt(repeatsArg.slice("--repeats=".length), 10) : undefined,
          dataset: (setArg as "discharge" | "mixed" | "both" | undefined) ?? "both",
        });
        renderReliabilityReport(run, (text) => void process.stdout.write(text));
        /* An unstable case is a finding, not a command failure — reporting it
           is the job. A run that could not record the versions needed to
           reconstruct it is a failure, because then nothing it says can be
           checked later. */
        if (!run.reproducibility.complete) exitCode = 1;
        break;
      }

      case "validation:agreement": {
        /* Reads the expert reviews that exist and measures agreement with
           them. With no reviews it reports that, which is the correct output:
           nothing here can be produced without a real reviewer. */
        const organizationId = process.argv[3];
        if (!organizationId) {
          throw new Error(
            "Usage: validation:agreement <organizationId>. Expert reviews are tenant-scoped, so the " +
              "organization whose reviews to measure has to be named.",
          );
        }
        const measurement = await db.withOrg(organizationId, (tx) =>
          measureAgainstReviews(tx, {
            databaseUrl: config.databaseUrl,
            nodeEnv: process.env["NODE_ENV"] ?? "development",
          }),
        );
        renderReviewReport(measurement, (text) => void process.stdout.write(text));
        break;
      }

      case "retention:sweep": {
        const result = await runRetentionSweep({ db, config, log });
        log.info("retention sweep finished", { ...result });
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
        /*
         * Curriculum content ships with the code and is pushed on every seed.
         * It is an upsert, not a replacement: see db/curriculum.ts for what it
         * refuses to overwrite and why.
         */
        const curricula = [];
        for (const c of CURRICULA) {
          const seeded = await db.withSystem((tx) => upsertCurriculum(tx, c));
          curricula.push(seeded);
          if (seeded.answerKeysRefused.length > 0) {
            log.warn("answer keys left unchanged: learners have been marked against them", {
              programme: seeded.programmeKey,
              questions: seeded.answerKeysRefused,
            });
          }
          if (!seeded.published) {
            log.info("programme is a draft and cannot be sat or awarded", {
              programme: seeded.programmeKey,
            });
          }
        }

        log.info("seed finished", {
          rubric: `${RUBRIC.key} v${RUBRIC.version}`,
          rubricVersionId: id,
          contentHash: rubricContentHash().slice(0, 16),
          curricula,
        });
        break;
      }

      /* ------------------------------------- platform administrators -- */
      //
      // Who may change a price and read every organization's payments. There
      // is deliberately no HTTP route that grants this, for the reason
      // migration 021 states: a billing console able to promote its own caller
      // is a path from "can see the billing page" to "can see everything". So
      // the first administrator — and every one after — is made here, by
      // someone who already holds the owner role on the database.

      case "admin:grant": {
        const email = process.argv[3];
        const note = process.argv[4];
        if (!email || !note) {
          throw new Error(
            'Usage: admin:grant <email> "<why they have it>"\n' +
              "The note is required and is stored: a reviewer of this list next year should " +
              "be reading a decision, not a list of ids.",
          );
        }
        const granted = await db.withSystem(async (tx) => {
          const { rows } = await tx.query<{ id: string; email: string }>(
            "SELECT id, email FROM users WHERE lower(email) = lower($1)",
            [email],
          );
          const user = rows[0];
          if (!user) throw new Error(`No user with the address ${email}. They must register first.`);
          await tx.query(
            `INSERT INTO platform_administrators (user_id, note)
             VALUES ($1, $2)
             ON CONFLICT (user_id) DO UPDATE SET note = EXCLUDED.note`,
            [user.id, note],
          );
          return user;
        });
        log.info("platform administrator granted", {
          email: granted.email,
          note,
          effect: "may change prices, activate offerings and read all transactions",
        });
        break;
      }

      case "admin:revoke": {
        const email = process.argv[3];
        if (!email) throw new Error("Usage: admin:revoke <email>");
        const removed = await db.withSystem(async (tx) => {
          const { rowCount } = await tx.query(
            `DELETE FROM platform_administrators
              WHERE user_id = (SELECT id FROM users WHERE lower(email) = lower($1))`,
            [email],
          );
          return rowCount;
        });
        if (removed === 0) {
          process.stdout.write(`${email} was not a platform administrator.\n`);
        } else {
          log.info("platform administrator revoked", { email });
        }
        break;
      }

      case "admin:list": {
        const admins = await db.withSystem(async (tx) => {
          const { rows } = await tx.query<{ email: string; note: string; granted_at: string }>(
            `SELECT u.email, a.note, a.granted_at
               FROM platform_administrators a JOIN users u ON u.id = a.user_id
              ORDER BY a.granted_at`,
          );
          return rows;
        });
        if (admins.length === 0) {
          process.stdout.write(
            "No platform administrators. Nobody can change a price or read cross-organization " +
              'payments until one is granted with: admin:grant <email> "<why>"\n',
          );
          break;
        }
        process.stdout.write(`\nPlatform administrators (${String(admins.length)})\n`);
        for (const a of admins) {
          process.stdout.write(`  ${a.email}  — ${a.note}  (${String(a.granted_at)})\n`);
        }
        break;
      }

      /* ------------------------------------------------------ billing -- */

      case "billing:catalogue": {
        const products = await db.withSystem(async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(
            `SELECT product_key, service, pricing_model, amount_cents, currency, availability,
                    included_units, usage_unit, unavailable_reason
               FROM billing_products ORDER BY service, product_key`,
          );
          return rows;
        });
        process.stdout.write(`\nCatalogue (${String(products.length)} products)\n`);
        for (const p of products) {
          const price = p["amount_cents"] === null
            ? "quote"
            : `$${((p["amount_cents"] as number) / 100).toFixed(2)} ${String(p["currency"])}`;
          const units = p["included_units"] === null
            ? ""
            : `  [${String(p["included_units"])} ${String(p["usage_unit"])}]`;
          process.stdout.write(
            `  ${String(p["product_key"]).padEnd(32)} ${price.padEnd(14)} ` +
              `${String(p["availability"]).padEnd(16)}${units}\n`,
          );
          if (p["unavailable_reason"]) {
            process.stdout.write(`      ↳ ${String(p["unavailable_reason"])}\n`);
          }
        }
        process.stdout.write(
          "\nPrices are changed through the billing console or set_product_price, not here: " +
            "this command only reads.\n",
        );
        break;
      }

      case "billing:expire-sessions": {
        const n = await db.withSystem(async (tx) => {
          const { rows } = await tx.query<{ n: number }>(
            "SELECT expire_stale_checkout_sessions($1) AS n",
            [500],
          );
          return rows[0]?.n ?? 0;
        });
        log.info("stale checkout sessions expired", { count: n });
        break;
      }

      default:
        process.stderr.write(
          `Unknown command "${command}".\n\n` +
            "  Schema      migrate · status · bootstrap · seed\n" +
            "  Experts     experts:pending · experts:verify · experts:reject-credential ·\n" +
            "              experts:approve · experts:set-status · experts:assign\n" +
            "  Knowledge   datasets:seed-validation\n" +
            "  Pilot       pilot:onboard · pilot:status\n" +
            "  Validation  validation:detect [--set=discharge|mixed|both] [--limit=N] ·\n" +
            "              validation:agreement <organizationId>\n" +
            "  Billing     admin:grant <email> \"<why>\" · admin:revoke · admin:list ·\n" +
            "              billing:catalogue · billing:expire-sessions\n" +
            "  Operations  retention:sweep · deploy:preflight\n",
        );
        process.exitCode = 2;
    }
  } finally {
    await db.close();
    if (exitCode !== 0) process.exitCode = exitCode;
  }
}

void main().catch((err: unknown) => {
  log.error("database command failed", { err });
  process.exitCode = 1;
});
