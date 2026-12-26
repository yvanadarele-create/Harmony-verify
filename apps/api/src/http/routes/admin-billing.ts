import {
  adminEntitlements,
  adminRecentTransactions,
  findProduct,
  grantEntitlement,
  isPlatformAdmin,
  listProducts,
  renewEntitlement,
  setProductAvailability,
  setProductPrice,
  upsertProduct,
  type Availability,
} from "../../db/billing.ts";
import { auditFromPrincipal } from "../../db/repositories.ts";
import { catalogueOverclaims, shapeProduct } from "./billing.ts";
import { BadRequest, Conflict, Forbidden, NotFound, ValidationFailed } from "../../lib/errors.ts";
import { num, nullable, obj, oneOf, str, tryParse, uuid } from "../../lib/validate.ts";
import { requirePrincipal } from "../authenticate.ts";
import { sendData } from "../respond.ts";
import { readJsonBody, type Router } from "../router.ts";
import type { Deps } from "../deps.ts";
import type { Principal } from "../../auth/principal.ts";

/**
 * The billing console's backend.
 *
 * Everything here changes something that decides what a customer is charged or
 * what they are allowed to use, which makes the authorization question the
 * whole design rather than a detail.
 *
 * WHO MAY CALL THESE. Not a role. Roles live inside an organization, and an
 * organization's owner is a customer — the party being charged. A customer who
 * could edit the catalogue could set their own price to one cent, which is the
 * same bug migration 010 removed when it took away the application role's
 * UPDATE on its own spend ceiling. So these routes require membership of
 * `platform_administrators`, which is a different question from "what is your
 * role in your organization".
 *
 * HOW SOMEONE BECOMES ONE. At the database, by someone who already holds the
 * owner role, through `db:admin:grant`. There is deliberately no route that
 * inserts into that table: a console that can promote its own caller is a path
 * from "can see the billing page" to "can see every organization's payments",
 * and every check below would then be guarding a door with a key taped to it.
 *
 * WHY THE CHECK IS ALSO IN THE DATABASE. Each privileged function re-checks
 * `harmony_is_platform_admin` itself. The check below produces a clean 403
 * with a useful message; the one in the function is what still holds when a
 * future route forgets to make it. Neither is redundant — one is the interface
 * and one is the boundary.
 */

async function requirePlatformAdmin(deps: Deps, principal: Principal): Promise<Principal> {
  // An API key is not a person. Platform administration is an accountable act
  // and is attributed to a user, so a key-authenticated request is refused
  // here even if its organization's owner happens to be an administrator.
  if (principal.userId === null) {
    throw new Forbidden(
      "Platform administration requires a signed-in user. An API key cannot administer the " +
        "catalogue, because these actions are recorded against a person.",
    );
  }
  const ok = await deps.db.withSystem((tx) => isPlatformAdmin(tx, principal.userId));
  if (!ok) {
    // Deliberately says what is missing without saying who has it.
    throw new Forbidden(
      "This endpoint is restricted to platform administrators. Being an owner of your own " +
        "organization does not grant it: the catalogue sets prices for every customer, so it " +
        "is not editable by any one of them.",
    );
  }
  return principal;
}

const priceBody = obj({
  productKey: str({ min: 2, max: 80 }),
  amountCents: num({ int: true, min: 0, max: 100_000_000 }),
  currency: nullable(oneOf(["USD", "NGN", "GHS", "ZAR", "KES", "XOF"] as const)),
  reason: str({ min: 1, max: 300 }),
});

const availabilityBody = obj({
  productKey: str({ min: 2, max: 80 }),
  availability: oneOf(["available", "unavailable", "enterprise-only"] as const),
  reason: nullable(str({ min: 1, max: 500 })),
});

const productBody = obj({
  productKey: str({ min: 3, max: 80, pattern: /^[a-z0-9]([a-z0-9.-]{1,78}[a-z0-9])$/ }),
  name: str({ min: 1, max: 200 }),
  description: nullable(str({ max: 2000 })),
  service: oneOf(["harmony-evaluation", "adam", "agent-services"] as const),
  serviceItem: nullable(str({ min: 1, max: 120 })),
  pricingModel: oneOf(["fixed", "usage", "subscription", "enterprise-quote"] as const),
  amountCents: nullable(num({ int: true, min: 0, max: 100_000_000 })),
  currency: nullable(oneOf(["USD", "NGN", "GHS", "ZAR", "KES", "XOF"] as const)),
  billingType: oneOf(["one-time", "recurring", "metered"] as const),
  billingInterval: nullable(oneOf(["month", "year"] as const)),
  availability: nullable(oneOf(["available", "unavailable", "enterprise-only"] as const)),
  unavailableReason: nullable(str({ min: 1, max: 500 })),
  includedUnits: nullable(num({ int: true, min: 1, max: 10_000_000 })),
  usageUnit: nullable(str({ min: 1, max: 60 })),
  overageCentsPerUnit: nullable(num({ int: true, min: 0, max: 1_000_000 })),
  maxQuantityPerCheckout: nullable(num({ int: true, min: 1, max: 10_000 })),
});

const grantBody = obj({
  organizationId: uuid(),
  productKey: str({ min: 2, max: 80 }),
  units: num({ int: true, min: 1, max: 10_000_000 }),
  // Mandatory, and the definer function refuses an empty one: an allowance
  // granted without a payment is the one record whose existence always needs
  // an explanation attached to it.
  note: str({ min: 1, max: 300 }),
  apiKeyId: nullable(uuid()),
});

const renewBody = obj({
  entitlementId: uuid(),
  note: nullable(str({ max: 300 })),
});

export function registerAdminBillingRoutes(router: Router, deps: Deps): void {
  /** Whether the caller may use this console at all, for the page to branch on. */
  router.get("/v1/admin/billing/whoami", async (ctx) => {
    const p = requirePrincipal(ctx.principal as never);
    const ok = p.userId === null
      ? false
      : await deps.db.withSystem((tx) => isPlatformAdmin(tx, p.userId));
    sendData(ctx.res, 200, {
      platformAdministrator: ok,
      note: ok
        ? null
        : "Platform administration is granted at the database by an operator, not through " +
          "this API. There is no endpoint that grants it.",
    });
  });

  /* --- the catalogue --------------------------------------------------- */

  router.get("/v1/admin/billing/products", async (ctx) => {
    const p = await requirePlatformAdmin(deps, requirePrincipal(ctx.principal as never));
    const products = await deps.db.withOrg(p.organizationId, (tx) => listProducts(tx));
    sendData(ctx.res, 200, {
      // The same shape the customer endpoint serves, so the console and the
      // customer cannot be looking at two different descriptions of one row —
      // plus the fields only an operator needs. When those drifted apart the
      // console silently showed an empty "includes" column for every product,
      // which is exactly the class of mistake one shape prevents.
      products: products.map((row) => ({
        ...shapeProduct(row),
        id: row.id,
        updatedAt: row.updatedAt,
      })),
      catalogueWarnings: catalogueOverclaims(products),
    });
  });

  /**
   * Change a price.
   *
   * No deployment, no code change: this is the requirement that prices be
   * configurable without touching the application, and it is the reason the
   * catalogue is a table rather than a constant. The previous value goes to
   * billing_price_history before being overwritten.
   */
  router.post("/v1/admin/billing/products/price", async (ctx) => {
    const p = await requirePlatformAdmin(deps, requirePrincipal(ctx.principal as never));
    const parsed = tryParse(priceBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);

    const changed = await deps.db
      .withOrg(p.organizationId, async (tx) => {
        const result = await setProductPrice(tx, {
          actor: p.userId as string,
          productKey: parsed.value.productKey,
          amountCents: parsed.value.amountCents,
          currency: parsed.value.currency,
          reason: parsed.value.reason,
        });
        await auditFromPrincipal(tx, p, {
          action: "billing.product.price_changed",
          targetType: "billing_product",
          targetId: parsed.value.productKey,
          outcome: "allowed",
          metadata: {
            previousCents: result.previousCents,
            newCents: result.newCents,
            reason: parsed.value.reason,
          },
        });
        return result;
      })
      .catch((err: unknown) => {
        throw translateAdminError(err);
      });

    sendData(ctx.res, 200, {
      productKey: parsed.value.productKey,
      previousCents: changed.previousCents,
      amountCents: changed.newCents,
      note:
        "Effective immediately for new checkouts. Checkout sessions already opened keep the " +
        "amount they were authorized at, which is the amount their payment will be checked " +
        "against — a price change cannot retroactively alter what someone was quoted.",
    });
  });

  /** Activate or deactivate an offering. */
  router.post("/v1/admin/billing/products/availability", async (ctx) => {
    const p = await requirePlatformAdmin(deps, requirePrincipal(ctx.principal as never));
    const parsed = tryParse(availabilityBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);
    const body = parsed.value;

    if (body.availability !== "available" && (body.reason === null || body.reason.trim() === "")) {
      throw new BadRequest(
        "Deactivating a product needs a reason. It is shown to customers in place of the " +
          "price, so an offering can never simply stop working without saying why.",
      );
    }

    // The honesty guard, applied before the change rather than reported after
    // it: activating a modality Adam cannot verify would let a customer buy a
    // verification the API refuses with a 501.
    if (body.availability === "available") {
      const product = await deps.db.withOrg(p.organizationId, (tx) => findProduct(tx, body.productKey));
      if (product === null) throw new NotFound("No product with that key.");
      const wouldOverclaim = catalogueOverclaims([{ ...product, availability: "available" }]);
      if (wouldOverclaim.length > 0) {
        throw new Conflict(
          `This product cannot be activated: ${wouldOverclaim[0] as string} Build or connect the ` +
            `detector first — the price can stay configured in the meantime.`,
          { blockedBy: "no-detector" },
        );
      }
    }

    const availability = await deps.db
      .withOrg(p.organizationId, async (tx) => {
        const result = await setProductAvailability(tx, {
          actor: p.userId as string,
          productKey: body.productKey,
          availability: body.availability as Availability,
          reason: body.reason,
        });
        await auditFromPrincipal(tx, p, {
          action: "billing.product.availability_changed",
          targetType: "billing_product",
          targetId: body.productKey,
          outcome: "allowed",
          metadata: { availability: result, reason: body.reason },
        });
        return result;
      })
      .catch((err: unknown) => {
        throw translateAdminError(err);
      });

    sendData(ctx.res, 200, { productKey: body.productKey, availability });
  });

  /** Add a product or an agent offering. */
  router.post("/v1/admin/billing/products", async (ctx) => {
    const p = await requirePlatformAdmin(deps, requirePrincipal(ctx.principal as never));
    const parsed = tryParse(productBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);
    const body = parsed.value;

    const id = await deps.db
      .withOrg(p.organizationId, async (tx) => {
        const created = await upsertProduct(tx, {
          actor: p.userId as string,
          productKey: body.productKey,
          name: body.name,
          description: body.description,
          service: body.service,
          serviceItem: body.serviceItem,
          pricingModel: body.pricingModel,
          amountCents: body.amountCents,
          currency: body.currency,
          billingType: body.billingType,
          billingInterval: body.billingInterval,
          availability: body.availability,
          unavailableReason: body.unavailableReason,
          includedUnits: body.includedUnits,
          usageUnit: body.usageUnit,
          overageCentsPerUnit: body.overageCentsPerUnit,
          maxQuantityPerCheckout: body.maxQuantityPerCheckout,
        });
        await auditFromPrincipal(tx, p, {
          action: "billing.product.upserted",
          targetType: "billing_product",
          targetId: body.productKey,
          outcome: "allowed",
          metadata: { service: body.service, pricingModel: body.pricingModel },
        });
        return created;
      })
      .catch((err: unknown) => {
        throw translateAdminError(err);
      });

    sendData(ctx.res, 201, { id, productKey: body.productKey });
  });

  /* --- transactions and entitlements ----------------------------------- */

  router.get("/v1/admin/billing/transactions", async (ctx) => {
    const p = await requirePlatformAdmin(deps, requirePrincipal(ctx.principal as never));
    const limit = clamp(Number.parseInt(ctx.query.get("limit") ?? "50", 10), 1, 500, 50);
    // withSystem, not withOrg: this reads across organizations, which the row
    // policy correctly forbids — so it goes through the definer function that
    // re-checks the grant rather than through a connection that bypasses the
    // policy wholesale.
    const transactions = await deps.db.withSystem((tx) =>
      adminRecentTransactions(tx, p.userId as string, limit),
    );
    sendData(ctx.res, 200, { transactions });
  });

  router.get("/v1/admin/billing/entitlements", async (ctx) => {
    const p = await requirePlatformAdmin(deps, requirePrincipal(ctx.principal as never));
    const limit = clamp(Number.parseInt(ctx.query.get("limit") ?? "50", 10), 1, 500, 50);
    const entitlements = await deps.db.withSystem((tx) =>
      adminEntitlements(tx, p.userId as string, limit),
    );
    sendData(ctx.res, 200, { entitlements });
  });

  /** Grant an allowance that no payment paid for. Always needs a note. */
  router.post("/v1/admin/billing/entitlements/grant", async (ctx) => {
    const p = await requirePlatformAdmin(deps, requirePrincipal(ctx.principal as never));
    const parsed = tryParse(grantBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);

    const id = await deps.db
      .withSystem((tx) =>
        grantEntitlement(tx, {
          actor: p.userId as string,
          organizationId: parsed.value.organizationId,
          productKey: parsed.value.productKey,
          units: parsed.value.units,
          note: parsed.value.note,
          apiKeyId: parsed.value.apiKeyId,
        }),
      )
      .catch((err: unknown) => {
        throw translateAdminError(err);
      });

    // Audited in the receiving organization's log, not the administrator's:
    // the customer's audit trail is where an unexplained allowance would
    // otherwise appear from nowhere.
    await deps.db.withOrg(parsed.value.organizationId, (tx) =>
      auditFromPrincipal(tx, { ...p, organizationId: parsed.value.organizationId }, {
        action: "billing.entitlement.granted_without_payment",
        targetType: "entitlement",
        targetId: id,
        outcome: "allowed",
        metadata: {
          productKey: parsed.value.productKey,
          units: parsed.value.units,
          note: parsed.value.note,
          grantedBy: p.email,
        },
      }),
    );

    sendData(ctx.res, 201, { entitlementId: id, note: parsed.value.note });
  });

  /**
   * Renew an allowance.
   *
   * Creates a new period rather than resetting the counter on the old one: what
   * was used last month is the thing a customer asks about, and a reset counter
   * destroys the answer.
   */
  router.post("/v1/admin/billing/entitlements/renew", async (ctx) => {
    const p = await requirePlatformAdmin(deps, requirePrincipal(ctx.principal as never));
    const parsed = tryParse(renewBody, await readJsonBody(ctx.req));
    if (!parsed.ok) throw new ValidationFailed(parsed.issues);

    const id = await deps.db
      .withSystem((tx) =>
        renewEntitlement(tx, {
          actor: p.userId as string,
          entitlementId: parsed.value.entitlementId,
          note: parsed.value.note,
        }),
      )
      .catch((err: unknown) => {
        throw translateAdminError(err);
      });

    sendData(ctx.res, 201, {
      entitlementId: id,
      replaces: parsed.value.entitlementId,
      note:
        "The previous period is kept and marked expired rather than reset, so its consumption " +
        "history survives.",
    });
  });
}

/* ================================================================ errors == */

function translateAdminError(err: unknown): unknown {
  const message = String((err as Error)?.message ?? "");

  if (message.includes("not_a_platform_administrator")) {
    // Reachable only if the route check and the function check disagree, which
    // would be a bug worth seeing rather than a 500.
    return new Forbidden("This action is restricted to platform administrators.");
  }
  if (message.includes("no_such_product")) return new NotFound("No product with that key.");
  if (message.includes("no_such_entitlement")) return new NotFound("No allowance with that id.");
  if (message.includes("enterprise_quote_has_no_list_price")) {
    return new Conflict(
      "An enterprise product is priced per agreement and has no list price to set. Setting " +
        "one would make it checkout-able at a number nobody agreed to.",
    );
  }
  if (message.includes("product_grants_no_units")) {
    return new Conflict("That product grants no metered units, so there is no allowance to give.");
  }
  if (message.includes("an_unpaid_grant_needs_a_note")) {
    return new BadRequest("An allowance granted without a payment needs a note explaining why.");
  }
  if (message.includes("deactivation_needs_a_reason")) {
    return new BadRequest("Deactivating a product needs a reason; customers are shown it.");
  }
  if (message.includes("price_must_be_a_non_negative_integer")) {
    return new BadRequest("A price must be a whole number of cents, and not negative.");
  }
  if (message.includes("billing_products_product_key_check")) {
    return new BadRequest(
      "A product key must be lowercase letters, digits, dots and hyphens, like 'adam.image'.",
    );
  }
  if (message.includes("price_matches_pricing_model")) {
    return new BadRequest(
      "A product needs a price unless it is an enterprise quote, and an enterprise quote must " +
        "not have one.",
    );
  }
  if (message.includes("recurring_has_an_interval")) {
    return new BadRequest("A recurring product needs a billing interval, and only a recurring one may have it.");
  }
  if (message.includes("unavailable_says_why")) {
    return new BadRequest("A product that is not available must carry a reason.");
  }
  if (message.includes("quote_is_not_self_serve")) {
    return new BadRequest("An enterprise quote must be 'enterprise-only'; it has no self-serve checkout.");
  }
  if (message.includes("units_named_when_granted")) {
    return new BadRequest("Included units and a unit name go together: give both, or neither.");
  }
  return err;
}

const clamp = (n: number, lo: number, hi: number, fallback: number): number =>
  Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
