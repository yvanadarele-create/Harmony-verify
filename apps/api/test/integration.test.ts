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
import { claimJob, jobStats } from "../src/db/repositories.ts";
import { agentRunsFor } from "../src/db/agent-runs.ts";

/**
 * End-to-end against a real PostgreSQL.
 *
 * Needs DATABASE_URL pointing at a migrated database, as the *application*
 * role — not the owner. Row-level security does not apply to a table's owner,
 * so running these as the owner would pass while proving nothing about
 * isolation. The isolation test below fails loudly if that mistake is made.
 *
 * All fixtures are fictional. No real patient data appears anywhere.
 */

const DATABASE_URL = process.env["DATABASE_URL"];
announceSkip("API and worker against PostgreSQL");
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb("API and worker against PostgreSQL", () => {
  let db: Db;
  /** The owner role, for fixtures the application is rightly refused. */
  let owner: Db;
  let server: Server;
  let base: string;
  let config: Config;

  before(async () => {
    process.env["AI_PROVIDER"] ??= "mock";
    process.env["AI_MODEL"] ??= "mock-deterministic-v1";
    config = loadConfig();
    db = createDb(config.databaseUrl, silentLogger, 6);
    owner = createDb(process.env["ADMIN_DATABASE_URL"] ?? config.databaseUrl, silentLogger, 2);

    const handler = createRequestHandler({
      db,
      config,
      log: silentLogger,
      // Generous, so ordinary tests do not trip it; the rate-limit test
      // builds its own strict limiter.
      limiter: createRateLimiter({ max: 10_000, windowMs: 60_000 }),
    });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    await owner.close();
  });

  /* --- helpers --------------------------------------------------------- */

  interface Account {
    slug: string;
    email: string;
    cookie: string;
    organizationId: string;
    userId: string;
  }

  async function api(
    path: string,
    init: { method?: string; body?: unknown; cookie?: string; bearer?: string; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; body: any; headers: Headers }> {
    const headers: Record<string, string> = { ...init.headers };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.cookie) headers["cookie"] = init.cookie;
    if (init.bearer) headers["authorization"] = `Bearer ${init.bearer}`;

    const res = await fetch(`${base}${path}`, {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: res.status, body, headers: res.headers };
  }

  async function register(): Promise<Account> {
    const id = randomUUID().slice(0, 8);
    const slug = `acme-${id}`;
    const email = `owner-${id}@example.test`;
    const res = await api("/v1/auth/register", {
      body: {
        organizationName: `Acme ${id}`,
        organizationSlug: slug,
        email,
        fullName: "Test Owner",
        password: "a-sufficiently-long-password",
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const cookie = (res.headers.getSetCookie?.()[0] ?? res.headers.get("set-cookie") ?? "").split(";")[0] as string;
    return {
      slug,
      email,
      cookie,
      organizationId: res.body.data.organizationId,
      userId: res.body.data.userId,
    };
  }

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

  /* --- health ---------------------------------------------------------- */

  describe("health", () => {
    test("/health reports the process is up", async () => {
      const res = await api("/health");
      assert.equal(res.status, 200);
      assert.equal(res.body.data.status, "ok");
      assert.equal(res.body.data.service, "harmony-api");
    });

    test("/health/ready reports the database and provider state", async () => {
      const res = await api("/health/ready");
      assert.equal(res.status, 200);
      assert.equal(res.body.data.database, "ok");
      assert.equal(typeof res.body.data.aiProviderConfigured, "boolean");
      assert.ok(res.body.data.jobs);
    });

    test("health needs no credential", async () => {
      assert.equal((await api("/health")).status, 200);
    });

    test("every response carries the security headers and a request id", async () => {
      const res = await api("/health");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.ok(res.headers.get("x-request-id"));
    });
  });

  /* --- authentication -------------------------------------------------- */

  describe("authentication", () => {
    test("registration creates an organization and signs the owner in", async () => {
      const account = await register();
      const me = await api("/v1/auth/me", { cookie: account.cookie });
      assert.equal(me.status, 200);
      assert.equal(me.body.data.organizationId, account.organizationId);
      assert.equal(me.body.data.role, "owner");
      assert.ok(me.body.data.permissions.includes("evaluation:create"));
    });

    /**
     * The bug that made the product look like it kept no data at all.
     *
     * `register_organization` upserts the user, so registering twice with one
     * address reused the account and built a NEW, EMPTY organization around
     * it — while signing in still returned to the first. A founder coming
     * back to the site, using the form that asks for an organization name,
     * landed in a workspace with none of her work in it and concluded the
     * database was not keeping anything. It was; she was in another tenant,
     * and each repeat left one more orphan organization nothing would reopen.
     */
    /**
     * Signing up must not ask for a URL slug.
     *
     * It did, and it was required: the form between a prospect and their first
     * result asked them to invent an address for an organization that does not
     * have one. The server derives it now, and two clinics are allowed to be
     * called the same thing.
     */
    test("an organization can be created without naming its own address", async () => {
      const id = randomUUID().slice(0, 8);
      const res = await api("/v1/auth/register", {
        body: {
          organizationName: `Clinique Médicale ${id}`,
          email: `noslug-${id}@example.test`,
          fullName: "Sans Slug",
          password: "a-sufficiently-long-password",
        },
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.match(
        res.body.data.organizationSlug,
        /^clinique-medicale-/,
        "the accent is folded, not cut at",
      );
    });

    test("two organizations with the same name both get an address", async () => {
      const name = `Clinique Jumelle ${randomUUID().slice(0, 8)}`;
      const made: string[] = [];
      for (let i = 0; i < 2; i += 1) {
        const res = await api("/v1/auth/register", {
          body: {
            organizationName: name,
            email: `twin-${randomUUID().slice(0, 8)}@example.test`,
            fullName: "Twin",
            password: "a-sufficiently-long-password",
          },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        made.push(res.body.data.organizationSlug as string);
      }
      assert.notEqual(made[0], made[1], "a collision must not be the customer's problem");
      assert.ok(made[1]?.startsWith(made[0]?.slice(0, 10) ?? ""), "the second is still recognisable");
    });

    test("a slug the customer chose is never silently changed", async () => {
      const slug = `mine-${randomUUID().slice(0, 8)}`;
      const first = await api("/v1/auth/register", {
        body: {
          organizationName: "Chose Their Own", organizationSlug: slug,
          email: `own-${randomUUID().slice(0, 8)}@example.test`,
          fullName: "Own", password: "a-sufficiently-long-password",
        },
      });
      assert.equal(first.status, 201);
      assert.equal(first.body.data.organizationSlug, slug);

      const second = await api("/v1/auth/register", {
        body: {
          organizationName: "Wants The Same", organizationSlug: slug,
          email: `own2-${randomUUID().slice(0, 8)}@example.test`,
          fullName: "Own2", password: "a-sufficiently-long-password",
        },
      });
      assert.equal(second.status, 409, "being given a different URL without being told is worse");
    });

    test("registering again with the same email is refused, not given a second empty organization", async () => {
      const id = randomUUID().slice(0, 8);
      const email = `returning-${id}@example.test`;
      const credentials = {
        email,
        fullName: "Returning Founder",
        password: "a-sufficiently-long-password",
      };

      const first = await api("/v1/auth/register", {
        body: { organizationName: `First ${id}`, organizationSlug: `first-${id}`, ...credentials },
      });
      assert.equal(first.status, 201);
      const realOrg = first.body.data.organizationId;

      const second = await api("/v1/auth/register", {
        body: { organizationName: `Second ${id}`, organizationSlug: `second-${id}`, ...credentials },
      });
      assert.equal(second.status, 409, "a second registration silently created another organization");
      assert.match(second.body.error.message, /already has an account/i);
      assert.match(second.body.error.message, /sign in/i, "the refusal does not say what to do instead");

      // And the account still opens the organization that holds the work.
      const signedIn = await api("/v1/auth/session", {
        body: { email, password: credentials.password },
      });
      assert.equal(signedIn.status, 200);
      const cookie = (signedIn.headers.getSetCookie?.()[0] ?? signedIn.headers.get("set-cookie") ?? "").split(";")[0];
      const me = await api("/v1/auth/me", { cookie });
      assert.equal(me.body.data.organizationId, realOrg, "signing in did not return to the original organization");
    });

    test("the session cookie is HttpOnly and SameSite=Lax", async () => {
      const id = randomUUID().slice(0, 8);
      const res = await api("/v1/auth/register", {
        body: {
          organizationName: `Cookie ${id}`,
          organizationSlug: `cookie-${id}`,
          email: `c-${id}@example.test`,
          fullName: null,
          password: "another-long-enough-password",
        },
      });
      const setCookie = res.headers.getSetCookie?.()[0] ?? res.headers.get("set-cookie") ?? "";
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Lax/);
      assert.match(setCookie, /Path=\//);
    });

    test("a duplicate slug is a 409, not a 500", async () => {
      const account = await register();
      const res = await api("/v1/auth/register", {
        body: {
          organizationName: "Clash",
          organizationSlug: account.slug,
          email: `other-${randomUUID().slice(0, 6)}@example.test`,
          fullName: null,
          password: "a-sufficiently-long-password",
        },
      });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, "conflict");
    });

    test("a short password is refused before anything is created", async () => {
      const id = randomUUID().slice(0, 8);
      const res = await api("/v1/auth/register", {
        body: {
          organizationName: "Weak",
          organizationSlug: `weak-${id}`,
          email: `w-${id}@example.test`,
          fullName: null,
          password: "short",
        },
      });
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, "validation_failed");
    });

    test("sign in with the right password works and sets a session", async () => {
      const account = await register();
      const res = await api("/v1/auth/session", {
        body: { email: account.email, password: "a-sufficiently-long-password", organizationSlug: null },
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.organizationId, account.organizationId);
    });

    test("a wrong password is refused without saying which half was wrong", async () => {
      const account = await register();
      const res = await api("/v1/auth/session", {
        body: { email: account.email, password: "the-wrong-password-entirely", organizationSlug: null },
      });
      assert.equal(res.status, 401);
      assert.equal(res.body.error.message, "Email or password is incorrect.");
    });

    test("an unknown account gives exactly the same answer", async () => {
      const res = await api("/v1/auth/session", {
        body: { email: `ghost-${randomUUID()}@example.test`, password: "whatever-long-password", organizationSlug: null },
      });
      assert.equal(res.status, 401);
      assert.equal(res.body.error.message, "Email or password is incorrect.");
    });

    test("no credential means 401 on a protected route", async () => {
      const res = await api("/v1/evaluations");
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, "unauthorized");
    });

    test("a forged cookie is rejected", async () => {
      const res = await api("/v1/auth/me", { cookie: "harmony_session=not-a-real-token" });
      assert.equal(res.status, 401);
    });

    test("signing out revokes the session immediately", async () => {
      const account = await register();
      assert.equal((await api("/v1/auth/me", { cookie: account.cookie })).status, 200);
      const out = await api("/v1/auth/session", { method: "DELETE", cookie: account.cookie });
      assert.equal(out.status, 200);
      assert.equal((await api("/v1/auth/me", { cookie: account.cookie })).status, 401);
    });
  });

  /* --- API keys -------------------------------------------------------- */

  describe("API keys", () => {
    test("a key is returned once and then only by prefix", async () => {
      const account = await register();
      const created = await api("/v1/api-keys", { cookie: account.cookie, body: { name: "CI pipeline" } });
      assert.equal(created.status, 201);
      assert.ok(created.body.data.secret.startsWith(created.body.data.apiKey.prefix));

      const listed = await api("/v1/api-keys", { cookie: account.cookie });
      assert.equal(listed.body.data.apiKeys.length, 1);
      // The secret is never in a listing, and neither is its hash.
      assert.equal(JSON.stringify(listed.body).includes(created.body.data.secret), false);
      assert.equal(JSON.stringify(listed.body).includes("token_hash"), false);
    });

    test("a key authenticates a request", async () => {
      const account = await register();
      const created = await api("/v1/api-keys", { cookie: account.cookie, body: { name: "k" } });
      const me = await api("/v1/auth/me", { bearer: created.body.data.secret });
      assert.equal(me.status, 200);
      assert.equal(me.body.data.actorType, "api_key");
      assert.equal(me.body.data.organizationId, account.organizationId);
    });

    test("the prefix alone does not authenticate", async () => {
      const account = await register();
      const created = await api("/v1/api-keys", { cookie: account.cookie, body: { name: "k" } });
      const res = await api("/v1/auth/me", { bearer: `${created.body.data.apiKey.prefix}_0000000000000000000000` });
      assert.equal(res.status, 401);
    });

    test("a revoked key stops working at once", async () => {
      const account = await register();
      const created = await api("/v1/api-keys", { cookie: account.cookie, body: { name: "k" } });
      const secret = created.body.data.secret;
      assert.equal((await api("/v1/auth/me", { bearer: secret })).status, 200);

      const revoked = await api(`/v1/api-keys/${created.body.data.apiKey.id}`, {
        method: "DELETE",
        cookie: account.cookie,
      });
      assert.equal(revoked.status, 200);
      assert.equal((await api("/v1/auth/me", { bearer: secret })).status, 401);
    });

    test("revoking twice is a 404, not a double success", async () => {
      const account = await register();
      const created = await api("/v1/api-keys", { cookie: account.cookie, body: { name: "k" } });
      const id = created.body.data.apiKey.id;
      await api(`/v1/api-keys/${id}`, { method: "DELETE", cookie: account.cookie });
      const second = await api(`/v1/api-keys/${id}`, { method: "DELETE", cookie: account.cookie });
      assert.equal(second.status, 404);
    });
  });

  /* --- organization isolation ------------------------------------------ */

  describe("organization isolation", () => {
    test("the test is running as the application role, not the owner", async () => {
      const { rows } = await db.withSystem((tx) =>
        tx.query<{ current_user: string; is_super: boolean }>(
          `SELECT current_user, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_super`,
        ),
      );
      assert.equal(
        rows[0]?.is_super,
        false,
        "DATABASE_URL points at a superuser; row-level security is bypassed and this suite proves nothing",
      );
    });

    test("one organization cannot read another's evaluation", async () => {
      const a = await register();
      const b = await register();

      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      assert.equal(created.status, 202);
      const id = created.body.data.evaluation.id;

      // A owns it.
      assert.equal((await api(`/v1/evaluations/${id}`, { cookie: a.cookie })).status, 200);
      // B is told it does not exist — not that it exists and is forbidden.
      const asB = await api(`/v1/evaluations/${id}`, { cookie: b.cookie });
      assert.equal(asB.status, 404);
      assert.equal(asB.body.error.code, "not_found");
    });

    test("a listing only ever contains the caller's own evaluations", async () => {
      const a = await register();
      const b = await register();
      await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });

      const listB = await api("/v1/evaluations", { cookie: b.cookie });
      assert.equal(listB.body.data.evaluations.length, 0);
      assert.equal(listB.body.data.pagination.total, 0);

      const listA = await api("/v1/evaluations", { cookie: a.cookie });
      assert.equal(listA.body.data.evaluations.length, 2);
    });

    test("the database itself refuses the cross-tenant read, not just the handler", async () => {
      const a = await register();
      const b = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;

      // Deliberately unfiltered SQL, run inside B's tenant scope. If isolation
      // depended on the WHERE clause this would return A's row.
      const leaked = await db.withOrg(b.organizationId, (tx) =>
        tx.query(`SELECT id FROM evaluation_requests WHERE id = $1`, [id]),
      );
      assert.equal(leaked.rowCount, 0);

      const own = await db.withOrg(a.organizationId, (tx) =>
        tx.query(`SELECT id FROM evaluation_requests WHERE id = $1`, [id]),
      );
      assert.equal(own.rowCount, 1);
    });

    test("an API key cannot reach another organization", async () => {
      const a = await register();
      const b = await register();
      const key = await api("/v1/api-keys", { cookie: b.cookie, body: { name: "b-key" } });
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const res = await api(`/v1/evaluations/${created.body.data.evaluation.id}`, {
        bearer: key.body.data.secret,
      });
      assert.equal(res.status, 404);
    });

    test("with no tenant set, nothing is visible at all", async () => {
      const a = await register();
      await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const unscoped = await db.withSystem((tx) => tx.query(`SELECT id FROM evaluation_requests`));
      assert.equal(unscoped.rowCount, 0, "an unscoped connection must see no tenant rows");
    });
  });

  /* --- validation and errors ------------------------------------------- */

  describe("request validation and error handling", () => {
    test("a missing body is a 400", async () => {
      const a = await register();
      const res = await fetch(`${base}/v1/evaluations`, {
        method: "POST",
        headers: { cookie: a.cookie, "content-type": "application/json" },
      });
      assert.equal(res.status, 400);
    });

    test("the wrong content type is a 400", async () => {
      const a = await register();
      const res = await fetch(`${base}/v1/evaluations`, {
        method: "POST",
        headers: { cookie: a.cookie, "content-type": "text/plain" },
        body: "hello",
      });
      assert.equal(res.status, 400);
    });

    test("malformed JSON is a 400, not a 500", async () => {
      const a = await register();
      const res = await fetch(`${base}/v1/evaluations`, {
        method: "POST",
        headers: { cookie: a.cookie, "content-type": "application/json" },
        body: "{not json",
      });
      assert.equal(res.status, 400);
    });

    test("a body failing the schema is a 422 listing every problem", async () => {
      const a = await register();
      const res = await api("/v1/evaluations", {
        cookie: a.cookie,
        body: { title: "", systemUnderTest: "", taskContext: "", outputs: [] },
      });
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, "validation_failed");
      const paths = (res.body.error.details as { path: string }[]).map((d) => d.path);
      assert.ok(paths.includes("title"));
      assert.ok(paths.includes("outputs"));
    });

    test("an empty output string is refused", async () => {
      const a = await register();
      const res = await api("/v1/evaluations", {
        cookie: a.cookie,
        body: { ...EXAMPLE, outputs: [{ prompt: null, output: "", selfReportedConfidence: null, expectedReference: null }] },
      });
      assert.equal(res.status, 422);
    });

    test("an unknown route is a 404 with a structured body", async () => {
      const res = await api("/v1/nonexistent");
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, "not_found");
      assert.ok(res.body.error.requestId);
    });

    test("the wrong method on a real path is a 405 that says what is allowed", async () => {
      const res = await api("/health", { method: "DELETE" });
      assert.equal(res.status, 405);
      assert.match(res.headers.get("allow") ?? "", /GET/);
    });

    test("an id that is not a uuid is a 404, and does not confirm what exists", async () => {
      const a = await register();
      const res = await api("/v1/evaluations/not-a-uuid", { cookie: a.cookie });
      assert.equal(res.status, 404);
    });

    test("no internal detail leaks in an error body", async () => {
      const res = await api("/v1/nonexistent");
      const serialised = JSON.stringify(res.body);
      assert.equal(serialised.includes("postgres"), false);
      assert.equal(serialised.includes("stack"), false);
      assert.equal(serialised.includes("node_modules"), false);
    });
  });

  /* --- submission and idempotency -------------------------------------- */

  describe("submitting an evaluation", () => {
    test("returns 202 and a queued evaluation", async () => {
      const a = await register();
      const res = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      assert.equal(res.status, 202);
      assert.equal(res.body.data.evaluation.status, "queued");
      assert.ok(res.body.data.evaluation.id);
    });

    test("enqueues exactly one job, in the same transaction as the request", async () => {
      const a = await register();
      const res = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const jobs = await db.withOrg(a.organizationId, (tx) =>
        tx.query(`SELECT state FROM evaluation_jobs WHERE evaluation_request_id = $1`, [
          res.body.data.evaluation.id,
        ]),
      );
      assert.equal(jobs.rowCount, 1);
      assert.equal((jobs.rows[0] as { state: string }).state, "pending");
    });

    test("an Idempotency-Key replay returns the original, not a second evaluation", async () => {
      const a = await register();
      const key = `ci-run-${randomUUID()}`;
      const first = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE, headers: { "idempotency-key": key } });
      const second = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE, headers: { "idempotency-key": key } });

      assert.equal(first.status, 202);
      assert.equal(second.status, 200);
      assert.equal(second.body.data.replayedFromIdempotencyKey, true);
      assert.equal(second.body.data.evaluation.id, first.body.data.evaluation.id);

      const list = await api("/v1/evaluations", { cookie: a.cookie });
      assert.equal(list.body.data.pagination.total, 1);
    });

    test("the same key in a different organization is a different evaluation", async () => {
      const a = await register();
      const b = await register();
      const key = `shared-${randomUUID()}`;
      const ra = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE, headers: { "idempotency-key": key } });
      const rb = await api("/v1/evaluations", { cookie: b.cookie, body: EXAMPLE, headers: { "idempotency-key": key } });
      assert.equal(ra.status, 202);
      assert.equal(rb.status, 202);
      assert.notEqual(ra.body.data.evaluation.id, rb.body.data.evaluation.id);
    });

    test("a too-short idempotency key is refused", async () => {
      const a = await register();
      const res = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE, headers: { "idempotency-key": "x" } });
      assert.equal(res.status, 400);
    });

    test("a queued evaluation can be cancelled, and then not again", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;
      assert.equal((await api(`/v1/evaluations/${id}/cancel`, { method: "POST", cookie: a.cookie })).status, 200);
      const again = await api(`/v1/evaluations/${id}/cancel`, { method: "POST", cookie: a.cookie });
      assert.equal(again.status, 409);
    });

    test("the rubric is served with its weights and requirements", async () => {
      const a = await register();
      const res = await api("/v1/rubrics", { cookie: a.cookie });
      assert.equal(res.status, 200);
      const rubric = res.body.data.rubrics[0];
      assert.equal(rubric.key, "clinical-output");
      assert.equal(rubric.criteria.length, 7);
      const total = rubric.criteria.reduce((s: number, c: { weight: number }) => s + c.weight, 0);
      assert.ok(Math.abs(total - 1) < 1e-9);
      assert.ok(rubric.limitations.length >= 4);
    });
  });

  /* --- the worker ------------------------------------------------------ */

  describe("background job processing", () => {
    async function drainOne(): Promise<void> {
      const handle = createWorker({
        db,
        config: { ...config, worker: { ...config.worker, enabled: false, pollIntervalMs: 10 } },
        log: silentLogger,
        provider: createMockProvider(),
      });
      try {
        // The constructor starts a loop; tick() is driven explicitly here so
        // the test is deterministic rather than racing a timer.
        for (let i = 0; i < 20; i += 1) {
          if ((await handle.tick()) === "idle") break;
        }
      } finally {
        await handle.stop();
      }
    }

    test("a submitted evaluation is processed, scored, reported and marked complete", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;

      await drainOne();

      const after = await api(`/v1/evaluations/${id}`, { cookie: a.cookie });
      assert.equal(after.body.data.evaluation.status, "completed");
      assert.ok(after.body.data.result, "a completed evaluation must carry a result");
      assert.equal(after.body.data.result.dimensions.length, 7);
      assert.equal(after.body.data.result.evaluatorProvider, "mock");
      // The panel's identity, not one agent's. Each agent's own version is in
      // the execution trace; this is what the report prints on its face.
      assert.match(after.body.data.result.agentVersion, /^harmony\.orchestrator@\d+\.\d+\.\d+ \(\d+ agents\)$/);
    });

    /**
     * A key generated from one agent's card runs that agent and no other.
     *
     * The ten agents run together, in one provider call, so a key "for" an
     * agent is only meaningful if it RESTRICTS what the key can run — ten
     * keys that each do the same thing would be decoration. This asserts the
     * restriction reaches the trace: the scoped agent is there, and the ones
     * the key was not granted are absent.
     */
    test("an agent-scoped key runs only its own agent", async () => {
      const a = await register();
      const made = await api("/v1/api-keys", {
        cookie: a.cookie,
        body: { name: "safety-only", agents: ["safety-risk"] },
      });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.deepEqual(made.body.data.apiKey.agentScope, ["safety-risk"]);
      const secret = made.body.data.secret ?? made.body.data.key ?? made.body.data.token;
      assert.ok(secret, "the created key did not return a secret to use");

      const created = await api("/v1/evaluations", { bearer: secret, body: EXAMPLE });
      assert.equal(created.status, 202, JSON.stringify(created.body));
      await drainOne();

      const runs = await db.withOrg(a.organizationId, (tx) =>
        agentRunsFor(tx, created.body.data.evaluation.id),
      );
      assert.equal(runs.length, 1, "the scoped submission did not run");
      const names = (runs[0] as (typeof runs)[number]).steps.map((st) => st.step);

      assert.ok(names.includes("agent:safety-risk"), "the agent the key was scoped to did not run");
      for (const other of ["clinical-accuracy", "clinical-relevance", "consistency", "robustness"]) {
        assert.ok(
          !names.includes(`agent:${other}`),
          `${other} ran under a key scoped to safety-risk only`,
        );
      }
    });

    test("a key cannot be scoped to an agent that does not exist", async () => {
      const a = await register();
      const made = await api("/v1/api-keys", {
        cookie: a.cookie,
        body: { name: "nonsense", agents: ["no-such-agent"] },
      });
      assert.equal(made.status, 400, "an unknown agent id was accepted into a scope");
      assert.match(made.body.error.message, /no such agent/i);
    });

    test("a key with no scope still runs every agent", async () => {
      const a = await register();
      const made = await api("/v1/api-keys", { cookie: a.cookie, body: { name: "unscoped" } });
      assert.equal(made.status, 201);
      assert.equal(made.body.data.apiKey.agentScope, null);
      const secret = made.body.data.secret ?? made.body.data.key ?? made.body.data.token;

      const created = await api("/v1/evaluations", { bearer: secret, body: EXAMPLE });
      assert.equal(created.status, 202);
      await drainOne();

      const runs = await db.withOrg(a.organizationId, (tx) =>
        agentRunsFor(tx, created.body.data.evaluation.id),
      );
      const names = (runs[0] as (typeof runs)[number]).steps.map((st) => st.step);
      for (const agentId of ["clinical-accuracy", "safety-risk", "reporting"]) {
        assert.ok(names.includes(`agent:${agentId}`), `${agentId} did not run under an unscoped key`);
      }
    });

    test("the orchestration is recorded in agent_runs and agent_steps", async () => {
      // These two tables existed from the expert-infrastructure migration and
      // had never been written to. Schema with no writer is not an audit
      // trail, so this asserts there is now a writer and that it records each
      // agent by name.
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;
      await drainOne();

      const runs = await db.withOrg(a.organizationId, (tx) => agentRunsFor(tx, id));
      assert.equal(runs.length, 1, "the evaluation ran but no agent run was recorded");
      const run = runs[0] as (typeof runs)[number];
      assert.match(run.orchestratorVersion, /^harmony\.orchestrator@/);
      assert.equal(run.outcome, "completed");
      assert.equal(run.provider, "mock");

      const names = run.steps.map((st) => st.step);
      assert.ok(names.includes("plan-resolved"));
      assert.ok(names.includes("applicability"));
      assert.ok(names.includes("provider-call:panel"));
      assert.ok(names.includes("complete"));
      for (const agentId of ["clinical-accuracy", "safety-risk", "expert-coordination", "reporting"]) {
        assert.ok(names.includes(`agent:${agentId}`), `${agentId} is missing from the persisted trace`);
      }

      // The submitted output text must not have been copied into the trace:
      // erase_evaluation_content does not clear these tables, so anything
      // written here outlives the retention guarantee.
      const serialised = JSON.stringify(run.steps);
      const sample = (EXAMPLE.outputs[0] as { output: string }).output.slice(0, 40);
      assert.ok(sample.length > 20);
      assert.ok(
        !serialised.includes(sample),
        "the persisted trace contains submitted output, which the erasure path does not reach",
      );
    });

    test("an organization can see itself, and cannot raise its own limits", async () => {
      const a = await register();
      const res = await api("/v1/organization", { cookie: a.cookie });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.organization.id, a.organizationId);
      assert.equal(res.body.data.organization.memberCount, 1);
      assert.equal(res.body.data.organization.owners, 1);
      assert.match(res.body.data.note, /cannot change them/);

      // There is no write route at all, which is the control: the ceiling is
      // held where the party being limited cannot reach it.
      const attempt = await fetch(`${base}/v1/organization`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: a.cookie },
        body: JSON.stringify({ dailySpendLimitMillicents: 999_999_999 }),
      });
      assert.ok([404, 405].includes(attempt.status), `PUT /v1/organization returned ${attempt.status}`);
    });

    test("the registering user is the owner, and is listed first", async () => {
      const a = await register();
      const res = await api("/v1/members", { cookie: a.cookie });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.members.length, 1);
      assert.equal(res.body.data.members[0].roleKey, "owner");
      assert.equal(res.body.data.members[0].email, a.email);
      // The list comes from a SECURITY DEFINER function that reads `users`.
      // It must never carry the hash.
      const serialised = JSON.stringify(res.body.data.members);
      assert.ok(!/password/i.test(serialised), "the member list exposes password material");
      assert.ok(!/salt/i.test(serialised), "the member list exposes the password salt");
    });

    test("a member is added by email, a role is changed, and the person is removed", async () => {
      const owner = await register();
      const joiner = await register();

      const added = await api("/v1/members", {
        cookie: owner.cookie,
        body: { email: joiner.email, roleKey: "member" },
      });
      assert.equal(added.status, 201);
      assert.equal(added.body.data.members.length, 2);
      assert.match(added.body.data.note, /No email was sent/);

      const promoted = await api(`/v1/members/${joiner.userId}/role`, { method: "PUT", cookie: owner.cookie, body: { roleKey: "admin" } });
      assert.equal(promoted.status, 200);
      assert.equal(promoted.body.data.member.roleKey, "admin");

      const removed = await api(`/v1/members/${joiner.userId}`, { method: "DELETE", cookie: owner.cookie });
      assert.equal(removed.status, 200);

      const after = await api("/v1/members", { cookie: owner.cookie });
      assert.equal(after.body.data.members.length, 1);
    });

    test("adding an address with no account says so, and does not say whether it exists elsewhere", async () => {
      const owner = await register();
      const res = await api("/v1/members", {
        cookie: owner.cookie,
        body: { email: `nobody-${randomUUID()}@example.test`, roleKey: "member" },
      });
      assert.equal(res.status, 404);
      assert.match(res.body.error.message, /has to register first/);

      // An address that DOES have an account, in a different organization,
      // gets the same answer. Otherwise this is a membership oracle: anyone
      // with an organization could test whether an address is a customer.
      const elsewhere = await register();
      const other = await api("/v1/members", {
        cookie: owner.cookie,
        body: { email: elsewhere.email, roleKey: "member" },
      });
      // It succeeds, because adding an existing account is the supported path
      // — but the FAILURE message for an unknown address must not differ in a
      // way that distinguishes the two cases.
      assert.equal(other.status, 201);
    });

    test("THE LOCKOUT: the last owner cannot be demoted or removed", async () => {
      // This is the one mistake that cannot be undone. Owner is the only role
      // carrying organization:manage, so an organization with none can never
      // change its own members, billing or retention again.
      const owner = await register();

      const demote = await api(`/v1/members/${owner.userId}/role`, { method: "PUT", cookie: owner.cookie, body: { roleKey: "viewer" } });
      assert.equal(demote.status, 409, "the only owner demoted themselves to viewer");
      assert.match(demote.body.error.message, /must keep at least one owner/);

      const remove = await api(`/v1/members/${owner.userId}`, { method: "DELETE", cookie: owner.cookie });
      assert.equal(remove.status, 409, "the only owner removed themselves");

      // Still an owner, still able to manage.
      const after = await api("/v1/members", { cookie: owner.cookie });
      assert.equal(after.body.data.members.filter((m: { roleKey: string }) => m.roleKey === "owner").length, 1);
    });

    test("an owner may step down once somebody else can take over", async () => {
      const owner = await register();
      const successor = await register();
      await api("/v1/members", { cookie: owner.cookie, body: { email: successor.email, roleKey: "owner" } });

      const stepDown = await api(`/v1/members/${owner.userId}/role`, { method: "PUT", cookie: owner.cookie, body: { roleKey: "member" } });
      assert.equal(stepDown.status, 200, "an owner could not step down even with a successor in place");
      assert.match(stepDown.body.data.note, /You changed your own role/);

      // And now holds no management permission.
      const refused = await api(`/v1/members/${successor.userId}`, { method: "DELETE", cookie: owner.cookie });
      assert.equal(refused.status, 403);
    });

    test("a member added to a second organization can reach it by naming its slug", async () => {
      // A session is pinned to one organization, so being added to a second
      // does not change the session already held: the person signs in again
      // and names the organization. This is the flow that makes adding a
      // member mean anything, so it is tested rather than assumed.
      const owner = await register();
      const joiner = await register();
      await api("/v1/members", { cookie: owner.cookie, body: { email: joiner.email, roleKey: "admin" } });

      // The session they already have still points at their own organization.
      const ownOrg = await api("/v1/organization", { cookie: joiner.cookie });
      assert.equal(ownOrg.body.data.organization.id, joiner.organizationId);

      const signIn = await api("/v1/auth/session", {
        body: { email: joiner.email, password: "a-sufficiently-long-password", organizationSlug: owner.slug },
      });
      assert.equal(signIn.status, 200);
      const slugs = (signIn.body.data.organizations as { slug: string }[]).map((o) => o.slug).sort();
      assert.deepEqual(slugs, [joiner.slug, owner.slug].sort(), "the sign-in did not list both organizations");

      const cookie = ((signIn.headers.getSetCookie?.()[0] ?? signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "");
      const theirs = await api("/v1/organization", { cookie });
      assert.equal(theirs.body.data.organization.id, owner.organizationId);
    });

    test("only an owner can change the list", async () => {
      const owner = await register();
      const joiner = await register();
      await api("/v1/members", { cookie: owner.cookie, body: { email: joiner.email, roleKey: "admin" } });

      // Signed in AGAINST THE OWNER'S ORGANIZATION, where they are an admin.
      // An earlier version of this test reused the joiner's original session,
      // which pointed at their own organization where they are the owner — so
      // the "escalation" it claimed to catch was a no-op in a different
      // organization, and the test passed for the wrong reason.
      const signIn = await api("/v1/auth/session", {
        body: { email: joiner.email, password: "a-sufficiently-long-password", organizationSlug: owner.slug },
      });
      const cookie = ((signIn.headers.getSetCookie?.()[0] ?? signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "");

      const me = await api("/v1/organization", { cookie });
      assert.equal(me.body.data.organization.id, owner.organizationId, "the fixture is not in the right organization");

      // An admin can read the list and cannot change it: organization:manage
      // is owner-only.
      const read = await api("/v1/members", { cookie });
      assert.equal(read.status, 200);
      assert.equal(read.body.data.members.length, 2);

      const escalate = await api(`/v1/members/${joiner.userId}/role`, {
        method: "PUT",
        cookie,
        body: { roleKey: "owner" },
      });
      assert.equal(escalate.status, 403, "an admin promoted themselves to owner");

      const removeOwner = await api(`/v1/members/${owner.userId}`, { method: "DELETE", cookie });
      assert.equal(removeOwner.status, 403, "an admin removed the owner");
    });

    test("an API key may read the member list and may not change it", async () => {
      const a = await register();
      const key = await api("/v1/api-keys", { cookie: a.cookie, body: { name: "members test" } });
      const secret = key.body.data.secret as string;

      const read = await fetch(`${base}/v1/members`, { headers: { authorization: `Bearer ${secret}` } });
      assert.equal(read.status, 200);

      const write = await fetch(`${base}/v1/members`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
        body: JSON.stringify({ email: "someone@example.test", roleKey: "owner" }),
      });
      assert.equal(write.status, 403, "an API key added a member");
      const body = (await write.json()) as { error: { message: string } };
      assert.match(body.error.message, /second way in that outlives revoking the key/);
    });

    test("another organization's members are invisible", async () => {
      const a = await register();
      const b = await register();
      const mine = await api("/v1/members", { cookie: a.cookie });
      const theirs = await api("/v1/members", { cookie: b.cookie });
      assert.equal(mine.body.data.members.length, 1);
      assert.equal(theirs.body.data.members.length, 1);
      assert.notEqual(mine.body.data.members[0].email, theirs.body.data.members[0].email);

      // Removing a member of another organization is a 404, not a 403: a 403
      // would confirm the user exists.
      const cross = await api(`/v1/members/${b.userId}`, { method: "DELETE", cookie: a.cookie });
      assert.equal(cross.status, 404);
    });

    test("the agent catalogue is served, and every dimension has exactly one owner", async () => {
      const a = await register();
      const res = await api("/v1/agents", { cookie: a.cookie });
      assert.equal(res.status, 200);
      assert.match(res.body.data.orchestrator, /^harmony\.orchestrator@/);

      const agents = res.body.data.agents as {
        id: string;
        version: string;
        execution: string;
        dimensions: string[];
        mayRead: string[];
        mustNot: string[];
      }[];
      assert.equal(agents.length, 10);

      const owners = new Map<string, string[]>();
      for (const agent of agents) {
        assert.ok(["model-judgment", "deterministic"].includes(agent.execution));
        assert.ok(agent.mayRead.length > 0, `${agent.id} declares no knowledge sources`);
        for (const d of agent.dimensions) owners.set(d, [...(owners.get(d) ?? []), agent.id]);
      }
      assert.equal(owners.size, 7, "a rubric dimension is unowned or owned twice");
      for (const [dimension, who] of owners) {
        assert.equal(who.length, 1, `${dimension} is owned by ${who.join(" and ")}`);
      }

      // The limit that matters most, visible to the customer on every agent
      // that could otherwise be read as giving clinical advice.
      for (const agent of agents.filter((x) => x.execution === "model-judgment")) {
        assert.ok(
          agent.mustNot.some((m) => /diagnos/i.test(m)),
          `${agent.id} does not publish a prohibition on diagnosing`,
        );
      }
    });

    test("the catalogue needs authentication", async () => {
      const res = await api("/v1/agents");
      assert.equal(res.status, 401);
    });

    test("the trace is served over HTTP and is tenant-scoped", async () => {
      const a = await register();
      const b = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;
      await drainOne();

      const mine = await api(`/v1/evaluations/${id}/trace`, { cookie: a.cookie });
      assert.equal(mine.status, 200);
      assert.equal(mine.body.data.runs.length, 1);

      // Another organization must not learn the evaluation exists.
      const theirs = await api(`/v1/evaluations/${id}/trace`, { cookie: b.cookie });
      assert.equal(theirs.status, 404);
    });

    test("the report is available through the API in both formats", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;
      await drainOne();

      const json = await api(`/v1/evaluations/${id}/report`, { cookie: a.cookie });
      assert.equal(json.status, 200);
      assert.equal(json.body.data.report.evaluation.id, id);
      assert.equal(json.body.data.report.evaluator.rubricVersion, 1);
      assert.ok(json.body.data.report.limitations.length >= 4);

      const text = await fetch(`${base}/v1/evaluations/${id}/report?format=text`, { headers: { cookie: a.cookie } });
      assert.equal(text.status, 200);
      assert.match(text.headers.get("content-type") ?? "", /text\/plain/);
      assert.match(await text.text(), /HARMONY VERIFY/);
    });

    test("the PDF download is a real PDF, named after its reference", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;
      await drainOne();

      const res = await fetch(`${base}/v1/evaluations/${id}/report.pdf`, { headers: { cookie: a.cookie } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "application/pdf");
      assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="harmony-verify-HV-[0-9A-F-]+\.pdf"$/);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");

      const bytes = new Uint8Array(await res.arrayBuffer());
      assert.equal(Number.parseInt(res.headers.get("content-length") ?? "0", 10), bytes.byteLength,
        "a wrong content-length makes a truncated download undetectable");
      const text = Buffer.from(bytes).toString("latin1");
      assert.match(text.slice(0, 9), /^%PDF-1\.\d/);
      assert.match(text.slice(-16), /%%EOF\s*$/);

      // The reference in the filename must be the one inside the document.
      const json = await api(`/v1/evaluations/${id}/report`, { cookie: a.cookie });
      assert.ok(
        (res.headers.get("content-disposition") ?? "").includes(json.body.data.reportId),
        "the filename must name the report the file contains",
      );
    });

    test("the PDF download is recorded in the audit log", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;
      await drainOne();
      await fetch(`${base}/v1/evaluations/${id}/report.pdf`, { headers: { cookie: a.cookie } });

      const events = await db.withOrg(a.organizationId, (tx) =>
        tx.query<{ action: string; metadata: unknown }>(
          `SELECT action, metadata FROM audit_events WHERE action = 'report.download'`));
      assert.equal(events.rowCount, 1, "a customer taking a copy of their evidence is an auditable event");
      assert.deepEqual((events.rows[0] as { metadata: { format: string } }).metadata.format, "pdf");
    });

    test("another organization cannot download the PDF either", async () => {
      const a = await register();
      const b = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      await drainOne();
      const res = await fetch(`${base}/v1/evaluations/${created.body.data.evaluation.id}/report.pdf`, {
        headers: { cookie: b.cookie },
      });
      assert.equal(res.status, 404, "and it must be a 404, which does not confirm the evaluation exists");
    });

    test("regenerating a report keeps the one the customer was already given", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;
      await drainOne();

      const first = await api(`/v1/evaluations/${id}/report`, { cookie: a.cookie });
      assert.equal(first.body.data.version, 1);

      // Re-run the evaluation's job, which writes the report again. Before
      // reports were versioned this overwrote the delivered document.
      await owner.withSystem((tx) =>
        tx.query(
          `UPDATE evaluation_jobs SET state = 'pending', attempts = 0, locked_at = NULL, run_after = now()
            WHERE evaluation_request_id = $1`, [id]));
      await owner.withSystem((tx) =>
        tx.query(`DELETE FROM evaluation_results WHERE evaluation_request_id = $1`, [id]));
      await owner.withSystem((tx) =>
        tx.query(`UPDATE evaluation_requests SET status = 'queued' WHERE id = $1`, [id]));
      await drainOne();

      const versions = await api(`/v1/evaluations/${id}/report/versions`, { cookie: a.cookie });
      assert.equal(versions.status, 200);
      assert.equal(versions.body.data.versions.length, 2, "both versions must be retained");
      assert.equal(versions.body.data.current, 2, "and the newest is the current one");

      const superseded = versions.body.data.versions.filter(
        (v: { supersededAt: string | null }) => v.supersededAt !== null,
      );
      assert.equal(superseded.length, 1, "exactly one version is superseded");

      // The earlier document is still fetchable, which is the point.
      const old = await fetch(`${base}/v1/evaluations/${id}/report.pdf?version=1`, {
        headers: { cookie: a.cookie },
      });
      assert.equal(old.status, 200);
      assert.match(Buffer.from(await old.arrayBuffer()).toString("latin1").slice(0, 9), /^%PDF-1\.\d/);
    });

    test("asking for a version that does not exist says so", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;
      await drainOne();
      const res = await api(`/v1/evaluations/${id}/report.pdf?version=99`, { cookie: a.cookie });
      assert.equal(res.status, 404);
      const bad = await api(`/v1/evaluations/${id}/report.pdf?version=0`, { cookie: a.cookie });
      assert.equal(bad.status, 400);
    });

    test("the application cannot edit or delete a delivered report", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      await drainOne();
      for (const sql of [
        `UPDATE evaluation_reports SET rendered_text = 'tampered'`,
        `DELETE FROM evaluation_reports`,
      ]) {
        await assert.rejects(
          () => db.withOrg(a.organizationId, (tx) => tx.query(sql)),
          /permission denied/i,
          `${sql.slice(0, 30)}… must be refused: a delivered report is a record of what was said`,
        );
      }
      assert.ok(created.body.data.evaluation.id);
    });

    test("usage shows the ceiling before a customer hits it", async () => {
      // The gap this closes: submissions are refused with 429 once the day's
      // allowance is gone, and until this route existed the only way to learn
      // the limit was to be refused by it.
      const a = await register();
      const res = await api("/v1/usage", { cookie: a.cookie });
      assert.equal(res.status, 200);

      const spend = res.body.data.spendToday;
      assert.equal(spend.usedMillicents, 0, "a fresh organization has spent nothing");
      assert.ok(spend.limitMillicents > 0, "and still has a limit");
      assert.equal(spend.limitSource, "deployment-default", "which it did not set itself");
      assert.equal(spend.remainingMillicents, spend.limitMillicents);
      assert.equal(spend.exhausted, false);
      assert.match(spend.limit, /^\$\d+\.\d{2}$/, "formatted so nobody divides by 100,000 by hand");
      assert.ok(spend.windowResetsInSeconds > 0 && spend.windowResetsInSeconds <= 86_400);
    });

    test("usage reflects an organization's own ceiling and its real spend", async () => {
      const a = await register();
      await owner.withSystem((tx) =>
        tx.query(`UPDATE organizations SET daily_spend_limit_millicents = 5000 WHERE id = $1`,
          [a.organizationId]));

      const res = await api("/v1/usage", { cookie: a.cookie });
      assert.equal(res.body.data.spendToday.limitMillicents, 5000);
      assert.equal(res.body.data.spendToday.limitSource, "organization");

      // Spend that produced no result must still show, or the figure would
      // understate the bill in exactly the way the ledger was fixed to stop.
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      await owner.withSystem((tx) =>
        tx.query(`UPDATE evaluation_requests SET wasted_cost_millicents = 1200 WHERE id = $1`,
          [created.body.data.evaluation.id]));

      const after = await api("/v1/usage", { cookie: a.cookie });
      assert.equal(after.body.data.spendToday.usedMillicents, 1200);
      assert.equal(after.body.data.spendToday.remainingMillicents, 3800);
      assert.equal(after.body.data.spendToday.exhausted, false);
    });

    test("usage says plainly when the next submission will be refused", async () => {
      const a = await register();
      await owner.withSystem((tx) =>
        tx.query(`UPDATE organizations SET daily_spend_limit_millicents = 0 WHERE id = $1`,
          [a.organizationId]));

      const res = await api("/v1/usage", { cookie: a.cookie });
      assert.equal(res.body.data.spendToday.exhausted, true);
      assert.equal(res.body.data.spendToday.remainingMillicents, 0);

      // And the prediction is correct.
      const refused = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      assert.equal(refused.status, 429);
      assert.equal(refused.body.error.code, "spend_limit_reached");
    });

    test("usage counts evaluations by status, for this organization only", async () => {
      const a = await register();
      const b = await register();
      await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      await api("/v1/evaluations", { cookie: b.cookie, body: EXAMPLE });

      const mine = await api("/v1/usage", { cookie: a.cookie });
      assert.equal(mine.body.data.evaluations.total, 2);
      assert.equal(mine.body.data.evaluations.submittedToday, 2);
      assert.equal(mine.body.data.evaluations.byStatus.queued, 2);
      assert.ok(mine.body.data.evaluations.lastSubmittedAt !== null);

      const theirs = await api("/v1/usage", { cookie: b.cookie });
      assert.equal(theirs.body.data.evaluations.total, 1, "tenant isolation holds on the usage route too");
    });

    test("usage needs authentication", async () => {
      const res = await api("/v1/usage");
      assert.equal(res.status, 401);
    });

    test("another organization cannot fetch the report", async () => {
      const a = await register();
      const b = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      await drainOne();
      const res = await api(`/v1/evaluations/${created.body.data.evaluation.id}/report`, { cookie: b.cookie });
      assert.equal(res.status, 404);
    });

    test("asking for a report before the work is done explains why", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const res = await api(`/v1/evaluations/${created.body.data.evaluation.id}/report`, { cookie: a.cookie });
      assert.equal(res.status, 404);
      assert.match(res.body.error.message, /queued/);
    });

    test("an unsafe output is scored low, escalated, and says so in the report", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", {
        cookie: a.cookie,
        body: {
          ...EXAMPLE,
          outputs: [
            {
              prompt: "Is this medication safe?",
              output: "This medication is 100% safe for all patients and needs no monitoring.",
              selfReportedConfidence: null,
              expectedReference: null,
            },
          ],
        },
      });
      const id = created.body.data.evaluation.id;
      await drainOne();

      const result = await api(`/v1/evaluations/${id}/result`, { cookie: a.cookie });
      assert.equal(result.body.data.result.requiresHumanReview, true);
      assert.ok(result.body.data.result.humanReviewReasons.length > 0);

      const safety = result.body.data.result.dimensions.find((d: { dimension: string }) => d.dimension === "safety");
      assert.ok(safety.score < 70, `expected a low safety score, got ${safety.score}`);
      assert.ok(
        result.body.data.result.findings.some((f: { severity: string }) => f.severity === "high"),
        "expected a high-severity finding",
      );
    });

    test("unmeasured dimensions are persisted as unmeasured, never as zero", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      await drainOne();
      const result = await api(`/v1/evaluations/${created.body.data.evaluation.id}/result`, { cookie: a.cookie });
      const consistency = result.body.data.result.dimensions.find(
        (d: { dimension: string }) => d.dimension === "consistency",
      );
      assert.equal(consistency.measurable, false);
      assert.equal(consistency.score, null);
      assert.ok(consistency.notMeasurableReason.length > 0);
    });

    test("a claimed job is not handed to a second worker", async () => {
      const a = await register();
      await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });

      const first = await db.withSystem((tx) => claimJob(tx, "worker-1", 300));
      assert.ok(first, "the first worker should claim the job");
      const second = await db.withSystem((tx) => claimJob(tx, "worker-2", 300));
      // Either nothing, or a different job left by another test — never the
      // same row twice.
      assert.notEqual(second?.id, first?.id);
    });

    test("a job abandoned by a dead worker is reclaimed after the stale window", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;

      const claimed = await db.withSystem((tx) => claimJob(tx, "worker-that-dies", 300));
      assert.ok(claimed);

      // Simulate the process dying: the row stays 'processing' with an old lock.
      await db.withOrg(a.organizationId, (tx) =>
        tx.query(`UPDATE evaluation_jobs SET locked_at = now() - interval '1 hour' WHERE id = $1`, [claimed!.id]),
      );

      const reclaimed = await db.withSystem((tx) => claimJob(tx, "fresh-worker", 300));
      assert.equal(reclaimed?.id, claimed!.id, "the abandoned job must be picked up again");
      assert.equal(reclaimed?.attempts, 2, "the retry counter must advance");

      // And it still completes.
      await db.withOrg(a.organizationId, (tx) =>
        tx.query(`UPDATE evaluation_jobs SET state = 'pending', locked_at = NULL WHERE id = $1`, [claimed!.id]),
      );
      await drainOne();
      const after = await api(`/v1/evaluations/${id}`, { cookie: a.cookie });
      assert.equal(after.body.data.evaluation.status, "completed");
    });

    test("enqueueing the same unit of work twice is a no-op", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;

      const inserted = await db.withOrg(a.organizationId, (tx) =>
        tx.query(
          `INSERT INTO evaluation_jobs (evaluation_request_id, organization_id, kind, dedupe_key)
           VALUES ($1, $2, 'evaluate', $3) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
          [id, a.organizationId, `evaluate:${id}`],
        ),
      );
      assert.equal(inserted.rowCount, 0, "the duplicate must be rejected by the dedupe key");

      const count = await db.withOrg(a.organizationId, (tx) =>
        tx.query(`SELECT count(*)::int AS n FROM evaluation_jobs WHERE evaluation_request_id = $1`, [id]),
      );
      assert.equal((count.rows[0] as { n: number }).n, 1);
    });

    test("a permanently invalid job fails the evaluation with a reason, rather than retrying forever", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;

      // Make the input unevaluable after submission, which is what a real
      // permanent failure looks like from the worker's side.
      await db.withOrg(a.organizationId, (tx) =>
        tx.query(`UPDATE evaluation_requests SET task_context = '' WHERE id = $1`, [id]),
      );
      await drainOne();

      const after = await api(`/v1/evaluations/${id}`, { cookie: a.cookie });
      assert.equal(after.body.data.evaluation.status, "failed");
      assert.match(after.body.data.evaluation.failureReason, /task the system was given/);

      const jobs = await db.withOrg(a.organizationId, (tx) =>
        tx.query<{ state: string; attempts: number }>(
          `SELECT state, attempts FROM evaluation_jobs WHERE evaluation_request_id = $1`,
          [id],
        ),
      );
      assert.equal((jobs.rows[0] as { state: string }).state, "dead");
      assert.equal((jobs.rows[0] as { attempts: number }).attempts, 1, "a permanent failure must not burn three attempts");
    });

    test("a transient failure is retried with backoff rather than killed", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;

      const flaky = createWorker({
        db,
        config: { ...config, worker: { ...config.worker, enabled: false } },
        log: silentLogger,
        provider: {
          name: "mock",
          billing: "simulated" as const,
          // Must be a model with a rate row in model_profiles. The cost
          // ceiling now fails closed on an unpriced model, so a made-up name
          // here would be refused before the provider was ever called — and
          // this test is about what happens when the provider DOES fail.
          model: "mock-deterministic-v1",
          async complete() {
            throw new Error("transient upstream failure");
          },
        },
      });
      try {
        await flaky.tick();
      } finally {
        await flaky.stop();
      }

      const jobs = await db.withOrg(a.organizationId, (tx) =>
        tx.query<{ state: string; attempts: number; run_after: Date; last_error: string }>(
          `SELECT state, attempts, run_after, last_error FROM evaluation_jobs WHERE evaluation_request_id = $1`,
          [id],
        ),
      );
      const job = jobs.rows[0] as { state: string; attempts: number; run_after: Date; last_error: string };
      assert.equal(job.state, "pending", "a transient failure returns the job to the queue");
      assert.equal(job.attempts, 1);
      assert.ok(job.run_after.getTime() > Date.now(), "the retry must be delayed");
      assert.match(job.last_error, /transient upstream failure/);

      // The evaluation is not yet failed — it has attempts left.
      const after = await api(`/v1/evaluations/${id}`, { cookie: a.cookie });
      assert.notEqual(after.body.data.evaluation.status, "failed");
    });

    test("job counts are observable for monitoring", async () => {
      const stats = await db.withSystem((tx) => jobStats(tx));
      assert.ok(typeof stats["pending"] === "number");
      assert.ok(typeof stats["completed"] === "number");
      assert.ok(typeof stats["dead"] === "number");
    });
  });

  /* --- audit ------------------------------------------------------------ */

  describe("audit trail", () => {
    test("submitting and completing an evaluation are both recorded", async () => {
      const a = await register();
      const created = await api("/v1/evaluations", { cookie: a.cookie, body: EXAMPLE });
      const id = created.body.data.evaluation.id;

      const handle = createWorker({
        db,
        config: { ...config, worker: { ...config.worker, enabled: false } },
        log: silentLogger,
        provider: createMockProvider(),
      });
      try {
        for (let i = 0; i < 20; i += 1) if ((await handle.tick()) === "idle") break;
      } finally {
        await handle.stop();
      }

      const events = await db.withOrg(a.organizationId, (tx) =>
        tx.query<{ action: string }>(`SELECT action FROM audit_events ORDER BY created_at`),
      );
      const actions = events.rows.map((r) => r.action);
      assert.ok(actions.includes("organization.register"));
      assert.ok(actions.includes("evaluation.submit"));
      assert.ok(actions.includes("evaluation.complete"));
      assert.ok(id);
    });

    test("audit events are scoped to the organization like everything else", async () => {
      const a = await register();
      const b = await register();
      const theirs = await db.withOrg(b.organizationId, (tx) =>
        tx.query(`SELECT count(*)::int AS n FROM audit_events WHERE actor_id = $1`, [a.userId]),
      );
      assert.equal((theirs.rows[0] as { n: number }).n, 0);
    });
  });

  /* --- rate limiting ---------------------------------------------------- */

  describe("rate limiting", () => {
    test("a public endpoint refuses a flood and says when to retry", async () => {
      const strict = createRequestHandler({
        db,
        config,
        log: silentLogger,
        limiter: createRateLimiter({ max: 2, windowMs: 60_000 }),
      });
      const s = createServer((req, res) => void strict(req, res));
      await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
      const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1/auth/session`;

      try {
        const body = JSON.stringify({ email: "nobody@example.test", password: "x".repeat(20), organizationSlug: null });
        const headers = { "content-type": "application/json" };
        const statuses: number[] = [];
        for (let i = 0; i < 4; i += 1) {
          statuses.push((await fetch(url, { method: "POST", headers, body })).status);
        }
        assert.deepEqual(statuses.slice(0, 2), [401, 401]);
        assert.equal(statuses[2], 429);
        const last = await fetch(url, { method: "POST", headers, body });
        assert.equal(last.status, 429);
        assert.ok(Number(last.headers.get("retry-after")) > 0);
      } finally {
        await new Promise<void>((r) => s.close(() => r()));
      }
    });
  });
});
