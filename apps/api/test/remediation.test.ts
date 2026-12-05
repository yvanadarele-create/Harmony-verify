import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { loadConfig, type Config } from "../src/config.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { createRequestHandler } from "../src/http/server.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";
import { createWorker } from "../src/jobs/worker.ts";
import { createMockProvider } from "../src/providers/mock.ts";
import { silentLogger } from "../src/lib/log.ts";
import { runClinicalOutputEvaluation } from "../src/agent/clinical-output-agent.ts";
import { assessApplicability, computeCalibration } from "../src/agent/scoring.ts";
import { RUBRIC, criterionFor } from "../src/agent/rubric.ts";
import { buildReportDocument, renderReportText } from "../src/reports/build.ts";
import type { CompletionProvider } from "../src/providers/types.ts";
import type { EvaluationItemInput } from "../src/agent/scoring.ts";

/**
 * Regression tests for the four high-severity audit findings.
 *
 * Each one reproduces the original failure first and then shows it prevented.
 * A test that only asserts the fixed behaviour would pass against a codebase
 * where the bug had never been fixed in the first place.
 *
 * All fixtures are synthetic. No patient data appears anywhere.
 */

const DATABASE_URL = process.env["DATABASE_URL"];
const ADMIN_URL = process.env["ADMIN_DATABASE_URL"];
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
      await api(`/v1/evaluations/${id}/cancel`, { method: "POST", cookie: a.cookie });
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
});
