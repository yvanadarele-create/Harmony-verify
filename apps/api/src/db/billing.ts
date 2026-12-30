import type { OrgScope, Queryable } from "./pool.ts";

/**
 * Every statement the billing system runs.
 *
 * Almost all of them are function calls rather than INSERTs and UPDATEs, which
 * is not a style choice: migration 021 grants the application role SELECT and
 * nothing else on all seven billing tables. A price change, a settlement and a
 * unit of consumption each go through a SECURITY DEFINER function that
 * re-checks the thing a route might forget — that the caller is a platform
 * administrator, that Paystack confirmed the payment, that an allowance has
 * units left. If a handler in this codebase could write these tables directly,
 * the checks would live only in the handler, and the next handler would be
 * written by someone who had not read this one.
 */

/* ============================================================= catalogue == */

export type Service = "harmony-evaluation" | "adam" | "agent-services";
export type PricingModel = "fixed" | "usage" | "subscription" | "enterprise-quote";
export type BillingType = "one-time" | "recurring" | "metered";
export type Availability = "available" | "unavailable" | "enterprise-only";

export interface ProductRow {
  id: string;
  productKey: string;
  name: string;
  description: string | null;
  service: Service;
  serviceItem: string | null;
  pricingModel: PricingModel;
  amountCents: number | null;
  currency: string;
  billingType: BillingType;
  billingInterval: "month" | "year" | null;
  availability: Availability;
  unavailableReason: string | null;
  includedUnits: number | null;
  usageUnit: string | null;
  overageCentsPerUnit: number | null;
  maxQuantityPerCheckout: number;
  updatedAt: string;
}

const PRODUCT_COLUMNS = `
  id, product_key, name, description, service, service_item, pricing_model, amount_cents,
  currency, billing_type, billing_interval, availability, unavailable_reason,
  included_units, usage_unit, overage_cents_per_unit, max_quantity_per_checkout, updated_at`;

/**
 * The catalogue.
 *
 * Readable by any authenticated principal, and by nobody else — what things
 * cost is a product fact, but which products exist for an organization is not
 * something to publish to an unauthenticated crawler. The public price list on
 * the website is generated from the pricing engine at build time, which is a
 * separate path and stays that way.
 */
export async function listProducts(
  tx: Queryable,
  opts: { service?: string | null; availableOnly?: boolean } = {},
): Promise<ProductRow[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT ${PRODUCT_COLUMNS} FROM billing_products
      WHERE ($1::text IS NULL OR service = $1)
        AND ($2::boolean IS NOT TRUE OR availability = 'available')
      ORDER BY service, amount_cents NULLS LAST, product_key`,
    [opts.service ?? null, opts.availableOnly ?? false],
  );
  return rows.map(toProduct);
}

export async function findProduct(tx: Queryable, productKey: string): Promise<ProductRow | null> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT ${PRODUCT_COLUMNS} FROM billing_products WHERE product_key = $1`,
    [productKey],
  );
  const row = rows[0];
  return row ? toProduct(row) : null;
}

export async function priceHistory(
  tx: Queryable,
  productKey: string,
  limit: number,
): Promise<{ amountCents: number | null; currency: string; availability: string; reason: string | null; effectiveFrom: string }[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT h.amount_cents, h.currency, h.availability, h.reason, h.effective_from
       FROM billing_price_history h
       JOIN billing_products p ON p.id = h.product_id
      WHERE p.product_key = $1
      ORDER BY h.effective_from DESC
      LIMIT $2`,
    [productKey, Math.max(1, Math.min(limit, 200))],
  );
  return rows.map((r) => ({
    amountCents: (r["amount_cents"] as number | null) ?? null,
    currency: r["currency"] as string,
    availability: r["availability"] as string,
    reason: (r["reason"] as string | null) ?? null,
    effectiveFrom: iso(r["effective_from"]),
  }));
}

/* ------------------------------------------------- administered writes -- */

export async function isPlatformAdmin(tx: Queryable, userId: string | null): Promise<boolean> {
  if (userId === null) return false;
  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT harmony_is_platform_admin($1) AS ok`,
    [userId],
  );
  return rows[0]?.ok === true;
}

export async function setProductPrice(
  tx: Queryable,
  input: { actor: string; productKey: string; amountCents: number; currency: string | null; reason: string | null },
): Promise<{ previousCents: number | null; newCents: number }> {
  const { rows } = await tx.query<{ previous_cents: number | null; new_cents: number }>(
    `SELECT * FROM set_product_price($1, $2, $3, $4, $5)`,
    [input.actor, input.productKey, input.amountCents, input.currency, input.reason],
  );
  const r = rows[0];
  return { previousCents: r?.previous_cents ?? null, newCents: r?.new_cents ?? input.amountCents };
}

export async function setProductAvailability(
  tx: Queryable,
  input: { actor: string; productKey: string; availability: Availability; reason: string | null },
): Promise<Availability> {
  // out_availability, not availability: see the comment in the function. The
  // OUT parameters are named distinctly so they cannot shadow a column.
  const { rows } = await tx.query<{ out_availability: Availability }>(
    `SELECT * FROM set_product_availability($1, $2, $3, $4)`,
    [input.actor, input.productKey, input.availability, input.reason],
  );
  return rows[0]?.out_availability ?? input.availability;
}

export interface UpsertProductInput {
  actor: string;
  productKey: string;
  name: string;
  description: string | null;
  service: Service;
  serviceItem: string | null;
  pricingModel: PricingModel;
  amountCents: number | null;
  currency: string | null;
  billingType: BillingType;
  billingInterval: "month" | "year" | null;
  availability: Availability | null;
  unavailableReason: string | null;
  includedUnits: number | null;
  usageUnit: string | null;
  overageCentsPerUnit: number | null;
  maxQuantityPerCheckout: number | null;
}

export async function upsertProduct(tx: Queryable, input: UpsertProductInput): Promise<string> {
  const { rows } = await tx.query<{ upsert_product: string }>(
    `SELECT upsert_product($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       AS upsert_product`,
    [
      input.actor, input.productKey, input.name, input.description, input.service,
      input.serviceItem, input.pricingModel, input.amountCents, input.currency,
      input.billingType, input.billingInterval, input.availability, input.unavailableReason,
      input.includedUnits, input.usageUnit, input.overageCentsPerUnit,
      input.maxQuantityPerCheckout,
    ],
  );
  const id = rows[0]?.upsert_product;
  if (!id) throw new Error("upsert_product returned no id");
  return id;
}

/* ===================================================== checkout sessions == */

export interface OpenedSession {
  id: string;
  reference: string;
  amountCents: number;
  unitAmountCents: number;
  currency: string;
  quantity: number;
  expiresAt: string;
  productId: string;
  productKey: string;
  productName: string;
}

/**
 * Opens a session at the catalogue's price.
 *
 * Note what this signature does not have: an amount. The price is read inside
 * the function from the product row, so there is no parameter a handler could
 * populate from a request body even by accident. That is the whole defence
 * against the most common way a checkout is exploited, and it is a property of
 * the type rather than a rule someone has to remember.
 */
export async function openCheckoutSession(
  tx: OrgScope,
  input: {
    productKey: string;
    quantity: number;
    customerEmail: string;
    reference: string;
    userId: string | null;
    targetApiKeyId: string | null;
    ttlMinutes: number;
  },
): Promise<OpenedSession> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM open_checkout_session($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      tx.organizationId, input.productKey, input.quantity, input.customerEmail,
      input.reference, input.userId, input.targetApiKeyId, input.ttlMinutes,
    ],
  );
  const r = rows[0];
  if (!r) throw new Error("open_checkout_session returned no row");
  return {
    id: r["id"] as string,
    reference: r["reference"] as string,
    amountCents: r["amount_cents"] as number,
    unitAmountCents: r["unit_amount_cents"] as number,
    currency: r["currency"] as string,
    quantity: r["quantity"] as number,
    expiresAt: iso(r["expires_at"]),
    productId: r["product_id"] as string,
    productKey: r["product_key"] as string,
    productName: r["product_name"] as string,
  };
}

export async function attachAuthorization(
  tx: Queryable,
  reference: string,
  authorizationUrl: string,
  accessCode: string,
): Promise<void> {
  await tx.query(`SELECT attach_checkout_authorization($1, $2, $3)`, [
    reference, authorizationUrl, accessCode,
  ]);
}

export interface SessionRow {
  id: string;
  reference: string;
  productKey: string;
  productName: string;
  quantity: number;
  amountCents: number;
  currency: string;
  status: string;
  customerEmail: string;
  authorizationUrl: string | null;
  createdAt: string;
  expiresAt: string;
  settledAt: string | null;
}

export async function listCheckoutSessions(tx: OrgScope, limit: number): Promise<SessionRow[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT s.id, s.reference, p.product_key, p.name AS product_name, s.quantity,
            s.amount_cents, s.currency, s.status, s.customer_email, s.authorization_url,
            s.created_at, s.expires_at, s.settled_at
       FROM checkout_sessions s
       JOIN billing_products p ON p.id = s.product_id
      ORDER BY s.created_at DESC
      LIMIT $1`,
    [Math.max(1, Math.min(limit, 100))],
  );
  return rows.map((r) => ({
    id: r["id"] as string,
    reference: r["reference"] as string,
    productKey: r["product_key"] as string,
    productName: r["product_name"] as string,
    quantity: r["quantity"] as number,
    amountCents: r["amount_cents"] as number,
    currency: r["currency"] as string,
    status: r["status"] as string,
    customerEmail: r["customer_email"] as string,
    authorizationUrl: (r["authorization_url"] as string | null) ?? null,
    createdAt: iso(r["created_at"]),
    expiresAt: iso(r["expires_at"]),
    settledAt: r["settled_at"] ? iso(r["settled_at"]) : null,
  }));
}

/*
 * There is deliberately no "find a session by reference" read here.
 *
 * The webhook needs one and cannot have one. It arrives with no tenant — which
 * organization the payment concerns is exactly what is being established — and
 * checkout_sessions carries a forced tenant policy, so a SELECT under the
 * application role with no tenant set matches nothing at all. That is row-level
 * security working, not a bug to route around.
 *
 * A helper that looked it up anyway would return null forever and read like a
 * missing session rather than a missing tenant, which is a subtle and expensive
 * way to lose a payment. The lookup therefore lives inside
 * settle_checkout_session, which runs as the definer and reports an unknown
 * reference as an outcome.
 */

/* ========================================================== settlement == */

export type SettlementOutcome = "settled" | "already_recorded" | "recorded_unpaid" | "unknown_reference";

export interface SettlementResult {
  outcome: SettlementOutcome;
  transactionId: string | null;
  entitlementId: string | null;
  organizationId: string | null;
  productKey: string | null;
  grantedUnits: number | null;
  apiKeyId: string | null;
}

export interface SettleInput {
  reference: string;
  status: "success" | "failed" | "abandoned" | "reversed";
  amountCents: number | null;
  currency: string | null;
  customerEmail: string | null;
  paidAt: string | null;
  providerTransactionId: string | null;
  channel: string | null;
  /**
   * True only when this service called Paystack's verify endpoint and read
   * back a success. The database refuses a settlement that claims otherwise,
   * so passing this is not a formality.
   */
  verifiedWithProvider: boolean;
  recordedVia: "webhook" | "callback-verify" | "operator";
}

export async function settleCheckoutSession(
  tx: Queryable,
  input: SettleInput,
): Promise<SettlementResult> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM settle_checkout_session($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      input.reference, input.status, input.amountCents, input.currency, input.customerEmail,
      input.paidAt, input.providerTransactionId, input.channel,
      input.verifiedWithProvider, input.recordedVia,
    ],
  );
  const r = rows[0];
  if (!r) throw new Error("settle_checkout_session returned no row");
  return {
    outcome: r["outcome"] as SettlementOutcome,
    transactionId: (r["transaction_id"] as string | null) ?? null,
    entitlementId: (r["entitlement_id"] as string | null) ?? null,
    organizationId: (r["organization_id"] as string | null) ?? null,
    productKey: (r["product_key"] as string | null) ?? null,
    grantedUnits: (r["granted_units"] as number | null) ?? null,
    apiKeyId: (r["api_key_id"] as string | null) ?? null,
  };
}

export async function bindEntitlementToApiKey(
  tx: Queryable,
  entitlementId: string,
  apiKeyId: string,
): Promise<boolean> {
  const { rows } = await tx.query<{ bind_entitlement_to_api_key: boolean }>(
    `SELECT bind_entitlement_to_api_key($1, $2) AS bind_entitlement_to_api_key`,
    [entitlementId, apiKeyId],
  );
  return rows[0]?.bind_entitlement_to_api_key === true;
}

/* ========================================================= entitlements == */

export interface EntitlementRow {
  id: string;
  productKey: string;
  productName: string;
  service: Service;
  status: string;
  includedUnits: number;
  consumedUnits: number;
  remainingUnits: number;
  usageUnit: string;
  apiKeyId: string | null;
  apiKeyPrefix: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  revokedReason: string | null;
  createdAt: string;
}

export async function listEntitlements(
  tx: OrgScope,
  opts: { activeOnly?: boolean } = {},
): Promise<EntitlementRow[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT e.id, p.product_key, p.name AS product_name, p.service, e.status,
            e.included_units, e.consumed_units, e.usage_unit, e.api_key_id, k.prefix,
            e.period_start, e.period_end, e.revoked_reason, e.created_at
       FROM entitlements e
       JOIN billing_products p ON p.id = e.product_id
       LEFT JOIN api_keys k ON k.id = e.api_key_id
      WHERE ($1::boolean IS NOT TRUE OR e.status = 'active')
      ORDER BY e.created_at DESC
      LIMIT 200`,
    [opts.activeOnly ?? false],
  );
  return rows.map((r) => {
    const included = r["included_units"] as number;
    const consumed = r["consumed_units"] as number;
    return {
      id: r["id"] as string,
      productKey: r["product_key"] as string,
      productName: r["product_name"] as string,
      service: r["service"] as Service,
      status: r["status"] as string,
      includedUnits: included,
      consumedUnits: consumed,
      remainingUnits: Math.max(0, included - consumed),
      usageUnit: r["usage_unit"] as string,
      apiKeyId: (r["api_key_id"] as string | null) ?? null,
      apiKeyPrefix: (r["prefix"] as string | null) ?? null,
      periodStart: r["period_start"] ? iso(r["period_start"]) : null,
      periodEnd: r["period_end"] ? iso(r["period_end"]) : null,
      revokedReason: (r["revoked_reason"] as string | null) ?? null,
      createdAt: iso(r["created_at"]),
    };
  });
}

export interface ConsumeResult {
  allowed: boolean;
  entitlementId: string | null;
  remainingUnits: number;
  reason: string | null;
}

/**
 * Spends units of an allowance.
 *
 * Returns `allowed: false` rather than throwing when nothing is left — an
 * exhausted allowance is an answer to the customer ("buy more"), not a fault
 * in the service. The caller turns it into a 402.
 */
export async function consumeEntitlement(
  tx: OrgScope,
  input: {
    productKey: string;
    units: number;
    consumerType: string;
    consumerId: string | null;
    apiKeyId: string | null;
  },
): Promise<ConsumeResult> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM consume_entitlement($1, $2, $3, $4, $5, $6)`,
    [
      tx.organizationId, input.productKey, input.units, input.consumerType,
      input.consumerId, input.apiKeyId,
    ],
  );
  const r = rows[0];
  return {
    allowed: r?.["allowed"] === true,
    entitlementId: (r?.["entitlement_id"] as string | null) ?? null,
    remainingUnits: (r?.["remaining_units"] as number | null) ?? 0,
    reason: (r?.["reason"] as string | null) ?? null,
  };
}

export async function revokeEntitlement(
  tx: OrgScope,
  input: { actor: string | null; entitlementId: string; reason: string },
): Promise<boolean> {
  const { rows } = await tx.query<{ revoke_entitlement: boolean }>(
    `SELECT revoke_entitlement($1, $2, $3, $4) AS revoke_entitlement`,
    [input.actor, input.entitlementId, input.reason, tx.organizationId],
  );
  return rows[0]?.revoke_entitlement === true;
}

export async function renewEntitlement(
  tx: Queryable,
  input: { actor: string; entitlementId: string; note: string | null },
): Promise<string> {
  const { rows } = await tx.query<{ renew_entitlement: string }>(
    `SELECT renew_entitlement($1, $2, $3) AS renew_entitlement`,
    [input.actor, input.entitlementId, input.note],
  );
  const id = rows[0]?.renew_entitlement;
  if (!id) throw new Error("renew_entitlement returned no id");
  return id;
}

export async function grantEntitlement(
  tx: Queryable,
  input: {
    actor: string;
    organizationId: string;
    productKey: string;
    units: number;
    note: string;
    apiKeyId: string | null;
  },
): Promise<string> {
  const { rows } = await tx.query<{ grant_entitlement: string }>(
    `SELECT grant_entitlement($1, $2, $3, $4, $5, $6) AS grant_entitlement`,
    [input.actor, input.organizationId, input.productKey, input.units, input.note, input.apiKeyId],
  );
  const id = rows[0]?.grant_entitlement;
  if (!id) throw new Error("grant_entitlement returned no id");
  return id;
}

/* ============================================================ purchases == */

export interface TransactionRow {
  id: string;
  reference: string;
  productKey: string;
  status: string;
  amountCents: number;
  currency: string;
  paidAt: string | null;
  verifiedWithProvider: boolean;
  recordedVia: string;
  createdAt: string;
}

export async function listTransactions(tx: OrgScope, limit: number): Promise<TransactionRow[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT t.id, t.reference, p.product_key, t.status, t.amount_cents, t.currency,
            t.paid_at, t.verified_with_provider, t.recorded_via, t.created_at
       FROM payment_transactions t
       JOIN billing_products p ON p.id = t.product_id
      ORDER BY t.created_at DESC
      LIMIT $1`,
    [Math.max(1, Math.min(limit, 100))],
  );
  return rows.map((r) => ({
    id: r["id"] as string,
    reference: r["reference"] as string,
    productKey: r["product_key"] as string,
    status: r["status"] as string,
    amountCents: r["amount_cents"] as number,
    currency: r["currency"] as string,
    paidAt: r["paid_at"] ? iso(r["paid_at"]) : null,
    verifiedWithProvider: r["verified_with_provider"] === true,
    recordedVia: r["recorded_via"] as string,
    createdAt: iso(r["created_at"]),
  }));
}

/** What an organization has consumed, per product, for the billing page. */
export async function usageByProduct(
  tx: OrgScope,
  days: number,
): Promise<{ productKey: string; units: number; uses: number }[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT p.product_key, COALESCE(sum(u.units), 0)::int AS units, count(*)::int AS uses
       FROM entitlement_usage u
       JOIN entitlements e ON e.id = u.entitlement_id
       JOIN billing_products p ON p.id = e.product_id
      WHERE u.created_at >= now() - make_interval(days => $1)
      GROUP BY p.product_key
      ORDER BY units DESC`,
    [Math.max(1, Math.min(days, 3650))],
  );
  return rows.map((r) => ({
    productKey: r["product_key"] as string,
    units: r["units"] as number,
    uses: r["uses"] as number,
  }));
}

/* ====================================================== administration == */

export async function adminRecentTransactions(
  tx: Queryable,
  actor: string,
  limit: number,
): Promise<Record<string, unknown>[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM admin_recent_transactions($1, $2)`,
    [actor, limit],
  );
  return rows.map((r) => ({
    id: r["id"],
    reference: r["reference"],
    organizationSlug: r["organization_slug"],
    productKey: r["product_key"],
    status: r["status"],
    amountCents: r["amount_cents"],
    currency: r["currency"],
    verifiedWithProvider: r["verified_with_provider"] === true,
    recordedVia: r["recorded_via"],
    paidAt: r["paid_at"] ? iso(r["paid_at"]) : null,
    createdAt: iso(r["created_at"]),
  }));
}

export async function adminEntitlements(
  tx: Queryable,
  actor: string,
  limit: number,
): Promise<Record<string, unknown>[]> {
  const { rows } = await tx.query<Record<string, unknown>>(
    `SELECT * FROM admin_entitlement_overview($1, $2)`,
    [actor, limit],
  );
  return rows.map((r) => ({
    id: r["id"],
    organizationSlug: r["organization_slug"],
    productKey: r["product_key"],
    status: r["status"],
    includedUnits: r["included_units"],
    consumedUnits: r["consumed_units"],
    usageUnit: r["usage_unit"],
    apiKeyPrefix: (r["api_key_prefix"] as string | null) ?? null,
    periodEnd: r["period_end"] ? iso(r["period_end"]) : null,
    createdAt: iso(r["created_at"]),
  }));
}

export async function expireStaleSessions(tx: Queryable, limit: number): Promise<number> {
  const { rows } = await tx.query<{ expire_stale_checkout_sessions: number }>(
    `SELECT expire_stale_checkout_sessions($1) AS expire_stale_checkout_sessions`,
    [limit],
  );
  return rows[0]?.expire_stale_checkout_sessions ?? 0;
}

/** Records which allowance paid for an Adam verification. */
export async function attachVerificationEntitlement(
  tx: OrgScope,
  verificationId: string,
  entitlementId: string | null,
  paymentState: "not-collected" | "entitlement" | "free",
): Promise<void> {
  await tx.query(
    `UPDATE adam_verifications
        SET entitlement_id = $2, payment_state = $3, updated_at = now()
      WHERE id = $1`,
    [verificationId, entitlementId, paymentState],
  );
}

/* ============================================================== mapping == */

function toProduct(r: Record<string, unknown>): ProductRow {
  return {
    id: r["id"] as string,
    productKey: r["product_key"] as string,
    name: r["name"] as string,
    description: (r["description"] as string | null) ?? null,
    service: r["service"] as Service,
    serviceItem: (r["service_item"] as string | null) ?? null,
    pricingModel: r["pricing_model"] as PricingModel,
    amountCents: (r["amount_cents"] as number | null) ?? null,
    currency: r["currency"] as string,
    billingType: r["billing_type"] as BillingType,
    billingInterval: (r["billing_interval"] as "month" | "year" | null) ?? null,
    availability: r["availability"] as Availability,
    unavailableReason: (r["unavailable_reason"] as string | null) ?? null,
    includedUnits: (r["included_units"] as number | null) ?? null,
    usageUnit: (r["usage_unit"] as string | null) ?? null,
    overageCentsPerUnit: (r["overage_cents_per_unit"] as number | null) ?? null,
    maxQuantityPerCheckout: r["max_quantity_per_checkout"] as number,
    updatedAt: iso(r["updated_at"]),
  };
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
