import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { announceSkip } from "./needs-database.ts";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { clientAddress } from "../src/http/client-address.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { createRequestHandler } from "../src/http/server.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";
import { silentLogger } from "../src/lib/log.ts";

/**
 * M4 and M7 — the two findings that blocked a deployment.
 *
 * Both are about something that is correct on a laptop and wrong in
 * production, which is the hardest kind of bug to keep fixed: nothing in a
 * normal test run exercises the condition.
 */

/* ======================================================= M4 ========== */

describe("M4 — the caller's address behind a proxy", () => {
  /** A request object with just enough of one for the function under test. */
  const req = (socket: string | undefined, forwarded?: string | string[]): IncomingMessage =>
    ({
      socket: { remoteAddress: socket },
      headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded },
    }) as unknown as IncomingMessage;

  test("the original defect: with no proxy handling every caller shares one bucket", () => {
    // Behind a load balancer the socket address is the balancer's, identical
    // for everyone. This is what the old code keyed on.
    const balancer = "10.0.0.7";
    const a = clientAddress(req(balancer, "203.0.113.1"), { trustedProxyHops: 0 });
    const b = clientAddress(req(balancer, "203.0.113.2"), { trustedProxyHops: 0 });
    assert.equal(a, b, "with hops 0 they still share, which is correct when nothing is in front");

    // With the deployment told the truth, they separate.
    const a1 = clientAddress(req(balancer, "203.0.113.1"), { trustedProxyHops: 1 });
    const b1 = clientAddress(req(balancer, "203.0.113.2"), { trustedProxyHops: 1 });
    assert.notEqual(a1, b1, "one noisy client must not lock out everyone else");
    assert.equal(a1, "203.0.113.1");
  });

  test("a caller cannot choose their own bucket by forging the header", () => {
    // The attack the naive fix enables. A client sends a header; the proxy
    // appends what it actually saw. Trusting the leftmost entry would let
    // this caller mint a fresh bucket per request — unlimited, rather than
    // merely coarse.
    const forged = "1.1.1.1, 2.2.2.2, 3.3.3.3";
    const real = "198.51.100.9";
    const seen = clientAddress(req(real, `${forged}, ${real}`), { trustedProxyHops: 1 });
    assert.equal(seen, real, "only the entry our own proxy wrote may be believed");

    // And a thousand different forgeries all land in the same bucket.
    const keys = new Set(
      Array.from({ length: 50 }, (_, i) =>
        clientAddress(req(real, `${i}.${i}.${i}.${i}, ${real}`), { trustedProxyHops: 1 })),
    );
    assert.equal(keys.size, 1, "a caller must not be able to mint buckets");
  });

  test("hops counts from the right, one proxy at a time", () => {
    const chain = "203.0.113.1, 10.0.0.1, 10.0.0.2";
    assert.equal(clientAddress(req("10.0.0.3", chain), { trustedProxyHops: 1 }), "10.0.0.2");
    assert.equal(clientAddress(req("10.0.0.3", chain), { trustedProxyHops: 2 }), "10.0.0.1");
    assert.equal(clientAddress(req("10.0.0.3", chain), { trustedProxyHops: 3 }), "203.0.113.1");
  });

  test("too many hops falls back to the socket rather than reading past the list", () => {
    // Configured for more proxies than are actually there. The safe
    // direction: it must not wrap round to an entry the caller wrote.
    const seen = clientAddress(req("10.0.0.3", "1.1.1.1, 10.0.0.2"), { trustedProxyHops: 9 });
    assert.equal(seen, "10.0.0.3");
  });

  test("a missing or empty header falls back to the socket", () => {
    assert.equal(clientAddress(req("10.0.0.3"), { trustedProxyHops: 1 }), "10.0.0.3");
    assert.equal(clientAddress(req("10.0.0.3", ""), { trustedProxyHops: 1 }), "10.0.0.3");
    assert.equal(clientAddress(req("10.0.0.3", "  ,  "), { trustedProxyHops: 1 }), "10.0.0.3");
  });

  test("junk in the header cannot become a rate-limit key", () => {
    // Otherwise a caller writes arbitrary text and gets a bucket per string,
    // and the log line carries whatever they chose.
    for (const junk of ["not-an-address", "<script>", "a".repeat(200), "'; DROP TABLE", "unknown"]) {
      assert.equal(
        clientAddress(req("10.0.0.3", `${junk}`), { trustedProxyHops: 1 }),
        "10.0.0.3",
        `"${junk.slice(0, 20)}" must not become a key`,
      );
    }
  });

  test("ports and bracketed IPv6 are normalised, so one caller is one bucket", () => {
    // A proxy that appends a port would otherwise give the same client a new
    // bucket per connection.
    assert.equal(clientAddress(req("x", "203.0.113.4:51000"), { trustedProxyHops: 1 }), "203.0.113.4");
    assert.equal(clientAddress(req("x", "[2001:db8::1]:443"), { trustedProxyHops: 1 }), "2001:db8::1");
    assert.equal(clientAddress(req("x", "2001:DB8::1"), { trustedProxyHops: 1 }), "2001:db8::1");
  });

  test("a repeated header is joined rather than ignored", () => {
    assert.equal(
      clientAddress(req("x", ["203.0.113.1", "10.0.0.2"]), { trustedProxyHops: 1 }),
      "10.0.0.2",
    );
  });

  test("the default is zero hops, which is the only safe default", () => {
    // `loadConfig` insists on a DATABASE_URL, and this assertion is about a
    // rate-limit default that never touches a database. Without the
    // placeholder the test THREW rather than skipping wherever the
    // environment was absent — which is how it came to fail under turbo while
    // the suite's genuinely database-backed tests merely skipped.
    const had = Object.hasOwn(process.env, "DATABASE_URL");
    process.env["DATABASE_URL"] ??= "postgres://unused:unused@127.0.0.1:1/unused";
    try {
      assert.equal(loadConfig().rateLimit.trustedProxyHops, 0,
        "a header the caller writes is a header the caller can forge; trust it only when told to");
    } finally {
      if (!had) delete process.env["DATABASE_URL"];
    }
  });
});

/* ===================================== M4, through the real server === */

const DATABASE_URL = process.env["DATABASE_URL"];
announceSkip("M4 through the running server");
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb("M4 — through the running server", () => {
  let db: Db;
  let server: Server;
  let base: string;

  before(async () => {
    process.env["AI_PROVIDER"] ??= "mock";
    const config: Config = { ...loadConfig(), rateLimit: { max: 3, windowMs: 60_000, trustedProxyHops: 1 } };
    db = createDb(config.databaseUrl, silentLogger, 4);
    const handler = createRequestHandler({
      db, config, log: silentLogger,
      limiter: createRateLimiter({ max: config.rateLimit.max, windowMs: config.rateLimit.windowMs }),
    });
    server = createServer((q, s) => void handler(q, s));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await db.close();
  });

  const attempt = (forwardedClient: string) =>
    fetch(`${base}/v1/auth/session`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // One proxy in front. A proxy appends the address of the peer it
        // received from — the client — so with a single hop the header the
        // server sees is just that address. Writing the loopback address on
        // the end here would be simulating a second proxy, which is what my
        // first attempt at this fixture did: both callers then resolved to
        // 127.0.0.1 and the test failed for the wrong reason.
        "x-forwarded-for": forwardedClient,
      },
      body: JSON.stringify({ email: `nobody-${randomUUID()}@example.test`, password: "wrong-password-here" }),
    });

  test("one client exhausting the limit does not lock out another", async () => {
    const noisy = "203.0.113.50";
    let noisyLimited = false;
    for (let i = 0; i < 8; i += 1) {
      const res = await attempt(noisy);
      if (res.status === 429) { noisyLimited = true; break; }
    }
    assert.ok(noisyLimited, "the noisy client must hit the limit");

    // A different client, same socket address, must still be served.
    const quiet = await attempt("203.0.113.51");
    assert.notEqual(quiet.status, 429,
      "behind a proxy every caller shared one bucket, and this was the consequence");
    assert.equal(quiet.status, 401, "it is refused for the right reason: a wrong password");
  });
});

/* ======================================================= M7 ========== */

describeDb("M7 — row-level security is forced", () => {
  let owner: Db;
  before(() => {
    owner = createDb(process.env["ADMIN_DATABASE_URL"] ?? loadConfig().databaseUrl, silentLogger, 2);
  });
  after(async () => { await owner.close(); });

  test("every table with a policy also forces it", async () => {
    const { rows } = await owner.withSystem((tx) =>
      tx.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r'
            AND c.relrowsecurity AND NOT c.relforcerowsecurity`));
    assert.deepEqual(rows.map((r) => r.relname), [],
      "a policy that does not apply to the owner is not applied to a misconfigured deployment");
  });

  /**
   * The check that was missing, and the reason this exists.
   *
   * The suite already asserted that every table WITH a policy forces it. It
   * never asserted that every table that NEEDS one has one. Those are
   * different questions, and only the second catches the dangerous case: a
   * new table carrying `organization_id` that nobody remembered to protect.
   *
   * An audit of this repository reported RLS on "6 of 35 tables" by grepping
   * for literal `ALTER TABLE ... ENABLE ROW LEVEL SECURITY`. Migration 002
   * enables it inside a DO loop with EXECUTE format(), so the grep missed
   * every dynamically-generated statement and understated the truth by a
   * factor of four. The lesson is the point of this test: ask the database,
   * never the SQL text.
   */
  test("every table keyed on an organization has a forced policy", async () => {
    const { rows } = await owner.withSystem((tx) =>
      tx.query<{ relname: string; enabled: boolean; forced: boolean; policies: string }>(
        `SELECT c.relname,
                c.relrowsecurity      AS enabled,
                c.relforcerowsecurity AS forced,
                (SELECT count(*) FROM pg_policies p
                  WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r'
            AND EXISTS (SELECT 1 FROM information_schema.columns col
                         WHERE col.table_schema = 'public'
                           AND col.table_name = c.relname
                           AND col.column_name = 'organization_id')
          ORDER BY c.relname`));

    assert.ok(rows.length >= 15, `expected the tenant tables; found ${rows.length}`);

    const unprotected = rows.filter(
      (r) => !r.enabled || !r.forced || Number(r.policies) === 0,
    );
    assert.deepEqual(
      unprotected.map((r) => r.relname), [],
      "a table carrying organization_id with no forced policy is a cross-tenant read " +
        "waiting for one missing WHERE clause",
    );
  });

  /**
   * The tables deliberately left global, named rather than inferred.
   *
   * Without this, a new tenant table that keys on something other than
   * `organization_id` — a `tenant_id`, an `account_id` — would pass the check
   * above by not matching it. Listing the exceptions means adding a table
   * without RLS is a decision somebody writes down, not an omission.
   */
  test("the tables without row security are the ones meant to be global or closed", async () => {
    // Two different reasons a table may have no policy, and conflating them
    // would hide the dangerous case. GLOBAL means every tenant may read it.
    // CLOSED means the application role cannot touch it at all and the only
    // way in is a definer function. A tenant table belongs in neither list.
    const EXPECTED_GLOBAL = [
      // Reference data, identical for every customer. The application has
      // INSERT, UPDATE and DELETE revoked on the first three.
      "permissions", "role_permissions", "roles",
      "model_profiles", "rubrics", "rubric_versions",
      // Platform-owned calibration data, not any customer's.
      "dataset_approvals", "dataset_items", "datasets",
      // Reviewers belong to the platform and work across customers.
      "expert_credentials", "experts",
      // A user may belong to several organizations, so the user row is not
      // tenant-scoped. Membership is, and organization_memberships is forced.
      "users",
      // Infrastructure.
      "schema_migrations",
      // Migration 028 — the certification catalogue. Programmes and modules
      // are published course structure, the same for everyone who enrols.
      "certification_programmes", "certification_modules",
      // Migration 028 — CLOSED, not global. The application role has no
      // access to any of these; a learner's attempts, answers and
      // credentials are personal records, and `assessment_questions` holds
      // the answer key, which is the integrity of the assessment itself.
      // The preflight asserts their closure separately.
      "assessment_questions", "assessment_attempts", "assessment_answers",
      "credentials", "credential_revocations", "credential_verifications",
      // Migration 029 — the product catalogue and what it has cost. GLOBAL:
      // every customer is quoted the same price from the same row, so there is
      // nothing tenant-scoped to isolate. The application role has INSERT,
      // UPDATE and DELETE revoked on both; a price change goes through
      // set_product_price, which refuses a caller who is not a platform
      // administrator.
      "billing_products", "billing_price_history",
      // Migration 029 — CLOSED, not global. This is the list of who may change
      // every price in the product, which is to say the list of whose account
      // is worth compromising. No route needs to read it: the check runs
      // through harmony_is_platform_admin(), a definer function that answers
      // yes or no about one user and never enumerates.
      "platform_administrators",
    ].sort();

    const { rows } = await owner.withSystem((tx) =>
      tx.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
          ORDER BY c.relname`));

    assert.deepEqual(
      rows.map((r) => r.relname), EXPECTED_GLOBAL,
      "a table here is readable by every tenant. If you added it on purpose, add it to " +
        "EXPECTED_GLOBAL and say why. If you did not, it needs a policy.",
    );
  });

  test("every privileged function is owned by the role that exists for it", async () => {
    // Ownership is the enforcement now, not only a list in a README. A
    // definer function left owned by the table owner silently stops working
    // under FORCE; one owned by harmony_definer is a door, and the set of
    // doors is exactly this role's functions.
    const { rows } = await owner.withSystem((tx) =>
      tx.query<{ proname: string; owner: string }>(
        `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.prosecdef
          ORDER BY p.proname`));
    assert.ok(rows.length >= 19, `expected the full set of doors; found ${rows.length}`);
    const strays = rows.filter((r) => r.owner !== "harmony_definer");
    assert.deepEqual(strays.map((r) => r.proname), []);
  });

  test("the privileged role cannot sign in", async () => {
    const { rows } = await owner.withSystem((tx) =>
      tx.query<{ login: boolean; bypass: boolean }>(
        `SELECT rolcanlogin AS login, rolbypassrls AS bypass FROM pg_roles WHERE rolname = 'harmony_definer'`));
    const role = rows[0] as { login: boolean; bypass: boolean };
    assert.equal(role.login, false, "it exists to own functions, not to be connected as");
    assert.equal(role.bypass, true, "and it must bypass, or every cross-tenant function breaks");
  });

  test("the application role still cannot bypass", async () => {
    const { rows } = await owner.withSystem((tx) =>
      tx.query<{ bypass: boolean; superuser: boolean }>(
        `SELECT rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles WHERE rolname = 'harmony_app'`));
    const role = rows[0] as { bypass: boolean; superuser: boolean };
    assert.equal(role.bypass, false);
    assert.equal(role.superuser, false);
  });

  test("the limit of the protection is recorded, not glossed over", async () => {
    // A superuser bypasses RLS whether or not it is forced. In a deployment
    // whose owner is a superuser this migration changes nothing observable,
    // which is exactly why the runbook requires an ordinary owner and the
    // preflight checks for one.
    const { rows } = await owner.withSystem((tx) =>
      tx.query<{ comment: string | null }>(
        `SELECT obj_description('public'::regnamespace, 'pg_namespace') AS comment`));
    const comment = (rows[0] as { comment: string | null }).comment ?? "";
    assert.match(comment, /superuser still bypasses/i);
    assert.match(comment, /owner role must not be one/i);
  });
});

describe("one pooled client, one query at a time", () => {
  /**
   * `pg` lets a client queue overlapping queries and warns that it will stop
   * in pg@9. Inside `withOrg` every query shares one client in one
   * transaction, so a `Promise.all` over transaction-scoped reads is not
   * concurrency — it is several queries pg serialises for you while warning
   * that the next major version will throw instead.
   *
   * There was one such site, in the evaluation read path. It was found by
   * reading a deprecation warning in real output, not by any test. This keeps
   * it from coming back.
   */
  test("no route, job or repository awaits Promise.all over transaction queries", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const roots = ["src/http/routes", "src/db", "src/jobs", "src/agents"];
    const offenders: string[] = [];

    for (const root of roots) {
      let entries: string[];
      try {
        entries = await readdir(new URL(`../${root}`, import.meta.url));
      } catch {
        continue;
      }
      for (const name of entries.filter((n) => n.endsWith(".ts"))) {
        const text = await readFile(new URL(`../${root}/${name}`, import.meta.url), "utf8");
        // Promise.all whose contents mention a transaction handle.
        // Deliberately crude: a false positive costs a line of rewriting, a
        // false negative costs a runtime error on the next pg upgrade.
        const re = /Promise\.all\(\s*\[[^\]]*\b(?:tx|client)\b[^\]]*\]/gs;
        for (const m of text.matchAll(re)) {
          offenders.push(`${root}/${name}: ${m[0].replace(/\s+/g, " ").slice(0, 90)}`);
        }
      }
    }

    assert.deepEqual(
      offenders,
      [],
      `these run several queries on one pooled client at once; await them in order instead:\n${offenders.join("\n")}`,
    );
  });
});

describe("the test runner cannot silently stop running the tests", () => {
  /**
   * `turbo` strips the environment unless a task declares what it needs. With
   * nothing declared, every database-backed suite skipped itself and the root
   * `pnpm test` reported success having run 310 of 504 tests.
   *
   * `REQUIRE_DB_TESTS=1` was the first attempt at a guard and is not
   * sufficient on its own: it is an environment variable, so turbo strips it
   * too, and the guard meant to detect the stripping disappears along with
   * what it was guarding. It still catches a CI job that forgets to set
   * DATABASE_URL, which is worth having — but the stripping itself can only be
   * caught here, in a test that always runs and reads the config.
   */
  test("turbo.json passes the database environment to the test task", async () => {
    const { readFile } = await import("node:fs/promises");
    const raw = await readFile(new URL("../../../turbo.json", import.meta.url), "utf8");
    const turbo = JSON.parse(raw) as {
      tasks?: Record<string, { env?: string[] }>;
    };

    const declared = turbo.tasks?.["test"]?.env ?? [];
    for (const name of ["DATABASE_URL", "ADMIN_DATABASE_URL", "REQUIRE_DB_TESTS"]) {
      assert.ok(
        declared.includes(name),
        `turbo.json's test task does not declare ${name}, so turbo will strip it and every ` +
          `database-backed suite will skip itself while the run still reports success`,
      );
    }
  });

  test("turbo.json is valid for turbo, not merely valid JSON", async () => {
    // A `"//"` comment key parses as JSON and turbo rejects it outright, which
    // is how a turbo.json that passed a JSON.parse check still broke every
    // task in the repository.
    const { readFile } = await import("node:fs/promises");
    const raw = await readFile(new URL("../../../turbo.json", import.meta.url), "utf8");
    const turbo = JSON.parse(raw) as { tasks?: Record<string, Record<string, unknown>> };

    const allowed = new Set([
      "dependsOn", "outputs", "cache", "inputs", "persistent", "env",
      "passThroughEnv", "outputLogs", "interactive", "interruptible", "with",
    ]);
    for (const [task, body] of Object.entries(turbo.tasks ?? {})) {
      for (const key of Object.keys(body)) {
        assert.ok(allowed.has(key), `turbo.json task "${task}" has key "${key}", which turbo rejects`);
      }
    }
  });
});
