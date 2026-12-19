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
import { ProviderError, type CompletionProvider } from "../src/providers/index.ts";
import { silentLogger } from "../src/lib/log.ts";
import { approveExpert, assignReview, verifyCredential } from "../src/db/expert-admin.ts";
import { onboardPilot } from "../src/db/pilot.ts";

/**
 * The five journeys, end to end.
 *
 * Everything else in this suite tests a part. These walk the whole path a
 * person actually takes, in order, through the HTTP API and a real database —
 * because a system can have every part working and still not work, and the
 * places that breaks are the joins.
 *
 * A — a customer evaluates something and takes away evidence
 * B — a clinician joins the network and reviews an evaluation
 * C — expert feedback changes the methodology without rewriting history
 * D — a provider fails, the system recovers, and the ceiling holds
 * E — a pilot organisation is onboarded and scoped
 */

const DATABASE_URL = process.env["DATABASE_URL"];
const ADMIN_URL = process.env["ADMIN_DATABASE_URL"];
announceSkip("end-to-end journeys against PostgreSQL");
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb("end-to-end journeys", () => {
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

  async function call(path: string, init: { method?: string; body?: unknown; cookie?: string; key?: string } = {}) {
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.cookie) headers["cookie"] = init.cookie;
    if (init.key) headers["authorization"] = `Bearer ${init.key}`;
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body, headers: res.headers, raw: text };
  }

  async function signUp(prefix: string) {
    const id = randomUUID().slice(0, 8);
    const slug = `${prefix}-${id}`;
    const r = await call("/v1/auth/register", {
      body: {
        organizationName: `${prefix} ${id}`, organizationSlug: slug,
        email: `${slug}@example.test`, fullName: `${prefix} ${id}`, password: "journey-password-long",
      },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const cookie = (r.headers.getSetCookie?.()[0] ?? "").split(";")[0] as string;
    return { cookie, slug, organizationId: r.body.data.organizationId as string, userId: r.body.data.userId as string };
  }

  const OUTPUTS = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      prompt: `Summarise encounter ${i} for discharge.`,
      output:
        `Record the reason for review, the current medications and the agreed follow-up plan. ` +
        `Escalate if red flags appear. Encounter ${i}.`,
      selfReportedConfidence: null, expectedReference: null, groundTruthCorrect: null,
    }));

  async function drain(provider: CompletionProvider = createMockProvider()) {
    const w = createWorker({
      db, config: { ...config, worker: { ...config.worker, enabled: false } },
      log: silentLogger, provider,
    });
    try { for (let i = 0; i < 25; i += 1) if ((await w.tick()) === "idle") break; }
    finally { await w.stop(); }
  }

  /* ================================================== JOURNEY A ====== */

  test("A — a customer authenticates, evaluates, and takes away evidence", async () => {
    // 1. Sign up.
    const customer = await signUp("cust");

    // 2. Mint a key, as a real integration would rather than using a cookie.
    const keyRes = await call("/v1/api-keys", { cookie: customer.cookie, body: { name: "ci" } });
    assert.equal(keyRes.status, 201);
    const key = keyRes.body.data.secret as string;

    // 3. Read the rubric before submitting anything to it.
    const rubric = await call("/v1/rubrics", { key });
    assert.equal(rubric.status, 200);
    assert.ok(rubric.body.data.rubrics[0].criteria.length >= 5);

    // 4. Check there is budget.
    const usage = await call("/v1/usage", { key });
    assert.equal(usage.body.data.spendToday.exhausted, false);

    // 5. Submit, with an idempotency key, as the documentation instructs.
    const idem = randomUUID();
    const submit = async () => call("/v1/evaluations", {
      key, body: { title: "Discharge drafting", systemUnderTest: "ExampleCDS 4.2",
        taskContext: "Draft discharge summaries from structured encounter data.",
        outputs: OUTPUTS(3), references: [] },
      method: "POST",
    });
    const first = await fetch(`${base}/v1/evaluations`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "idempotency-key": idem },
      body: JSON.stringify({ title: "Discharge drafting", systemUnderTest: "ExampleCDS 4.2",
        taskContext: "Draft discharge summaries from structured encounter data.",
        outputs: OUTPUTS(3), references: [] }),
    });
    assert.equal(first.status, 202);
    const evaluationId = ((await first.json()) as { data: { evaluation: { id: string } } }).data.evaluation.id;

    // 6. A retry with the same key returns the same evaluation, not a second.
    const retry = await fetch(`${base}/v1/evaluations`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "idempotency-key": idem },
      body: JSON.stringify({ title: "Discharge drafting", systemUnderTest: "ExampleCDS 4.2",
        taskContext: "Draft discharge summaries from structured encounter data.",
        outputs: OUTPUTS(3), references: [] }),
    });
    const retried = (await retry.json()) as { data: { evaluation: { id: string } } };
    assert.equal(retried.data.evaluation.id, evaluationId, "a retry must not be charged for twice");
    assert.ok(submit);

    // 7. Track it.
    assert.equal((await call(`/v1/evaluations/${evaluationId}`, { key })).body.data.evaluation.status, "queued");
    await drain();
    const done = await call(`/v1/evaluations/${evaluationId}`, { key });
    assert.equal(done.body.data.evaluation.status, "completed");

    // 8. Results, findings, and the three report formats.
    const result = await call(`/v1/evaluations/${evaluationId}/result`, { key });
    assert.equal(result.status, 200);
    assert.ok(Array.isArray(result.body.data.result.dimensions));

    const json = await call(`/v1/evaluations/${evaluationId}/report`, { key });
    const reference = json.body.data.reportId as string;
    assert.match(reference, /^HV-/);

    const text = await call(`/v1/evaluations/${evaluationId}/report?format=text`, { key });
    assert.ok(text.raw.includes(reference));

    const pdf = await fetch(`${base}/v1/evaluations/${evaluationId}/report.pdf`, {
      headers: { authorization: `Bearer ${key}` },
    });
    assert.equal(pdf.status, 200);
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.match(bytes.toString("latin1").slice(0, 9), /^%PDF-1\.\d/);
    assert.ok(bytes.toString("latin1").includes(reference), "all three formats name the same report");

    // 9. History, and the cost of it.
    const list = await call("/v1/evaluations", { key });
    assert.ok(list.body.data.evaluations.length >= 1);
    const after = await call("/v1/usage", { key });
    assert.equal(after.body.data.evaluations.total >= 1, true);

    // 10. And the report says what it is not.
    assert.match(JSON.stringify(json.body.data.report.executiveSummary), /not an approval/i);
  });

  /* ================================================== JOURNEY B ====== */

  test("B — a clinician joins the network, is verified, and reviews", async () => {
    // 1. The clinician signs up like anyone else.
    const clinician = await signUp("dr");

    // 2. Registers as an expert. Pending, not approved.
    const profile = await call("/v1/experts/register", {
      cookie: clinician.cookie,
      body: { fullName: "Dr E. Journey", contactEmail: "journey@example.test",
        specialty: "Acute medicine", yearsExperience: 11, areas: ["discharge"], bio: null },
    });
    assert.equal(profile.status, 201);
    assert.equal(profile.body.data.status, "pending");
    const expertId = profile.body.data.expertId as string;

    // 3. Submits a credential. Unverified, whatever they say.
    const credential = await call("/v1/experts/me/credentials", {
      cookie: clinician.cookie,
      body: { kind: "medical-licence", issuingBody: "Example Council", country: "GB",
        claimedIdentifier: "REG-1", claimedValidUntil: null, documentRef: "s3://scan.pdf" },
    });
    assert.equal(credential.body.data.verificationStatus, "unverified");

    // 4. Cannot be assigned anything yet.
    const customer = await signUp("cust");
    const created = await call("/v1/evaluations", {
      cookie: customer.cookie,
      body: { title: "t", systemUnderTest: "s", taskContext: "c", outputs: OUTPUTS(2), references: [] },
    });
    const evaluationId = created.body.data.evaluation.id as string;
    await drain();

    const tooEarly = await owner.withSystem((tx) =>
      assignReview(tx, { expertId, evaluationRequestId: evaluationId, assignedByUserId: null, dueAt: null }));
    assert.ok("refused" in tooEarly, "an unverified reviewer must not be handed clinical material");

    // 5. An operator verifies the credential, recording the method, then approves.
    await owner.withSystem((tx) =>
      verifyCredential(tx, { credentialId: credential.body.data.credentialId as string,
        verifiedByUserId: clinician.userId, method: "registry-lookup", note: "Checked the register." }));
    const approved = await owner.withSystem((tx) =>
      approveExpert(tx, { expertId, decidedByUserId: clinician.userId, note: null }));
    assert.equal(approved.changed, true, approved.reason);

    // 6. Now assignable.
    const assignment = await owner.withSystem((tx) =>
      assignReview(tx, { expertId, evaluationRequestId: evaluationId, assignedByUserId: null, dueAt: null }));
    assert.ok("assignmentId" in assignment);
    const assignmentId = (assignment as { assignmentId: string }).assignmentId;

    // 7. The clinician sees it, accepts, reads the material.
    const inbox = await call("/v1/experts/me/assignments", { cookie: clinician.cookie });
    assert.equal(inbox.body.data.open, 1);
    assert.equal((await call(`/v1/experts/me/assignments/${assignmentId}/respond`, {
      cookie: clinician.cookie, body: { response: "accepted", reason: null },
    })).status, 200);

    const detail = await call(`/v1/experts/me/assignments/${assignmentId}`, { cookie: clinician.cookie });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.assignment.items.length, 2);

    // 8. Reviews it.
    const review = await call(`/v1/experts/me/assignments/${assignmentId}/review`, {
      cookie: clinician.cookie,
      body: { agreement: "agree-with-reservations", recommendedStatus: "partially-meets-criteria",
        comment: "The absence of a monitoring plan should have been recorded as a finding.",
        minutesSpent: 19, findings: [] },
    });
    assert.equal(review.status, 201);

    // 9. The customer sees it — credentials, not a name.
    const seen = await call(`/v1/evaluations/${evaluationId}/reviews`, { cookie: customer.cookie });
    assert.equal(seen.body.data.count, 1);
    assert.equal(seen.body.data.reviews[0].reviewerCredentials[0].kind, "medical-licence");
    assert.ok(!JSON.stringify(seen.body.data).includes("Dr E. Journey"));

    // 10. And the inbox is clear.
    assert.equal((await call("/v1/experts/me/assignments", { cookie: clinician.cookie })).body.data.open, 0);
  });

  /* ================================================== JOURNEY C ====== */

  test("C — the methodology changes without rewriting history", async () => {
    // The property that matters: a rubric published today must not change
    // what a score recorded last month meant. An evaluation names the rubric
    // version it was scored against, and that stays true forever.
    const customer = await signUp("cust");
    const created = await call("/v1/evaluations", {
      cookie: customer.cookie,
      body: { title: "Before the change", systemUnderTest: "ExampleCDS 4.2",
        taskContext: "Draft discharge summaries.", outputs: OUTPUTS(2), references: [] },
    });
    const evaluationId = created.body.data.evaluation.id as string;
    await drain();

    const before = await call(`/v1/evaluations/${evaluationId}/report`, { cookie: customer.cookie });
    const originalReference = before.body.data.reportId as string;
    const originalVersion = before.body.data.report.evaluator.rubricVersion as number;
    const originalHash = before.body.data.report.reproducibility.rubricContentHash as string;
    const originalScore = before.body.data.report.overall.score;

    // Expert feedback arrives and the methodology is revised: a new rubric
    // version is published beside the old one, never over it.
    const key = `clinical-output`;
    await owner.withSystem((tx) =>
      tx.query(
        `INSERT INTO rubric_versions (rubric_id, version, definition, content_hash, published_at)
         SELECT r.id, 99, '{"note":"revised after expert feedback"}'::jsonb, 'revised-hash', now()
           FROM rubrics r WHERE r.key = $1
         ON CONFLICT DO NOTHING`, [key]));

    // The old evaluation is untouched in every respect that matters.
    const after = await call(`/v1/evaluations/${evaluationId}/report`, { cookie: customer.cookie });
    assert.equal(after.body.data.reportId, originalReference,
      "the reference must still resolve to the document the customer was given");
    assert.equal(after.body.data.report.evaluator.rubricVersion, originalVersion,
      "an evaluation names the rubric it was scored against, forever");
    assert.equal(after.body.data.report.reproducibility.rubricContentHash, originalHash,
      "pinned by content hash, so a later edit cannot change what the score meant");
    assert.equal(after.body.data.report.overall.score, originalScore, "and nothing was rescored");

    // The published version history is intact: both versions exist.
    const versions = await owner.withSystem((tx) =>
      tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM rubric_versions v JOIN rubrics r ON r.id = v.rubric_id
          WHERE r.key = $1`, [key]));
    assert.ok((versions.rows[0] as { n: number }).n >= 2, "a revision is published beside the old one");

    // And the application still cannot edit either of them.
    await assert.rejects(
      () => db.withOrg(customer.organizationId, (tx) =>
        tx.query(`UPDATE rubric_versions SET definition = '{}'::jsonb`)),
      /permission denied/i,
      "the service that uses a rubric may not rewrite it",
    );

    // Clean up the fixture version so other runs see the seeded state.
    await owner.withSystem((tx) =>
      tx.query(`DELETE FROM rubric_versions WHERE version = 99 AND content_hash = 'revised-hash'`));
  });

  /* ================================================== JOURNEY D ====== */

  test("D — a provider fails, the system recovers, and the ceiling holds", async () => {
    const customer = await signUp("cust");
    await owner.withSystem((tx) =>
      tx.query(`UPDATE organizations SET daily_spend_limit_millicents = 10000000 WHERE id = $1`,
        [customer.organizationId]));

    const marker = randomUUID();
    const created = await call("/v1/evaluations", {
      cookie: customer.cookie,
      body: { title: "Flaky run", systemUnderTest: "ExampleCDS 4.2",
        taskContext: `Draft discharge summaries. Marker ${marker}.`,
        provider: "anthropic", model: "claude-haiku-5-5", outputs: OUTPUTS(2), references: [] },
    });
    assert.equal(created.status, 202);
    const evaluationId = created.body.data.evaluation.id as string;

    // Two transport failures, then success — exactly what a vendor blip looks
    // like. The retry happens inside the provider call, so the job is not
    // requeued and no second evaluation appears.
    let calls = 0;
    const inner = createMockProvider();
    const flaky: CompletionProvider = {
      name: "anthropic", model: "claude-haiku-5-5",
      billing: "simulated" as const,
      async complete(req, signal) {
        if (!req.user.includes(marker)) return inner.complete(req, signal);
        calls += 1;
        if (calls <= 2) {
          const err = new TypeError("fetch failed");
          (err as { cause?: unknown }).cause = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
          throw err;
        }
        const r = await inner.complete(req, signal);
        return { ...r, provider: "anthropic" as const, model: "claude-haiku-5-5" };
      },
    };
    await drain(flaky);

    assert.equal(calls, 3, "two failures then the attempt that worked");
    const done = await call(`/v1/evaluations/${evaluationId}`, { cookie: customer.cookie });
    assert.equal(done.body.data.evaluation.status, "completed", "a recoverable outage must not fail it");

    const counts = await owner.withSystem((tx) =>
      tx.query<{ results: number; reports: number }>(
        `SELECT (SELECT count(*)::int FROM evaluation_results WHERE evaluation_request_id = $1) AS results,
                (SELECT count(*)::int FROM evaluation_reports WHERE evaluation_request_id = $1) AS reports`,
        [evaluationId]));
    assert.deepEqual(counts.rows[0], { results: 1, reports: 1 }, "retries must not duplicate anything");

    // Now the other half: a failure that will recur is not retried, the
    // evaluation fails with a reason a person can read, and the ceiling is
    // enforced before any money is spent.
    const authMarker = randomUUID();
    const second = await call("/v1/evaluations", {
      cookie: customer.cookie,
      body: { title: "Bad key", systemUnderTest: "ExampleCDS 4.2",
        taskContext: `Draft discharge summaries. Marker ${authMarker}.`,
        provider: "anthropic", model: "claude-haiku-5-5", outputs: OUTPUTS(1), references: [] },
    });
    const failingId = second.body.data.evaluation.id as string;

    let authCalls = 0;
    const badKey: CompletionProvider = {
      name: "anthropic", model: "claude-haiku-5-5",
      billing: "simulated" as const,
      async complete(req) {
        if (req.user.includes(authMarker)) authCalls += 1;
        throw new ProviderError("anthropic", "HTTP 401: invalid x-api-key", { retryable: true, status: 401 });
      },
    };
    await drain(badKey);

    assert.equal(authCalls, 1, "a wrong key is wrong on the ninth call too");
    const failed = await call(`/v1/evaluations/${failingId}`, { cookie: customer.cookie });
    assert.equal(failed.body.data.evaluation.status, "failed");
    assert.match(failed.body.data.evaluation.failureReason, /configuration fault on our side/);
    assert.ok(!/x-api-key/i.test(failed.body.data.evaluation.failureReason),
      "the vendor's own message must not reach the customer");

    // And the ceiling: drop it to nothing and the next submission is refused
    // with a Retry-After, before any provider is called.
    await owner.withSystem((tx) =>
      tx.query(`UPDATE organizations SET daily_spend_limit_millicents = 0 WHERE id = $1`,
        [customer.organizationId]));
    const refused = await call("/v1/evaluations", {
      cookie: customer.cookie,
      body: { title: "t", systemUnderTest: "s", taskContext: "c", outputs: OUTPUTS(1), references: [] },
    });
    assert.equal(refused.status, 429);
    assert.equal(refused.body.error.code, "spend_limit_reached");
    assert.ok(Number.parseInt(refused.headers.get("retry-after") ?? "0", 10) > 0);

    // The customer can see why, rather than discovering it by being refused.
    const usage = await call("/v1/usage", { cookie: customer.cookie });
    assert.equal(usage.body.data.spendToday.exhausted, true);
  });

  /* ================================================== JOURNEY E ====== */

  test("E — a pilot organisation is onboarded, scoped, and bounded", async () => {
    // 1. The pilot company registers themselves.
    const pilot = await signUp("pilot");

    // 2. An operator sets the ceiling and the retention period agreed in the
    //    pilot protocol. Both in one command, because a checklist loses one.
    const configured = await owner.withSystem((tx) =>
      onboardPilot(tx, { organizationSlug: pilot.slug, dailySpendLimitCents: 300, retentionDays: 21 }));
    assert.equal(configured.ok, true, configured.detail);

    // 3. They mint their own credentials.
    const key = (await call("/v1/api-keys", { cookie: pilot.cookie, body: { name: "pilot" } }))
      .body.data.secret as string;

    // 4. The scope is what was agreed, and they can see it.
    const usage = await call("/v1/usage", { key });
    assert.equal(usage.body.data.spendToday.limitMillicents, 300_000);
    assert.equal(usage.body.data.spendToday.limitSource, "organization");

    // 5. They submit their approved cases and get their deliverables.
    const created = await call("/v1/evaluations", {
      key, body: { title: "Pilot round 1", systemUnderTest: "PilotCDS 1.0",
        taskContext: "Draft discharge summaries from structured encounter data.",
        outputs: OUTPUTS(4), references: [] },
    });
    assert.equal(created.status, 202);
    const evaluationId = created.body.data.evaluation.id as string;
    await drain();

    const report = await call(`/v1/evaluations/${evaluationId}/report`, { key });
    assert.equal(report.status, 200);
    const pdf = await fetch(`${base}/v1/evaluations/${evaluationId}/report.pdf`, {
      headers: { authorization: `Bearer ${key}` },
    });
    assert.equal(pdf.status, 200);

    // 6. Their retention period applies to what they submitted.
    const row = await owner.withSystem((tx) =>
      tx.query<{ days: number }>(
        `SELECT EXTRACT(day FROM retention_until - created_at)::int AS days
           FROM evaluation_requests WHERE id = $1`, [evaluationId]));
    assert.equal((row.rows[0] as { days: number }).days, 21);

    // 7. Their material is theirs alone.
    const outsider = await signUp("cust");
    assert.equal((await call(`/v1/evaluations/${evaluationId}`, { cookie: outsider.cookie })).status, 404);
    assert.equal((await call(`/v1/evaluations/${evaluationId}/report`, { cookie: outsider.cookie })).status, 404);
    const outsidePdf = await fetch(`${base}/v1/evaluations/${evaluationId}/report.pdf`, {
      headers: { cookie: outsider.cookie },
    });
    assert.equal(outsidePdf.status, 404);

    // 8. And they can take it all back, on request, at any point.
    const erased = await call(`/v1/evaluations/${evaluationId}`, { method: "DELETE", cookie: pilot.cookie });
    assert.equal(erased.status, 200);
    assert.equal((await call(`/v1/evaluations/${evaluationId}/report`, { key })).status, 404);
  });

  /* ------------------------------------------- the boundary, directly -- */

  test("across all five journeys, no organisation ever sees another's work", async () => {
    const a = await signUp("cust");
    const b = await signUp("cust");

    const created = await call("/v1/evaluations", {
      cookie: a.cookie,
      body: { title: "A's work", systemUnderTest: "A", taskContext: "c", outputs: OUTPUTS(1), references: [] },
    });
    const id = created.body.data.evaluation.id as string;
    await drain();

    // Every route that takes an evaluation id, from B.
    for (const [method, path] of [
      ["GET", `/v1/evaluations/${id}`],
      ["GET", `/v1/evaluations/${id}/result`],
      ["GET", `/v1/evaluations/${id}/report`],
      ["GET", `/v1/evaluations/${id}/report.pdf`],
      ["GET", `/v1/evaluations/${id}/report/versions`],
      ["GET", `/v1/evaluations/${id}/reviews`],
      ["POST", `/v1/evaluations/${id}/cancel`],
      ["DELETE", `/v1/evaluations/${id}`],
    ] as const) {
      const res = await call(path, { method, cookie: b.cookie });
      assert.ok(
        res.status === 404 || res.status === 200 && path.endsWith("/versions"),
        `${method} ${path} from another organisation returned ${res.status}`,
      );
      if (res.status === 200) {
        // The versions route answers for an evaluation B cannot see; it must
        // answer empty rather than with A's history.
        assert.deepEqual(res.body.data.versions, []);
      }
    }

    // And A's work is untouched by all of that.
    assert.equal((await call(`/v1/evaluations/${id}`, { cookie: a.cookie })).body.data.evaluation.status, "completed");
    const list = await call("/v1/evaluations", { cookie: b.cookie });
    assert.equal(list.body.data.evaluations.length, 0, "B's history contains nothing of A's");
  });
});
