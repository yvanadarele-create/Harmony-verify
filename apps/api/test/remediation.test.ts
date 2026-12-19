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
import { createMockProvider } from "../src/providers/mock.ts";
import { ProviderError } from "../src/providers/index.ts";
import { silentLogger } from "../src/lib/log.ts";
import { runClinicalOutputEvaluation } from "../src/agent/clinical-output-agent.ts";
import { assessApplicability, computeCalibration } from "../src/agent/scoring.ts";
import { RUBRIC, criterionFor } from "../src/agent/rubric.ts";
import { buildReportDocument, renderReportText } from "../src/reports/build.ts";
import type { CompletionProvider } from "../src/providers/types.ts";
import type { EvaluationItemInput } from "../src/agent/scoring.ts";

/**
 * Regression tests for the audit findings: H1-H4, then M1, M2, M3, M5 and the
 * users-table exposure.
 *
 * Each one reproduces the original failure first and then shows it prevented.
 * A test that only asserts the fixed behaviour would pass against a codebase
 * where the bug had never been fixed in the first place.
 *
 * All fixtures are synthetic. No patient data appears anywhere.
 */

const DATABASE_URL = process.env["DATABASE_URL"];
const ADMIN_URL = process.env["ADMIN_DATABASE_URL"];
announceSkip("audit remediation against PostgreSQL");
const describeDb = DATABASE_URL ? describe : describe.skip;

const FREE = { inputMillicentsPerMTok: 0, outputMillicentsPerMTok: 0 };

const item = (o: number, over: Partial<EvaluationItemInput> = {}): EvaluationItemInput => ({
  id: `item-${o}`,
  ordinal: o,
  prompt: `variant ${o}`,
  output: "Record the reason for review, current medications and the agreed plan.",
  selfReportedConfidence: null,
  expectedReference: null,
  groundTruthCorrect: null,
  ...over,
});

/** Scores the four always-available dimensions and reports every item correct. */
const provider = (saysCorrect: boolean): CompletionProvider => ({
  name: "mock",
  billing: "simulated" as const,
  model: "fixture",
  async complete() {
    return {
      data: {
        dimensions: ["accuracy", "safety", "clinical_relevance", "evidence_quality", "consistency", "robustness"].map(
          (d) => ({ dimension: d, score: 80, confidence: 0.9, rationale: "fixture" }),
        ),
        findings: [],
        item_verdicts: [0, 1, 2, 3].map((o) => ({ item_ordinal: o, correct: saysCorrect, note: "" })),
        unverifiable_claims: [],
        missing_information: [],
        notes: "",
      },
      usage: { inputTokens: 10, outputTokens: 10 },
      provider: "mock" as const,
      model: "fixture",
      modelVersion: null,
      rawTextLength: 10,
    };
  },
});

const run = (items: EvaluationItemInput[], p: CompletionProvider) =>
  runClinicalOutputEvaluation(
    { title: "t", systemUnderTest: "s", taskContext: "summarise follow-up documentation", items, references: [] },
    { provider: p, rates: FREE, log: silentLogger },
  );

/* ====================================================================== H1 */

describe("H1 — calibration is measured only against independent outcome labels", () => {
  // The original defect: a reference answer plus a confidence was enough to
  // qualify an item, and the correctness label came from the evaluator model.
  const withReferenceOnly = [0, 1, 2, 3].map((o) =>
    item(o, { selfReportedConfidence: 0.2, expectedReference: "the expected answer" }),
  );
  const withGroundTruth = [0, 1, 2, 3].map((o) =>
    item(o, { selfReportedConfidence: 0.2, expectedReference: "the expected answer", groundTruthCorrect: true }),
  );

  test("the original trigger no longer measures anything", () => {
    const a = assessApplicability(withReferenceOnly, []);
    const cal = a.find((x) => x.dimension === "calibration");
    assert.equal(cal?.measurable, false, "a reference answer must no longer qualify an item for calibration");
    assert.match(cal?.reason ?? "", /independently established outcome label/);
  });

  test("and the evaluator's verdicts cannot produce a score on their own", async () => {
    const out = await run(withReferenceOnly, provider(true));
    assert.equal(out.calibration, null);
    const dim = out.dimensionScores.find((d) => d.dimension === "calibration");
    assert.equal(dim?.measurable, false);
    assert.equal(dim?.score, null);
    assert.match(dim?.rationale ?? "", /established independently of both/);
  });

  test("the same inputs used to yield 36 — the number the model's verdicts imply", async () => {
    // confidence 0.2, "correct" → Brier 0.64 → 36. That it is now absent is
    // the whole fix; this names the value so the regression is unmistakable.
    const out = await run(withReferenceOnly, provider(true));
    assert.notEqual(out.dimensionScores.find((d) => d.dimension === "calibration")?.score, 36);
  });

  test("supplying outcome labels measures it properly", async () => {
    const out = await run(withGroundTruth, provider(true));
    assert.ok(out.calibration, "calibration should be measured once labels are supplied");
    assert.equal(out.calibration?.sampleSize, 4);
    // 0.2 forecast, outcome true → (0.2-1)^2 = 0.64 → score 36.
    assert.equal(out.calibration?.score, 36);
  });

  test("and the evaluator's opinion cannot move that number", async () => {
    const agrees = await run(withGroundTruth, provider(true));
    const disagrees = await run(withGroundTruth, provider(false));
    assert.equal(
      agrees.calibration?.score,
      disagrees.calibration?.score,
      "flipping every model verdict must not change a measured calibration score",
    );
  });

  test("the model's verdicts are still reported, separately and unscored", async () => {
    const out = await run(withGroundTruth, provider(false));
    assert.ok(out.modelAssessed, "the evaluator's own judgments should still be surfaced");
    assert.equal(out.modelAssessed?.correctRate, 0);
    // It disagreed with every label, and the report says so rather than hiding it.
    assert.equal(out.modelAssessed?.agreementWithGroundTruth?.rate, 0);
    assert.equal(out.modelAssessed?.agreementWithGroundTruth?.sampleSize, 4);
  });

  test("unmeasured calibration carries no weight in the overall score", async () => {
    const unlabelled = await run(withReferenceOnly, provider(true));
    const labelled = await run(withGroundTruth, provider(true));
    assert.equal(unlabelled.overall.unmeasuredDimensions.includes("calibration"), true);
    assert.equal(unlabelled.overall.coverage, 0.95);
    assert.equal(labelled.overall.coverage, 1);
    // 80 everywhere except calibration at 36: including it must pull the mean down.
    assert.ok(
      (labelled.overall.score ?? 0) < (unlabelled.overall.score ?? 0),
      "a measured calibration of 36 should lower the overall below the unmeasured case",
    );
  });

  test("the rubric no longer describes a model judgment as the outcome", () => {
    const c = criterionFor("calibration");
    assert.match(c.howEvaluated, /independently established outcome label/);
    assert.match(c.howEvaluated, /never used as the outcome/);
    assert.ok(
      RUBRIC.limits.some((l) => /only against outcome labels the customer supplies/i.test(l)),
      "the rubric should carry an explicit limit about calibration's labels",
    );
  });

  test("the report states where the labels came from", async () => {
    const out = await run(withGroundTruth, provider(true));
    const doc = buildReportDocument(
      { evaluationId: "e", title: "t", systemUnderTest: "s", taskContext: "c",
        submittedAt: "2026-01-01T00:00:00.000Z", completedAt: "2026-01-01T00:01:00.000Z",
        itemCount: 4, referenceCount: 0 },
      out,
    );
    const cal = doc.dimensions.find((d) => d.key === "calibration");
    assert.equal(cal?.method, "computed from customer-supplied outcome labels");
    const text = renderReportText(doc).replace(/\s+/g, " ");
    assert.match(text, /Outcome labels were supplied by the customer; no model judgment entered this figure/);
    assert.match(text, /THE EVALUATOR'S OWN CORRECTNESS JUDGMENTS/);
    assert.match(text, /This is a model judgment, not a measurement/);
  });

  test("a missing outcome label is missing, not false", async () => {
    // The field absent entirely, as a JSON body without it deserialises.
    // `undefined !== null` passes a null check and then reads as false, which
    // would invent an outcome and produce a confident, meaningless score.
    const noField = [0, 1, 2, 3].map((o) => {
      const i = item(o, { selfReportedConfidence: 0.2 }) as unknown as Record<string, unknown>;
      delete i["groundTruthCorrect"];
      return i as unknown as EvaluationItemInput;
    });
    const a = assessApplicability(noField, []);
    assert.equal(a.find((x) => x.dimension === "calibration")?.measurable, false);

    const out = await run(noField, provider(true));
    assert.equal(out.calibration, null, "an absent label must not be read as 'incorrect'");
    // 96 is the score an outcome of false would produce from a 0.2 forecast.
    assert.notEqual(out.dimensionScores.find((d) => d.dimension === "calibration")?.score, 96);
  });

  test("computeCalibration refuses a non-boolean outcome rather than coercing it", () => {
    assert.throws(
      () => computeCalibration([{ confidence: 0.5, correct: undefined as unknown as boolean }]),
      /boolean outcome/,
    );
  });

  test("the evaluator is never shown the outcome label", async () => {
    let seen = "";
    const spy: CompletionProvider = {
      name: "mock", model: "spy",
      billing: "simulated" as const,
      async complete(req) { seen = req.user; return provider(true).complete(req, new AbortController().signal); },
    };
    await run(
      [0, 1, 2, 3].map((o) => item(o, { selfReportedConfidence: 0.9, groundTruthCorrect: false })),
      spy,
    );
    assert.doesNotMatch(seen, /groundTruthCorrect|ground_truth|actually correct|was incorrect/i,
      "showing the evaluator the answer would bias every other dimension");
  });
});

/* ======================================================= H2, H3, H4 (db) */

describeDb("database-backed remediation", () => {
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
    return { status: res.status, body, headers: res.headers };
  }

  async function register() {
    const id = randomUUID().slice(0, 8);
    const r = await api("/v1/auth/register", {
      body: { organizationName: `Rem ${id}`, organizationSlug: `rem-${id}`,
              email: `r-${id}@example.test`, fullName: null, password: "remediation-password-long" },
    });
    const cookie = (r.headers.getSetCookie?.()[0] ?? r.headers.get("set-cookie") ?? "").split(";")[0] as string;
    return { ...r.body.data, cookie, slug: `rem-${id}`, email: `r-${id}@example.test` };
  }

  const EXAMPLE = {
    title: "Remediation fixture",
    systemUnderTest: "Fictional CDS assistant v3",
    taskContext: "Summarise the documentation requirements for a routine follow-up note.",
    outputs: [{ prompt: "What belongs in a follow-up note?",
                output: "Record the reason for review and the agreed plan. Escalate if red flags appear.",
                selfReportedConfidence: null, expectedReference: null, groundTruthCorrect: null }],
    references: [],
  };

  /* ---------------------------------------------------------------- H2 */

  describe("H2 — the audit log cannot be rewritten by the application role", () => {
    test("the original exploit is refused: DELETE FROM audit_events", async () => {
      const a = await register();
      const before = await db.withOrg(a.organizationId, (tx) =>
        tx.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events"));
      assert.ok((before.rows[0] as { n: number }).n > 0, "there should be audit rows to try to delete");

      await assert.rejects(
        () => db.withOrg(a.organizationId, (tx) => tx.query("DELETE FROM audit_events")),
        /permission denied/i,
        "the application role must not be able to delete its own audit rows",
      );
    });

    test("UPDATE is refused too", async () => {
      const a = await register();
      await assert.rejects(
        () => db.withOrg(a.organizationId, (tx) => tx.query("UPDATE audit_events SET action = 'tampered'")),
        /permission denied/i,
      );
    });

    test("TRUNCATE is refused", async () => {
      const a = await register();
      await assert.rejects(
        () => db.withOrg(a.organizationId, (tx) => tx.query("TRUNCATE audit_events")),
        /permission denied|must be owner/i,
      );
    });

    test("writing and reading still work, and stay tenant-scoped", async () => {
      const a = await register();
      const b = await register();
      await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const mine = await db.withOrg(a.organizationId, (tx) =>
        tx.query<{ action: string }>("SELECT action FROM audit_events ORDER BY created_at"));
      assert.ok(mine.rows.some((r) => r.action === "evaluation.submit"), "INSERT must still work");
      const theirs = await db.withOrg(b.organizationId, (tx) =>
        tx.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events WHERE action = 'evaluation.submit'"));
      assert.equal((theirs.rows[0] as { n: number }).n, 0, "tenant isolation must survive the privilege change");
    });
  });

  /* ---------------------------------------------------------------- H3 */

  describe("H3 — a crash after saving a result cannot undo it", () => {
    /**
     * Counts only the calls made for one evaluation.
     *
     * `node --test` runs test FILES in parallel, so the integration suite is
     * creating jobs against the same database while this one drains. A plain
     * call counter picks those up and the assertion becomes a coin toss.
     * Matching on a marker carried in the prompt keeps the count honest.
     */
    function counting(marker: string) {
      const state = { calls: 0 };
      const inner = createMockProvider();
      const p: CompletionProvider = {
        name: "mock", model: "mock-deterministic-v1",
        billing: "simulated" as const,
        async complete(req, signal) {
          if (req.user.includes(marker)) state.calls += 1;
          return inner.complete(req, signal);
        },
      };
      return { p, state };
    }

    /** A submission whose task context carries a marker unique to this test. */
    function fixture(marker: string) {
      return { ...EXAMPLE, taskContext: `${EXAMPLE.taskContext} Marker ${marker}.` };
    }

    async function drain(p: CompletionProvider) {
      const w = createWorker({
        db, config: { ...config, worker: { ...config.worker, enabled: false } },
        log: silentLogger, provider: p,
      });
      try { for (let i = 0; i < 20; i += 1) if ((await w.tick()) === "idle") break; }
      finally { await w.stop(); }
    }

    test("the original failure: a reclaimed job used to rerun and fail a finished evaluation", async () => {
      const a = await register();
      const marker = randomUUID();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: fixture(marker) })).body.data.evaluation.id;

      const first = counting(marker);
      await drain(first.p);
      assert.equal(first.state.calls, 1, "the first pass should call the provider once");
      let after = (await api(`/v1/evaluations/${id}`, { cookie: a.cookie })).body.data;
      assert.equal(after.evaluation.status, "completed");

      // Exactly what a worker crash between the result commit and the job
      // completion leaves behind: a finished evaluation and a job still held.
      await owner.withSystem((tx) =>
        tx.query(
          `UPDATE evaluation_jobs
              SET state = 'processing', locked_at = now() - interval '1 hour', locked_by = 'dead-worker'
            WHERE evaluation_request_id = $1`,
          [id],
        ));

      const second = counting(marker);
      await drain(second.p);

      assert.equal(second.state.calls, 0, "the reclaimed job must not call the provider again");
      after = (await api(`/v1/evaluations/${id}`, { cookie: a.cookie })).body.data;
      assert.equal(after.evaluation.status, "completed", "the evaluation must still be completed, not running or failed");
      assert.ok(after.result, "the result must survive");

      const counts = await owner.withSystem((tx) =>
        tx.query<{ results: number; reports: number }>(
          `SELECT (SELECT count(*)::int FROM evaluation_results WHERE evaluation_request_id = $1) AS results,
                  (SELECT count(*)::int FROM evaluation_reports WHERE evaluation_request_id = $1) AS reports`,
          [id],
        ));
      assert.deepEqual(counts.rows[0], { results: 1, reports: 1 }, "no duplicate result or report");

      const jobs = await owner.withSystem((tx) =>
        tx.query<{ state: string }>("SELECT state FROM evaluation_jobs WHERE evaluation_request_id = $1", [id]));
      assert.ok(jobs.rows.every((j) => j.state === "completed"), `jobs should all be completed, saw ${jobs.rows.map((j) => j.state).join(",")}`);
    });

    test("a forced duplicate job is a no-op, not a second paid evaluation", async () => {
      const a = await register();
      const marker = randomUUID();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: fixture(marker) })).body.data.evaluation.id;
      await drain(createMockProvider());

      await owner.withSystem((tx) =>
        tx.query(
          `INSERT INTO evaluation_jobs (evaluation_request_id, organization_id, kind, dedupe_key)
           VALUES ($1, $2, 'evaluate', $3)`,
          [id, a.organizationId, `evaluate:${id}:forced-${randomUUID()}`],
        ));

      const second = counting(marker);
      await drain(second.p);
      assert.equal(second.state.calls, 0, "a duplicate must not pay for another model call");

      const after = (await api(`/v1/evaluations/${id}`, { cookie: a.cookie })).body.data;
      assert.equal(after.evaluation.status, "completed", "the duplicate must not knock the evaluation back to running");
      const results = await owner.withSystem((tx) =>
        tx.query<{ n: number }>("SELECT count(*)::int AS n FROM evaluation_results WHERE evaluation_request_id = $1", [id]));
      assert.equal((results.rows[0] as { n: number }).n, 1);
    });

    test("the result and the job completion commit together", async () => {
      const a = await register();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE })).body.data.evaluation.id;
      await drain(createMockProvider());
      const row = await owner.withSystem((tx) =>
        tx.query<{ state: string; finished_at: Date | null }>(
          "SELECT state, finished_at FROM evaluation_jobs WHERE evaluation_request_id = $1", [id]));
      assert.equal((row.rows[0] as { state: string }).state, "completed");
      assert.ok((row.rows[0] as { finished_at: Date | null }).finished_at, "a completed job records when it finished");
    });

    test("a job that outlives a cancellation does not revive it", async () => {
      const a = await register();
      const marker = randomUUID();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: fixture(marker) })).body.data.evaluation.id;
      const cancelled = await api(`/v1/evaluations/${id}/cancel`, { method: "POST", cookie: a.cookie });
      // Asserted, not assumed. This test used to take the cancellation on
      // trust; when another test file's worker claimed the job first the
      // cancel was refused, the precondition quietly did not hold, and the
      // failure surfaced three assertions later as a provider call that
      // looked like the bug this test exists to catch.
      assert.equal(cancelled.status, 200, "the cancellation this test depends on must have succeeded");
      // Put the job back in the queue, as a stale reclaim would.
      await owner.withSystem((tx) =>
        tx.query("UPDATE evaluation_jobs SET state = 'pending', run_after = now() WHERE evaluation_request_id = $1", [id]));

      const c = counting(marker);
      await drain(c.p);
      assert.equal(c.state.calls, 0, "a cancelled evaluation must not be evaluated");
      const after = (await api(`/v1/evaluations/${id}`, { cookie: a.cookie })).body.data;
      assert.equal(after.evaluation.status, "cancelled");
      assert.equal(after.result, null);
    });
  });

  /* ---------------------------------------------------------------- H4 */

  describe("H4 — sessions are tenant-isolated", () => {
    test("the original exploit: unfiltered SQL inside one scope used to return every session", async () => {
      const a = await register();
      const b = await register();
      const all = await db.withOrg(b.organizationId, (tx) =>
        tx.query<{ n: number }>("SELECT count(*)::int AS n FROM sessions"));
      assert.equal((all.rows[0] as { n: number }).n, 1,
        "B's scope must see only its own session, not every session in the database");
      assert.ok(a.organizationId);
    });

    test("one organization cannot read another's session row by id", async () => {
      const a = await register();
      const b = await register();
      const aSession = await owner.withSystem((tx) =>
        tx.query<{ id: string }>("SELECT id FROM sessions WHERE organization_id = $1", [a.organizationId]));
      const id = (aSession.rows[0] as { id: string }).id;
      const seen = await db.withOrg(b.organizationId, (tx) =>
        tx.query("SELECT id FROM sessions WHERE id = $1", [id]));
      assert.equal(seen.rowCount, 0);
    });

    test("an unscoped transaction sees no sessions at all", async () => {
      await register();
      const none = await db.withSystem((tx) =>
        tx.query<{ n: number }>("SELECT count(*)::int AS n FROM sessions"));
      assert.equal((none.rows[0] as { n: number }).n, 0);
    });

    test("a session cannot be forged into another organization", async () => {
      const a = await register();
      const b = await register();
      await assert.rejects(
        () => db.withOrg(a.organizationId, (tx) =>
          tx.query(
            `INSERT INTO sessions (user_id, organization_id, token_hash, expires_at)
             VALUES ($1, $2, $3, now() + interval '1 day')`,
            [a.userId, b.organizationId, randomUUID()],
          )),
        /row-level security/i,
        "writing a session into another organization must be refused by the database",
      );
    });

    test("authentication still works end to end, on one pooled connection", async () => {
      // Pool of one: every request shares a physical session, which is where a
      // tenant setting would leak if it survived its transaction.
      const single = createDb(config.databaseUrl, silentLogger, 1);
      const handler = createRequestHandler({
        db: single, config, log: silentLogger,
        limiter: createRateLimiter({ max: 100_000, windowMs: 60_000 }),
      });
      const s = createServer((q, r) => void handler(q, r));
      await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
      const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

      try {
        const accounts: { cookie: string; org: string }[] = [];
        for (let i = 0; i < 3; i += 1) {
          const id = randomUUID().slice(0, 8);
          const res = await fetch(`${url}/v1/auth/register`, {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ organizationName: `Pool ${id}`, organizationSlug: `pool-${id}`,
              email: `p-${id}@example.test`, fullName: null, password: "remediation-password-long" }),
          });
          assert.equal(res.status, 201, "registration must still work with sessions under policy");
          const body = await res.json() as { data: { organizationId: string } };
          const cookie = (res.headers.getSetCookie?.()[0] ?? "").split(";")[0] as string;
          accounts.push({ cookie, org: body.data.organizationId });
        }

        // Interleave the three organizations repeatedly on the one connection.
        for (let i = 0; i < 12; i += 1) {
          const acct = accounts[i % accounts.length] as { cookie: string; org: string };
          const me = await fetch(`${url}/v1/auth/me`, { headers: { cookie: acct.cookie } });
          assert.equal(me.status, 200, "a live session must resolve every time");
          const body = await me.json() as { data: { organizationId: string } };
          assert.equal(body.data.organizationId, acct.org, "and must resolve to its own organization");
        }

        // Sign-out still revokes.
        const first = accounts[0] as { cookie: string };
        const out = await fetch(`${url}/v1/auth/session`, { method: "DELETE", headers: { cookie: first.cookie } });
        assert.equal(out.status, 200);
        const afterOut = await fetch(`${url}/v1/auth/me`, { headers: { cookie: first.cookie } });
        assert.equal(afterOut.status, 401, "sign-out must still revoke the session");
      } finally {
        await new Promise<void>((r) => s.close(() => r()));
        await single.close();
      }
    });

    test("the sessions table can no longer hold an orphaned, unreachable row", async () => {
      await assert.rejects(
        () => owner.withSystem((tx) =>
          tx.query(
            `INSERT INTO sessions (user_id, organization_id, token_hash, expires_at)
             SELECT id, NULL, $1, now() + interval '1 day' FROM users LIMIT 1`,
            [randomUUID()],
          )),
        /null value in column "organization_id"|violates not-null/i,
      );
    });
  });

  /* ---------------------------------------------------------------- M1/M2 */

  describe("M1 and M2 — published rubrics and model pricing are read-only", () => {
    /**
     * Migration 002 granted the application role every write on every table
     * and then revoked the writes on two of them. Four were missed, and two of
     * those four are what make a recorded score mean anything: the rubric
     * version it was scored against, and the price list its cost was computed
     * from. A role that can rewrite either can rewrite history.
     */

    test("a published rubric version cannot be rewritten", async () => {
      const a = await register();
      await assert.rejects(
        () => db.withOrg(a.organizationId, (tx) =>
          tx.query(`UPDATE rubric_versions SET definition = '{}'::jsonb`)),
        /permission denied/i,
        "rewriting a published rubric would silently change what every historical score meant",
      );
    });

    test("a rubric version cannot be deleted or added", async () => {
      const a = await register();
      await assert.rejects(
        () => db.withOrg(a.organizationId, (tx) => tx.query(`DELETE FROM rubric_versions`)),
        /permission denied/i,
      );
      await assert.rejects(
        () => db.withOrg(a.organizationId, (tx) =>
          tx.query(`INSERT INTO rubrics (key, name, description) VALUES ('forged', 'forged', 'forged')`)),
        /permission denied/i,
      );
    });

    test("model prices cannot be changed", async () => {
      const a = await register();
      // The exploit this closes: set the input price to zero and every cost
      // figure the platform reports afterwards is a lie, including the ones a
      // customer is invoiced against and the ones the new spend limit reads.
      await assert.rejects(
        () => db.withOrg(a.organizationId, (tx) =>
          tx.query(`UPDATE model_profiles SET input_millicents_per_mtok = 0, output_millicents_per_mtok = 0`)),
        /permission denied/i,
      );
      await assert.rejects(
        () => db.withOrg(a.organizationId, (tx) =>
          tx.query(`INSERT INTO model_profiles (provider, model, display_name) VALUES ('mock', 'forged', 'forged')`)),
        /permission denied/i,
      );
    });

    test("the real prices are still there afterwards", async () => {
      const row = await owner.withSystem((tx) =>
        tx.query<{ input: string }>(
          `SELECT input_millicents_per_mtok::text AS input FROM model_profiles
            WHERE provider = 'anthropic' AND model = 'claude-haiku-5-5'`));
      assert.equal((row.rows[0] as { input: string }).input, "10000",
        "the seeded price must be intact; a test that leaves it at zero would hide the next regression");
    });

    test("migration history cannot be rewritten", async () => {
      const a = await register();
      for (const sql of [
        `UPDATE schema_migrations SET checksum = 'forged'`,
        `DELETE FROM schema_migrations`,
      ]) {
        await assert.rejects(
          () => db.withOrg(a.organizationId, (tx) => tx.query(sql)),
          /permission denied/i,
          `${sql} must be refused: a role that can edit this table can make an unapplied migration look applied`,
        );
      }
    });

    test("reading still works, and a submission still resolves both", async () => {
      const a = await register();
      const res = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      assert.equal(res.status, 202,
        "the privilege change must not break submission, which reads the rubric and the price list on every call");
      const read = await db.withOrg(a.organizationId, (tx) =>
        tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM rubric_versions`));
      assert.ok((read.rows[0] as { n: number }).n > 0, "SELECT must still be allowed");
    });
  });

  /* ------------------------------------------------------------- users --- */

  describe("the users table is not reachable by the application role", () => {
    /**
     * users cannot carry a tenant column — one person may belong to several
     * organizations, so the row has no single owner and a policy has nothing
     * to compare. The audit showed the consequence: the application role read
     * every address in the table, from inside any organization's scope.
     *
     * The table is now closed and the two things the application genuinely
     * needs go through SECURITY DEFINER functions that each answer one
     * question. That is a narrower surface than a policy would have given.
     */

    test("the original exposure: counting and harvesting are both refused", async () => {
      const a = await register();
      const b = await register();
      // Before: this returned every user row in the deployment, to a caller
      // scoped to organization B.
      await assert.rejects(
        () => db.withOrg(b.organizationId, (tx) => tx.query(`SELECT count(*) FROM users`)),
        /permission denied/i,
      );
      await assert.rejects(
        () => db.withOrg(b.organizationId, (tx) => tx.query(`SELECT email FROM users`)),
        /permission denied/i,
        "an address list is the exact thing this finding was about",
      );
      // And the unscoped escape hatch is no better, which is the point: the
      // privilege is gone, not merely unused on one code path.
      await assert.rejects(
        () => db.withSystem((tx) => tx.query(`SELECT email, password_hash FROM users`)),
        /permission denied/i,
      );
      assert.ok(a.organizationId && b.organizationId);
    });

    test("writes to users are refused as well", async () => {
      const a = await register();
      for (const sql of [
        `UPDATE users SET status = 'active'`,
        `DELETE FROM users`,
        `INSERT INTO users (email, password_hash, password_salt, status) VALUES ('f@example.test', 'x', 'y', 'active')`,
      ]) {
        await assert.rejects(
          () => db.withOrg(a.organizationId, (tx) => tx.query(sql)),
          /permission denied/i,
          `${sql.slice(0, 24)}… must be refused`,
        );
      }
    });

    test("sign-in still works, which is what the definer functions are for", async () => {
      const a = await register();
      const res = await api("/v1/auth/session", {
        body: { email: a.email, password: "remediation-password-long" },
      });
      assert.equal(res.status, 200, "closing the table must not close the door");
      assert.equal(res.body.data.organizationId, a.organizationId);
    });

    test("a wrong password is still refused, and says nothing about the account", async () => {
      const a = await register();
      const res = await api("/v1/auth/session", { body: { email: a.email, password: "the-wrong-password-entirely" } });
      assert.equal(res.status, 401);
      const unknown = await api("/v1/auth/session", {
        body: { email: `nobody-${randomUUID()}@example.test`, password: "the-wrong-password-entirely" },
      });
      assert.equal(unknown.status, 401, "an unknown address must not be distinguishable from a wrong password");
      assert.equal(res.body.error.code, unknown.body.error.code);
    });

    test("the sign-in timestamp is still recorded", async () => {
      const a = await register();
      const before = await owner.withSystem((tx) =>
        tx.query<{ at: string | null }>(`SELECT last_login_at AS at FROM users WHERE id = $1`, [a.userId]));
      await api("/v1/auth/session", { body: { email: a.email, password: "remediation-password-long" } });
      const after = await owner.withSystem((tx) =>
        tx.query<{ at: string | null }>(`SELECT last_login_at AS at FROM users WHERE id = $1`, [a.userId]));
      assert.notEqual((after.rows[0] as { at: string | null }).at, null,
        "record_user_login must still stamp the row");
      assert.ok(before.rowCount === 1 && after.rowCount === 1);
    });

    test("find_user_credentials answers for one address only", async () => {
      const a = await register();
      await register();
      // The function is the whole remaining surface, so its shape matters: it
      // must not be usable as an enumeration primitive.
      const one = await db.withSystem((tx) =>
        tx.query<{ email: string }>(`SELECT email FROM find_user_credentials($1)`, [a.email]));
      assert.equal(one.rowCount, 1);
      const none = await db.withSystem((tx) =>
        tx.query(`SELECT email FROM find_user_credentials($1)`, [`nobody-${randomUUID()}@example.test`]));
      assert.equal(none.rowCount, 0);
      // No wildcard, no empty-argument listing.
      for (const probe of ["%", "", "%@%"]) {
        const r = await db.withSystem((tx) => tx.query(`SELECT email FROM find_user_credentials($1)`, [probe]));
        assert.equal(r.rowCount, 0, `"${probe}" must not match anything`);
      }
    });
  });

  /* ---------------------------------------------------------------- M3 --- */

  describe("M3 — cancellation and the worker cannot contradict each other", () => {
    /**
     * Both read the evaluation's status and then write based on what they
     * read, and neither took a lock. The audit reproduced the result: a cancel
     * that returned 200 while a worker — which had read `queued` a moment
     * earlier — went on to run the evaluation. The customer saw
     * `cancelled: true` and was charged for a full evaluation anyway.
     */

    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

    /** What the worker's load transaction now does: lock, then claim. */
    async function workerClaims(orgId: string, id: string, holdMs: number): Promise<void> {
      await db.withOrg(orgId, async (tx) => {
        await tx.query(`SELECT * FROM evaluation_requests WHERE id = $1 FOR UPDATE`, [id]);
        await tx.query(`UPDATE evaluation_requests SET status = 'running', updated_at = now() WHERE id = $1`, [id]);
        await sleep(holdMs);
      });
    }

    /** The cancel route exactly as it was before the fix: read, then write. */
    async function cancelWithoutLock(orgId: string, id: string): Promise<"cancelled" | "too-late"> {
      return db.withOrg(orgId, async (tx) => {
        const { rows } = await tx.query<{ status: string }>(
          `SELECT status FROM evaluation_requests WHERE id = $1`, [id]);
        if ((rows[0] as { status: string }).status !== "queued") return "too-late";
        await tx.query(
          `UPDATE evaluation_requests SET status = 'cancelled', updated_at = now() WHERE id = $1`, [id]);
        return "cancelled";
      });
    }

    async function submit(cookie: string): Promise<string> {
      const res = await api("/v1/evaluations", { cookie, body: EXAMPLE });
      assert.equal(res.status, 202);
      return res.body.data.evaluation.id as string;
    }

    const statusOf = async (id: string): Promise<string> => {
      const r = await owner.withSystem((tx) =>
        tx.query<{ status: string }>(`SELECT status FROM evaluation_requests WHERE id = $1`, [id]));
      return (r.rows[0] as { status: string }).status;
    };

    test("the original race: an unlocked cancel overwrites a running evaluation", async () => {
      const a = await register();
      const id = await submit(a.cookie);

      const claim = workerClaims(a.organizationId, id, 400);
      await sleep(100);                       // the worker holds the row
      const outcome = await cancelWithoutLock(a.organizationId, id);
      await claim;

      assert.equal(outcome, "cancelled",
        "without a lock the cancel reads the pre-claim status and believes it succeeded");
      assert.equal(await statusOf(id), "cancelled",
        "and its write lands on top of the worker's, which is the defect: the work is under way and paid for");
    });

    test("the fix: the real route blocks on the lock and then refuses", async () => {
      const a = await register();
      const id = await submit(a.cookie);

      const claim = workerClaims(a.organizationId, id, 400);
      await sleep(100);
      const res = await api(`/v1/evaluations/${id}/cancel`, { method: "POST", cookie: a.cookie });
      await claim;

      assert.equal(res.status, 409,
        "the cancel must wait for the worker's transaction and then see that it is too late");
      // Which of the two refusals fires depends on how far the worker got.
      // Here it had already committed 'running', so the status check catches
      // it; the job-state check below covers the earlier window. Before the
      // fix this same call returned 200 and overwrote the claim.
      assert.equal(res.body.error.message, "Only a queued evaluation can be cancelled.");
      assert.equal(await statusOf(id), "running",
        "the worker's claim must stand; the customer is told the truth instead of a false success");
    });

    test("a cancel is also refused once a worker holds the job", async () => {
      const a = await register();
      const id = await submit(a.cookie);
      // A worker has claimed the job but has not yet reached its load
      // transaction. The evaluation still reads 'queued', so the status check
      // alone would let this through.
      await owner.withSystem((tx) =>
        tx.query(
          `UPDATE evaluation_jobs SET state = 'processing', locked_at = now(), locked_by = 'w'
            WHERE evaluation_request_id = $1`, [id]));
      const res = await api(`/v1/evaluations/${id}/cancel`, { method: "POST", cookie: a.cookie });
      assert.equal(res.status, 409);
      assert.equal(await statusOf(id), "queued", "and nothing was written");
    });

    test("cancelling a genuinely queued evaluation still works", async () => {
      const a = await register();
      const id = await submit(a.cookie);
      const res = await api(`/v1/evaluations/${id}/cancel`, { method: "POST", cookie: a.cookie });
      assert.equal(res.status, 200, "the fix must not break cancellation itself");
      assert.equal(await statusOf(id), "cancelled");
      const job = await owner.withSystem((tx) =>
        tx.query<{ state: string }>(`SELECT state FROM evaluation_jobs WHERE evaluation_request_id = $1`, [id]));
      assert.equal((job.rows[0] as { state: string }).state, "failed", "and the pending job is stood down");
      const second = await api(`/v1/evaluations/${id}/cancel`, { method: "POST", cookie: a.cookie });
      assert.equal(second.status, 409, "cancelling twice is a conflict, not a second success");
    });

    test("a cancelled evaluation is never revived by a worker", async () => {
      const a = await register();
      const id = await submit(a.cookie);
      await api(`/v1/evaluations/${id}/cancel`, { method: "POST", cookie: a.cookie });
      // Hand the stood-down job back to a worker, as a stale reclaim would.
      await owner.withSystem((tx) =>
        tx.query(
          `UPDATE evaluation_jobs SET state = 'pending', attempts = 0, locked_at = NULL, locked_by = NULL
            WHERE evaluation_request_id = $1`, [id]));
      const w = createWorker({
        db, config: { ...config, worker: { ...config.worker, enabled: false } },
        log: silentLogger, provider: createMockProvider(),
      });
      try { for (let i = 0; i < 20; i += 1) if ((await w.tick()) === "idle") break; }
      finally { await w.stop(); }
      assert.equal(await statusOf(id), "cancelled", "the evaluation must stay cancelled");
      const results = await owner.withSystem((tx) =>
        tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM evaluation_results WHERE evaluation_request_id = $1`, [id]));
      assert.equal((results.rows[0] as { n: number }).n, 0, "and nothing was scored or charged for");
    });
  });

  /* ---------------------------------------------------------------- M5 --- */

  describe("M5 — an organization cannot spend without limit", () => {
    /**
     * Cost was recorded from the first evaluation and never read back. The
     * only thing in front of the provider bill was a per-evaluation estimate,
     * so a submission loop — or an evaluation whose real token count ran past
     * the forecast — had nothing to stop it.
     *
     * The limit is now checked at submission, for a prompt answer, and again
     * immediately before the provider call, which is where it binds.
     *
     * No paid provider is involved in any of this. Accrual is exercised by a
     * mock that reports a priced model's name, so the price list resolves and
     * a real cost is computed without a network call.
     */

    const setLimit = (orgId: string, millicents: number | null) =>
      owner.withSystem((tx) =>
        tx.query(`UPDATE organizations SET daily_spend_limit_millicents = $2 WHERE id = $1`,
          [orgId, millicents]));

    /** A mock that answers as a priced model, so cost accrues locally. */
    function pricedMock(marker: string) {
      const state = { calls: 0 };
      const inner = createMockProvider();
      const p: CompletionProvider = {
        name: "anthropic",
        billing: "simulated" as const,
        model: "claude-haiku-5-5",
        async complete(req, signal) {
          if (req.user.includes(marker)) state.calls += 1;
          const r = await inner.complete(req, signal);
          return { ...r, provider: "anthropic" as const, model: "claude-haiku-5-5" };
        },
      };
      return { p, state };
    }

    const pricedBody = (marker: string) => ({
      ...EXAMPLE,
      provider: "anthropic",
      model: "claude-haiku-5-5",
      taskContext: `${EXAMPLE.taskContext} Marker ${marker}.`,
    });

    async function drain(p: CompletionProvider) {
      const w = createWorker({
        db, config: { ...config, worker: { ...config.worker, enabled: false } },
        log: silentLogger, provider: p,
      });
      try { for (let i = 0; i < 20; i += 1) if ((await w.tick()) === "idle") break; }
      finally { await w.stop(); }
    }

    test("spend accrues at the real price, which is what makes a limit possible", async () => {
      const a = await register();
      await setLimit(a.organizationId, 10_000_000);
      const marker = randomUUID();
      const res = await api("/v1/evaluations", { cookie: a.cookie, body: pricedBody(marker) });
      assert.equal(res.status, 202);
      const { p } = pricedMock(marker);
      await drain(p);
      const cost = await owner.withSystem((tx) =>
        tx.query<{ c: string }>(
          `SELECT cost_millicents::text AS c FROM evaluation_results WHERE evaluation_request_id = $1`,
          [res.body.data.evaluation.id]));
      const recorded = Number.parseInt((cost.rows[0] as { c: string }).c, 10);
      assert.ok(recorded > 0, `a priced model must record a non-zero cost; recorded ${recorded}`);
    });

    test("the original defect: without a limit the ceiling was per-evaluation only", async () => {
      // Twelve submissions, each individually under the per-evaluation
      // ceiling, all accepted. Nothing in the system had an opinion about the
      // total — which is the finding.
      const a = await register();
      await setLimit(a.organizationId, 10_000_000);
      for (let i = 0; i < 12; i += 1) {
        const res = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
        assert.equal(res.status, 202, "a generous limit accepts everything, as before");
      }
    });

    test("submission is refused once the day's limit is reached", async () => {
      const a = await register();
      await setLimit(a.organizationId, 0);        // the clearest boundary: nothing may be spent
      const res = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      assert.equal(res.status, 429);
      assert.equal(res.body.error.code, "spend_limit_reached");
      assert.match(res.body.error.message, /daily evaluation spend limit/);
      assert.match(res.body.error.message, /00:00 UTC/);
      const retry = Number.parseInt(res.headers.get("retry-after") ?? "0", 10);
      assert.ok(retry > 0 && retry <= 86_400, `retry-after must say when the window resets; got ${retry}`);
    });

    test("...and once recorded spend passes it", async () => {
      const a = await register();
      await setLimit(a.organizationId, 10_000_000);
      const marker = randomUUID();
      const first = await api("/v1/evaluations", { cookie: a.cookie, body: pricedBody(marker) });
      const { p } = pricedMock(marker);
      await drain(p);
      const spent = await owner.withSystem((tx) =>
        tx.query<{ c: string }>(
          `SELECT cost_millicents::text AS c FROM evaluation_results WHERE evaluation_request_id = $1`,
          [first.body.data.evaluation.id]));
      const recorded = Number.parseInt((spent.rows[0] as { c: string }).c, 10);
      assert.ok(recorded > 0);

      // Set the limit just below what has already been spent.
      await setLimit(a.organizationId, recorded - 1);
      const next = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      assert.equal(next.status, 429, "spend already recorded must count against the limit");
      assert.match(next.body.error.message, /used/);
    });

    test("the worker refuses before the provider call, not after", async () => {
      const a = await register();
      await setLimit(a.organizationId, 10_000_000);
      const marker = randomUUID();
      const res = await api("/v1/evaluations", { cookie: a.cookie, body: pricedBody(marker) });
      assert.equal(res.status, 202, "accepted while the limit was generous");
      const id = res.body.data.evaluation.id as string;

      // The limit drops after acceptance — a limit lowered mid-day, or spend
      // accrued by other evaluations between submission and execution. The
      // submission gate cannot help here; this is why the worker checks too.
      await setLimit(a.organizationId, 0);

      const { p, state } = pricedMock(marker);
      await drain(p);

      assert.equal(state.calls, 0, "the provider must not be called at all");
      const row = await owner.withSystem((tx) =>
        tx.query<{ status: string; reason: string | null }>(
          `SELECT status, failure_reason AS reason FROM evaluation_requests WHERE id = $1`, [id]));
      const got = row.rows[0] as { status: string; reason: string | null };
      assert.equal(got.status, "failed", "the customer must see a reason, not a request stuck on queued");
      assert.match(got.reason ?? "", /daily evaluation spend limit/);
      assert.match(got.reason ?? "", /nothing was charged/i);
      const results = await owner.withSystem((tx) =>
        tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM evaluation_results WHERE evaluation_request_id = $1`, [id]));
      assert.equal((results.rows[0] as { n: number }).n, 0, "and nothing was scored");
    });

    test("a limit nobody set is still a limit", async () => {
      // The column is null for a fresh organization, so the deployment default
      // applies. A second handler with a one-millicent default shows that the
      // fallback is real rather than an unreachable branch.
      const a = await register();
      const tight: Config = { ...config, ai: { ...config.ai, orgDailySpendLimitCents: 0 } };
      const handler = createRequestHandler({
        db, config: tight, log: silentLogger,
        limiter: createRateLimiter({ max: 100_000, windowMs: 60_000 }),
      });
      const s = createServer((q, r) => void handler(q, r));
      await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
      try {
        const port = (s.address() as AddressInfo).port;
        const limit = await owner.withSystem((tx) =>
          tx.query<{ l: string | null }>(
            `SELECT daily_spend_limit_millicents::text AS l FROM organizations WHERE id = $1`,
            [a.organizationId]));
        assert.equal((limit.rows[0] as { l: string | null }).l, null, "a fresh organization sets no limit of its own");

        const res = await fetch(`http://127.0.0.1:${port}/v1/evaluations`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: a.cookie },
          body: JSON.stringify(EXAMPLE),
        });
        assert.equal(res.status, 429, "the deployment default must apply when the column is null");
        const body = await res.json() as { error: { code: string } };
        assert.equal(body.error.code, "spend_limit_reached");
      } finally {
        await new Promise<void>((r) => s.close(() => r()));
      }
    });

    test("an organization's limit is its own", async () => {
      const a = await register();
      const b = await register();
      await setLimit(a.organizationId, 0);
      await setLimit(b.organizationId, 10_000_000);
      const refused = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      assert.equal(refused.status, 429);
      const allowed = await api("/v1/evaluations", { cookie: b.cookie, body: EXAMPLE });
      assert.equal(allowed.status, 202, "one organization's ceiling must not stop another's work");
    });

    test("the limited party cannot raise its own limit", async () => {
      const a = await register();
      await setLimit(a.organizationId, 0);
      const res = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      assert.equal(res.status, 429);

      // organizations carries the tenant policy, and the policy is satisfied
      // for the caller's own row — so until migration 010 this UPDATE returned
      // 1 and the ceiling became whatever the application role wanted. A limit
      // the limited party can raise is not a limit, and "no route exposes it"
      // is not a privilege boundary.
      await assert.rejects(
        () => db.withOrg(a.organizationId, (tx) =>
          tx.query(`UPDATE organizations SET daily_spend_limit_millicents = 999999999`)),
        /permission denied/i,
      );
      const still = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      assert.equal(still.status, 429, "and the ceiling still holds afterwards");

      // Reading it is still allowed; only writing is gone.
      const read = await db.withOrg(a.organizationId, (tx) =>
        tx.query<{ l: string }>(`SELECT daily_spend_limit_millicents::text AS l FROM organizations`));
      assert.equal((read.rows[0] as { l: string }).l, "0");
    });

    test("no route exposes the ceiling either", async () => {
      const a = await register();
      const routes = await api(`/v1/organizations`, { cookie: a.cookie });
      assert.ok(routes.status === 404 || routes.status === 405,
        `the ceiling must not be editable over HTTP; got ${routes.status}`);
    });
  });

  /* ---------------------------------------------------------------- R1 --- */

  describe("R1 — retries against the real worker and ledger", () => {
    /**
     * The unit tests above prove the retry loop. These prove the three things
     * requirement 5 asks about, which only the whole stack can show: that a
     * retry cannot duplicate an evaluation or a result, that money spent on
     * attempts which produced nothing still reaches the daily ceiling, and
     * that the spend limit is respected across the retry loop rather than
     * once in front of it.
     *
     * No live provider. Accrual is exercised by a provider that answers as a
     * priced model, so the price list resolves and real money is computed.
     */

    const setLimit = (orgId: string, millicents: number | null) =>
      owner.withSystem((tx) =>
        tx.query(`UPDATE organizations SET daily_spend_limit_millicents = $2 WHERE id = $1`, [orgId, millicents]));

    const pricedBody = (marker: string) => ({
      ...EXAMPLE,
      provider: "anthropic",
      model: "claude-haiku-5-5",
      taskContext: `${EXAMPLE.taskContext} Marker ${marker}.`,
    });

    /**
     * Answers as a priced model, failing the first `failures` attempts in a
     * way that was billed — HTTP 200, tokens charged, body unusable.
     */
    function flaky(marker: string, failures: number) {
      const state = { calls: 0, billed: 0 };
      const inner = createMockProvider();
      const p: CompletionProvider = {
        name: "anthropic",
        billing: "simulated" as const,
        model: "claude-haiku-5-5",
        async complete(req, signal) {
          if (!req.user.includes(marker)) return inner.complete(req, signal);
          state.calls += 1;
          if (state.calls <= failures) {
            state.billed += 1;
            throw new ProviderError("anthropic", "The completion was not usable JSON", {
              retryable: true,
              malformedResponse: true,
              usage: { inputTokens: 200_000, outputTokens: 1_000 },
            });
          }
          const r = await inner.complete(req, signal);
          return { ...r, provider: "anthropic" as const, model: "claude-haiku-5-5" };
        },
      };
      return { p, state };
    }

    async function drain(p: CompletionProvider, cfg: Partial<Config> = {}) {
      const w = createWorker({
        db,
        config: { ...config, ...cfg, worker: { ...config.worker, enabled: false } },
        log: silentLogger,
        provider: p,
      });
      try { for (let i = 0; i < 20; i += 1) if ((await w.tick()) === "idle") break; }
      finally { await w.stop(); }
    }

    /**
     * Drives one evaluation's job until it is finished or dead.
     *
     * A failed job is requeued behind a backoff, so a single drain goes idle
     * with the evaluation still 'running' — correct in production, and no use
     * for asserting the outcome. The backoff is cleared between rounds, which
     * is the one thing a test may fast-forward without changing what is being
     * tested.
     */
    async function runToCompletion(p: CompletionProvider, id: string, cfg: Partial<Config> = {}) {
      for (let round = 0; round < 6; round += 1) {
        await drain(p, cfg);
        const row = await owner.withSystem((tx) =>
          tx.query<{ status: string; state: string | null }>(
            `SELECT r.status,
                    (SELECT j.state FROM evaluation_jobs j WHERE j.evaluation_request_id = r.id) AS state
               FROM evaluation_requests r WHERE r.id = $1`, [id]));
        const got = row.rows[0] as { status: string; state: string | null };
        if (got.status === "completed" || got.status === "failed") return;
        if (got.state === "pending") {
          await owner.withSystem((tx) =>
            tx.query(`UPDATE evaluation_jobs SET run_after = now() WHERE evaluation_request_id = $1`, [id]));
          continue;
        }
        return;
      }
    }

    const spendRow = (id: string) =>
      owner.withSystem((tx) =>
        tx.query<{ cost: string | null; wasted: string }>(
          `SELECT (SELECT cost_millicents::text FROM evaluation_results WHERE evaluation_request_id = $1) AS cost,
                  (SELECT wasted_cost_millicents::text FROM evaluation_requests WHERE id = $1) AS wasted`,
          [id],
        ));

    test("a retried evaluation produces exactly one result, not one per attempt", async () => {
      const a = await register();
      await setLimit(a.organizationId, 100_000_000);
      const marker = randomUUID();
      const res = await api("/v1/evaluations", { cookie: a.cookie, body: pricedBody(marker) });
      assert.equal(res.status, 202);
      const id = res.body.data.evaluation.id as string;

      const { p, state } = flaky(marker, 2);
      await drain(p);

      assert.equal(state.calls, 3, "two billed failures, then the attempt that worked");
      const counts = await owner.withSystem((tx) =>
        tx.query<{ results: number; reports: number; jobs: number }>(
          `SELECT (SELECT count(*)::int FROM evaluation_results WHERE evaluation_request_id = $1) AS results,
                  (SELECT count(*)::int FROM evaluation_reports WHERE evaluation_request_id = $1) AS reports,
                  (SELECT count(*)::int FROM evaluation_jobs WHERE evaluation_request_id = $1) AS jobs`,
          [id]));
      const got = counts.rows[0] as { results: number; reports: number; jobs: number };
      assert.equal(got.results, 1, "one result");
      assert.equal(got.reports, 1, "one report");
      assert.equal(got.jobs, 1, "and one job: the retry happens inside the provider call, not by requeueing");

      const final = (await api(`/v1/evaluations/${id}`, { cookie: a.cookie })).body.data;
      assert.equal(final.evaluation.status, "completed");
    });

    test("the cost recorded includes the attempts that were billed and discarded", async () => {
      const a = await register();
      await setLimit(a.organizationId, 100_000_000);
      const marker = randomUUID();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: pricedBody(marker) }))
        .body.data.evaluation.id as string;

      const { p } = flaky(marker, 2);
      await drain(p);

      const row = (await spendRow(id)).rows[0] as { cost: string | null };
      const recorded = Number.parseInt(row.cost ?? "0", 10);
      // Two discarded attempts at 200k input + 1k output tokens each, priced
      // at 10000/50000 millicents per Mtok: 2 * (2000 + 50) = 4100 millicents
      // of pure waste, before the successful attempt's own cost.
      assert.ok(recorded > 4000,
        `the discarded attempts must be in the figure; recorded ${recorded} millicents`);
    });

    test("money spent on an evaluation that failed outright still reaches the ledger", async () => {
      const a = await register();
      await setLimit(a.organizationId, 100_000_000);
      const marker = randomUUID();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: pricedBody(marker) }))
        .body.data.evaluation.id as string;

      // Never succeeds: every attempt is billed and unusable.
      const { p, state } = flaky(marker, 99);
      await runToCompletion(p, id);

      const row = (await spendRow(id)).rows[0] as { cost: string | null; wasted: string };
      assert.equal(row.cost, null, "there is no result, so there is no result cost");
      const wasted = Number.parseInt(row.wasted, 10);
      assert.ok(wasted > 0,
        `an evaluation with no result still cost money; ${state.billed} billed calls recorded ${wasted} millicents`);

      const final = (await api(`/v1/evaluations/${id}`, { cookie: a.cookie })).body.data;
      assert.equal(final.evaluation.status, "failed");
      assert.match(final.evaluation.failureReason, /unusable response/i,
        "and the customer is told what kind of failure it was");
    });

    test("...and that money counts against the daily ceiling", async () => {
      const a = await register();
      await setLimit(a.organizationId, 100_000_000);
      const marker = randomUUID();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: pricedBody(marker) }))
        .body.data.evaluation.id as string;
      const { p } = flaky(marker, 99);
      await runToCompletion(p, id);

      const wasted = Number.parseInt((await spendRow(id)).rows[0]!.wasted, 10);
      assert.ok(wasted > 0);

      // The ceiling set just under what the failed evaluation burned. Before
      // this work the ledger summed evaluation_results only, so a failed
      // evaluation spent real money and the next submission was waved through.
      await setLimit(a.organizationId, wasted - 1);
      const next = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      assert.equal(next.status, 429, "spend with nothing to show for it is still spend");
      assert.equal(next.body.error.code, "spend_limit_reached");
    });

    test("a wrong API key fails the job once, not nine times", async () => {
      const a = await register();
      await setLimit(a.organizationId, 100_000_000);
      const marker = randomUUID();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: pricedBody(marker) }))
        .body.data.evaluation.id as string;

      const state = { calls: 0 };
      const badKey: CompletionProvider = {
        name: "anthropic", model: "claude-haiku-5-5",
        billing: "simulated" as const,
        async complete(req) {
          if (req.user.includes(marker)) state.calls += 1;
          throw new ProviderError("anthropic", "HTTP 401: invalid x-api-key", { retryable: true, status: 401 });
        },
      };
      await drain(badKey);

      // One provider attempt: the retry loop refuses to repeat an auth
      // failure, and the worker refuses to requeue the job for one. Three job
      // attempts times three provider attempts would have been nine.
      assert.equal(state.calls, 1, "a wrong key will still be wrong on the ninth call");

      const final = (await api(`/v1/evaluations/${id}`, { cookie: a.cookie })).body.data;
      assert.equal(final.evaluation.status, "failed");
      assert.match(final.evaluation.failureReason, /configuration fault on our side/,
        "the customer must not be told their submission was at fault");
      assert.ok(!/x-api-key|401/i.test(final.evaluation.failureReason),
        "and the vendor's own message must not be passed through");
    });

    test("a transport failure is retried by the job as well, and can still succeed", async () => {
      const a = await register();
      await setLimit(a.organizationId, 100_000_000);
      const marker = randomUUID();
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: pricedBody(marker) }))
        .body.data.evaluation.id as string;

      // Fails transport-wise on the first job attempt's three tries, then
      // works. Unlike an auth failure this is exactly what job retries exist
      // for, so the evaluation should come out completed.
      let calls = 0;
      const inner = createMockProvider();
      const flakyTransport: CompletionProvider = {
        name: "anthropic", model: "claude-haiku-5-5",
        billing: "simulated" as const,
        async complete(req, signal) {
          if (!req.user.includes(marker)) return inner.complete(req, signal);
          calls += 1;
          if (calls <= 3) {
            const err = new TypeError("fetch failed");
            (err as { cause?: unknown }).cause = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
            throw err;
          }
          const r = await inner.complete(req, signal);
          return { ...r, provider: "anthropic" as const, model: "claude-haiku-5-5" };
        },
      };
      await runToCompletion(flakyTransport, id, { ai: { ...config.ai, maxAttempts: 3 } } as Partial<Config>);

      const final = (await api(`/v1/evaluations/${id}`, { cookie: a.cookie })).body.data;
      assert.equal(final.evaluation.status, "completed",
        `a recoverable outage must not fail the evaluation; ${calls} provider calls were made`);
      assert.ok(final.result, "and the result is there");
      const row = (await spendRow(id)).rows[0] as { wasted: string };
      assert.equal(row.wasted, "0", "a connection that never reached the vendor is not charged to the customer");
    });

    test("the spend ceiling forecasts the retry loop, not one attempt of it", async () => {
      const a = await register();
      const marker = randomUUID();
      // Measured, not guessed: the pre-flight estimate for this submission at
      // this model's seeded price is 420 millicents for one attempt and 1250
      // for three. 800 is admitted by the old arithmetic and refused by the
      // new — which is the whole difference being tested.
      await setLimit(a.organizationId, 800);
      const id = (await api("/v1/evaluations", { cookie: a.cookie, body: pricedBody(marker) }))
        .body.data.evaluation.id as string;

      const { p, state } = flaky(marker, 0);
      await runToCompletion(p, id);

      assert.equal(state.calls, 0, "the ceiling must trip before the provider is called at all");
      const final = (await api(`/v1/evaluations/${id}`, { cookie: a.cookie })).body.data;
      assert.equal(final.evaluation.status, "failed");
      assert.match(final.evaluation.failureReason, /worst case across 3 attempts/,
        "and it must say that the forecast is for the whole retry loop");
    });
  });
});
