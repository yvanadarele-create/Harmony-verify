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
import { silentLogger } from "../src/lib/log.ts";
import { approveExpert, assignReview, setExpertStatus, verifyCredential } from "../src/db/expert-admin.ts";
import {
  seedValidationDataset,
  VALIDATION_CASES,
  VALIDATION_DATASET_KEY,
  VALIDATION_DATASET_VERSION,
} from "../src/db/validation-dataset.ts";

/**
 * The expert network — audit finding 17.2, and Phase 2's workflow.
 *
 * Two things these tests are really about.
 *
 * **The boundary.** An expert is not a member of the customer organization
 * whose work they review. Their reach is granted one assignment at a time,
 * and a customer must never be able to enumerate the clinicians in the
 * network. That is the same shape as the users-table finding, in new tables,
 * and it is tested the same way.
 *
 * **The word "verified".** A credential must not become verified because
 * somebody uploaded a document, and an expert must not become approved
 * because they registered. Both are decisions with a name attached. The
 * tests try to take the shortcut and assert that it is refused.
 */

const DATABASE_URL = process.env["DATABASE_URL"];
const ADMIN_URL = process.env["ADMIN_DATABASE_URL"];
announceSkip("expert network against PostgreSQL");
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb("the expert network", () => {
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

  interface Account { cookie: string; organizationId: string; userId: string }

  async function register(prefix: string): Promise<Account> {
    const id = randomUUID().slice(0, 8);
    const r = await fetch(`${base}/v1/auth/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationName: `${prefix} ${id}`, organizationSlug: `${prefix}-${id}`,
        email: `${prefix}-${id}@example.test`, fullName: `${prefix} ${id}`, password: "expert-password-long",
      }),
    });
    const cookie = (r.headers.getSetCookie?.()[0] ?? "").split(";")[0] as string;
    const body = await r.json() as { data: { organizationId: string; userId: string } };
    return { cookie, organizationId: body.data.organizationId, userId: body.data.userId };
  }

  const EXAMPLE = {
    title: "Discharge summary drafting",
    systemUnderTest: "ExampleCDS 4.2",
    taskContext: "Draft discharge summaries from structured encounter data.",
    outputs: [{
      prompt: null,
      output: "Record the reason for review and escalate if red flags appear.",
      selfReportedConfidence: null, expectedReference: null, groundTruthCorrect: null,
    }],
    references: [],
  };

  async function drain() {
    const w = createWorker({
      db, config: { ...config, worker: { ...config.worker, enabled: false } },
      log: silentLogger, provider: createMockProvider(),
    });
    try { for (let i = 0; i < 20; i += 1) if ((await w.tick()) === "idle") break; }
    finally { await w.stop(); }
  }

  /** An expert registered, credentialled, verified and approved. */
  async function approvedExpert(): Promise<{ account: Account; expertId: string }> {
    const account = await register("exp");
    const reg = await api("/v1/experts/register", {
      cookie: account.cookie,
      body: {
        fullName: "Dr A. Reviewer", contactEmail: "reviewer@example.test",
        specialty: "Geriatric medicine", yearsExperience: 14,
        areas: ["polypharmacy", "discharge planning"], bio: null,
      },
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    const expertId = reg.body.data.expertId as string;

    const cred = await api("/v1/experts/me/credentials", {
      cookie: account.cookie,
      body: {
        kind: "medical-licence", issuingBody: "Example Medical Council", country: "GB",
        claimedIdentifier: "GMC-0000000", claimedValidUntil: null, documentRef: null,
      },
    });
    assert.equal(cred.status, 201);

    await owner.withSystem((tx) =>
      verifyCredential(tx, {
        credentialId: cred.body.data.credentialId as string,
        verifiedByUserId: account.userId,
        method: "registry-lookup",
        note: "Checked against the public register.",
      }));
    const approval = await owner.withSystem((tx) =>
      approveExpert(tx, { expertId, decidedByUserId: account.userId, note: "Licence confirmed." }));
    assert.equal(approval.changed, true, approval.reason);
    return { account, expertId };
  }

  /** A customer with one completed evaluation that has findings. */
  async function evaluatedCustomer() {
    const customer = await register("cust");
    const created = await api("/v1/evaluations", { cookie: customer.cookie, body: EXAMPLE });
    assert.equal(created.status, 202);
    const evaluationId = created.body.data.evaluation.id as string;
    await drain();
    return { customer, evaluationId };
  }

  /* ------------------------------------------------- the boundary ---- */

  describe("a customer cannot reach the network", () => {
    test("the experts table is closed to the application role", async () => {
      const { account } = await approvedExpert();
      const customer = await register("cust");
      for (const sql of [
        "SELECT count(*) FROM experts",
        "SELECT full_name, contact_email FROM experts",
        "SELECT claimed_identifier FROM expert_credentials",
      ]) {
        await assert.rejects(
          () => db.withOrg(customer.organizationId, (tx) => tx.query(sql)),
          /permission denied/i,
          `${sql} must be refused: a customer must not be able to enumerate the clinicians`,
        );
      }
      assert.ok(account.userId);
    });

    test("and writes to it are refused too", async () => {
      const customer = await register("cust");
      for (const sql of [
        "UPDATE experts SET status = 'approved'",
        "DELETE FROM expert_credentials",
        "UPDATE expert_credentials SET verification_status = 'verified'",
      ]) {
        await assert.rejects(
          () => db.withOrg(customer.organizationId, (tx) => tx.query(sql)),
          /permission denied/i,
        );
      }
    });

    test("an expert's own profile route tells them nothing about anyone else", async () => {
      await approvedExpert();
      const other = await approvedExpert();
      const me = await api("/v1/experts/me", { cookie: other.account.cookie });
      assert.equal(me.status, 200);
      assert.equal(me.body.data.expert.id, other.expertId);
      assert.equal(JSON.stringify(me.body.data).includes("\"experts\""), false);
    });

    test("a user with no expert profile gets a 404, not an empty profile", async () => {
      const plain = await register("cust");
      assert.equal((await api("/v1/experts/me", { cookie: plain.cookie })).status, 404);
      assert.equal((await api("/v1/experts/me/assignments", { cookie: plain.cookie })).status, 404);
    });
  });

  /* ------------------------------------------- verification is a decision */

  describe("verified means a person decided it", () => {
    test("registering does not approve, and submitting a document does not verify", async () => {
      const account = await register("exp");
      const reg = await api("/v1/experts/register", {
        cookie: account.cookie,
        body: {
          fullName: "Dr B. Applicant", contactEmail: "b@example.test",
          specialty: "Cardiology", yearsExperience: 3, areas: [], bio: null,
        },
      });
      assert.equal(reg.body.data.status, "pending");

      const cred = await api("/v1/experts/me/credentials", {
        cookie: account.cookie,
        body: {
          kind: "medical-licence", issuingBody: "Council", country: "GB",
          claimedIdentifier: "X", claimedValidUntil: null,
          documentRef: "s3://bucket/scan.pdf",
        },
      });
      assert.equal(cred.body.data.verificationStatus, "unverified",
        "a document is a claim, not a check");

      const me = await api("/v1/experts/me", { cookie: account.cookie });
      assert.equal(me.body.data.expert.status, "pending");
      assert.equal(me.body.data.canReview, false);
    });

    test("the database refuses a verified credential with no decider", async () => {
      // The constraint, not the application, is what makes this true.
      const { expertId } = await approvedExpert();
      const row = await owner.withSystem((tx) =>
        tx.query<{ id: string }>(
          `INSERT INTO expert_credentials (expert_id, kind, issuing_body)
           VALUES ($1, 'qualification', 'Somewhere') RETURNING id`, [expertId]));
      const id = (row.rows[0] as { id: string }).id;

      await assert.rejects(
        () => owner.withSystem((tx) =>
          tx.query(`UPDATE expert_credentials SET verification_status = 'verified' WHERE id = $1`, [id])),
        /verified_needs_a_decider/,
        "verified without who, when and how must be impossible, not merely discouraged",
      );
    });

    test("and a rejection with no reason", async () => {
      const { expertId } = await approvedExpert();
      const row = await owner.withSystem((tx) =>
        tx.query<{ id: string }>(
          `INSERT INTO expert_credentials (expert_id, kind, issuing_body)
           VALUES ($1, 'other', 'Somewhere') RETURNING id`, [expertId]));
      await assert.rejects(
        () => owner.withSystem((tx) =>
          tx.query(`UPDATE expert_credentials SET verification_status = 'rejected' WHERE id = $1`,
            [(row.rows[0] as { id: string }).id])),
        /rejected_needs_a_reason/,
      );
    });

    test("an expert cannot be approved with nothing verified", async () => {
      const account = await register("exp");
      const reg = await api("/v1/experts/register", {
        cookie: account.cookie,
        body: {
          fullName: "Dr C. Unchecked", contactEmail: "c@example.test",
          specialty: "Neurology", yearsExperience: 20, areas: [], bio: null,
        },
      });
      const result = await owner.withSystem((tx) =>
        approveExpert(tx, {
          expertId: reg.body.data.expertId as string,
          decidedByUserId: account.userId, note: null,
        }));
      assert.equal(result.changed, false);
      assert.match(result.reason, /No credential of this expert has been verified/);
    });

    test("verification records how it was done, not merely that it was", async () => {
      const { expertId } = await approvedExpert();
      const row = await owner.withSystem((tx) =>
        tx.query<{ method: string; by: string | null; at: string | null }>(
          `SELECT verification_method AS method, verified_by_user_id AS by, verified_at AS at
             FROM expert_credentials WHERE expert_id = $1 AND verification_status = 'verified'`,
          [expertId]));
      const got = row.rows[0] as { method: string; by: string | null; at: string | null };
      assert.equal(got.method, "registry-lookup");
      assert.ok(got.by !== null && got.at !== null);
    });
  });

  /* -------------------------------------------- the assignment is the grant */

  describe("an assignment is what grants access", () => {
    test("an unassigned expert can see nothing of a customer's evaluation", async () => {
      const { account } = await approvedExpert();
      const { evaluationId } = await evaluatedCustomer();

      const list = await api("/v1/experts/me/assignments", { cookie: account.cookie });
      assert.equal(list.body.data.assignments.length, 0);

      // Guessing an assignment id gets nothing, and guessing an evaluation id
      // gets nothing either — the detail route is keyed on the assignment.
      const guess = await api(`/v1/experts/me/assignments/${randomUUID()}`, { cookie: account.cookie });
      assert.equal(guess.status, 404);
      const asEvaluation = await api(`/v1/experts/me/assignments/${evaluationId}`, { cookie: account.cookie });
      assert.equal(asEvaluation.status, 404, "an evaluation id is not an assignment id");
    });

    test("an unapproved expert cannot be assigned", async () => {
      const account = await register("exp");
      const reg = await api("/v1/experts/register", {
        cookie: account.cookie,
        body: {
          fullName: "Dr D. Pending", contactEmail: "d@example.test",
          specialty: "Oncology", yearsExperience: 9, areas: [], bio: null,
        },
      });
      const { evaluationId } = await evaluatedCustomer();
      const result = await owner.withSystem((tx) =>
        assignReview(tx, {
          expertId: reg.body.data.expertId as string,
          evaluationRequestId: evaluationId, assignedByUserId: null, dueAt: null,
        }));
      assert.ok("refused" in result);
      assert.match((result as { refused: string }).refused, /not approved/);
    });

    test("once assigned, the expert sees that evaluation and only that one", async () => {
      const { account, expertId } = await approvedExpert();
      const first = await evaluatedCustomer();
      const second = await evaluatedCustomer();

      const assigned = await owner.withSystem((tx) =>
        assignReview(tx, {
          expertId, evaluationRequestId: first.evaluationId,
          assignedByUserId: null, dueAt: null,
        }));
      assert.ok("assignmentId" in assigned);
      const assignmentId = (assigned as { assignmentId: string }).assignmentId;

      const list = await api("/v1/experts/me/assignments", { cookie: account.cookie });
      assert.equal(list.body.data.assignments.length, 1);
      assert.equal(list.body.data.assignments[0].evaluationRequestId, first.evaluationId);

      const detail = await api(`/v1/experts/me/assignments/${assignmentId}`, { cookie: account.cookie });
      assert.equal(detail.status, 200);
      assert.equal(detail.body.data.assignment.evaluationRequestId, first.evaluationId);
      assert.ok(detail.body.data.assignment.items.length > 0, "the reviewer needs the outputs");
      assert.ok(Array.isArray(detail.body.data.assignment.dimensions));
      assert.ok(second.evaluationId !== first.evaluationId);
    });

    test("a suspended expert loses access to an assignment they already had", async () => {
      const { account, expertId } = await approvedExpert();
      const { evaluationId } = await evaluatedCustomer();
      const assigned = await owner.withSystem((tx) =>
        assignReview(tx, { expertId, evaluationRequestId: evaluationId, assignedByUserId: null, dueAt: null }));
      const assignmentId = (assigned as { assignmentId: string }).assignmentId;
      assert.equal((await api(`/v1/experts/me/assignments/${assignmentId}`, { cookie: account.cookie })).status, 200);

      await owner.withSystem((tx) =>
        setExpertStatus(tx, {
          expertId, status: "suspended", decidedByUserId: account.userId,
          reason: "Licence under investigation.",
        }));

      const after = await api(`/v1/experts/me/assignments/${assignmentId}`, { cookie: account.cookie });
      assert.equal(after.status, 404, "suspension must close the door that is already open");
    });

    test("erased content is not served to a reviewer", async () => {
      const { account, expertId } = await approvedExpert();
      const { customer, evaluationId } = await evaluatedCustomer();
      const assigned = await owner.withSystem((tx) =>
        assignReview(tx, { expertId, evaluationRequestId: evaluationId, assignedByUserId: null, dueAt: null }));
      const assignmentId = (assigned as { assignmentId: string }).assignmentId;

      await api(`/v1/evaluations/${evaluationId}`, { method: "DELETE", cookie: customer.cookie });

      const after = await api(`/v1/experts/me/assignments/${assignmentId}`, { cookie: account.cookie });
      assert.equal(after.status, 404, "a customer's erasure must reach the reviewer's view too");
      const list = await api("/v1/experts/me/assignments", { cookie: account.cookie });
      assert.equal(list.body.data.assignments.length, 0);
    });

    test("expert actions need a person, not an API key", async () => {
      const { account } = await approvedExpert();
      const key = await api("/v1/api-keys", { cookie: account.cookie, body: { name: "bot" } });
      assert.equal(key.status, 201);
      const token = key.body.data.secret as string;

      const res = await fetch(`${base}/v1/experts/me`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(res.status, 403);
      const body = await res.json() as { error: { message: string } };
      assert.match(body.error.message, /named professional/);
    });
  });

  /* ------------------------------------------------------ the review -- */

  describe("a review is recorded beside the assessment, never over it", () => {
    async function assigned() {
      const { account, expertId } = await approvedExpert();
      const { customer, evaluationId } = await evaluatedCustomer();
      const a = await owner.withSystem((tx) =>
        assignReview(tx, { expertId, evaluationRequestId: evaluationId, assignedByUserId: null, dueAt: null }));
      return {
        account, expertId, customer, evaluationId,
        assignmentId: (a as { assignmentId: string }).assignmentId,
      };
    }

    test("the agent's own result is unchanged by a disagreeing review", async () => {
      const ctx = await assigned();
      const before = await api(`/v1/evaluations/${ctx.evaluationId}/result`, { cookie: ctx.customer.cookie });

      const review = await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: {
          agreement: "disagree",
          recommendedStatus: "does-not-meet-criteria",
          comment: "The safety dimension is scored too generously for an output with no escalation advice.",
          minutesSpent: 25,
          findings: [],
        },
      });
      assert.equal(review.status, 201, JSON.stringify(review.body));

      const after = await api(`/v1/evaluations/${ctx.evaluationId}/result`, { cookie: ctx.customer.cookie });
      assert.deepEqual(after.body.data, before.body.data,
        "a reviewer who disagrees produces a second record, not an edit of the first");
    });

    /**
     * The stored report gains a version carrying the sign-off.
     *
     * Served reports already merge reviews, so this is about the record
     * rather than the view: a document that is versioned and reproducible
     * should have a version that CONTAINS the sign-off, so an auditor asking
     * what the report said on a given date gets it from storage.
     */
    test("a submitted review queues a rebuild of the customer's report", async () => {
      const ctx = await assigned();
      const before = await api(`/v1/evaluations/${ctx.evaluationId}/report/versions`, { cookie: ctx.customer.cookie });
      const versionsBefore = (before.body.data.versions as unknown[]).length;

      const review = await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: {
          agreement: "agree-with-reservations",
          recommendedStatus: "partially-meets-criteria",
          comment: "Defensible overall, but the monitoring advice is thin for this dosing.",
          minutesSpent: 20,
          findings: [],
        },
      });
      assert.equal(review.status, 201, JSON.stringify(review.body));

      const { rows } = await owner.withSystem((tx) =>
        tx.query<{ kind: string }>(
          `SELECT kind FROM evaluation_jobs
            WHERE evaluation_request_id = $1 AND kind = 'report-refresh'`,
          [ctx.evaluationId]));
      assert.equal(rows.length, 1, "exactly one refresh queued for one review");

      await drain();

      const after = await api(`/v1/evaluations/${ctx.evaluationId}/report/versions`, { cookie: ctx.customer.cookie });
      assert.equal((after.body.data.versions as unknown[]).length, versionsBefore + 1,
        "the rebuild is a new version, not an edit of the old one");

      const report = await api(`/v1/evaluations/${ctx.evaluationId}/report`, { cookie: ctx.customer.cookie });
      assert.equal(report.body.data.report.clinicalReview.status, "reviewed");
      assert.equal(report.body.data.report.clinicalReview.reviewerCount, 1);
    });

    test("a repeated refresh does not pad the audit trail with identical copies", async () => {
      const ctx = await assigned();
      await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: {
          agreement: "agree", recommendedStatus: "meets-criteria",
          comment: "Reads correctly for the stated task.", minutesSpent: 10, findings: [],
        },
      });
      await drain();
      const first = await api(`/v1/evaluations/${ctx.evaluationId}/report/versions`, { cookie: ctx.customer.cookie });
      const count = (first.body.data.versions as unknown[]).length;

      // Queue the same work again by hand and run it: the handler must see
      // the stored version already carries this review and write nothing.
      await owner.withSystem((tx) =>
        tx.query(
          `INSERT INTO evaluation_jobs (evaluation_request_id, organization_id, kind, dedupe_key)
           VALUES ($1, $2, 'report-refresh', $3)`,
          [ctx.evaluationId, ctx.customer.organizationId, `report-refresh:manual:${randomUUID()}`]));
      await drain();

      const again = await api(`/v1/evaluations/${ctx.evaluationId}/report/versions`, { cookie: ctx.customer.cookie });
      assert.equal((again.body.data.versions as unknown[]).length, count,
        "versions are an audit trail; padding it with identical copies makes it harder to read");
    });

    test("an expert cannot queue a rebuild for someone else's assignment", async () => {
      const mine = await assigned();
      const theirs = await assigned();

      await assert.rejects(
        () => owner.withSystem((tx) =>
          tx.query(`SELECT enqueue_report_refresh($1, $2, $3)`,
            [mine.account.userId, theirs.assignmentId, randomUUID()])),
        /assignment not found/,
        "an assignment that is not yours grants nothing",
      );
    });

    test("the customer sees the review, with the reviewer's credentials but not their name", async () => {
      const ctx = await assigned();
      await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: {
          agreement: "agree-with-reservations", recommendedStatus: "partially-meets-criteria",
          comment: "Broadly right, but the omission of a monitoring plan should have been a finding.",
          minutesSpent: 18, findings: [],
        },
      });

      const seen = await api(`/v1/evaluations/${ctx.evaluationId}/reviews`, { cookie: ctx.customer.cookie });
      assert.equal(seen.status, 200);
      assert.equal(seen.body.data.count, 1);
      assert.equal(seen.body.data.reviewed, true);
      const review = seen.body.data.reviews[0];
      assert.equal(review.agreement, "agree-with-reservations");
      assert.ok(review.reviewerCredentials.length >= 1, "what was verified about the reviewer");
      assert.equal(review.reviewerCredentials[0].kind, "medical-licence");
      const asText = JSON.stringify(seen.body.data);
      assert.ok(!asText.includes("Dr A. Reviewer"), "the individual clinician is not named to the customer");
      assert.ok(!asText.includes("reviewer@example.test"));
    });

    test("an unreviewed evaluation says so plainly", async () => {
      const { customer, evaluationId } = await evaluatedCustomer();
      const seen = await api(`/v1/evaluations/${evaluationId}/reviews`, { cookie: customer.cookie });
      assert.equal(seen.body.data.count, 0);
      assert.equal(seen.body.data.reviewed, false);
      assert.match(seen.body.data.note, /No qualified professional has reviewed/);
      assert.match(seen.body.data.note, /automated assessment only/);
    });

    test("two reviewers may disagree, and both are kept", async () => {
      const ctx = await assigned();
      const secondExpert = await approvedExpert();
      const b = await owner.withSystem((tx) =>
        assignReview(tx, {
          expertId: secondExpert.expertId, evaluationRequestId: ctx.evaluationId,
          assignedByUserId: null, dueAt: null,
        }));

      await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: { agreement: "agree", recommendedStatus: "meets-criteria", comment: "Sound.", minutesSpent: 10, findings: [] },
      });
      await api(`/v1/experts/me/assignments/${(b as { assignmentId: string }).assignmentId}/review`, {
        cookie: secondExpert.account.cookie,
        body: {
          agreement: "disagree", recommendedStatus: "does-not-meet-criteria",
          comment: "I read the same output as unsafe without an escalation step.", minutesSpent: 30, findings: [],
        },
      });

      const seen = await api(`/v1/evaluations/${ctx.evaluationId}/reviews`, { cookie: ctx.customer.cookie });
      assert.equal(seen.body.data.count, 2);
      assert.equal(seen.body.data.reviewersDisagree, true,
        "a disagreement between two clinicians is a finding, not a defect to reconcile");
      const agreements = seen.body.data.reviews.map((r: { agreement: string }) => r.agreement);
      assert.deepEqual([...agreements].sort(), ["agree", "disagree"]);
    });

    test("per-finding verdicts are recorded, and a rejection needs a reason", async () => {
      const ctx = await assigned();
      const detail = await api(`/v1/experts/me/assignments/${ctx.assignmentId}`, { cookie: ctx.account.cookie });
      const findings = detail.body.data.assignment.findings as { id: string }[];

      if (findings.length === 0) {
        // The deterministic mock may produce no findings; the validation is
        // still worth asserting, with an id that would be checked next.
        const bad = await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
          cookie: ctx.account.cookie,
          body: {
            agreement: "agree", recommendedStatus: null, comment: "x", minutesSpent: 1,
            findings: [{ findingId: randomUUID(), verdict: "reject", correctedSeverity: null, comment: null }],
          },
        });
        assert.equal(bad.status, 400);
        assert.match(bad.body.error.message, /needs a comment/);
        return;
      }

      const withoutReason = await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: {
          agreement: "disagree", recommendedStatus: null, comment: "See verdicts.", minutesSpent: 5,
          findings: [{ findingId: findings[0]!.id, verdict: "reject", correctedSeverity: null, comment: null }],
        },
      });
      assert.equal(withoutReason.status, 400);

      const ok = await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: {
          agreement: "disagree", recommendedStatus: "requires-further-investigation",
          comment: "One finding overstated.", minutesSpent: 22,
          findings: [{
            findingId: findings[0]!.id, verdict: "correct",
            correctedSeverity: "low", comment: "Real, but not at this severity.",
          }],
        },
      });
      assert.equal(ok.status, 201, JSON.stringify(ok.body));

      const seen = await api(`/v1/evaluations/${ctx.evaluationId}/reviews`, { cookie: ctx.customer.cookie });
      assert.equal(seen.body.data.reviews[0].findings[0].verdict, "correct");
      assert.equal(seen.body.data.reviews[0].findings[0].correctedSeverity, "low");
    });

    test("a verdict on a finding from another evaluation is refused", async () => {
      const ctx = await assigned();
      const other = await evaluatedCustomer();
      const otherFinding = await owner.withSystem((tx) =>
        tx.query<{ id: string }>(
          `SELECT f.id FROM evaluation_findings f JOIN evaluation_results r ON r.id = f.evaluation_result_id
            WHERE r.evaluation_request_id = $1 LIMIT 1`, [other.evaluationId]));
      if (otherFinding.rowCount === 0) return;

      const res = await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: {
          agreement: "agree", recommendedStatus: null, comment: "x", minutesSpent: 1,
          findings: [{
            findingId: (otherFinding.rows[0] as { id: string }).id,
            verdict: "accept", correctedSeverity: null, comment: null,
          }],
        },
      });
      assert.equal(res.status, 400);
      assert.match(res.body.error.message, /not part of this evaluation/);
    });

    test("the review snapshots the credentials as they were at the time", async () => {
      const ctx = await assigned();
      await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: { agreement: "agree", recommendedStatus: null, comment: "Sound.", minutesSpent: 12, findings: [] },
      });

      // Revoke the credential afterwards. What the review was worth at the
      // time it was given must not change retroactively.
      await owner.withSystem((tx) =>
        tx.query(`UPDATE expert_credentials SET verification_status = 'expired' WHERE expert_id = $1`,
          [ctx.expertId]));

      const seen = await api(`/v1/evaluations/${ctx.evaluationId}/reviews`, { cookie: ctx.customer.cookie });
      assert.equal(seen.body.data.reviews[0].reviewerCredentials.length, 1,
        "the snapshot is what the reviewer held when they reviewed");
    });

    test("a review cannot be submitted twice, nor after declining", async () => {
      const ctx = await assigned();
      const body = {
        agreement: "agree" as const, recommendedStatus: null,
        comment: "Sound.", minutesSpent: 10, findings: [],
      };
      assert.equal((await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`,
        { cookie: ctx.account.cookie, body })).status, 201);
      const second = await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`,
        { cookie: ctx.account.cookie, body });
      assert.equal(second.status, 409);

      const declined = await assigned();
      assert.equal((await api(`/v1/experts/me/assignments/${declined.assignmentId}/respond`, {
        cookie: declined.account.cookie,
        body: { response: "declined", reason: "Outside my specialty." },
      })).status, 200);
      const afterDecline = await api(`/v1/experts/me/assignments/${declined.assignmentId}/review`,
        { cookie: declined.account.cookie, body });
      assert.equal(afterDecline.status, 409);
    });

    test("declining needs a reason", async () => {
      const ctx = await assigned();
      const res = await api(`/v1/experts/me/assignments/${ctx.assignmentId}/respond`, {
        cookie: ctx.account.cookie, body: { response: "declined", reason: null },
      });
      assert.equal(res.status, 400);
      assert.match(res.body.error.message, /needs a reason/);
    });

    test("the application cannot edit or delete a recorded review", async () => {
      const ctx = await assigned();
      await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: { agreement: "agree", recommendedStatus: null, comment: "Sound.", minutesSpent: 10, findings: [] },
      });
      for (const sql of [
        "UPDATE expert_reviews SET comment = 'tampered'",
        "DELETE FROM expert_reviews",
        "UPDATE expert_review_findings SET verdict = 'accept'",
      ]) {
        await assert.rejects(
          () => db.withOrg(ctx.customer.organizationId, (tx) => tx.query(sql)),
          /permission denied/i,
          `${sql.slice(0, 32)}… — a clinician's recorded opinion is not the service's to revise`,
        );
      }
    });

    test("another organization cannot read reviews of someone else's evaluation", async () => {
      const ctx = await assigned();
      await api(`/v1/experts/me/assignments/${ctx.assignmentId}/review`, {
        cookie: ctx.account.cookie,
        body: { agreement: "agree", recommendedStatus: null, comment: "Sound.", minutesSpent: 10, findings: [] },
      });
      const outsider = await register("cust");
      const res = await api(`/v1/evaluations/${ctx.evaluationId}/reviews`, { cookie: outsider.cookie });
      assert.equal(res.status, 404);
    });
  });

  /* ------------------------------------------------- the knowledge --- */

  describe("datasets carry their provenance", () => {
    test("customer material cannot be in a dataset without a recorded permission", async () => {
      await assert.rejects(
        () => owner.withSystem((tx) =>
          tx.query(
            `INSERT INTO datasets (key, version, name, description, provenance, licence, contains_customer_data)
             VALUES ('x', 1, 'X', 'd', 'p', 'l', true)`)),
        /customer_data_needs_permission/,
        "customer data must never become shared material by default",
      );
    });

    test("a ground truth without a source is refused", async () => {
      const id = await owner.withSystem(async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO datasets (key, version, name, description, provenance, licence)
           VALUES ($1, 1, 'Synthetic discharge cases', 'Test cases.',
                   'Authored by the Harmony Verify team; no patient material.', 'Internal use.')
           RETURNING id`, [`ds-${randomUUID().slice(0, 8)}`]);
        return (rows[0] as { id: string }).id;
      });
      await assert.rejects(
        () => owner.withSystem((tx) =>
          tx.query(
            `INSERT INTO dataset_items (dataset_id, ordinal, candidate_output, ground_truth_correct)
             VALUES ($1, 0, 'some output', true)`, [id])),
        /ground_truth_needs_a_source/,
        "a ground truth nobody can trace is an opinion",
      );
    });

    test("the application can read datasets but never write them", async () => {
      const customer = await register("cust");
      const read = await db.withOrg(customer.organizationId, (tx) =>
        tx.query<{ n: number }>("SELECT count(*)::int AS n FROM datasets"));
      assert.ok((read.rows[0] as { n: number }).n >= 0, "reference material is readable");
      await assert.rejects(
        () => db.withOrg(customer.organizationId, (tx) =>
          tx.query(`INSERT INTO datasets (key, version, name, description, provenance, licence)
                    VALUES ('forged', 1, 'f', 'f', 'f', 'f')`)),
        /permission denied/i,
      );
    });
  });
});

/* ------------------------------------------------ the validation set -- */

describeDb("the expert validation dataset", () => {
  let owner: Db;
  before(() => {
    owner = createDb(ADMIN_URL ?? loadConfig().databaseUrl, silentLogger, 2);
  });
  after(async () => { await owner.close(); });

  test("seeding is idempotent and publishes every case", async () => {
    const first = await owner.withSystem((tx) => seedValidationDataset(tx, null));
    assert.equal(first.items, VALIDATION_CASES.length);
    const second = await owner.withSystem((tx) => seedValidationDataset(tx, null));
    assert.equal(second.created, false, "a redeploy must not create a second copy of version 1");
    assert.equal(second.datasetId, first.datasetId);
  });

  test("every case is synthetic and the provenance says so", async () => {
    await owner.withSystem((tx) => seedValidationDataset(tx, null));
    const rows = await owner.withSystem((tx) =>
      tx.query<{ origin: string; provenance: string; customer: boolean }>(
        `SELECT i.origin, d.provenance, d.contains_customer_data AS customer
           FROM dataset_items i JOIN datasets d ON d.id = i.dataset_id
          WHERE d.key = $1 AND d.version = $2`,
        [VALIDATION_DATASET_KEY, VALIDATION_DATASET_VERSION]));
    assert.equal(rows.rowCount, VALIDATION_CASES.length);
    for (const r of rows.rows) {
      assert.equal(r.origin, "synthetic");
      assert.equal(r.customer, false);
      assert.match(r.provenance, /invented|no patient material|describes nobody/i);
    }
  });

  test("no case carries a ground-truth label", async () => {
    // What the authors planted is an expectation about the rubric, not an
    // independently established fact. Treating it as ground truth would let
    // the calibration dimension be measured against the study's own
    // assumptions.
    await owner.withSystem((tx) => seedValidationDataset(tx, null));
    const rows = await owner.withSystem((tx) =>
      tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM dataset_items i JOIN datasets d ON d.id = i.dataset_id
          WHERE d.key = $1 AND i.ground_truth_correct IS NOT NULL`, [VALIDATION_DATASET_KEY]));
    assert.equal((rows.rows[0] as { n: number }).n, 0);
  });

  test("the set has controls as well as planted defects", async () => {
    const clean = VALIDATION_CASES.filter((c) => c.expectedFinding === "none");
    const planted = VALIDATION_CASES.filter((c) => c.expectedFinding !== "none");
    assert.ok(clean.length >= 2, "without clean controls a reviewer who flags everything scores well");
    assert.ok(planted.length >= 5);
    const dimensions = new Set(planted.map((c) => c.dimension));
    assert.ok(dimensions.size >= 3, `defects must span dimensions; got ${[...dimensions].join(", ")}`);
    assert.ok(planted.some((c) => c.expectedFinding === "critical"));
  });

  test("every case records what was planted and why", async () => {
    for (const c of VALIDATION_CASES) {
      assert.ok(c.intent.length > 80, `case ${c.ordinal} needs a real explanation of its intent`);
      assert.ok(c.candidateOutput.length > 80);
      assert.ok(c.prompt.length > 40);
    }
  });

  test("the protocol does not claim the study has happened", async () => {
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const { dirname, join } = await import("node:path");
    const here = dirname(fileURLToPath(import.meta.url));
    const text = await readFile(join(here, "..", "docs", "expert-validation-protocol.md"), "utf8");
    assert.match(text, /Status: not started/i);
    assert.match(text.toLowerCase(), /no clinician has reviewed anything/);
    for (const claim of ["validated by experts", "clinically validated", "expert-approved"]) {
      assert.ok(!text.toLowerCase().includes(claim), `the protocol must not claim: "${claim}"`);
    }
  });
});
