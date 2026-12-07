import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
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
    assert.equal(loadConfig().rateLimit.trustedProxyHops, 0,
      "a header the caller writes is a header the caller can forge; trust it only when told to");
  });
});

/* ===================================== M4, through the real server === */

const DATABASE_URL = process.env["DATABASE_URL"];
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
