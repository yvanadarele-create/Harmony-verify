import { randomUUID } from "node:crypto";
import {
  attachAuthorization,
  bindEntitlementToApiKey,
  consumeEntitlement,
  findProduct,
  listCheckoutSessions,
  listEntitlements,
  listProducts,
  listTransactions,
  openCheckoutSession,
  priceHistory,
  revokeEntitlement,
  settleCheckoutSession,
  usageByProduct,
  type ProductRow,
  type SettlementResult,
} from "../../db/billing.ts";
import { auditFromPrincipal, createApiKey, recordAudit } from "../../db/repositories.ts";
import { newApiKey } from "../../auth/tokens.ts";
import { checkoutReference, parseWebhook, PaystackError } from "../../billing/paystack.ts";
import { MODALITY_STATUS } from "../../adam/verify.ts";
import {
  BadRequest,
  Conflict,
  NotFound,
  NotImplemented,
  ServiceUnavailable,
  Unauthorized,
  ValidationFailed,
} from "../../lib/errors.ts";
import { email as emailCheck, num, nullable, obj, str, tryParse, uuid, withDefault } from "../../lib/validate.ts";
import { requirePermission, requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { readJsonBody, readRawBody, type Router } from "../router.ts";
import type { Deps } from "../deps.ts";
import type { Principal } from "../../auth/principal.ts";

/**
 * Billing: the catalogue, checkout, and the webhook that settles a payment.
 *
 * Five properties this file exists to hold. Each is enforced below *and* in
 * migration 021, because a route is the layer that gets rewritten and the
 * database is the layer that does not.
 *
 * 1. NO AMOUNT COMES FROM A CLIENT. The checkout body has a product key and a
 *    quantity. It has no price field, and `openCheckoutSession` has no price
 *    parameter, so there is no variable here holding a client's idea of what
 *    something costs.
 *
 * 2. NOTHING IS ACTIVATED BY A SUCCESS MESSAGE. The webhook's signature proves
 *    Paystack sent the event. It does not prove the right amount arrived, so
 *    every settlement calls `/transaction/verify` and settles from the verified
 *    figures, not the event's. The event is treated as a hint that a reference
 *    is worth asking about. The callback route does the same, and a customer
 *    returning from Paystack with a "success" in the URL grants nothing on its
 *    own.
 *
 * 3. THE PRODUCT AND THE ORGANIZATION ARE READ FROM OUR OWN SESSION ROW, never
 *    from the event's metadata. Metadata travels with a message whose sender we
 *    are in the middle of deciding whether to trust, and it is the natural place
 *    to put a different organization's id.
 *
 * 4. A MODALITY WITH NO DETECTOR IS NOT FOR SALE. The catalogue carries Adam's
 *    video and audio prices so they are configured before they are ever
 *    charged, and marks them unavailable. `assertCatalogueMatchesDetectors`
 *    cross-checks the two on every catalogue read, so a price change that
 *    accidentally activates one is caught where a customer would otherwise find
 *    it.
 *
 * 5. A WEBHOOK IS IDEMPOTENT. Paystack retries. The unique reference on
 *    payment_transactions collapses a retry into `already_recorded`, which this
 *    route answers 200 to — because a 500 would make Paystack retry it again.
 */

/* ========================================================= the catalogue == */

/**
 * The honesty guard.
 *
 * Adam's catalogue entries name a modality in `service_item`. If one of those
 * is marked available while MODALITY_STATUS says no detector exists, the
 * catalogue is selling something the verification route will refuse with a 501
 * — a customer would pay and then be told it is not built. Rather than trust
 * two places to stay in step, the mismatch is reported from the single read
 * both the dashboard and the customer see.
 *
 * It returns findings instead of throwing: refusing to serve the catalogue
 * would turn a pricing mistake into a total outage, and the finding is on the
 * response where an operator will see it.
 */
export function catalogueOverclaims(
  products: readonly ProductRow[],
  /**
   * Injectable so the invariant stays testable.
   *
   * Every modality has a detector today, which makes this guard impossible to
   * exercise against the real table — and a guard nothing can trip is a guard
   * nobody notices breaking. A test supplies a map where one is missing and
   * asserts the guard fires; production passes nothing and gets the truth.
   */
  status: Readonly<Record<string, { supported: boolean }>> = MODALITY_STATUS,
): string[] {
  const problems: string[] = [];
  for (const p of products) {
    if (p.service !== "adam" || p.serviceItem === null) continue;
    const modality = status[p.serviceItem];
    if (modality === undefined) continue;
    if (p.availability === "available" && !modality.supported) {
      problems.push(
        `${p.productKey} is on sale but Adam has no ${p.serviceItem} detector. ` +
          `It must not be available: a purchase would be refused by the verification route.`,
      );
    }
  }
  return problems;
}

export /**
 * Whether exceeding an allowance is billed rather than refused.
 *
 * False, and it is a one-line change on the day metered overage is
 * implemented — together with the test that fails while this says true and
 * nothing charges.
 */
const OVERAGE_IS_BILLED = false;

export function shapeProduct(p: ProductRow): Record<string, unknown> {
  return {
    productKey: p.productKey,
    name: p.name,
    description: p.description,
    service: p.service,
    serviceItem: p.serviceItem,
    pricingModel: p.pricingModel,
    // Null for an enterprise quote, and that is the honest answer rather than
    // a zero a client would render as "free".
    amountCents: p.amountCents,
    currency: p.currency,
    billingType: p.billingType,
    billingInterval: p.billingInterval,
    availability: p.availability,
    unavailableReason: p.unavailableReason,
    usageLimits: p.includedUnits === null
      ? null
      : {
          includedUnits: p.includedUnits,
          unit: p.usageUnit,
          // Configured, and not yet chargeable. `overage_cents_per_unit` is
          // stored on the monthly evaluation plan — migration 038 cleared it
          // from the two agent top-ups, whose descriptions promise a hard
          // stop — and is read by NOTHING that bills: when
          // an allowance runs out the customer is refused with a 402, not
          // charged the overage rate. Advertising "overage available" would
          // be a promise about money that the service cannot keep, so the
          // rate is reported as the plan it is and availability stays false
          // until something meters and bills it.
          overageCentsPerUnit: p.overageCentsPerUnit,
          overageAvailable: OVERAGE_IS_BILLED && p.overageCentsPerUnit !== null,
        },
    maxQuantityPerCheckout: p.maxQuantityPerCheckout,
  };
}

/* ============================================================== requests == */

const checkoutBody = obj({
  productKey: str({ min: 2, max: 80 }),
  quantity: withDefault(num({ int: true, min: 1, max: 10_000 }), 1),
  // Where the receipt goes. Defaults to the signed-in user's address, so the
  // common case sends nothing.
  email: nullable(emailCheck()),
  /** Buy units onto an existing key rather than onto the organization. */
  apiKeyId: nullable(uuid()),
});

const revokeBody = obj({
  entitlementId: uuid(),
  reason: str({ min: 1, max: 300 }),
});

export function registerBillingRoutes(router: Router, deps: Deps): void {
  /* --- what is for sale ------------------------------------------------ */

  router.get("/v1/billing/products", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "billing:read");
    const products = await deps.db.withOrg(p.organizationId, (tx) =>
      listProducts(tx, {
        service: ctx.query.get("service"),
        availableOnly: ctx.query.get("available") === "true",
      }),
    );

    const overclaims = catalogueOverclaims(products);
    if (overclaims.length > 0) {
      // Loud, because this is the one failure here that takes money for
      // something that does not exist.
      deps.log.error("catalogue advertises a capability Adam does not have", { overclaims });
    }

    sendData(ctx.res, 200, {
      products: products.map(shapeProduct),
      paymentCollection: deps.config.billing.enabled ? "active" : "not-configured",
      note: deps.config.billing.enabled
        ? "Prices come from the catalogue. A checkout is priced server-side from this " +
          "same row; no amount is ever accepted from a client."
        : "No payment provider is configured in this deployment, so checkout is " +
          "unavailable and these prices are not chargeable here.",
      ...(overclaims.length > 0 ? { catalogueWarnings: overclaims } : {}),
    });
  });

  router.get("/v1/billing/products/:key/price-history", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "billing:read");
    const key = ctx.params["key"] ?? "";
    const history = await deps.db.withOrg(p.organizationId, async (tx) => {
      const product = await findProduct(tx, key);
      if (!product) return null;
      return priceHistory(tx, key, 50);
    });
    if (history === null) throw new NotFound("No product with that key.");
    sendData(ctx.res, 200, { productKey: key, history });
  });

  /* --- buying ---------------------------------------------------------- */

  /**
   * Open a checkout.
   *
   * The sequence matters. The session is written first, with the authorized
   * amount, and only then is Paystack asked for a URL. Doing it the other way
   * round would leave a payable Paystack transaction with no row here to check
   * it against — which is precisely the state in which a payment arrives and
   * nobody can say what it bought.
   */
  router.post("/v1/billing/checkout", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "billing:checkout");
    deps.limiter.check(`checkout:${p.organizationId}`);

    const parsed = tryParse(checkoutBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);
    const body = parsed.value;

    const payments = deps.payments ?? null;
    if (!deps.config.billing.enabled || payments === null) {
      throw new NotImplemented(
        "This deployment has no payment provider configured, so a checkout cannot be " +
          "opened. The catalogue still reports what each product costs.",
        { paymentCollection: "not-configured" },
      );
    }

    const customerEmail = body.email ?? p.email;
    if (customerEmail === null) {
      // An API key has no address of its own, so a machine-driven purchase has
      // to say where the receipt goes.
      throw new BadRequest(
        "Include an email address for the receipt. A request authenticated with an API " +
          "key has no address of its own to fall back on.",
      );
    }

    const reference = checkoutReference(randomUUID);

    const session = await deps.db
      .withOrg(p.organizationId, (tx) =>
        openCheckoutSession(tx, {
          productKey: body.productKey,
          quantity: body.quantity,
          customerEmail,
          reference,
          userId: p.userId,
          targetApiKeyId: body.apiKeyId,
          ttlMinutes: deps.config.billing.checkoutTtlMinutes,
        }),
      )
      .catch((err: unknown) => {
        throw translateCatalogueError(err);
      });

    let authorization;
    try {
      authorization = await payments.initialize({
        reference: session.reference,
        email: customerEmail,
        amountCents: session.amountCents,
        currency: session.currency as "USD",
        label: session.productName,
        callbackUrl: deps.config.billing.callbackUrl,
        metadata: {
          // Present for Paystack's dashboard during a reconciliation. Property
          // 3: nothing downstream reads these to decide anything.
          product_key: session.productKey,
          quantity: session.quantity,
          organization_slug: p.organizationSlug,
        },
      });
    } catch (err) {
      deps.log.error("checkout initialization failed", {
        reference: session.reference,
        err: err instanceof PaystackError ? err.message : String(err),
      });
      // The session stays pending and expires on its own. It granted nothing,
      // so there is nothing to roll back.
      //
      // WHOSE FAULT THE CUSTOMER IS TOLD IT IS. A PaystackError carries a
      // status but no code, so it fell through to the generic handler and the
      // customer read "Something went wrong on our side. Quote the request id
      // if you contact support." Two things wrong with that at the moment
      // somebody is trying to give us money: it was not our side, and it tells
      // them to write to us when the right action is to try again. Seen for
      // real — Paystack answered 500 "An error occurred" to one initialize and
      // served the next one for the same product a second later.
      //
      // The provider's own message is not passed on. It is written for us, not
      // for a customer, and "An error occurred" explains nothing to either.
      if (err instanceof PaystackError) {
        throw new ServiceUnavailable(
          "The payment provider did not complete the request, so no payment page was created. " +
            "Nothing was charged and nothing was reserved. Try again in a moment — if it keeps " +
            "failing, tell us and we will look at it from our side.",
        );
      }
      throw err;
    }

    await deps.db.withOrg(p.organizationId, async (tx) => {
      await attachAuthorization(tx, session.reference, authorization.authorizationUrl, authorization.accessCode);
      await auditFromPrincipal(tx, p, {
        action: "billing.checkout.open",
        targetType: "checkout_session",
        targetId: session.id,
        outcome: "allowed",
        metadata: {
          productKey: session.productKey,
          quantity: session.quantity,
          amountCents: session.amountCents,
          currency: session.currency,
          reference: session.reference,
        },
      });
    });

    sendData(ctx.res, 201, {
      checkout: {
        reference: session.reference,
        checkoutUrl: authorization.authorizationUrl,
        amountCents: session.amountCents,
        unitAmountCents: session.unitAmountCents,
        currency: session.currency,
        quantity: session.quantity,
        productKey: session.productKey,
        productName: session.productName,
        expiresAt: session.expiresAt,
      },
      note:
        "The amount was computed from the catalogue, not from this request. Nothing is " +
        "activated until Paystack confirms the payment to us directly; a success page in " +
        "the browser is not sufficient and is not accepted as one.",
    });
  });

  /* --- the webhook ----------------------------------------------------- */

  /**
   * Paystack's event delivery.
   *
   * Unauthenticated in the session sense — there is no principal, and there
   * must not be one, because the caller is Paystack. The signature is the
   * credential, and it is checked against the raw bytes before the body is
   * parsed at all.
   *
   * It answers 200 to anything it has safely finished with, including an event
   * it chose to ignore and a retry it has already recorded. A non-2xx tells
   * Paystack to deliver again, so returning one for "I have this already"
   * produces an infinite redelivery loop over a success.
   */
  router.post("/v1/billing/webhook", async (ctx) => {
    const raw = await readRawBody(ctx.req, 1024 * 512);
    const signature = headerValue(ctx.req.headers["x-paystack-signature"]);
    const secret = deps.config.billing.paystackWebhookSecret;

    if (secret === null) {
      deps.log.error("webhook arrived with no webhook secret configured");
      throw new NotImplemented("This deployment is not configured to receive payment webhooks.");
    }

    let event;
    try {
      event = parseWebhook(raw, signature ?? "", secret);
    } catch (err) {
      // Deliberately terse, and logged at warn rather than error: an unsigned
      // POST to a public webhook URL is background noise on the internet, and
      // the message must not hint at what a valid signature would look like.
      deps.log.warn("webhook rejected", { reason: "signature" });
      // Translated rather than rethrown. PaystackError is not an AppError, so
      // it would reach the caller as a 500 — which reads as "our fault, retry"
      // and would make Paystack redeliver a forgery indefinitely.
      throw err instanceof PaystackError && err.status === 401
        ? new Unauthorized("The webhook signature does not match.")
        : err;
    }

    const reference = typeof event.data.reference === "string" ? event.data.reference : null;
    if (reference === null) {
      sendData(ctx.res, 200, { received: true, acted: false, reason: "no reference on the event" });
      return;
    }

    // Only charge events settle anything. A subscription or transfer event is
    // acknowledged and ignored rather than guessed at.
    if (!event.event.startsWith("charge.")) {
      sendData(ctx.res, 200, { received: true, acted: false, reason: `ignored event ${event.event}` });
      return;
    }

    const result = await settleFromProvider(deps, reference, "webhook");
    sendData(ctx.res, 200, {
      received: true,
      acted: result.outcome === "settled",
      outcome: result.outcome,
    });
  });

  /**
   * Where the customer lands after paying.
   *
   * This does the same verification as the webhook and for the same reason:
   * the browser's return is a navigation, and a navigation is not a payment.
   * It exists so the dashboard can show a result immediately instead of
   * polling for a webhook that may be seconds behind — the webhook remains the
   * path that works when the customer closes the tab.
   */
  router.get("/v1/billing/checkout/:reference", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "billing:read");
    const reference = ctx.params["reference"] ?? "";
    if (!/^hv_[a-z0-9_]{8,96}$/.test(reference)) throw new NotFound("No checkout with that reference.");

    const session = await deps.db.withOrg(p.organizationId, async (tx) => {
      const rows = await listCheckoutSessions(tx, 100);
      return rows.find((r) => r.reference === reference) ?? null;
    });
    if (session === null) throw new NotFound("No checkout with that reference.");

    // Still pending here but possibly paid at Paystack: ask, rather than
    // reporting "pending" to someone who has just paid.
    let settlement: SettlementResult | null = null;
    if (session.status === "pending" && deps.payments) {
      settlement = await settleFromProvider(deps, reference, "callback-verify").catch((err: unknown) => {
        deps.log.warn("callback verification failed", { reference, err: String(err) });
        return null;
      });
    }

    const refreshed = await deps.db.withOrg(p.organizationId, async (tx) => {
      const rows = await listCheckoutSessions(tx, 100);
      return rows.find((r) => r.reference === reference) ?? session;
    });

    sendData(ctx.res, 200, {
      checkout: refreshed,
      verifiedNow: settlement?.outcome ?? null,
      note:
        "The status here reflects what Paystack confirmed to this service directly. It is " +
        "not derived from the page the customer was returned to.",
    });
  });

  /* --- what the organization has bought -------------------------------- */

  router.get("/v1/billing/purchases", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "billing:read");
    const data = await deps.db.withOrg(p.organizationId, async (tx) => ({
      transactions: await listTransactions(tx, 50),
      sessions: await listCheckoutSessions(tx, 25),
    }));
    sendData(ctx.res, 200, data);
  });

  router.get("/v1/billing/entitlements", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "billing:read");
    const days = clamp(Number.parseInt(ctx.query.get("days") ?? "30", 10), 1, 3650, 30);
    const data = await deps.db.withOrg(p.organizationId, async (tx) => ({
      entitlements: await listEntitlements(tx, {
        activeOnly: ctx.query.get("active") === "true",
      }),
      usage: await usageByProduct(tx, days),
    }));
    sendData(ctx.res, 200, { ...data, windowDays: days });
  });

  /**
   * Issue an API key scoped to a paid allowance.
   *
   * This is where "activate the appropriate API key after successful payment"
   * happens, and it is a separate call rather than part of the webhook for a
   * practical reason: a key's secret is shown exactly once, and the webhook's
   * response goes to Paystack. So the allowance is granted by the payment and
   * sits against the organization until a signed-in buyer collects a key for
   * it.
   *
   * One key per allowance, enforced by bind_entitlement_to_api_key refusing an
   * allowance that already has one — so this cannot be called repeatedly to
   * mint keys against a single purchase.
   */
  router.post("/v1/billing/entitlements/:id/api-key", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "billing:manage");
    // Issuing a credential is also an apikey:manage action, and a role that
    // can buy should not thereby be able to mint keys if the deployment has
    // separated the two.
    requirePermission(p, "apikey:manage");

    const parsedId = tryParse(uuid(), ctx.params["id"]);
    if (!parsedId.ok) throw new NotFound("No allowance with that id.");

    const entitlement = await deps.db.withOrg(p.organizationId, async (tx) => {
      const rows = await listEntitlements(tx);
      return rows.find((r) => r.id === parsedId.value) ?? null;
    });
    if (entitlement === null) throw new NotFound("No allowance with that id.");
    if (entitlement.apiKeyId !== null) {
      throw new Conflict(
        "That allowance is already scoped to a key. Its secret was shown once when the key " +
          "was created and cannot be retrieved; create a new key and buy units onto it if " +
          "you need another.",
        { apiKeyPrefix: entitlement.apiKeyPrefix },
      );
    }
    if (entitlement.status !== "active") {
      throw new Conflict(`That allowance is ${entitlement.status}, so a key for it would buy nothing.`);
    }

    const issued = await issueKeyForEntitlement(deps, p, entitlement.id, entitlement.productKey);

    sendData(ctx.res, 201, {
      apiKey: { prefix: issued.prefix },
      secret: issued.secret,
      scope: {
        entitlementId: entitlement.id,
        productKey: entitlement.productKey,
        includedUnits: entitlement.includedUnits,
        remainingUnits: entitlement.remainingUnits,
        unit: entitlement.usageUnit,
      },
      notice:
        "This is the only time the key is shown. Store it now; it cannot be retrieved later. " +
        "It is scoped to this allowance: calls against it draw down these units and stop when " +
        "they run out.",
    });
  });

  /**
   * Revoke an allowance.
   *
   * An owner may revoke their own organization's; the definer function refuses
   * anyone else's. Revocation is kept rather than deleted, with the reason, so
   * a customer asking why their key stopped working gets an answer.
   */
  router.post("/v1/billing/entitlements/revoke", async (ctx) => {
    const p = requirePermission(requirePrincipal(ctx.principal as never), "billing:manage");
    const parsed = tryParse(revokeBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);

    const revoked = await deps.db.withOrg(p.organizationId, async (tx) => {
      /*
       * Visibility is checked first, through the tenant policy, rather than by
       * catching the definer function's wrong_tenant.
       *
       * Catching it does not work: the RAISE aborts the surrounding
       * transaction, so the audit write below then fails too and the caller
       * gets a 500 for what is really a 404. Reading the row under the policy
       * asks the same question without poisoning the transaction — and gives a
       * 404 rather than a 403, because an allowance in another organization is
       * not something to confirm the existence of.
       */
      const visible = await listEntitlements(tx);
      if (!visible.some((e) => e.id === parsed.value.entitlementId)) {
        await auditFromPrincipal(tx, p, {
          action: "billing.entitlement.revoke",
          targetType: "entitlement",
          targetId: parsed.value.entitlementId,
          outcome: "denied",
          reason: "No such allowance in this organization.",
        });
        return false;
      }

      const ok = await revokeEntitlement(tx, {
        actor: p.userId,
        entitlementId: parsed.value.entitlementId,
        reason: parsed.value.reason,
      });
      await auditFromPrincipal(tx, p, {
        action: "billing.entitlement.revoke",
        targetType: "entitlement",
        targetId: parsed.value.entitlementId,
        outcome: ok ? "allowed" : "denied",
        reason: ok ? parsed.value.reason : "No active allowance with that id.",
      });
      return ok;
    });

    // Row-level security means another organization's allowance is simply not
    // there, so this is a 404 rather than a 403.
    if (!revoked) throw new NotFound("No active allowance with that id.");
    sendData(ctx.res, 200, { revoked: true, entitlementId: parsed.value.entitlementId });
  });
}

/* ====================================================== settling, shared == */

/**
 * Verify a reference with Paystack and settle it.
 *
 * The one path from "a payment may have happened" to "a service is on", shared
 * by the webhook and the customer's return so the two cannot come to different
 * conclusions. Everything that decides the outcome is read from Paystack's
 * verify response and from our own session row — never from the event body.
 */
export async function settleFromProvider(
  deps: Deps,
  reference: string,
  recordedVia: "webhook" | "callback-verify",
): Promise<SettlementResult> {
  const payments = deps.payments;
  if (!payments) {
    throw new NotImplemented("No payment provider is configured, so a payment cannot be verified.");
  }

  /*
   * Property 2. Paystack's own answer, which is the authority — not the event.
   *
   * Asked before the session is looked up, and deliberately so. The obvious
   * shape is to find the session first and skip the call for a reference we
   * never issued, but the session cannot be read here: this path has no tenant,
   * because which organization the payment concerns is precisely what is being
   * established. A plain SELECT under the application role with no tenant set
   * matches no rows at all — row-level security working exactly as intended —
   * so the lookup belongs inside settle_checkout_session, which runs as the
   * definer and handles an unknown reference itself.
   *
   * The call is not wasted on junk traffic: an unsigned POST was already
   * refused above, so only an event Paystack actually signed reaches here.
   */
  const verified = await payments.verify(reference);

  const status =
    verified.status === "success" ? "success"
    : verified.status === "abandoned" ? "abandoned"
    : verified.status === "pending" ? "abandoned"
    : "failed";

  const result = await deps.db.withSystem((tx) =>
    settleCheckoutSession(tx, {
      reference,
      status,
      amountCents: verified.amountCents,
      currency: verified.currency,
      customerEmail: verified.customerEmail,
      paidAt: verified.paidAt,
      providerTransactionId: verified.providerTransactionId,
      channel: verified.channel,
      // True only because `verify` above returned success. The database refuses
      // a success that claims otherwise.
      verifiedWithProvider: verified.status === "success",
      recordedVia,
    }),
  );

  if (result.outcome === "unknown_reference") {
    // Not an error: a reference we never issued is somebody else's event or a
    // probe. Answering 404 to Paystack would make it redeliver forever.
    deps.log.warn("settlement skipped: unknown reference", { reference });
  }

  if (result.outcome === "settled" && result.organizationId !== null) {
    await deps.db.withOrg(result.organizationId, (tx) =>
      recordAudit(tx, {
        actorType: "system",
        actorId: null,
        action: "billing.payment.settled",
        targetType: "payment_transaction",
        targetId: result.transactionId,
        outcome: "allowed",
        metadata: {
          reference,
          productKey: result.productKey,
          grantedUnits: result.grantedUnits,
          recordedVia,
          // Logged because an overpayment is worth seeing; the figure is
          // Paystack's, not the customer's claim.
          amountCents: verified.amountCents,
          currency: verified.currency,
        },
      }),
    );
    deps.log.info("payment settled", {
      reference,
      productKey: result.productKey,
      grantedUnits: result.grantedUnits,
      recordedVia,
    });
  }

  return result;
}

/**
 * Issues a key for a purchase and scopes the allowance to it.
 *
 * Called from the checkout-completion path rather than the webhook: the secret
 * can only be shown once, and a webhook's response goes to Paystack. So a
 * buyer who asked for a key collects it by completing the checkout, and the
 * allowance sits against the organization until they do.
 */
export async function issueKeyForEntitlement(
  deps: Deps,
  principal: Principal,
  entitlementId: string,
  productKey: string,
): Promise<{ prefix: string; secret: string }> {
  const generated = newApiKey(deps.config.isProduction ? "live" : "test");

  const created = await deps.db.withOrg(principal.organizationId, async (tx) => {
    const row = await createApiKey(tx, {
      name: `${productKey} — issued on payment`,
      prefix: generated.prefix,
      tokenHash: generated.tokenHash,
      createdBy: principal.userId,
    });
    const bound = await bindEntitlementToApiKey(tx, entitlementId, row.id);
    await auditFromPrincipal(tx, principal, {
      action: "billing.apikey.issued",
      targetType: "api_key",
      targetId: row.id,
      outcome: "allowed",
      metadata: { prefix: row.prefix, entitlementId, productKey, scoped: bound },
    });
    return row;
  });

  return { prefix: created.prefix, secret: generated.token };
}

/**
 * Spends a unit of an allowance, or explains why it could not.
 *
 * Shared by Adam and the agent API so "metered" means the same thing in both.
 * A refusal is a 402: the request was valid, the service exists, and what is
 * missing is payment — which is exactly what 402 is for and what a 403 would
 * misdescribe.
 */
export async function meter(
  deps: Deps,
  principal: Principal,
  input: { productKey: string; units: number; consumerType: string; consumerId: string | null },
): Promise<{ allowed: boolean; entitlementId: string | null; remainingUnits: number; reason: string | null }> {
  return deps.db.withOrg(principal.organizationId, (tx) =>
    consumeEntitlement(tx, {
      productKey: input.productKey,
      units: input.units,
      consumerType: input.consumerType,
      consumerId: input.consumerId,
      apiKeyId: principal.apiKeyId,
    }),
  );
}

/* ================================================================ errors == */

/**
 * Turns a definer function's exception into the right status.
 *
 * The functions raise named conditions rather than returning codes, because a
 * route that forgets to check a returned code still fails closed when an
 * exception propagates. The names are matched on a prefix so the detail —
 * which carries the catalogue's own reason text — reaches the customer.
 */
function translateCatalogueError(err: unknown): unknown {
  const message = String((err as Error)?.message ?? "");

  if (message.includes("no_such_product")) {
    return new NotFound("No product with that key is in the catalogue.");
  }
  if (message.includes("product_not_available")) {
    const reason = message.split("product_not_available:")[1]?.trim() ?? "";
    return new Conflict(
      `That product cannot be bought right now. ${reason}`.trim(),
      { availability: "unavailable" },
    );
  }
  if (message.includes("product_is_quote_only")) {
    return new Conflict(
      "That product is priced per agreement, so there is no self-serve checkout for it. " +
        "Contact us for a quote.",
      { pricingModel: "enterprise-quote" },
    );
  }
  if (message.includes("product_is_free")) {
    return new Conflict("That product costs nothing, so there is no payment to take.");
  }
  if (message.includes("quantity_out_of_range")) {
    const bound = message.split("quantity_out_of_range:")[1]?.trim() ?? "";
    return new BadRequest(`The quantity is outside what this product allows (${bound}).`);
  }
  if (message.includes("no_such_api_key")) {
    return new NotFound("No active API key with that id in this organization.");
  }
  return err;
}

const headerValue = (v: string | string[] | undefined): string | null =>
  typeof v === "string" ? v.trim() || null : null;

const clamp = (n: number, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
