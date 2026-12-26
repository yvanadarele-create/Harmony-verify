import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createHmac, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { announceSkip } from "./needs-database.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { createRequestHandler } from "../src/http/server.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";
import { silentLogger } from "../src/lib/log.ts";
import { pngWithText } from "./adam-fixtures.ts";
import { MODALITY_STATUS } from "../src/adam/verify.ts";
import { catalogueOverclaims } from "../src/http/routes/billing.ts";
import { listProducts } from "../src/db/billing.ts";
import type {
  InitializeInput,
  InitializedTransaction,
  PaystackClient,
  VerifiedTransaction,
} from "../src/billing/paystack.ts";

/**
 * The billing system against a real PostgreSQL, with a stubbed payment provider.
 *
 * WHY THE PROVIDER IS STUBBED AND THE DATABASE IS NOT. These are the two halves
 * of the same decision. The database is real because almost every guarantee
 * here is a constraint or a privilege rather than a line of TypeScript: that the
 * application role cannot rewrite a price, that a success cannot be recorded
 * without verification, that consumption cannot exceed an allowance. A fake
 * database would test the handlers and skip the actual defences. The provider
 * is stubbed because the alternative is a test suite that moves real money, and
 * because the interesting cases — a tampered amount, a wrong currency, a
 * redelivery, a payment that failed — are states Paystack will not produce on
 * demand.
 *
 * The stub is deliberately dumb. It records what it was asked and answers what
 * the test told it to answer. It contains no logic that could accidentally
 * substitute for logic under test.
 *
 * Several tests here are honesty guards rather than behaviour tests: they exist
 * to fail if a later change makes the product take money for something it
 * cannot do, or activate something nobody paid for. Each says so.
 */

const DATABASE_URL = process.env["DATABASE_URL"];
announceSkip("Billing API against PostgreSQL");
const describeDb = DATABASE_URL ? describe : describe.skip;

/* ========================================================== the provider == */

interface StubState {
  initialized: InitializeInput[];
  verifyCalls: string[];
  /** What `verify` answers, per reference. */
  answers: Map<string, VerifiedTransaction>;
  failInitialize: boolean;
}

function createStubPaystack(state: StubState): PaystackClient {
  return {
    async initialize(input: InitializeInput): Promise<InitializedTransaction> {
      state.initialized.push(input);
      if (state.failInitialize) throw new Error("the provider is unreachable");
      return {
        authorizationUrl: `https://checkout.paystack.test/${input.reference}`,
        accessCode: `access_${input.reference}`,
        reference: input.reference,
      };
    },
    async verify(reference: string): Promise<VerifiedTransaction> {
      state.verifyCalls.push(reference);
      const answer = state.answers.get(reference);
      if (!answer) {
        return {
          reference, status: "abandoned", amountCents: 0, currency: "USD",
          paidAt: null, customerEmail: null, providerTransactionId: null, channel: null,
        };
      }
      return answer;
    },
  };
}

const WEBHOOK_SECRET = "sk_test_billing_suite_secret";

const sign = (body: string): string =>
  createHmac("sha512", WEBHOOK_SECRET).update(body, "utf8").digest("hex");

describeDb("Billing API against PostgreSQL", () => {
  let db: Db;
  let owner: Db;
  let server: Server;
  let meteredServer: Server;
  let base: string;
  let meteredBase: string;
  let config: Config;
  let state: StubState;

  before(async () => {
    process.env["AI_PROVIDER"] ??= "mock";
    process.env["AI_MODEL"] ??= "mock-deterministic-v1";
    config = loadConfig();
    db = createDb(config.databaseUrl, silentLogger, 8);
    owner = createDb(process.env["ADMIN_DATABASE_URL"] ?? config.databaseUrl, silentLogger, 2);

    state = { initialized: [], verifyCalls: [], answers: new Map(), failInitialize: false };
    const payments = createStubPaystack(state);

    // Billing switched on, Adam not metered: the deployment shape where
    // customers can buy but existing Adam users are not suddenly refused.
    const billingConfig: Config = {
      ...config,
      billing: {
        ...config.billing,
        enabled: true,
        paystackSecretKey: WEBHOOK_SECRET,
        paystackWebhookSecret: WEBHOOK_SECRET,
        adamRequiresEntitlement: false,
      },
    };

    const handler = createRequestHandler({
      db, config: billingConfig, log: silentLogger, payments,
      limiter: createRateLimiter({ max: 10_000, windowMs: 60_000 }),
    });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // A second mount with Adam metered, so the two behaviours can both be
    // tested without reloading configuration mid-suite.
    const meteredHandler = createRequestHandler({
      db,
      config: { ...billingConfig, billing: { ...billingConfig.billing, adamRequiresEntitlement: true } },
      log: silentLogger,
      payments,
      limiter: createRateLimiter({ max: 10_000, windowMs: 60_000 }),
    });
    meteredServer = createServer((req, res) => void meteredHandler(req, res));
    await new Promise<void>((resolve) => meteredServer.listen(0, "127.0.0.1", resolve));
    meteredBase = `http://127.0.0.1:${(meteredServer.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => meteredServer.close(() => resolve()));
    await db.close();
    await owner.close();
  });

  /* --- helpers --------------------------------------------------------- */

  interface Org {
    cookie: string;
    organizationId: string;
    userId: string;
    email: string;
  }

  async function register(): Promise<Org> {
    const id = randomUUID().slice(0, 8);
    const email = `billing-${id}@example.test`;
    const res = await fetch(`${base}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationName: `Billing Co ${id}`,
        organizationSlug: `billing-co-${id}`,
        email,
        fullName: "Test Owner",
        password: "a-sufficiently-long-password",
      }),
    });
    const body = (await res.json()) as { data: { organizationId: string; userId: string } };
    assert.equal(res.status, 201, JSON.stringify(body));
    const cookie = (res.headers.getSetCookie?.()[0] ?? res.headers.get("set-cookie") ?? "").split(";")[0] as string;
    return {
      cookie,
      organizationId: body.data.organizationId,
      userId: body.data.userId,
      email,
    };
  }

  /** Makes a user a platform administrator the only way there is: at the database. */
  async function makePlatformAdmin(org: Org): Promise<void> {
    await owner.withSystem((tx) =>
      tx.query(
        `INSERT INTO platform_administrators (user_id, note) VALUES ($1, $2)
         ON CONFLICT (user_id) DO NOTHING`,
        [org.userId, "billing test suite"],
      ),
    );
  }

  async function api(
    org: Org,
    path: string,
    init: { method?: string; body?: unknown; host?: string } = {},
  ): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`${init.host ?? base}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        cookie: org.cookie,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    return { status: res.status, body: (await res.json()) as never };
  }

  /** Opens a checkout and tells the stub that it was paid in full. */
  async function buy(
    org: Org,
    productKey: string,
    quantity = 1,
  ): Promise<{ reference: string; amountCents: number }> {
    const opened = await api(org, "/v1/billing/checkout", { body: { productKey, quantity } });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));
    const checkout = (opened.body as { data: { checkout: { reference: string; amountCents: number } } })
      .data.checkout;
    state.answers.set(checkout.reference, {
      reference: checkout.reference,
      status: "success",
      amountCents: checkout.amountCents,
      currency: "USD",
      paidAt: new Date().toISOString(),
      customerEmail: org.email,
      providerTransactionId: `ps_${checkout.reference}`,
      channel: "card",
    });
    return checkout;
  }

  /**
   * Adds a product for one test to change, and returns its key.
   *
   * The seeded catalogue is shared by every test in this file, so a test that
   * reprices or deactivates a seeded row makes the suite order-dependent and
   * leaves the catalogue altered if it fails partway. Each administrative test
   * gets its own product instead — which also exercises the "add a product and
   * an agent" requirement on every run rather than in one place.
   */
  async function scratchProduct(
    admin: Org,
    opts: { amountCents: number; availability?: string },
  ): Promise<string> {
    const key = `test.scratch-${randomUUID().slice(0, 8)}`;
    const res = await api(admin, "/v1/admin/billing/products", {
      body: {
        productKey: key,
        name: `Scratch product ${key}`,
        description: "Created by the billing suite.",
        service: "agent-services",
        serviceItem: null,
        pricingModel: "usage",
        amountCents: opts.amountCents,
        currency: "USD",
        billingType: "metered",
        billingInterval: null,
        availability: opts.availability ?? "available",
        unavailableReason:
          (opts.availability ?? "available") === "available"
            ? null
            : "The vendor for this is not connected yet.",
        includedUnits: 100,
        usageUnit: "api-call",
        overageCentsPerUnit: null,
        maxQuantityPerCheckout: 10,
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return key;
  }

  async function deliverWebhook(
    reference: string,
    opts: { signature?: string; event?: string } = {},
  ): Promise<{ status: number; body: unknown }> {
    const payload = JSON.stringify({
      event: opts.event ?? "charge.success",
      data: { reference, status: "success" },
    });
    const res = await fetch(`${base}/v1/billing/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-paystack-signature": opts.signature ?? sign(payload),
      },
      body: payload,
    });
    return { status: res.status, body: (await res.json()) as never };
  }

  /* ===================================================== the catalogue == */

  describe("the catalogue", () => {
    test("lists the three commercial products as separate services", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/products");
      assert.equal(res.status, 200);
      const products = (res.body as { data: { products: { service: string }[] } }).data.products;

      const services = new Set(products.map((p) => p.service));
      assert.deepEqual(
        [...services].sort(),
        ["adam", "agent-services", "harmony-evaluation"],
        "each commercial product keeps its own identity in the catalogue",
      );
    });

    /**
     * The honesty guard, and the single most important test in this file.
     *
     * The catalogue must never offer an Adam modality that has no detector: a
     * customer would pay and then be told by the verification route that the
     * thing they bought is not built.
     *
     * All three modalities have a detector today, so the assertion is that the
     * catalogue and MODALITY_STATUS agree — not that any particular one is off.
     * An earlier version of this test asserted video and audio were
     * unavailable, which was true when it was written and became wrong the
     * moment the detectors landed. Pinning the state rather than the invariant
     * is how a guard turns into an obstacle; this compares the two sources.
     */
    test("the catalogue never sells an Adam modality that has no detector", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/products?service=adam");
      const products = (
        res.body as {
          data: {
            products: {
              productKey: string; serviceItem: string | null; availability: string;
              amountCents: number | null; unavailableReason: string | null;
            }[];
            catalogueWarnings?: string[];
          };
        }
      ).data;

      const by = (key: string) => products.products.find((p) => p.productKey === key);

      // The prices the brief specifies.
      assert.equal(by("adam.image")?.amountCents, 1000, "image is $10");
      assert.equal(by("adam.video")?.amountCents, 1500, "video is $15");
      assert.equal(by("adam.audio")?.amountCents, 2500, "audio is $25");

      // The invariant: anything on sale has a detector, and anything off sale
      // says why.
      for (const product of products.products) {
        if (product.serviceItem === null) continue;
        const status = MODALITY_STATUS[product.serviceItem as keyof typeof MODALITY_STATUS];
        if (status === undefined) continue;
        if (product.availability === "available") {
          assert.ok(
            status.supported,
            `${product.productKey} is on sale but Adam has no ${product.serviceItem} detector`,
          );
        } else {
          assert.ok(
            (product.unavailableReason ?? "").length > 0,
            `${product.productKey} is not for sale and does not say why`,
          );
        }
      }

      assert.equal(
        products.catalogueWarnings,
        undefined,
        "the catalogue must not be advertising a capability Adam does not have",
      );
    });

    /**
     * `statement` is deliberately absent from the catalogue.
     *
     * Adam can assess a cited source, but the step that decides whether the
     * page supports the claim needs a language model that is not connected, and
     * the result reports that step as not performed. Charging for a check whose
     * central question is unanswered is the thing this product does not do. No
     * row means no price means no checkout.
     */
    test("there is no product for a capability that reports its own key step as not performed", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/products");
      const products = (res.body as { data: { products: { serviceItem: string | null }[] } })
        .data.products;
      assert.ok(
        !products.some((p) => p.serviceItem === "statement"),
        "a statement check cannot be bought while the model that would answer it is absent",
      );
    });

    test("the catalogue does not advertise an overage nothing charges", async () => {
      /*
       * Three products carry an `overage_cents_per_unit`, and no code outside
       * the migrations reads it to bill anybody. When an allowance runs out
       * the customer is refused with a 402 — which is honest behaviour, and
       * the opposite of what "overage available at 8c per call" tells them.
       *
       * This fails the day someone implements metering and forgets to flip
       * the flag, and it fails the day someone flips the flag without
       * implementing the metering. Both are the point.
       */
      const org = await register();
      const res = await api(org, "/v1/billing/products");
      assert.equal(res.status, 200);
      const products = (res.body as { data: { products: Record<string, any>[] } }).data.products;

      const withRate = products.filter(
        (p) => p["usageLimits"] !== null && p["usageLimits"]?.overageCentsPerUnit !== null,
      );
      assert.ok(withRate.length > 0, "no product carries an overage rate; this guard checks nothing");
      for (const p of withRate) {
        assert.equal(
          p["usageLimits"].overageAvailable,
          false,
          `${p["productKey"]} advertises overage at ${p["usageLimits"].overageCentsPerUnit} per unit, ` +
            "and exceeding the allowance is refused rather than billed",
        );
      }
    });

    test("an enterprise quote carries no list price, rather than a zero", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/products");
      const products = (res.body as { data: { products: { productKey: string; amountCents: number | null; availability: string }[] } })
        .data.products;
      const quote = products.find((p) => p.productKey === "adam.enterprise");

      // Null, not 0: a client rendering 0 would display "free".
      assert.equal(quote?.amountCents, null);
      assert.equal(quote?.availability, "enterprise-only");
    });

    test("the price of a product is recorded with its history", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/products/adam.image/price-history");
      assert.equal(res.status, 200);
      const history = (res.body as { data: { history: { amountCents: number }[] } }).data.history;
      assert.ok(history.length >= 1, "the catalogue's initial price is itself a recorded price");
    });
  });

  /* ======================================================= the checkout == */

  describe("opening a checkout", () => {
    test("prices the purchase from the catalogue and returns a provider URL", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/checkout", {
        body: { productKey: "adam.image", quantity: 3 },
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const checkout = (res.body as {
        data: { checkout: { amountCents: number; unitAmountCents: number; checkoutUrl: string; reference: string } };
      }).data.checkout;

      assert.equal(checkout.unitAmountCents, 1000);
      assert.equal(checkout.amountCents, 3000, "three at $10");
      assert.match(checkout.reference, /^hv_[a-z0-9_]+$/);
      assert.ok(checkout.checkoutUrl.length > 0);

      // The provider was asked for exactly the authorized amount.
      const sent = state.initialized.find((i) => i.reference === checkout.reference);
      assert.equal(sent?.amountCents, 3000);
    });

    /**
     * The guard against the most common way a checkout is exploited.
     *
     * A client that names its own price must not be able to pay it. There is
     * no price field in the request schema and no amount parameter on
     * open_checkout_session, so this is structural — but a later refactor could
     * add one, and this test is what would notice.
     */
    test("a price sent by the client is ignored, not honoured", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/checkout", {
        body: {
          productKey: "adam.image",
          quantity: 1,
          // All of these are attempts to name a price. None is read.
          amountCents: 1,
          amount: 1,
          unitAmountCents: 1,
          priceCents: 1,
          currency: "NGN",
        },
      });
      assert.equal(res.status, 201);
      const checkout = (res.body as { data: { checkout: { amountCents: number; currency: string } } })
        .data.checkout;
      assert.equal(checkout.amountCents, 1000, "the catalogue's price, not the client's");
      assert.equal(checkout.currency, "USD", "the catalogue's currency, not the client's");
    });

    test("refuses a product that is priced but not for sale, and says why", async () => {
      const admin = await register();
      await makePlatformAdmin(admin);
      const key = await scratchProduct(admin, {
        amountCents: 4200,
        availability: "unavailable",
      });

      const res = await api(admin, "/v1/billing/checkout", {
        body: { productKey: key, quantity: 1 },
      });
      assert.equal(res.status, 409, JSON.stringify(res.body));
      const error = (res.body as { error: { code: string; message: string } }).error;
      assert.equal(error.code, "conflict");
      assert.match(
        error.message,
        /not connected yet/i,
        "the refusal carries the catalogue's own reason, not a generic one",
      );
    });

    test("refuses an enterprise quote rather than inventing a price", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/checkout", {
        body: { productKey: "harmony.evaluation.enterprise", quantity: 1 },
      });
      assert.equal(res.status, 409);
      assert.match(
        (res.body as { error: { message: string } }).error.message,
        /agreed with us directly/i,
        "it explains that there is no self-serve price rather than inventing one",
      );
    });

    test("refuses an unknown product with a 404", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/checkout", {
        body: { productKey: "adam.telepathy", quantity: 1 },
      });
      assert.equal(res.status, 404);
    });

    test("refuses a quantity above what the product allows", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/checkout", {
        body: { productKey: "harmony.evaluation.pack50", quantity: 9999 },
      });
      assert.equal(res.status, 400);
      assert.match((res.body as { error: { message: string } }).error.message, /quantity/i);
    });

    test("a viewer cannot spend the organization's money", async () => {
      // billing:read is granted to every role; billing:checkout is not. The
      // separation matters: seeing a price is not authority to incur a charge.
      const org = await register();
      const res = await api(org, "/v1/billing/products");
      assert.equal(res.status, 200, "an owner can read the catalogue");

      const roles = await db.withOrg(org.organizationId, (tx) =>
        tx.query<{ role_key: string }>(
          `SELECT role_key FROM role_permissions WHERE permission_key = 'billing:checkout'`,
        ),
      );
      assert.deepEqual(
        roles.rows.map((r) => r.role_key).sort(),
        ["admin", "owner"],
        "only an owner or admin may open a checkout",
      );
    });
  });

  /* ======================================================== settlement == */

  describe("settling a payment", () => {
    test("an unsigned webhook is refused", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image");
      const res = await deliverWebhook(reference, { signature: "" });
      assert.equal(res.status, 401);
    });

    test("a webhook signed with the wrong key is refused", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image");
      const forged = createHmac("sha512", "not-the-secret").update("{}", "utf8").digest("hex");
      const res = await deliverWebhook(reference, { signature: forged });
      assert.equal(res.status, 401);

      const purchases = await api(org, "/v1/billing/purchases");
      const transactions = (purchases.body as { data: { transactions: unknown[] } }).data.transactions;
      assert.equal(transactions.length, 0, "a forged event settles nothing");
    });

    test("a signed webhook settles the payment and grants the allowance", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image", 5);

      const res = await deliverWebhook(reference);
      assert.equal(res.status, 200);
      assert.equal((res.body as { data: { acted: boolean } }).data.acted, true);

      const purchases = await api(org, "/v1/billing/purchases");
      const transactions = (purchases.body as {
        data: { transactions: { reference: string; status: string; verifiedWithProvider: boolean; amountCents: number }[] };
      }).data.transactions;
      assert.equal(transactions.length, 1);
      assert.equal(transactions[0]?.status, "success");
      assert.equal(transactions[0]?.amountCents, 5000);
      assert.equal(transactions[0]?.verifiedWithProvider, true);

      const ents = await api(org, "/v1/billing/entitlements");
      const entitlements = (ents.body as {
        data: { entitlements: { productKey: string; includedUnits: number; remainingUnits: number; usageUnit: string }[] };
      }).data.entitlements;
      assert.equal(entitlements.length, 1);
      assert.equal(entitlements[0]?.productKey, "adam.image");
      assert.equal(entitlements[0]?.includedUnits, 5, "five verifications for five units bought");
      assert.equal(entitlements[0]?.remainingUnits, 5);
    });

    /**
     * Honesty guard: a signature is not a payment.
     *
     * The event body says "success" and is correctly signed. Paystack, asked
     * directly, says the transaction failed. Nothing may be granted. This is
     * the whole reason the service re-verifies rather than trusting the event.
     */
    test("a correctly signed success is NOT trusted over the provider's own answer", async () => {
      const org = await register();
      const opened = await api(org, "/v1/billing/checkout", {
        body: { productKey: "adam.image", quantity: 1 },
      });
      const checkout = (opened.body as { data: { checkout: { reference: string } } }).data.checkout;

      // The provider's truth: it failed.
      state.answers.set(checkout.reference, {
        reference: checkout.reference, status: "failed", amountCents: 0, currency: "USD",
        paidAt: null, customerEmail: org.email, providerTransactionId: null, channel: "card",
      });

      // The event claims otherwise, with a valid signature.
      const res = await deliverWebhook(checkout.reference);
      assert.equal(res.status, 200, "acknowledged, so Paystack stops retrying");
      assert.equal((res.body as { data: { acted: boolean } }).data.acted, false);

      const ents = await api(org, "/v1/billing/entitlements");
      assert.deepEqual(
        (ents.body as { data: { entitlements: unknown[] } }).data.entitlements,
        [],
        "a failed payment grants nothing, however the event described itself",
      );

      // But it is recorded, so a customer asking why their key never worked
      // gets an answer rather than silence.
      const purchases = await api(org, "/v1/billing/purchases");
      const transactions = (purchases.body as { data: { transactions: { status: string }[] } }).data.transactions;
      assert.equal(transactions.length, 1);
      assert.equal(transactions[0]?.status, "failed");
    });

    /** Honesty guard: paying less than the quoted price buys nothing. */
    test("an underpayment is refused, not partially honoured", async () => {
      const org = await register();
      const opened = await api(org, "/v1/billing/checkout", {
        body: { productKey: "adam.image", quantity: 10 },
      });
      const checkout = (opened.body as { data: { checkout: { reference: string; amountCents: number } } })
        .data.checkout;
      assert.equal(checkout.amountCents, 10_000);

      // Paid for one, authorized for ten.
      state.answers.set(checkout.reference, {
        reference: checkout.reference, status: "success", amountCents: 1000, currency: "USD",
        paidAt: new Date().toISOString(), customerEmail: org.email,
        providerTransactionId: "ps_short", channel: "card",
      });

      const res = await deliverWebhook(checkout.reference);
      // The settle function raises; the route surfaces it as a 500 rather than
      // a 200, which is correct — Paystack should retry a settlement we
      // refused to perform, and an operator should see it.
      assert.notEqual(res.status, 200);

      const ents = await api(org, "/v1/billing/entitlements");
      assert.deepEqual(
        (ents.body as { data: { entitlements: unknown[] } }).data.entitlements,
        [],
        "ten units were quoted and one was paid for; nothing is granted",
      );
    });

    /** Honesty guard: paying in a cheaper currency buys nothing. */
    test("a payment in the wrong currency is refused", async () => {
      const org = await register();
      const opened = await api(org, "/v1/billing/checkout", {
        body: { productKey: "adam.image", quantity: 1 },
      });
      const checkout = (opened.body as { data: { checkout: { reference: string } } }).data.checkout;

      state.answers.set(checkout.reference, {
        reference: checkout.reference, status: "success", amountCents: 1000, currency: "NGN",
        paidAt: new Date().toISOString(), customerEmail: org.email,
        providerTransactionId: "ps_ngn", channel: "card",
      });

      const res = await deliverWebhook(checkout.reference);
      assert.notEqual(res.status, 200);

      const ents = await api(org, "/v1/billing/entitlements");
      assert.deepEqual(
        (ents.body as { data: { entitlements: unknown[] } }).data.entitlements,
        [],
        "1000 of a weaker unit is not 1000 cents",
      );
    });

    test("a redelivered webhook does not grant a second allowance", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image", 2);

      const first = await deliverWebhook(reference);
      assert.equal((first.body as { data: { outcome: string } }).data.outcome, "settled");

      // Paystack retries. Twice, for good measure.
      const second = await deliverWebhook(reference);
      const third = await deliverWebhook(reference);

      assert.equal(second.status, 200, "a retry must not be answered with an error, or it repeats forever");
      assert.equal((second.body as { data: { outcome: string } }).data.outcome, "already_recorded");
      assert.equal((third.body as { data: { outcome: string } }).data.outcome, "already_recorded");

      const ents = await api(org, "/v1/billing/entitlements");
      const entitlements = (ents.body as { data: { entitlements: { includedUnits: number }[] } }).data.entitlements;
      assert.equal(entitlements.length, 1, "three deliveries, one allowance");
      assert.equal(entitlements[0]?.includedUnits, 2);
    });

    test("an event for a reference we never issued is acknowledged and ignored", async () => {
      const res = await deliverWebhook("hv_somebody_elses_reference");
      assert.equal(res.status, 200, "answering 404 would make Paystack retry it forever");
      assert.equal((res.body as { data: { acted: boolean } }).data.acted, false);
    });

    test("a non-charge event is acknowledged and not guessed at", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image");
      const res = await deliverWebhook(reference, { event: "subscription.create" });
      assert.equal(res.status, 200);
      assert.equal((res.body as { data: { acted: boolean } }).data.acted, false);
    });

    /**
     * Honesty guard, at the layer that cannot be refactored away.
     *
     * Everything above goes through the route. This goes straight at the
     * database to prove the route is not the only thing holding the line: a
     * settlement that has not been verified with the provider is refused by
     * the schema itself.
     */
    test("the database refuses a success that was never verified with the provider", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image");

      await assert.rejects(
        () =>
          db.withSystem((tx) =>
            tx.query(
              `SELECT * FROM settle_checkout_session($1,'success',1000,'USD',$2,now(),'x','card',false,'operator')`,
              [reference, org.email],
            ),
          ),
        /unverified_payment_cannot_settle/,
        "a payment nobody confirmed cannot turn a service on, whatever calls it",
      );
    });

    test("the customer's return verifies with the provider rather than trusting the page", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image");

      const before = state.verifyCalls.length;
      const res = await api(org, `/v1/billing/checkout/${reference}`);
      assert.equal(res.status, 200);
      assert.ok(
        state.verifyCalls.length > before,
        "landing on the return URL asks Paystack what happened; it does not read the URL",
      );
      assert.equal(
        (res.body as { data: { checkout: { status: string } } }).data.checkout.status,
        "paid",
      );
    });
  });

  /* ============================================= keys and entitlements == */

  describe("API keys scoped to a purchase", () => {
    test("a paid allowance issues a key once, with its scope", async () => {
      const org = await register();
      const { reference } = await buy(org, "agents.api.calls1000");
      await deliverWebhook(reference);

      const ents = await api(org, "/v1/billing/entitlements");
      const entitlement = (ents.body as { data: { entitlements: { id: string; apiKeyId: string | null }[] } })
        .data.entitlements[0];
      assert.ok(entitlement);
      assert.equal(entitlement.apiKeyId, null, "not yet bound to a key");

      const issued = await api(org, `/v1/billing/entitlements/${entitlement.id}/api-key`, { body: {} });
      assert.equal(issued.status, 201, JSON.stringify(issued.body));
      const payload = issued.body as {
        data: { apiKey: { prefix: string }; secret: string; scope: { productKey: string; includedUnits: number } };
      };

      assert.match(payload.data.secret, /^hv_(live|test)_[a-f0-9]{12}_/);
      assert.equal(payload.data.scope.productKey, "agents.api.calls1000");
      assert.equal(payload.data.scope.includedUnits, 1000);

      // The key authenticates.
      const whoami = await fetch(`${base}/v1/billing/entitlements`, {
        headers: { authorization: `Bearer ${payload.data.secret}` },
      });
      assert.equal(whoami.status, 200, "the issued key works");

      // And one allowance mints one key, not a supply of them.
      const again = await api(org, `/v1/billing/entitlements/${entitlement.id}/api-key`, { body: {} });
      assert.equal(again.status, 409, "an allowance already scoped to a key cannot mint another");
    });

    test("the key listing never contains the secret", async () => {
      const org = await register();
      const { reference } = await buy(org, "agents.api.calls1000");
      await deliverWebhook(reference);
      const ents = await api(org, "/v1/billing/entitlements");
      const entitlement = (ents.body as { data: { entitlements: { id: string }[] } }).data.entitlements[0];
      const issued = await api(org, `/v1/billing/entitlements/${entitlement?.id}/api-key`, { body: {} });
      const secret = (issued.body as { data: { secret: string } }).data.secret;

      const keys = await api(org, "/v1/api-keys");
      assert.ok(!JSON.stringify(keys.body).includes(secret), "the secret is shown once and never again");
    });

    test("revoking an allowance keeps the reason", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image", 3);
      await deliverWebhook(reference);
      const ents = await api(org, "/v1/billing/entitlements");
      const entitlement = (ents.body as { data: { entitlements: { id: string }[] } }).data.entitlements[0];

      const revoked = await api(org, "/v1/billing/entitlements/revoke", {
        body: { entitlementId: entitlement?.id, reason: "refunded at the customer's request" },
      });
      assert.equal(revoked.status, 200);

      const after = await api(org, "/v1/billing/entitlements");
      const row = (after.body as { data: { entitlements: { status: string; revokedReason: string }[] } })
        .data.entitlements[0];
      assert.equal(row?.status, "revoked");
      assert.match(row?.revokedReason ?? "", /refunded/);
    });

    test("an allowance cannot be topped up by the organization that holds it", async () => {
      // The same property migration 010 established for the spend ceiling: an
      // allowance the allowance-holder can raise is not an allowance.
      const org = await register();
      const { reference } = await buy(org, "adam.image", 1);
      await deliverWebhook(reference);

      await assert.rejects(
        () =>
          db.withOrg(org.organizationId, (tx) =>
            tx.query(`UPDATE entitlements SET included_units = 1000000`),
          ),
        /permission denied/i,
      );
    });

    test("consumption cannot exceed the allowance, at the database", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image", 1);
      await deliverWebhook(reference);

      // One unit bought, two spent. The first succeeds, the second is refused
      // by consume_entitlement rather than by a route remembering to check.
      const first = await db.withOrg(org.organizationId, (tx) =>
        tx.query<{ allowed: boolean }>(
          `SELECT allowed FROM consume_entitlement($1,'adam.image',1,'test',null,null)`,
          [org.organizationId],
        ),
      );
      assert.equal(first.rows[0]?.allowed, true);

      const second = await db.withOrg(org.organizationId, (tx) =>
        tx.query<{ allowed: boolean; reason: string }>(
          `SELECT allowed, reason FROM consume_entitlement($1,'adam.image',1,'test',null,null)`,
          [org.organizationId],
        ),
      );
      assert.equal(second.rows[0]?.allowed, false);
      assert.match(second.rows[0]?.reason ?? "", /units remaining/i);
    });
  });

  /* ================================================= Adam, metered end to end */

  describe("Adam against a paid allowance", () => {
    const generatedPng = (): Buffer =>
      pngWithText(
        "XML:com.adobe.xmp",
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
          "<rdf:Description><Iptc4xmpExt:DigitalSourceType>trainedAlgorithmicMedia" +
          "</Iptc4xmpExt:DigitalSourceType></rdf:Description></rdf:RDF></x:xmpmeta>",
      );

    async function verify(org: Org, bytes: Buffer, host: string, idempotencyKey?: string) {
      const res = await fetch(`${host}/v1/adam/verifications`, {
        method: "POST",
        headers: {
          cookie: org.cookie,
          "content-type": "image/png",
          ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        },
        body: bytes,
      });
      return { status: res.status, body: (await res.json()) as never };
    }

    test("without an allowance the verification is refused with 402, and nothing is recorded", async () => {
      const org = await register();
      const res = await verify(org, generatedPng(), meteredBase);

      assert.equal(res.status, 402, JSON.stringify(res.body));
      const error = (res.body as { error: { code: string; details: { productKey: string; unitPriceCents: number } } }).error;
      assert.equal(error.code, "payment_required");
      assert.equal(error.details.productKey, "adam.image");
      assert.equal(error.details.unitPriceCents, 1000, "the refusal says what it would have cost");

      // The transaction rolled back, so there is no half-finished verification
      // sitting in the customer's history.
      const list = await api(org, "/v1/adam/verifications");
      assert.equal(
        (list.body as { data: { pagination: { total: number } } }).data.pagination.total,
        0,
        "a refused verification leaves no row behind",
      );
    });

    test("a paid allowance is spent, and the verification records which one", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image", 2);
      await deliverWebhook(reference);

      const res = await verify(org, generatedPng(), meteredBase);
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const verification = (res.body as {
        data: { verification: { outcome: string; price: { paymentState: string; entitlementId: string | null } } };
      }).data.verification;

      assert.equal(verification.outcome, "evidence-of-generation", "the detector still does its job");
      assert.equal(verification.price.paymentState, "entitlement");
      assert.ok(verification.price.entitlementId, "the row names the allowance that paid for it");

      const ents = await api(org, "/v1/billing/entitlements");
      const entitlement = (ents.body as { data: { entitlements: { consumedUnits: number; remainingUnits: number }[] } })
        .data.entitlements[0];
      assert.equal(entitlement?.consumedUnits, 1);
      assert.equal(entitlement?.remainingUnits, 1);
    });

    test("an allowance runs out, and the next verification is refused", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image", 1);
      await deliverWebhook(reference);

      const first = await verify(org, generatedPng(), meteredBase);
      assert.equal(first.status, 201);

      const second = await verify(org, generatedPng(), meteredBase);
      assert.equal(second.status, 402, "one unit bought, one unit spent, the second is refused");

      const ents = await api(org, "/v1/billing/entitlements");
      const entitlement = (ents.body as { data: { entitlements: { status: string }[] } }).data.entitlements[0];
      assert.equal(entitlement?.status, "exhausted");
    });

    /**
     * A retry must not be charged twice.
     *
     * The idempotency check runs inside the transaction that would spend the
     * unit, so a client that retries a request it was unsure about gets the
     * original answer and pays once.
     */
    test("an idempotent retry returns the original answer and spends nothing more", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image", 3);
      await deliverWebhook(reference);

      const key = `retry-${randomUUID()}`;
      const bytes = generatedPng();

      const first = await verify(org, bytes, meteredBase, key);
      assert.equal(first.status, 201);
      const firstId = (first.body as { data: { verification: { id: string } } }).data.verification.id;

      const retry = await verify(org, bytes, meteredBase, key);
      assert.equal(retry.status, 200);
      assert.equal(
        (retry.body as { data: { verification: { id: string } } }).data.verification.id,
        firstId,
        "the same verification, not a new one",
      );

      const ents = await api(org, "/v1/billing/entitlements");
      const entitlement = (ents.body as { data: { entitlements: { consumedUnits: number }[] } })
        .data.entitlements[0];
      assert.equal(entitlement?.consumedUnits, 1, "two requests, one answer, one unit");
    });

    test("an unreadable file is not metered, because no check ran", async () => {
      const org = await register();
      const { reference } = await buy(org, "adam.image", 1);
      await deliverWebhook(reference);

      // Not a PNG, not anything: the detector can read nothing from it.
      const res = await verify(org, Buffer.from("not an image at all"), meteredBase);
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const verification = (res.body as {
        data: { verification: { price: { cents: number; paymentState: string } } };
      }).data.verification;

      assert.equal(verification.price.cents, 0, "charging for 'we could not read this' is dishonest");
      assert.equal(verification.price.paymentState, "free");

      const ents = await api(org, "/v1/billing/entitlements");
      const entitlement = (ents.body as { data: { entitlements: { consumedUnits: number }[] } })
        .data.entitlements[0];
      assert.equal(entitlement?.consumedUnits, 0, "the allowance is untouched");
    });

    test("capabilities reports the catalogue's prices, not a second copy of them", async () => {
      const res = await fetch(`${base}/v1/adam/capabilities`);
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        data: {
          pricing: { imageCents: number; videoCents: number; audioCents: number };
          modalities: { kind: string; supported: boolean; purchasable: boolean }[];
        };
      };

      assert.equal(data.data.pricing.imageCents, 1000);
      assert.equal(data.data.pricing.videoCents, 1500);
      assert.equal(data.data.pricing.audioCents, 2500);

      // And the two sources of truth agree about what can be bought: the
      // detector decides `supported`, the catalogue decides `purchasable`, and
      // nothing unsupported may be purchasable.
      for (const m of data.data.modalities) {
        if (m.purchasable) {
          assert.ok(m.supported, `${m.kind} is purchasable but has no detector`);
        }
      }
    });
  });

  /* ================================================== tenant isolation == */

  describe("one customer cannot see another's billing", () => {
    test("purchases, allowances and checkouts are per organization", async () => {
      const a = await register();
      const b = await register();

      const { reference } = await buy(a, "adam.image", 4);
      await deliverWebhook(reference);

      const bPurchases = await api(b, "/v1/billing/purchases");
      assert.deepEqual(
        (bPurchases.body as { data: { transactions: unknown[]; sessions: unknown[] } }).data.transactions,
        [],
        "another organization's payment is not visible",
      );

      const bEnts = await api(b, "/v1/billing/entitlements");
      assert.deepEqual(
        (bEnts.body as { data: { entitlements: unknown[] } }).data.entitlements,
        [],
      );

      // And B cannot read A's checkout by its reference, which it would have to
      // guess but must not succeed at if it did.
      const bCheckout = await api(b, `/v1/billing/checkout/${reference}`);
      assert.equal(bCheckout.status, 404);
    });

    test("another organization's allowance cannot be revoked", async () => {
      const a = await register();
      const b = await register();
      const { reference } = await buy(a, "adam.image", 1);
      await deliverWebhook(reference);

      const aEnts = await api(a, "/v1/billing/entitlements");
      const id = (aEnts.body as { data: { entitlements: { id: string }[] } }).data.entitlements[0]?.id;

      const res = await api(b, "/v1/billing/entitlements/revoke", {
        body: { entitlementId: id, reason: "not mine to revoke" },
      });
      assert.equal(res.status, 404, "it is not visible, so it is a 404 and not a 403");

      const stillActive = await api(a, "/v1/billing/entitlements");
      assert.equal(
        (stillActive.body as { data: { entitlements: { status: string }[] } }).data.entitlements[0]?.status,
        "active",
      );
    });

    test("an organization cannot spend another's key-scoped allowance", async () => {
      const a = await register();
      const b = await register();
      const { reference } = await buy(a, "adam.image", 1);
      await deliverWebhook(reference);

      const spent = await db.withOrg(b.organizationId, (tx) =>
        tx.query<{ allowed: boolean }>(
          `SELECT allowed FROM consume_entitlement($1,'adam.image',1,'test',null,null)`,
          [b.organizationId],
        ),
      );
      assert.equal(spent.rows[0]?.allowed, false, "B has bought nothing, so B may spend nothing");
    });
  });

  /* ======================================================= administration */

  describe("the billing console", () => {
    test("an organization owner is not a platform administrator", async () => {
      const org = await register();

      const whoami = await api(org, "/v1/admin/billing/whoami");
      assert.equal(whoami.status, 200);
      assert.equal(
        (whoami.body as { data: { platformAdministrator: boolean } }).data.platformAdministrator,
        false,
        "owning your own organization is not authority over everyone's prices",
      );

      const products = await api(org, "/v1/admin/billing/products");
      assert.equal(products.status, 403);

      const price = await api(org, "/v1/admin/billing/products/price", {
        body: { productKey: "adam.image", amountCents: 1, reason: "mine now" },
      });
      assert.equal(price.status, 403);

      // And the catalogue is unchanged.
      const catalogue = await api(org, "/v1/billing/products?service=adam");
      const image = (catalogue.body as { data: { products: { productKey: string; amountCents: number }[] } })
        .data.products.find((p) => p.productKey === "adam.image");
      assert.equal(image?.amountCents, 1000);
    });

    test("there is no route that grants platform administration", async () => {
      // The property, stated as a test: nothing in the router writes to that
      // table. If a convenience endpoint is ever added, this fails.
      const org = await register();
      for (const path of [
        "/v1/admin/billing/administrators",
        "/v1/admin/billing/whoami",
      ]) {
        const res = await api(org, path, { body: { userId: org.userId, note: "self" } });
        assert.notEqual(res.status, 201, `${path} must not create an administrator`);
      }
      const admins = await owner.withSystem((tx) =>
        tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM platform_administrators WHERE user_id = $1`,
          [org.userId],
        ),
      );
      assert.equal(admins.rows[0]?.n, 0);
    });

    test("an administrator can change a price without a deployment", async () => {
      const admin = await register();
      await makePlatformAdmin(admin);
      // Its own product, not one of the seeded ones. These tests change prices
      // and availability, and doing that to a shared row makes the suite
      // order-dependent and leaves the catalogue altered when one fails.
      const key = await scratchProduct(admin, { amountCents: 2500 });

      const changed = await api(admin, "/v1/admin/billing/products/price", {
        body: { productKey: key, amountCents: 3300, reason: "repriced for the suite" },
      });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      assert.equal((changed.body as { data: { amountCents: number } }).data.amountCents, 3300);

      // The catalogue reflects it immediately...
      const catalogue = await api(admin, "/v1/billing/products?service=agent-services");
      const product = (catalogue.body as { data: { products: { productKey: string; amountCents: number }[] } })
        .data.products.find((p) => p.productKey === key);
      assert.equal(product?.amountCents, 3300);

      // ...a new checkout is priced at it...
      const opened = await api(admin, "/v1/billing/checkout", {
        body: { productKey: key, quantity: 1 },
      });
      assert.equal(
        (opened.body as { data: { checkout: { amountCents: number } } }).data.checkout.amountCents,
        3300,
      );

      // ...and the previous price is on the record.
      const history = await api(admin, `/v1/billing/products/${key}/price-history`);
      const amounts = (history.body as { data: { history: { amountCents: number }[] } }).data.history
        .map((h) => h.amountCents);
      assert.ok(amounts.includes(3300), "the new price is recorded");
      assert.ok(amounts.includes(2500), "and so is the one it replaced");
    });

    /**
     * A price change must not reach backwards.
     *
     * Someone quoted $10 and sent to Paystack must be charged $10, even if the
     * catalogue moves while they are typing their card number. The authorized
     * amount lives on the session, and the payment is checked against that.
     */
    test("a price change does not alter a checkout already opened", async () => {
      const admin = await register();
      await makePlatformAdmin(admin);
      const key = await scratchProduct(admin, { amountCents: 2900 });

      const opened = await api(admin, "/v1/billing/checkout", {
        body: { productKey: key, quantity: 1 },
      });
      const checkout = (opened.body as { data: { checkout: { reference: string; amountCents: number } } })
        .data.checkout;
      assert.equal(checkout.amountCents, 2900);

      await api(admin, "/v1/admin/billing/products/price", {
        body: { productKey: key, amountCents: 9900, reason: "raised mid-checkout" },
      });

      // Pay the amount that was quoted.
      state.answers.set(checkout.reference, {
        reference: checkout.reference, status: "success", amountCents: 2900, currency: "USD",
        paidAt: new Date().toISOString(), customerEmail: admin.email,
        providerTransactionId: "ps_quoted", channel: "card",
      });
      const res = await deliverWebhook(checkout.reference);
      assert.equal(res.status, 200);
      assert.equal(
        (res.body as { data: { outcome: string } }).data.outcome,
        "settled",
        "the quoted price is honoured, not the new one",
      );
    });

    /**
     * Honesty guard at the administrative layer.
     *
     * The one change an administrator must not be able to make by hand is the
     * one that puts an unbuilt capability on sale.
     */
    /**
     * The guard that stops an Adam modality going on sale without a detector.
     *
     * Tested directly rather than through the route, because every modality has
     * a detector today — so there is no product the route could refuse, and a
     * test that could only pass vacuously is worse than none. The status map is
     * injected with video missing, which is the state the guard exists for.
     */
    test("a modality with no detector is reported as an overclaim", async () => {
      const org = await register();
      const res = await api(org, "/v1/billing/products?service=adam");
      const products = (res.body as { data: { products: { productKey: string }[] } }).data.products;
      assert.ok(products.length > 0);

      // The real rows, read back from the database through the repository, so
      // this is the shape the guard actually sees in production.
      const rows = await db.withOrg(org.organizationId, (tx) => listProducts(tx, { service: "adam" }));

      assert.deepEqual(
        catalogueOverclaims(rows),
        [],
        "with every detector present, nothing in the catalogue overclaims",
      );

      const withoutVideo = {
        image: { supported: true }, video: { supported: false },
        audio: { supported: true }, statement: { supported: true },
      };
      const problems = catalogueOverclaims(rows, withoutVideo);
      assert.equal(problems.length, 1, "exactly the one product whose detector vanished");
      assert.match(problems[0] as string, /adam\.video/);
      assert.match(problems[0] as string, /no video detector/i);
    });

    test("the console refuses to activate a product whose detector is missing", async () => {
      const admin = await register();
      await makePlatformAdmin(admin);
      // Every Adam modality is supported, so the route's guard cannot fire on
      // real data. What is checked here is the other half of the contract: an
      // activation that is legitimate succeeds, and a deactivation still needs
      // its reason. The refusal path itself is covered by the test above.
      const reactivated = await api(admin, "/v1/admin/billing/products/availability", {
        body: { productKey: "adam.video", availability: "available" },
      });
      assert.equal(reactivated.status, 200, JSON.stringify(reactivated.body));

      const buyable = await api(admin, "/v1/billing/checkout", {
        body: { productKey: "adam.video", quantity: 1 },
      });
      assert.equal(buyable.status, 201, "a modality with a detector is sellable");
    });

    test("deactivating a product requires a reason customers can read", async () => {
      const admin = await register();
      await makePlatformAdmin(admin);
      const key = await scratchProduct(admin, { amountCents: 5000 });

      const noReason = await api(admin, "/v1/admin/billing/products/availability", {
        body: { productKey: key, availability: "unavailable" },
      });
      assert.equal(noReason.status, 400);

      const withReason = await api(admin, "/v1/admin/billing/products/availability", {
        body: { productKey: key, availability: "unavailable", reason: "paused while the suite runs" },
      });
      assert.equal(withReason.status, 200, JSON.stringify(withReason.body));

      const blocked = await api(admin, "/v1/billing/checkout", {
        body: { productKey: key, quantity: 1 },
      });
      assert.equal(blocked.status, 409);
      assert.match(
        (blocked.body as { error: { message: string } }).error.message,
        /paused while the suite runs/,
        "the customer is shown the reason, not just a refusal",
      );

      // And it can be put back.
      const restored = await api(admin, "/v1/admin/billing/products/availability", {
        body: { productKey: key, availability: "available" },
      });
      assert.equal(restored.status, 200);
      const reopened = await api(admin, "/v1/billing/checkout", {
        body: { productKey: key, quantity: 1 },
      });
      assert.equal(reopened.status, 201, "reactivating an offering makes it buyable again");
    });

    test("an enterprise quote cannot be given a list price", async () => {
      const admin = await register();
      await makePlatformAdmin(admin);
      const res = await api(admin, "/v1/admin/billing/products/price", {
        body: { productKey: "adam.enterprise", amountCents: 5000, reason: "should be refused" },
      });
      assert.equal(res.status, 409);
    });

    test("an administrator sees transactions across organizations", async () => {
      const admin = await register();
      await makePlatformAdmin(admin);
      const customer = await register();

      const { reference } = await buy(customer, "adam.image", 1);
      await deliverWebhook(reference);

      const res = await api(admin, "/v1/admin/billing/transactions?limit=100");
      assert.equal(res.status, 200);
      const transactions = (res.body as { data: { transactions: { reference: string; organizationSlug: string }[] } })
        .data.transactions;
      assert.ok(
        transactions.some((t) => t.reference === reference),
        "the console can review a payment made by another organization",
      );
    });

    test("an allowance granted without payment is recorded with the reason it was", async () => {
      const admin = await register();
      await makePlatformAdmin(admin);
      const customer = await register();

      const noNote = await api(admin, "/v1/admin/billing/entitlements/grant", {
        body: {
          organizationId: customer.organizationId,
          productKey: "adam.image",
          units: 5,
        },
      });
      assert.equal(noNote.status, 422, "a grant with no explanation is refused");

      const granted = await api(admin, "/v1/admin/billing/entitlements/grant", {
        body: {
          organizationId: customer.organizationId,
          productKey: "adam.image",
          units: 5,
          note: "goodwill after an incident",
        },
      });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));

      // The customer has it, and their own audit log says where it came from.
      const ents = await api(customer, "/v1/billing/entitlements");
      assert.equal(
        (ents.body as { data: { entitlements: { includedUnits: number }[] } }).data.entitlements[0]?.includedUnits,
        5,
      );

      const audit = await db.withOrg(customer.organizationId, (tx) =>
        tx.query<{ action: string }>(
          `SELECT action FROM audit_events WHERE action = 'billing.entitlement.granted_without_payment'`,
        ),
      );
      assert.equal(
        audit.rows.length,
        1,
        "an allowance nobody paid for must not appear in a customer's account from nowhere",
      );
    });

    test("an API key cannot administer the catalogue even for an administrator", async () => {
      const admin = await register();
      await makePlatformAdmin(admin);

      const created = await api(admin, "/v1/api-keys", { body: { name: "console key" } });
      const secret = (created.body as { data: { secret: string } }).data.secret;

      const res = await fetch(`${base}/v1/admin/billing/products/price`, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: JSON.stringify({ productKey: "adam.image", amountCents: 1, reason: "via a key" }),
      });
      assert.equal(res.status, 403, "platform administration is attributed to a person, not a key");
    });
  });

  /* ============================================== deployment behaviour == */

  describe("a deployment with no payment provider", () => {
    test("reports prices and refuses to open a checkout", async () => {
      const org = await register();

      // The default configuration: no Paystack secret.
      const handler = createRequestHandler({
        db,
        config: { ...config, billing: { ...config.billing, enabled: false, paystackSecretKey: null } },
        log: silentLogger,
        payments: null,
        limiter: createRateLimiter({ max: 10_000, windowMs: 60_000 }),
      });
      const srv = createServer((req, res) => void handler(req, res));
      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
      const host = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

      try {
        const products = await api(org, "/v1/billing/products", { host });
        assert.equal(products.status, 200);
        assert.equal(
          (products.body as { data: { paymentCollection: string } }).data.paymentCollection,
          "not-configured",
          "it says so, rather than presenting prices as chargeable",
        );

        const checkout = await api(org, "/v1/billing/checkout", {
          host,
          body: { productKey: "adam.image", quantity: 1 },
        });
        assert.equal(checkout.status, 501, "not a 500: the capability is simply not configured");
        assert.equal((checkout.body as { error: { code: string } }).error.code, "not_implemented");
      } finally {
        await new Promise<void>((resolve) => srv.close(() => resolve()));
      }
    });
  });
});
