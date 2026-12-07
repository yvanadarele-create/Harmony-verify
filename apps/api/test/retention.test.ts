import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { announceSkip } from "./needs-database.ts";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { loadConfig, type Config } from "../src/config.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { createRequestHandler } from "../src/http/server.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";
import { createWorker } from "../src/jobs/worker.ts";
import { runRetentionSweep } from "../src/jobs/retention.ts";
import { printPreflight, runPreflight, type PreflightReport } from "../src/db/preflight.ts";
import { onboardPilot, pilotStatus } from "../src/db/pilot.ts";
import { createMockProvider } from "../src/providers/mock.ts";
import { silentLogger } from "../src/lib/log.ts";

/**
 * Deletion and retention — audit findings 17.1 and 17.3.
 *
 * The probes that found these were shallow: one asked whether a DELETE route
 * returns 200, the other whether a column with a retention-shaped name exists
 * anywhere. Satisfying those two checks is easy and would prove nothing.
 *
 * What these tests ask instead is what a customer and an auditor would:
 * is the content actually gone, is the audit trail still intact, does the
 * sweep actually run, and — the one that matters most — can erasure be used
 * to escape the daily spend ceiling.
 */

const DATABASE_URL = process.env["DATABASE_URL"];
const ADMIN_URL = process.env["ADMIN_DATABASE_URL"];
announceSkip("deletion and retention against PostgreSQL");
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb("deletion and retention", () => {
  let db: Db;
  let owner: Db;
  let server: Server;
  let base: string;
  let config: Config;

  before(async () => {
    process.env["AI_PROVIDER"] ??= "mock";
    process.env["AI_MODEL"] ??= "mock-deterministic-v1";
    config = loadConfig();
    db = createDb(config.databaseUrl, silentLogger, 6);
    owner = createDb(ADMIN_URL ?? config.databaseUrl, silentLogger, 2);
    const handler = createRequestHandler({
      db, config, log: silentLogger,
      limiter: createRateLimiter({ max: 100_000, windowMs: 60_000 }),
    });
    server = createServer((q, s) => void handler(q, s));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await db.close();
    await owner.close();
  });

  async function api(path: string, init: { method?: string; body?: unknown; cookie?: string } = {}) {
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.cookie) headers["cookie"] = init.cookie;
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body };
  }

  async function register() {
    const id = randomUUID().slice(0, 8);
    const r = await fetch(`${base}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationName: `Ret ${id}`, organizationSlug: `ret-${id}`,
        email: `ret-${id}@example.test`, fullName: null, password: "retention-password-long",
      }),
    });
    const cookie = (r.headers.getSetCookie?.()[0] ?? "").split(";")[0] as string;
    const body = await r.json() as { data: { organizationId: string; userId: string } };
    return { cookie, organizationId: body.data.organizationId, userId: body.data.userId };
  }

  /** Distinctive text, so "is it really gone" can be asked of the whole database. */
  const SECRET = () => `CANARY-${randomUUID().replace(/-/g, "").toUpperCase()}`;

  const bodyWith = (canary: string) => ({
    title: `Evaluation ${canary}`,
    systemUnderTest: `System ${canary}`,
    taskContext: `Draft discharge summaries. Context marker ${canary}.`,
    outputs: [{
      prompt: `Prompt ${canary}`,
      output: `Record the reason for review and escalate if red flags appear. Output marker ${canary}.`,
      selfReportedConfidence: null, expectedReference: "ref-1", groundTruthCorrect: null,
    }],
    references: [{ label: "ref-1", citation: `Citation ${canary}`, content: `Reference body ${canary}` }],
  });

  async function drain() {
    const w = createWorker({
      db, config: { ...config, worker: { ...config.worker, enabled: false } },
      log: silentLogger, provider: createMockProvider(),
    });
    try { for (let i = 0; i < 20; i += 1) if ((await w.tick()) === "idle") break; }
    finally { await w.stop(); }
  }

  /**
   * Searches every text and jsonb column in the schema for the canary.
   *
   * The point of the exercise. Erasing the columns someone remembered is not
   * erasure; this asks the database itself whether the string survives
   * anywhere, so a table added later that quietly copies content fails here.
   */
  async function findCanary(canary: string): Promise<string[]> {
    const { rows } = await owner.withSystem((tx) =>
      tx.query<{ tbl: string; col: string }>(
        `SELECT c.table_name AS tbl, c.column_name AS col
           FROM information_schema.columns c
           JOIN information_schema.tables t
             ON t.table_schema = c.table_schema AND t.table_name = c.table_name
          WHERE c.table_schema = 'public'
            AND t.table_type = 'BASE TABLE'
            AND c.data_type IN ('text', 'character varying', 'jsonb', 'json')`,
      ));
    const hits: string[] = [];
    for (const r of rows) {
      const { rows: found } = await owner.withSystem((tx) =>
        tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM "${r.tbl}" WHERE "${r.col}"::text LIKE $1`,
          [`%${canary}%`],
        ));
      if ((found[0] as { n: number }).n > 0) hits.push(`${r.tbl}.${r.col}`);
    }
    return hits;
  }

  /* ------------------------------------------------------------ 17.1 --- */

  describe("17.1 — a customer can erase their own evaluation", () => {
    test("the content is really gone, everywhere in the database", async () => {
      const a = await register();
      const canary = SECRET();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(canary) });
      assert.equal(created.status, 202);
      const id = created.body.data.evaluation.id as string;
      await drain();

      const before = await findCanary(canary);
      assert.ok(before.length >= 4, `the fixture must actually be stored first; found in ${before.join(", ")}`);

      const del = await api(`/v1/evaluations/${id}`, { method: "DELETE", cookie: a.cookie });
      assert.equal(del.status, 200, JSON.stringify(del.body));
      assert.equal(del.body.data.erased, true);

      const after = await findCanary(canary);
      assert.deepEqual(after, [], `the submitted text survives in: ${after.join(", ")}`);
    });

    test("the evaluation survives as a tombstone, so the audit trail still resolves", async () => {
      const a = await register();
      const canary = SECRET();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(canary) }))
        .body.data.evaluation.id as string;
      await drain();
      await api(`/v1/evaluations/${id}`, { method: "DELETE", cookie: a.cookie });

      const row = await owner.withSystem((tx) =>
        tx.query<{ status: string; deleted: string | null; reason: string | null }>(
          `SELECT status, content_deleted_at AS deleted, content_deleted_reason AS reason
             FROM evaluation_requests WHERE id = $1`, [id]));
      const got = row.rows[0] as { status: string; deleted: string | null; reason: string | null };
      assert.ok(got.deleted !== null, "the row must survive, marked erased");
      assert.equal(got.reason, "customer-request");

      const events = await db.withOrg(a.organizationId, (tx) =>
        tx.query<{ action: string }>(
          `SELECT action FROM audit_events WHERE target_id = $1 ORDER BY created_at`, [id]));
      const actions = events.rows.map((r) => r.action);
      assert.ok(actions.includes("evaluation.submit"), "the submission is still on the record");
      assert.ok(actions.includes("evaluation.content_erased"), "and so is the erasure");
    });

    test("erasure cannot be used to escape the daily spend ceiling", async () => {
      // The dangerous part. The ceiling sums cost from evaluation_results and
      // evaluation_requests. If erasure removed those rows an organization
      // could delete its way back under the limit and spend without bound.
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;
      await drain();

      // Give it a cost, as a priced model would.
      await owner.withSystem((tx) =>
        tx.query(`UPDATE evaluation_results SET cost_millicents = 4000 WHERE evaluation_request_id = $1`, [id]));
      await owner.withSystem((tx) =>
        tx.query(`UPDATE evaluation_requests SET wasted_cost_millicents = 1000 WHERE id = $1`, [id]));
      await owner.withSystem((tx) =>
        tx.query(`UPDATE organizations SET daily_spend_limit_millicents = 5000 WHERE id = $1`, [a.organizationId]));

      const before = await api("/v1/usage", { cookie: a.cookie });
      assert.equal(before.body.data.spendToday.usedMillicents, 5000);
      assert.equal(before.body.data.spendToday.exhausted, true);

      const del = await api(`/v1/evaluations/${id}`, { method: "DELETE", cookie: a.cookie });
      assert.equal(del.status, 200);

      const after = await api("/v1/usage", { cookie: a.cookie });
      assert.equal(after.body.data.spendToday.usedMillicents, 5000,
        "erasing the content must not erase what it cost");
      assert.equal(after.body.data.spendToday.exhausted, true);

      const refused = await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) });
      assert.equal(refused.status, 429, "and the ceiling must still refuse the next submission");
    });

    test("the report is gone and the routes say so honestly", async () => {
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;
      await drain();
      assert.equal((await api(`/v1/evaluations/${id}/report`, { cookie: a.cookie })).status, 200);

      await api(`/v1/evaluations/${id}`, { method: "DELETE", cookie: a.cookie });

      assert.equal((await api(`/v1/evaluations/${id}/report`, { cookie: a.cookie })).status, 404);
      const pdf = await fetch(`${base}/v1/evaluations/${id}/report.pdf`, { headers: { cookie: a.cookie } });
      assert.equal(pdf.status, 404, "a PDF must not be re-renderable from an erased evaluation");
      const versions = await api(`/v1/evaluations/${id}/report/versions`, { cookie: a.cookie });
      assert.equal(versions.body.data.versions.length, 0, "and no version of it remains");
    });

    test("another organization cannot erase an evaluation", async () => {
      const a = await register();
      const b = await register();
      const canary = SECRET();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(canary) }))
        .body.data.evaluation.id as string;
      await drain();

      const res = await api(`/v1/evaluations/${id}`, { method: "DELETE", cookie: b.cookie });
      assert.equal(res.status, 404, "and it is a 404, which does not confirm the evaluation exists");
      assert.ok((await findCanary(canary)).length > 0, "A's data must still be there");
    });

    test("the erasure function refuses an id from another organization", async () => {
      // The route is scoped, but the function runs as the owner and row-level
      // security does not constrain it. If the organization check inside the
      // function were missing, a caller who knew an id could erase anything.
      const a = await register();
      const b = await register();
      const canary = SECRET();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(canary) }))
        .body.data.evaluation.id as string;
      await drain();

      const result = await db.withOrg(b.organizationId, (tx) =>
        tx.query<{ erased: boolean }>(
          `SELECT erased FROM erase_evaluation_content($1, $2, 'customer-request')`,
          [id, b.organizationId]));
      assert.equal((result.rows[0] as { erased: boolean }).erased, false);
      assert.ok((await findCanary(canary)).length > 0, "nothing of A's may be touched");
    });

    test("erasing twice is a conflict, not a second success", async () => {
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;
      await drain();
      assert.equal((await api(`/v1/evaluations/${id}`, { method: "DELETE", cookie: a.cookie })).status, 200);
      const second = await api(`/v1/evaluations/${id}`, { method: "DELETE", cookie: a.cookie });
      assert.equal(second.status, 409);
    });

    test("a running evaluation is refused rather than raced", async () => {
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;
      await owner.withSystem((tx) =>
        tx.query(`UPDATE evaluation_jobs SET state = 'processing', locked_at = now(), locked_by = 'w'
                   WHERE evaluation_request_id = $1`, [id]));
      const res = await api(`/v1/evaluations/${id}`, { method: "DELETE", cookie: a.cookie });
      assert.equal(res.status, 409, "its result would be written over the erasure a moment later");
    });

    test("an unknown id is a 404, and an invalid one too", async () => {
      const a = await register();
      assert.equal((await api(`/v1/evaluations/${randomUUID()}`, { method: "DELETE", cookie: a.cookie })).status, 404);
      assert.equal((await api(`/v1/evaluations/not-a-uuid`, { method: "DELETE", cookie: a.cookie })).status, 404);
    });

    test("erasure needs the permission, which a viewer does not have", async () => {
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;

      const granted = await owner.withSystem((tx) =>
        tx.query<{ role_key: string }>(
          `SELECT role_key FROM role_permissions WHERE permission_key = 'evaluation:delete' ORDER BY role_key`));
      assert.deepEqual(granted.rows.map((r) => r.role_key), ["admin", "owner"],
        "a member who can submit must not be able to destroy a colleague's evidence");
      assert.ok(id);
    });
  });

  /* ------------------------------------------------------------ 17.3 --- */

  describe("17.3 — content expires", () => {
    test("a new evaluation is given a retention date at submission", async () => {
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;

      const row = await owner.withSystem((tx) =>
        tx.query<{ days: number }>(
          `SELECT EXTRACT(day FROM retention_until - created_at)::int AS days
             FROM evaluation_requests WHERE id = $1`, [id]));
      assert.equal((row.rows[0] as { days: number }).days, config.retention.defaultDays);
    });

    test("an organization's own policy overrides the default", async () => {
      const a = await register();
      await owner.withSystem((tx) =>
        tx.query(`UPDATE organizations SET retention_days = 30 WHERE id = $1`, [a.organizationId]));
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;
      const row = await owner.withSystem((tx) =>
        tx.query<{ days: number }>(
          `SELECT EXTRACT(day FROM retention_until - created_at)::int AS days
             FROM evaluation_requests WHERE id = $1`, [id]));
      assert.equal((row.rows[0] as { days: number }).days, 30);
    });

    test("the date is fixed at submission, not recomputed later", async () => {
      // A policy shortened next year must not retroactively shorten the
      // retention of data already held under the old one.
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;
      const first = await owner.withSystem((tx) =>
        tx.query<{ at: string }>(`SELECT retention_until AS at FROM evaluation_requests WHERE id = $1`, [id]));
      await owner.withSystem((tx) =>
        tx.query(`UPDATE organizations SET retention_days = 1 WHERE id = $1`, [a.organizationId]));
      const second = await owner.withSystem((tx) =>
        tx.query<{ at: string }>(`SELECT retention_until AS at FROM evaluation_requests WHERE id = $1`, [id]));
      assert.deepEqual(second.rows[0], first.rows[0]);
    });

    test("the sweep erases what is past its date, and nothing else", async () => {
      const a = await register();
      const expiredCanary = SECRET();
      const liveCanary = SECRET();

      const expired = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(expiredCanary) }))
        .body.data.evaluation.id as string;
      const live = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(liveCanary) }))
        .body.data.evaluation.id as string;
      await drain();

      await owner.withSystem((tx) =>
        tx.query(`UPDATE evaluation_requests SET retention_until = now() - interval '1 day' WHERE id = $1`,
          [expired]));

      const result = await runRetentionSweep({ db, config, log: silentLogger });
      assert.ok(result.erased >= 1, `the sweep must erase the expired row; erased ${result.erased}`);
      assert.equal(result.failed, 0);

      assert.deepEqual(await findCanary(expiredCanary), [], "expired content must be gone");
      assert.ok((await findCanary(liveCanary)).length > 0, "and content inside its window untouched");
      assert.ok(live);
    });

    test("the sweep records why it erased, distinctly from a customer request", async () => {
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;
      await drain();
      await owner.withSystem((tx) =>
        tx.query(`UPDATE evaluation_requests SET retention_until = now() - interval '1 day' WHERE id = $1`, [id]));
      await runRetentionSweep({ db, config, log: silentLogger });

      const row = await owner.withSystem((tx) =>
        tx.query<{ reason: string }>(
          `SELECT content_deleted_reason AS reason FROM evaluation_requests WHERE id = $1`, [id]));
      assert.equal((row.rows[0] as { reason: string }).reason, "retention-policy");

      const audit = await db.withOrg(a.organizationId, (tx) =>
        tx.query<{ metadata: { reason: string } }>(
          `SELECT metadata FROM audit_events
            WHERE target_id = $1 AND action = 'evaluation.content_erased'`, [id]));
      assert.equal(audit.rowCount, 1);
      assert.equal((audit.rows[0] as { metadata: { reason: string } }).metadata.reason, "retention-policy");
    });

    test("rows written before retention existed are given a date, not exempted", async () => {
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;
      await owner.withSystem((tx) =>
        tx.query(`UPDATE evaluation_requests SET retention_until = NULL WHERE id = $1`, [id]));

      await runRetentionSweep({ db, config, log: silentLogger });

      const row = await owner.withSystem((tx) =>
        tx.query<{ at: string | null }>(
          `SELECT retention_until AS at FROM evaluation_requests WHERE id = $1`, [id]));
      assert.ok((row.rows[0] as { at: string | null }).at !== null,
        "a policy that silently exempts everything older than itself is not a policy");
    });

    test("the sweep is idempotent and does not re-erase", async () => {
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: bodyWith(SECRET()) }))
        .body.data.evaluation.id as string;
      await drain();
      await owner.withSystem((tx) =>
        tx.query(`UPDATE evaluation_requests SET retention_until = now() - interval '1 day' WHERE id = $1`, [id]));

      await runRetentionSweep({ db, config, log: silentLogger });
      const audits = () => db.withOrg(a.organizationId, (tx) =>
        tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM audit_events
            WHERE target_id = $1 AND action = 'evaluation.content_erased'`, [id]));
      const first = (await audits()).rows[0] as { n: number };
      await runRetentionSweep({ db, config, log: silentLogger });
      const second = (await audits()).rows[0] as { n: number };
      assert.equal(second.n, first.n, "a second sweep must not record a second erasure");
    });

    test("the worker exposes the sweep, and it is on by default", () => {
      assert.equal(config.retention.purgeEnabled, true,
        "a retention policy that has to be switched on is one that will not be");
      assert.ok(config.retention.defaultDays > 0);
      assert.ok(config.retention.purgeBatch > 0, "a batch bound keeps a backlog from stalling the worker");
    });
  });
});

/* ------------------------------------------------------- preflight -- */

describeDb("deployment preflight", () => {
  let appDb: Db;
  let ownerDb: Db;
  let cfg: Config;

  before(() => {
    cfg = loadConfig();
    appDb = createDb(cfg.databaseUrl, silentLogger, 2);
    ownerDb = createDb(ADMIN_URL ?? cfg.databaseUrl, silentLogger, 2);
  });
  after(async () => { await appDb.close(); await ownerDb.close(); });

  test("passes with no blockers on a correctly configured application connection", async () => {
    const report = await runPreflight({ db: appDb, config: cfg });
    const failed = report.checks.filter((c) => c.severity === "blocker" && !c.passed);
    assert.deepEqual(failed.map((c) => c.id), [],
      `blockers on a good deployment: ${failed.map((c) => `${c.id} (${c.detail})`).join("; ")}`);
    assert.equal(report.safeToProceed, true);
  });

  test("and it is not merely always passing: the owner connection fails it", async () => {
    // The misconfiguration this exists to catch — DATABASE_URL pointed at the
    // owner role, which no test suite would notice and which silently removes
    // tenant isolation entirely.
    const report = await runPreflight({ db: ownerDb, config: cfg });
    const ids = report.checks.filter((c) => c.severity === "blocker" && !c.passed).map((c) => c.id);
    assert.ok(report.blockers >= 4, `expected several blockers; got ${report.blockers}`);
    assert.ok(ids.includes("db.role.not-superuser"), ids.join(", "));
    assert.ok(ids.includes("db.rls.default-deny"),
      "an unscoped read as the owner returns customer rows, which is the whole danger");
    assert.equal(report.safeToProceed, false);
  });

  test("it knows the full set of privileged functions", async () => {
    const report = await runPreflight({ db: appDb, config: cfg });
    const definers = report.checks.find((c) => c.id === "db.definers.expected");
    assert.ok(definers?.passed,
      `a definer function runs as the owner and ignores every policy: ${definers?.detail}`);
  });

  test("it reports the known open findings rather than passing silently", async () => {
    const report = await runPreflight({ db: appDb, config: cfg });
    // M4 and M7 were closed on 7 December and their entries became real
    // checks rather than stated limitations. What is left open is still
    // reported as failing rather than passing quietly.
    for (const id of ["known.audit-not-chained"]) {
      const check = report.checks.find((c) => c.id === id);
      assert.ok(check, `${id} must be reported`);
      assert.equal(check.passed, false, `${id} must not be marked as passing while it is open`);
      assert.match(check.detail, /./);
    }
    for (const id of ["config.trusted-proxy-hops", "db.rls.forced", "db.definers.owned"]) {
      const check = report.checks.find((c) => c.id === id);
      assert.ok(check, `${id} must be checked now that the finding is closed`);
      assert.equal(check.passed, true, `${check?.title}: ${check?.detail}`);
    }
  });

  test("it never claims the deployment is production ready", () => {
    let out = "";
    const report: PreflightReport = { checks: [], blockers: 0, warnings: 0, safeToProceed: true };
    printPreflight(report, (s) => { out += s; });
    assert.match(out, /not a statement that the deployment is production ready/i);
  });
});

/* ---------------------------------------------------- pilot onboarding -- */

describeDb("pilot onboarding", () => {
  let appDb: Db;
  let ownerDb: Db;
  let srv: Server;
  let origin: string;

  before(async () => {
    const cfg = loadConfig();
    appDb = createDb(cfg.databaseUrl, silentLogger, 4);
    ownerDb = createDb(ADMIN_URL ?? cfg.databaseUrl, silentLogger, 2);
    const handler = createRequestHandler({
      db: appDb, config: cfg, log: silentLogger,
      limiter: createRateLimiter({ max: 100_000, windowMs: 60_000 }),
    });
    srv = createServer((q, s) => void handler(q, s));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    origin = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise<void>((r) => srv.close(() => r()));
    await appDb.close(); await ownerDb.close();
  });

  async function newOrg(slug: string) {
    const r = await fetch(`${origin}/v1/auth/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationName: slug, organizationSlug: slug,
        email: `${slug}@example.test`, fullName: null, password: "pilot-password-long",
      }),
    });
    const cookie = (r.headers.getSetCookie?.()[0] ?? "").split(";")[0] as string;
    const body = await r.json() as { data: { organizationId: string } };
    return { cookie, organizationId: body.data.organizationId };
  }

  test("sets both the ceiling and the retention period, and they take effect", async () => {
    const slug = `pilot-${randomUUID().slice(0, 8)}`;
    const org = await newOrg(slug);

    const result = await ownerDb.withSystem((tx) =>
      onboardPilot(tx, { organizationSlug: slug, dailySpendLimitCents: 250, retentionDays: 30 }));
    assert.equal(result.ok, true, result.detail);
    assert.equal(result.settings?.dailySpendLimitMillicents, 250_000);

    const usage = await fetch(`${origin}/v1/usage`, { headers: { cookie: org.cookie } });
    const body = await usage.json() as { data: { spendToday: { limitMillicents: number; limitSource: string } } };
    assert.equal(body.data.spendToday.limitMillicents, 250_000);
    assert.equal(body.data.spendToday.limitSource, "organization");

    // And the retention period applies to what they submit next.
    const submitted = await fetch(`${origin}/v1/evaluations`, {
      method: "POST", headers: { cookie: org.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        title: "t", systemUnderTest: "s", taskContext: "c",
        outputs: [{ prompt: null, output: "Record the reason for review.", selfReportedConfidence: null, expectedReference: null, groundTruthCorrect: null }],
        references: [],
      }),
    });
    const created = await submitted.json() as { data: { evaluation: { id: string } } };
    const row = await ownerDb.withSystem((tx) =>
      tx.query<{ days: number }>(
        `SELECT EXTRACT(day FROM retention_until - created_at)::int AS days
           FROM evaluation_requests WHERE id = $1`, [created.data.evaluation.id]));
    assert.equal((row.rows[0] as { days: number }).days, 30);
  });

  test("refuses a pilot with no ceiling, because that is an unbounded bill", async () => {
    const slug = `pilot-${randomUUID().slice(0, 8)}`;
    await newOrg(slug);
    const result = await ownerDb.withSystem((tx) =>
      onboardPilot(tx, { organizationSlug: slug, dailySpendLimitCents: 0, retentionDays: 30 }));
    assert.equal(result.ok, false);
    assert.match(result.detail, /real ceiling/);
  });

  test("refuses an unknown organization rather than creating one", async () => {
    const result = await ownerDb.withSystem((tx) =>
      onboardPilot(tx, { organizationSlug: `missing-${randomUUID().slice(0, 8)}`, dailySpendLimitCents: 500, retentionDays: 30 }));
    assert.equal(result.ok, false);
    assert.match(result.detail, /registers\s+themselves first/);
  });

  test("status reports what the account actually has", async () => {
    const slug = `pilot-${randomUUID().slice(0, 8)}`;
    await newOrg(slug);
    await ownerDb.withSystem((tx) =>
      onboardPilot(tx, { organizationSlug: slug, dailySpendLimitCents: 400, retentionDays: 14 }));
    const status = await ownerDb.withSystem((tx) => pilotStatus(tx, slug));
    assert.ok(status);
    assert.equal(status["retention_days"], 14);
    assert.equal(status["members"], 1);
  });

  test("the pilot protocol does not claim a pilot has happened", async () => {
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const { dirname, join } = await import("node:path");
    const here = dirname(fileURLToPath(import.meta.url));
    const text = await readFile(join(here, "..", "docs", "pilot-protocol.md"), "utf8");
    assert.match(text, /no company has agreed to a pilot/i);
    assert.match(text.toLowerCase(), /nobody has been contacted/);
    for (const claim of ["our pilot customer", "pilot completed", "in production with"]) {
      assert.ok(!text.toLowerCase().includes(claim), `must not claim: "${claim}"`);
    }
  });

  test("the deployment runbook does not claim anything is deployed", async () => {
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const { dirname, join } = await import("node:path");
    const here = dirname(fileURLToPath(import.meta.url));
    const text = await readFile(join(here, "..", "docs", "deployment.md"), "utf8");
    assert.match(text, /nothing is deployed/i);
    assert.match(text.toLowerCase(), /no staging environment exists/);
  });
});
