import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { announceSkip } from "./needs-database.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { createRequestHandler } from "../src/http/server.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";
import { silentLogger } from "../src/lib/log.ts";
import { createKeyRing } from "../src/lib/secret-box.ts";
import { usableCredential } from "../src/db/provider-credentials.ts";
import { createWorker } from "../src/jobs/worker.ts";
import { createMockProvider } from "../src/providers/mock.ts";

/**
 * Bring-your-own-key, against a real PostgreSQL.
 *
 * The unit suite proves the cipher binds a secret to an owner. This proves
 * the promises the product makes around it: that the key never comes back
 * out of the API, that one organization cannot reach another's, and that a
 * deployment with no encryption key refuses to store one rather than writing
 * a customer's credential in the clear.
 */

const DATABASE_URL = process.env["DATABASE_URL"];
announceSkip("Provider credentials against PostgreSQL");
const describeDb = DATABASE_URL ? describe : describe.skip;

/** Shaped like a real Anthropic key so a format check cannot pass it by luck. */
const CUSTOMER_KEY = `sk-ant-api03-${randomBytes(24).toString("base64url")}`;

describeDb("Bring your own key", () => {
  let db: Db;
  let server: Server;
  let base: string;
  let config: Config;

  before(async () => {
    process.env["AI_PROVIDER"] ??= "mock";
    process.env["AI_MODEL"] ??= "mock-deterministic-v1";
    // A real encryption key for this run, so the routes are exercised in the
    // configured state rather than the disabled one.
    process.env["CREDENTIAL_ENCRYPTION_KEYS"] = `1:${randomBytes(32).toString("base64")}`;
    config = loadConfig();
    db = createDb(config.databaseUrl, silentLogger, 6);

    const handler = createRequestHandler({
      db, config, log: silentLogger,
      limiter: createRateLimiter({ max: 10_000, windowMs: 60_000 }),
    });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
  });

  async function register(): Promise<{ cookie: string; organizationId: string }> {
    const id = randomUUID().slice(0, 8);
    const res = await fetch(`${base}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationName: `BYOK Co ${id}`,
        organizationSlug: `byok-co-${id}`,
        email: `owner-${id}@example.test`,
        fullName: "Test Owner",
        password: "a-sufficiently-long-password",
      }),
    });
    const body = (await res.json()) as { data: { organizationId: string } };
    assert.equal(res.status, 201, JSON.stringify(body));
    const cookie = (res.headers.getSetCookie?.()[0] ?? res.headers.get("set-cookie") ?? "").split(";")[0] as string;
    return { cookie, organizationId: body.data.organizationId };
  }

  const put = (cookie: string, body: unknown) =>
    fetch(`${base}/v1/provider-credentials`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

  const get = (cookie: string) =>
    fetch(`${base}/v1/provider-credentials`, { headers: { cookie } });

  /** The smallest evaluation the API accepts, so a job exists to run. */
  const EXAMPLE = {
    title: "Follow-up note summariser",
    systemUnderTest: "Fictional CDS assistant v3",
    taskContext: "Summarise the documentation requirements for a routine follow-up note.",
    outputs: [
      {
        prompt: "What belongs in a routine follow-up note?",
        output:
          "Record the reason for review, current medications, any change in symptoms and the agreed plan. " +
          "Escalate early if red flags appear, and consult the responsible clinician before changing therapy.",
        selfReportedConfidence: null,
        expectedReference: null,
      },
    ],
    references: [],
  };

  /* --- the key is actually used ----------------------------------------- */

  /**
   * Storing a key is only half the promise. This proves the other half: that
   * an evaluation runs on the key the customer stored, against a stand-in for
   * the vendor that records what it was sent.
   *
   * The worker is built with a mock platform provider on purpose. The mock
   * never makes an HTTP request, so a request arriving at the stand-in at all
   * can only have come from the customer's credential — there is no way for
   * this to pass by accident.
   */
  test("the worker runs an evaluation on the organization's own key", async () => {
    const seen: Array<{ auth: string; model: string }> = [];
    const vendor = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push({
          auth: String(req.headers["x-api-key"] ?? req.headers["authorization"] ?? ""),
          model: String((JSON.parse(body || "{}") as { model?: string }).model ?? ""),
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          content: [{ type: "text", text: "{}" }],
          usage: { input_tokens: 10, output_tokens: 10 },
        }));
      });
    });
    await new Promise<void>((r) => vendor.listen(0, "127.0.0.1", r));
    const vendorBase = `http://127.0.0.1:${(vendor.address() as AddressInfo).port}`;

    try {
      const { cookie } = await register();
      const stored = await put(cookie, {
        provider: "anthropic",
        model: "claude-opus-5",
        apiKey: CUSTOMER_KEY,
      });
      assert.equal(stored.status, 200);

      const created = await fetch(`${base}/v1/evaluations`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(EXAMPLE),
      });
      const createdBody = (await created.json()) as any;
      assert.equal(created.status, 202, JSON.stringify(createdBody));
      const evaluationId = createdBody.data.evaluation.id as string;

      const handle = createWorker({
        db,
        config: {
          ...config,
          // The spend ceiling is left ON, and claude-opus-5 deliberately has
          // no model_profiles price row. Before the ceiling was lifted for a
          // customer's own key this combination refused to run at all, so the
          // test passing is the evidence that it no longer does.
          ai: { ...config.ai, anthropicBaseUrl: vendorBase, maxAttempts: 1, maxCostCents: 100 },
          worker: { ...config.worker, enabled: false, pollIntervalMs: 10 },
        },
        log: silentLogger,
        provider: createMockProvider(),
      });
      try {
        // createWorker starts its own polling loop regardless of
        // `worker.enabled` — that flag is read in src/index.ts, not here — so
        // driving it with tick() would race the loop for the same job. Watch
        // the evaluation instead and let the loop do the work.
        let status = "queued";
        for (let i = 0; i < 100 && (status === "queued" || status === "running"); i += 1) {
          await new Promise((r) => setTimeout(r, 50));
          const res = await fetch(`${base}/v1/evaluations/${evaluationId}`, { headers: { cookie } });
          status = ((await res.json()) as any).data.evaluation.status;
        }
        assert.notEqual(status, "queued", "the worker never ran this evaluation");
      } finally {
        await handle.stop();
      }

      assert.ok(seen.length > 0, "the customer's provider was never called — the platform's was used instead");
      for (const call of seen) {
        assert.ok(
          call.auth.includes(CUSTOMER_KEY),
          "the vendor was called with a key that is not the customer's",
        );
        assert.equal(call.model, "claude-opus-5", "the vendor was called with the wrong model");
      }
    } finally {
      await new Promise<void>((r) => vendor.close(() => r()));
    }
  });

  /**
   * What a customer with no key actually gets.
   *
   * Found by submitting a real evaluation to production with an API key and
   * reading the log: the job was retried three times for a configuration fact
   * that cannot change between attempts, and the customer was then told "the
   * evaluation could not be completed, our team has the details" — hiding the
   * one thing only they can do.
   */
  test("with no provider anywhere, the customer is told to add a key, once", async () => {
    const { cookie, organizationId } = await register();
    const created = await fetch(`${base}/v1/evaluations`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(EXAMPLE),
    });
    const createdBody = (await created.json()) as any;
    assert.equal(created.status, 202, JSON.stringify(createdBody));
    const evaluationId = createdBody.data.evaluation.id as string;

    // No platform provider, and this organization stored no key of its own.
    const handle = createWorker({
      db,
      config: { ...config, worker: { ...config.worker, enabled: false, pollIntervalMs: 10 } },
      log: silentLogger,
      provider: null,
    });

    let evaluation: { status: string; failureReason: string | null } = { status: "queued", failureReason: null };
    try {
      for (let i = 0; i < 100 && (evaluation.status === "queued" || evaluation.status === "running"); i += 1) {
        await new Promise((r) => setTimeout(r, 50));
        const res = await fetch(`${base}/v1/evaluations/${evaluationId}`, { headers: { cookie } });
        evaluation = ((await res.json()) as any).data.evaluation;
      }
    } finally {
      await handle.stop();
    }

    assert.equal(evaluation.status, "failed");
    const reason = evaluation.failureReason ?? "";
    assert.match(reason, /no model provider is configured/i, `the customer was told: ${reason}`);
    assert.match(reason, /Model provider/, "the message does not say where to add the key");
    assert.match(reason, /nothing was charged/i, "the message does not say whether they paid for it");

    // Once, not three times. A job retried for a configuration fact burns
    // three attempts and three log lines to say what one says.
    // Read inside the organization: these tables are under FORCE row-level
    // security, so a system-scoped read sees nothing and would report -1.
    const job = await db.withOrg(organizationId, async (tx) => {
      const { rows } = await tx.query<{ attempts: number; state: string }>(
        `SELECT attempts, state FROM evaluation_jobs WHERE evaluation_request_id = $1`,
        [evaluationId],
      );
      return rows[0] as { attempts: number; state: string } | undefined;
    });
    assert.ok(job, "no job row for this evaluation");
    assert.equal(job.state, "dead");
    assert.equal(job.attempts, 1, "the job was retried for a fact that cannot change between attempts");
  });

  /* --- the promise the product makes ------------------------------------ */

  test("a key can be stored and is summarised, not echoed", async () => {
    const { cookie } = await register();
    const res = await put(cookie, { provider: "anthropic", model: "claude-opus-5", apiKey: CUSTOMER_KEY });
    const body = (await res.json()) as any;
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.data.credential.provider, "anthropic");
    assert.equal(body.data.credential.model, "claude-opus-5");
    assert.equal(body.data.credential.lastFour, CUSTOMER_KEY.slice(-4));
    // The whole response, serialised, must not contain the key.
    assert.ok(!JSON.stringify(body).includes(CUSTOMER_KEY), "the response echoed the API key");
  });

  test("listing never returns the key", async () => {
    const { cookie } = await register();
    await put(cookie, { provider: "anthropic", model: "claude-opus-5", apiKey: CUSTOMER_KEY });
    const res = await get(cookie);
    const body = (await res.json()) as any;
    assert.equal(res.status, 200);
    assert.equal(body.data.credentials.length, 1);
    assert.ok(!JSON.stringify(body).includes(CUSTOMER_KEY), "the listing returned the API key");
    assert.ok(!JSON.stringify(body).includes(CUSTOMER_KEY.slice(0, 20)), "the listing returned a usable prefix");
  });

  /**
   * The guard that matters most. Two organizations, one key each: neither
   * may reach the other's, and the one that is reachable must be its own.
   */
  test("one organization cannot see or use another's credential", async () => {
    const a = await register();
    const b = await register();
    const keyA = `sk-ant-api03-${randomBytes(24).toString("base64url")}`;
    const keyB = `sk-ant-api03-${randomBytes(24).toString("base64url")}`;

    await put(a.cookie, { provider: "anthropic", model: "claude-opus-5", apiKey: keyA });
    await put(b.cookie, { provider: "anthropic", model: "claude-haiku-5-5", apiKey: keyB });

    const seenByA = (await (await get(a.cookie)).json()) as any;
    assert.equal(seenByA.data.credentials.length, 1);
    assert.equal(seenByA.data.credentials[0].lastFour, keyA.slice(-4));
    assert.notEqual(seenByA.data.credentials[0].lastFour, keyB.slice(-4));

    // And at the layer the worker actually uses, each org decrypts its own.
    const ring = createKeyRing(config.ai.credentialEncryptionKeys);
    const forA = await db.withOrg(a.organizationId, (tx) =>
      usableCredential(tx, a.organizationId, "anthropic", ring));
    const forB = await db.withOrg(b.organizationId, (tx) =>
      usableCredential(tx, b.organizationId, "anthropic", ring));
    assert.equal(forA?.apiKey, keyA);
    assert.equal(forB?.apiKey, keyB);
    assert.equal(forA?.model, "claude-opus-5");
  });

  /**
   * The second line of defence. Even handed the right row, asking for it
   * under the wrong organization id must fail rather than decrypt — this is
   * what holds if row-level security is ever misapplied.
   */
  test("a credential will not decrypt under another organization's id", async () => {
    const a = await register();
    const b = await register();
    await put(a.cookie, { provider: "anthropic", model: "claude-opus-5", apiKey: CUSTOMER_KEY });
    const ring = createKeyRing(config.ai.credentialEncryptionKeys);

    await assert.rejects(
      // Org A's scope, so the row is visible, but B's id as the owner.
      () => db.withOrg(a.organizationId, (tx) =>
        usableCredential(tx, b.organizationId, "anthropic", ring)),
      /could not be decrypted/,
    );
  });

  /* --- replacing and removing ------------------------------------------- */

  test("setting a key again replaces it rather than adding a second", async () => {
    const { cookie, organizationId } = await register();
    const second = `sk-ant-api03-${randomBytes(24).toString("base64url")}`;
    await put(cookie, { provider: "anthropic", model: "claude-opus-5", apiKey: CUSTOMER_KEY });
    await put(cookie, { provider: "anthropic", model: "claude-haiku-5-5", apiKey: second });

    const body = (await (await get(cookie)).json()) as any;
    assert.equal(body.data.credentials.length, 1);
    assert.equal(body.data.credentials[0].lastFour, second.slice(-4));
    assert.equal(body.data.credentials[0].model, "claude-haiku-5-5");

    const ring = createKeyRing(config.ai.credentialEncryptionKeys);
    const live = await db.withOrg(organizationId, (tx) =>
      usableCredential(tx, organizationId, "anthropic", ring));
    assert.equal(live?.apiKey, second, "the replaced key is still the one in use");
  });

  test("two providers can be configured side by side", async () => {
    const { cookie } = await register();
    await put(cookie, { provider: "anthropic", model: "claude-opus-5", apiKey: CUSTOMER_KEY });
    await put(cookie, { provider: "openai", model: "gpt-5", apiKey: `sk-proj-${randomBytes(24).toString("base64url")}` });
    const body = (await (await get(cookie)).json()) as any;
    assert.equal(body.data.credentials.length, 2);
  });

  test("a credential can be removed", async () => {
    const { cookie, organizationId } = await register();
    await put(cookie, { provider: "anthropic", model: "claude-opus-5", apiKey: CUSTOMER_KEY });
    const res = await fetch(`${base}/v1/provider-credentials/anthropic`, { method: "DELETE", headers: { cookie } });
    assert.equal(res.status, 200);
    const ring = createKeyRing(config.ai.credentialEncryptionKeys);
    const gone = await db.withOrg(organizationId, (tx) =>
      usableCredential(tx, organizationId, "anthropic", ring));
    assert.equal(gone, null);
  });

  test("removing one that is not there is a 404, not a silent success", async () => {
    const { cookie } = await register();
    const res = await fetch(`${base}/v1/provider-credentials/openai`, { method: "DELETE", headers: { cookie } });
    assert.equal(res.status, 404);
  });

  /* --- what it refuses --------------------------------------------------- */

  test("an unknown provider is refused", async () => {
    const { cookie } = await register();
    const res = await put(cookie, { provider: "deepmind", model: "x", apiKey: CUSTOMER_KEY });
    assert.equal(res.status, 400);
  });

  test("something that is not a key is refused, and the error does not quote it", async () => {
    const { cookie } = await register();
    const res = await put(cookie, { provider: "anthropic", model: "claude-opus-5", apiKey: "my key is secret hunter2" });
    const body = (await res.json()) as any;
    assert.equal(res.status, 400);
    assert.ok(!JSON.stringify(body).includes("hunter2"), "the error echoed the submitted value");
  });

  test("signing in is required", async () => {
    const res = await fetch(`${base}/v1/provider-credentials`);
    assert.equal(res.status, 401);
  });

  /**
   * An honesty guard. The audit trail must record that a credential was set
   * without recording the credential.
   */
  test("the audit record carries no part of the key", async () => {
    const { cookie, organizationId } = await register();
    await put(cookie, { provider: "anthropic", model: "claude-opus-5", apiKey: CUSTOMER_KEY });
    const { rows } = await db.withOrg(organizationId, (tx) =>
      tx.query<{ metadata: unknown }>(
        `SELECT metadata FROM audit_events WHERE action = 'provider.credential.set'`,
      ));
    assert.ok(rows.length > 0, "no audit record was written");
    const serialised = JSON.stringify(rows);
    assert.ok(!serialised.includes(CUSTOMER_KEY), "the audit record contains the API key");
    assert.ok(!serialised.includes(CUSTOMER_KEY.slice(0, 20)), "the audit record contains a usable prefix");
    assert.ok(serialised.includes(CUSTOMER_KEY.slice(-4)), "the audit record should carry the last four");
  });
});
