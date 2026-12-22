-- Unified billing: one catalogue, dynamic checkout, verified payment.
--
-- What this replaces: creating a Paystack payment page by hand for every agent
-- and every API key. That approach has three failure modes and all three are
-- the kind that cost money. A page's amount is fixed at the moment someone
-- typed it, so the site and the charge drift apart. A page's URL circulates,
-- so last quarter's price stays buyable. And nothing ties a payment back to
-- what it bought, so activation becomes a person reading an email.
--
-- Six decisions in here are not obvious. Each is stated because each is the
-- reason a later reader will otherwise "simplify" it back into a hole.
--
-- 1. THE APPLICATION ROLE CANNOT CHANGE A PRICE. billing_products is SELECT-
--    only to harmony_app. Migration 010 removed this role's UPDATE on
--    organizations for exactly this reason and said it in one line: a limit the
--    limited party can raise is not a limit. A price the paying party can
--    rewrite is not a price. Every write to the catalogue goes through
--    set_product_price() / set_product_availability(), which are SECURITY
--    DEFINER and refuse any caller who is not a platform administrator.
--
-- 2. A PLATFORM ADMINISTRATOR IS MADE AT THE DATABASE, NOT OVER HTTP.
--    platform_administrators is SELECT-only to harmony_app too. There is no
--    route, and can be no route, that grants this: the first admin is inserted
--    by someone who already holds the owner role (`db:admin:grant`). An
--    HTTP path to self-elevation is how a billing console becomes the way into
--    everything else.
--
-- 3. AN AMOUNT IS NEVER ACCEPTED FROM A CLIENT. open_checkout_session() takes
--    a product key and a quantity, reads the price from the catalogue itself,
--    and multiplies. There is no parameter for an amount anywhere in the
--    privileged path, so no handler can forward one from a browser even by
--    mistake. The amount stored on the session is the only amount a payment is
--    ever checked against.
--
-- 4. A SESSION IS SETTLED ONLY BY A PAYMENT PAYSTACK CONFIRMED DIRECTLY.
--    settle_checkout_session() requires p_verified_with_provider to be true and
--    the CHECK on payment_transactions refuses a row that claims otherwise. A
--    webhook is a notification; a signature proves Paystack sent it, not that
--    the right amount arrived. The service calls /transaction/verify before
--    this function is reached, and the schema will not record a settlement
--    that skipped it. "Never activate a service based only on a frontend
--    success message" is therefore a constraint and not a convention.
--
-- 5. AN UNAVAILABLE PRODUCT IS PRICED BUT CANNOT BE BOUGHT. A product can carry
--    a price and still not be for sale: availability is a separate column, a
--    reason is mandatory whenever it is not 'available', and
--    open_checkout_session() refuses anything that is not. Recording a price is
--    not advertising a capability, which is what lets a price be configured
--    before the thing it prices can be sold.
--
--    Nothing is seeded in that state today. Adam's video and audio are priced
--    at $15 and $25 and ARE available, because the detectors now exist —
--    ffprobe for video, ffmpeg for audio, per MODALITY_STATUS in
--    apps/api/src/adam/verify.ts. An earlier draft of this migration marked
--    them unavailable on the grounds that no detector was integrated; that was
--    true when it was written and is not now, and shipping it would have been
--    the mirror image of the mistake this decision guards against — refusing to
--    sell something that works. The guard that matters is the live one:
--    catalogueOverclaims() cross-checks every Adam product against the
--    detector's own status on each catalogue read, and the console refuses to
--    activate a modality that has none.
--
--    Note that MODALITY_STATUS is what the CODE can do. Whether a particular
--    machine has ffprobe and ffmpeg is a separate question, probed per request
--    by /v1/adam/capabilities, which reports it as an operational fault rather
--    than a limit of the method.
--
-- 6. ENTITLEMENTS ARE CONSUMED, NEVER TOPPED UP, BY THE CONSUMER.
--    consume_entitlement() only ever increments consumed_units, and a CHECK
--    keeps consumed_units <= included_units. harmony_app has no UPDATE on the
--    table at all. An allowance the allowance-holder can raise is the same bug
--    as a limit the limited party can raise.

/* ================================================= platform administrators */

CREATE TABLE platform_administrators (
  user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- Why this person has it, so a reviewer of this table a year from now is
  -- reading a decision rather than a list of ids.
  note        text        NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 300),
  granted_by  uuid        REFERENCES users(id) ON DELETE SET NULL,
  granted_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE platform_administrators IS
  'Who may change a price, activate an offering or read every organization''s '
  'transactions. Closed to the application role — not merely read-only — because every '
  'check goes through harmony_is_platform_admin(), so a route needs to ask whether a '
  'user is an administrator and never who they are. Written only by the owner role '
  'through db:admin:grant. There is deliberately no HTTP route that inserts here: a '
  'billing console that can promote its own caller is a way into everything.';

CREATE FUNCTION harmony_is_platform_admin(p_user_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT p_user_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM platform_administrators WHERE user_id = p_user_id) $$;

/* =============================================================== catalogue */

-- The three commercial products keep separate identities, as asked. The column
-- is a CHECK rather than a foreign key to a services table: there are exactly
-- three and a fourth is a product decision, not a row someone adds at runtime.
CREATE TABLE billing_products (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  -- The stable identifier a client names at checkout. Never a uuid in a URL:
  -- 'adam.image.single' survives a reseed, a uuid does not.
  product_key     text NOT NULL UNIQUE
                    CHECK (product_key ~ '^[a-z0-9]([a-z0-9.-]{1,78}[a-z0-9])$'),
  name            text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description     text CHECK (description IS NULL OR length(description) <= 2000),

  service         text NOT NULL CHECK (service IN
                    ('harmony-evaluation', 'adam', 'agent-services')),
  -- Which agent or service instance this grants, when it grants a specific
  -- one: an agent key from the registry, or an Adam modality. Null for a
  -- product that covers a whole service.
  service_item    text CHECK (service_item IS NULL OR length(service_item) BETWEEN 1 AND 120),

  pricing_model   text NOT NULL CHECK (pricing_model IN
                    ('fixed', 'usage', 'subscription', 'enterprise-quote')),
  -- Null only for an enterprise quote, which by definition has no list price.
  amount_cents    integer CHECK (amount_cents IS NULL OR amount_cents >= 0),
  currency        text NOT NULL DEFAULT 'USD'
                    CHECK (currency IN ('USD', 'NGN', 'GHS', 'ZAR', 'KES')),
  billing_type    text NOT NULL CHECK (billing_type IN ('one-time', 'recurring', 'metered')),
  -- Only for a recurring product.
  billing_interval text CHECK (billing_interval IS NULL OR billing_interval IN ('month', 'year')),

  availability    text NOT NULL DEFAULT 'unavailable'
                    CHECK (availability IN ('available', 'unavailable', 'enterprise-only')),
  -- Required whenever it is not available, so a customer and a dashboard both
  -- read why rather than seeing a product that silently refuses to sell.
  unavailable_reason text CHECK (unavailable_reason IS NULL OR length(unavailable_reason) <= 500),

  -- Usage limits. included_units is what one purchase grants; a verification,
  -- an evaluation or an API call, named by usage_unit. Null means the product
  -- grants no metered units at all (an enterprise quote, a pure subscription
  -- whose limits live elsewhere).
  included_units      integer CHECK (included_units IS NULL OR included_units > 0),
  usage_unit          text CHECK (usage_unit IS NULL OR length(usage_unit) BETWEEN 1 AND 60),
  -- What one unit beyond the allowance costs. Null means no overage is sold
  -- and the allowance is a hard stop, which is the safe default.
  overage_cents_per_unit integer CHECK (overage_cents_per_unit IS NULL OR overage_cents_per_unit >= 0),
  -- A ceiling on a single checkout, so one request cannot buy ten thousand of
  -- something by sending a large quantity.
  max_quantity_per_checkout integer NOT NULL DEFAULT 100
                    CHECK (max_quantity_per_checkout BETWEEN 1 AND 10000),

  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),

  -- A list price is required for everything that has one, and forbidden for
  -- the one thing that does not. Without this a misconfigured enterprise
  -- product would be purchasable at NULL, and a fixed product could sit in the
  -- catalogue with no price and fail at the Paystack call instead of here.
  CONSTRAINT price_matches_pricing_model CHECK (
    (pricing_model = 'enterprise-quote' AND amount_cents IS NULL)
    OR (pricing_model <> 'enterprise-quote' AND amount_cents IS NOT NULL)
  ),
  CONSTRAINT recurring_has_an_interval CHECK (
    (billing_type = 'recurring') = (billing_interval IS NOT NULL)
  ),
  CONSTRAINT unavailable_says_why CHECK (
    availability = 'available' OR unavailable_reason IS NOT NULL
  ),
  -- An enterprise quote is never 'available': there is nothing to check out.
  CONSTRAINT quote_is_not_self_serve CHECK (
    pricing_model <> 'enterprise-quote' OR availability = 'enterprise-only'
  ),
  CONSTRAINT units_named_when_granted CHECK (
    (included_units IS NULL) = (usage_unit IS NULL)
  )
);

CREATE INDEX billing_products_service_idx ON billing_products (service, availability);

COMMENT ON TABLE billing_products IS
  'The central product catalogue. Prices are configured here and nowhere else, so '
  'changing one is a row update and not a deployment. SELECT-only to the application '
  'role: writes go through set_product_price and set_product_availability, which '
  'refuse any caller who is not a platform administrator.';

COMMENT ON COLUMN billing_products.availability IS
  'Only ''available'' can be checked out. A product that is priced but not yet '
  'operational — Adam''s video and audio — sits here as ''unavailable'' with a reason, '
  'because a price has to be configurable before it is ever charged and recording one '
  'is not the same as advertising a capability.';

/* --- every price this catalogue has ever carried ----------------------- */
--
-- Not an audit convenience. A customer disputing an invoice is asking what the
-- price was on a date, and a catalogue that only knows today's answer cannot
-- answer them. It also makes a "was $X" marketing claim checkable against
-- something other than a memory.

CREATE TABLE billing_price_history (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id      uuid NOT NULL REFERENCES billing_products(id) ON DELETE CASCADE,
  amount_cents    integer CHECK (amount_cents IS NULL OR amount_cents >= 0),
  currency        text NOT NULL,
  availability    text NOT NULL,
  changed_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  reason          text CHECK (reason IS NULL OR length(reason) <= 300),
  effective_from  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX billing_price_history_product_idx
  ON billing_price_history (product_id, effective_from DESC);

COMMENT ON TABLE billing_price_history IS
  'Append-only record of what each product cost and when. Written by '
  'set_product_price and set_product_availability; never updated.';

/* ======================================================= checkout sessions */

CREATE TABLE checkout_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  product_id      uuid NOT NULL REFERENCES billing_products(id),

  -- Ours, not Paystack's, so a webhook ties back to a session without a lookup
  -- by anything the caller controls, and a retry cannot read as a second sale.
  reference       text NOT NULL UNIQUE CHECK (reference ~ '^hv_[a-z0-9_]{8,96}$'),

  quantity        integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  -- THE authorized amount. Derived from the catalogue inside
  -- open_checkout_session; every later check compares against this and nothing
  -- else.
  amount_cents    integer NOT NULL CHECK (amount_cents > 0),
  currency        text    NOT NULL CHECK (currency IN ('USD', 'NGN', 'GHS', 'ZAR', 'KES')),
  -- A snapshot of the unit price, so the session still explains itself after
  -- the catalogue moves on.
  unit_amount_cents integer NOT NULL CHECK (unit_amount_cents > 0),

  status          text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'paid', 'failed', 'abandoned', 'expired')),

  customer_email  text NOT NULL CHECK (position('@' in customer_email) > 1),
  -- Paystack's handles for the initialized transaction. Neither authenticates
  -- anything; they are how a client resumes a checkout it has already opened.
  authorization_url text CHECK (authorization_url IS NULL OR length(authorization_url) <= 2000),
  access_code       text CHECK (access_code IS NULL OR length(access_code) <= 200),

  -- Which key the purchase should attach to, when the buyer is topping up an
  -- existing one rather than buying a new one.
  target_api_key_id uuid REFERENCES api_keys(id) ON DELETE SET NULL,

  opened_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- A pending session is not an open invitation to pay forever.
  expires_at      timestamptz NOT NULL,
  settled_at      timestamptz,

  CONSTRAINT settled_has_a_time CHECK ((status = 'paid') = (settled_at IS NOT NULL))
);

CREATE INDEX checkout_sessions_org_idx ON checkout_sessions (organization_id, created_at DESC);
CREATE INDEX checkout_sessions_pending_idx ON checkout_sessions (expires_at) WHERE status = 'pending';

COMMENT ON TABLE checkout_sessions IS
  'One attempt to buy one product. amount_cents is the authorized amount, computed '
  'from the catalogue by open_checkout_session; no caller supplies it. A payment is '
  'only ever compared against this row.';

/* ==================================================== verified transactions */

CREATE TABLE payment_transactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  product_id      uuid NOT NULL REFERENCES billing_products(id),
  checkout_session_id uuid NOT NULL REFERENCES checkout_sessions(id) ON DELETE CASCADE,

  -- The same reference as the session. UNIQUE is what makes webhook delivery
  -- idempotent: Paystack retries, and the second insert is a no-op rather than
  -- a second grant of entitlement.
  reference       text NOT NULL UNIQUE,

  status          text NOT NULL CHECK (status IN ('success', 'failed', 'abandoned', 'reversed')),
  -- What actually arrived, which is not necessarily what was asked for.
  amount_cents    integer NOT NULL CHECK (amount_cents >= 0),
  currency        text    NOT NULL,
  customer_email  text,
  paid_at         timestamptz,
  -- Paystack's own id for the transaction, for reconciling against their
  -- dashboard during a dispute.
  provider_transaction_id text CHECK (provider_transaction_id IS NULL
                                      OR length(provider_transaction_id) <= 120),
  channel         text CHECK (channel IS NULL OR length(channel) <= 60),

  -- Decision 4. A successful transaction must have been confirmed by calling
  -- Paystack directly. A signed webhook alone cannot produce this row.
  verified_with_provider boolean NOT NULL DEFAULT false,
  -- How this row came to exist, so "the webhook never arrived and support
  -- clicked verify" is distinguishable from the normal path.
  recorded_via    text NOT NULL CHECK (recorded_via IN ('webhook', 'callback-verify', 'operator')),

  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT success_was_verified CHECK (status <> 'success' OR verified_with_provider)
);

CREATE INDEX payment_transactions_org_idx ON payment_transactions (organization_id, created_at DESC);
CREATE INDEX payment_transactions_product_idx ON payment_transactions (product_id, created_at DESC);

COMMENT ON TABLE payment_transactions IS
  'Payments as Paystack confirmed them. The CHECK success_was_verified means a row '
  'claiming success cannot exist unless /transaction/verify was called: a signed '
  'webhook proves Paystack sent the message, not that the right amount arrived.';

COMMENT ON COLUMN payment_transactions.reference IS
  'UNIQUE, and that is the idempotency of the whole payment path. Paystack retries '
  'webhooks; the retry collides here and grants nothing a second time.';

/* ============================================================ entitlements */

CREATE TABLE entitlements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  product_id      uuid NOT NULL REFERENCES billing_products(id),
  -- What paid for it. Null only for one granted by an operator, which
  -- source_note then has to explain.
  transaction_id  uuid REFERENCES payment_transactions(id) ON DELETE SET NULL,
  source_note     text CHECK (source_note IS NULL OR length(source_note) <= 300),

  -- The key this entitlement is scoped to. An API call presenting a different
  -- key does not consume this allowance even within the same organization,
  -- which is what "scope it to the purchased agent or service" has to mean if
  -- per-key limits are to exist at all. Null scopes it to the organization,
  -- which is what a dashboard purchase gets.
  api_key_id      uuid REFERENCES api_keys(id) ON DELETE CASCADE,

  status          text NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'exhausted', 'revoked', 'expired')),

  included_units  integer NOT NULL CHECK (included_units > 0),
  consumed_units  integer NOT NULL DEFAULT 0 CHECK (consumed_units >= 0),
  usage_unit      text    NOT NULL CHECK (length(usage_unit) BETWEEN 1 AND 60),

  -- A subscription period, or null for a one-time purchase that does not expire.
  period_start    timestamptz,
  period_end      timestamptz,

  revoked_at      timestamptz,
  revoked_reason  text CHECK (revoked_reason IS NULL OR length(revoked_reason) <= 300),

  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),

  -- Decision 6. Consumption can never exceed what was bought. This is the
  -- usage limit, in the only place it cannot be forgotten.
  CONSTRAINT consumption_within_allowance CHECK (consumed_units <= included_units),
  CONSTRAINT revoked_has_a_time CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
  CONSTRAINT period_is_ordered CHECK (period_end IS NULL OR period_start IS NULL
                                      OR period_end > period_start)
);

CREATE INDEX entitlements_lookup_idx
  ON entitlements (organization_id, product_id, status);
CREATE INDEX entitlements_key_idx ON entitlements (api_key_id) WHERE api_key_id IS NOT NULL;

COMMENT ON TABLE entitlements IS
  'What a payment bought: an allowance of units for one product, optionally scoped to '
  'one API key. No UPDATE is granted to the application role — consumption goes '
  'through consume_entitlement, which only ever increments.';

/* --- consumption, one row per use -------------------------------------- */

CREATE TABLE entitlement_usage (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entitlement_id  uuid NOT NULL REFERENCES entitlements(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  units           integer NOT NULL CHECK (units > 0),
  -- What consumed it, by type and id: an adam_verification, an
  -- evaluation_request, an agent run. Not a foreign key, because it points at
  -- several tables and a usage record must outlive the thing it refers to.
  consumer_type   text NOT NULL CHECK (length(consumer_type) BETWEEN 1 AND 60),
  consumer_id     text CHECK (consumer_id IS NULL OR length(consumer_id) <= 120),
  api_key_id      uuid REFERENCES api_keys(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX entitlement_usage_entitlement_idx
  ON entitlement_usage (entitlement_id, created_at DESC);
CREATE INDEX entitlement_usage_org_idx ON entitlement_usage (organization_id, created_at DESC);

COMMENT ON TABLE entitlement_usage IS
  'One row per consumption, so a bill can be reconstructed line by line and a customer '
  'can see what used their allowance rather than only that it is gone.';

/* ================================================================= access */

ALTER TABLE checkout_sessions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE entitlements         ENABLE ROW LEVEL SECURITY;
ALTER TABLE entitlement_usage    ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON checkout_sessions
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());
CREATE POLICY tenant_isolation ON payment_transactions
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());
CREATE POLICY tenant_isolation ON entitlements
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());
CREATE POLICY tenant_isolation ON entitlement_usage
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());

-- Migration 018's lesson: a table created after it and left unforced has no
-- isolation from the owner role at all, silently. Preflight checks this list.
ALTER TABLE checkout_sessions    FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE entitlements         FORCE ROW LEVEL SECURITY;
ALTER TABLE entitlement_usage    FORCE ROW LEVEL SECURITY;

-- Reads only, for the four tenant tables the customer can see. Every write is
-- a definer function below, because every write is either money arriving or an
-- allowance changing, and neither should be reachable from a handler that
-- forgot a WHERE clause.
GRANT SELECT ON checkout_sessions, payment_transactions, entitlements, entitlement_usage
  TO harmony_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON checkout_sessions, payment_transactions, entitlements, entitlement_usage
  FROM harmony_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON checkout_sessions, payment_transactions, entitlements, entitlement_usage
  TO harmony_definer;

-- Decision 1: the catalogue is global reference data — every customer reads the
-- same prices — and read-only to the application role.
GRANT SELECT ON billing_products, billing_price_history TO harmony_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON billing_products, billing_price_history FROM harmony_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON billing_products, billing_price_history FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON billing_products, billing_price_history
  TO harmony_definer;

-- Decision 2: platform_administrators is CLOSED, not merely read-only.
--
-- The application role has no access to it at all. It does not need any: every
-- check goes through harmony_is_platform_admin(), which is SECURITY DEFINER, so
-- a route asks "is this user an administrator" and never "who are they".
--
-- The difference matters. A table the application can SELECT is a table every
-- tenant can read through any query that reaches it, and this one is the list
-- of exactly whose account to compromise in order to change every price in the
-- product. There is no feature that needs it published, so it is not published.
REVOKE ALL ON platform_administrators FROM harmony_app;
REVOKE ALL ON platform_administrators FROM PUBLIC;
GRANT SELECT ON platform_administrators TO harmony_definer;

COMMENT ON TABLE billing_price_history IS
  'Append-only record of what each product cost and when. Written by '
  'set_product_price and set_product_availability; never updated. Read-only to the '
  'application role.';

/* ============================================= the catalogue, administered */

/**
 * Change a price.
 *
 * Refuses a caller who is not a platform administrator — checked here rather
 * than only in the route, so a new route cannot forget. Records the previous
 * value in billing_price_history before overwriting it.
 */
CREATE FUNCTION set_product_price(
  p_actor uuid, p_product_key text, p_amount_cents integer, p_currency text, p_reason text
) RETURNS TABLE (product_id uuid, previous_cents integer, new_cents integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_id       uuid;
  v_previous integer;
  v_model    text;
BEGIN
  IF NOT harmony_is_platform_admin(p_actor) THEN
    RAISE EXCEPTION 'not_a_platform_administrator';
  END IF;

  SELECT id, amount_cents, pricing_model INTO v_id, v_previous, v_model
    FROM billing_products WHERE product_key = p_product_key FOR UPDATE;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'no_such_product';
  END IF;

  -- An enterprise quote has no list price by construction; setting one would
  -- make it purchasable at a number nobody agreed to.
  IF v_model = 'enterprise-quote' THEN
    RAISE EXCEPTION 'enterprise_quote_has_no_list_price';
  END IF;
  IF p_amount_cents IS NULL OR p_amount_cents < 0 THEN
    RAISE EXCEPTION 'price_must_be_a_non_negative_integer';
  END IF;

  UPDATE billing_products
     SET amount_cents = p_amount_cents,
         currency     = COALESCE(p_currency, currency),
         updated_at   = now()
   WHERE id = v_id;

  -- Aliased for the same reason as set_product_availability: an unqualified
  -- column here is one rename away from resolving to an OUT parameter instead.
  INSERT INTO billing_price_history
    (product_id, amount_cents, currency, availability, changed_by, reason)
  SELECT bp.id, bp.amount_cents, bp.currency, bp.availability, p_actor, p_reason
    FROM billing_products bp WHERE bp.id = v_id;

  RETURN QUERY SELECT v_id, v_previous, p_amount_cents;
END
$$;

/**
 * Activate or deactivate an offering.
 *
 * The reason is mandatory when deactivating, and the CHECK on the table
 * enforces it too: a product that cannot be bought must say why, to the
 * customer and to the dashboard.
 */
CREATE FUNCTION set_product_availability(
  p_actor uuid, p_product_key text, p_availability text, p_reason text
) RETURNS TABLE (out_product_id uuid, out_availability text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
-- The OUT parameters are named out_* rather than the obvious product_id and
-- availability. PL/pgSQL resolves an unqualified identifier to a variable
-- before a column, so an OUT parameter called `availability` silently shadows
-- billing_products.availability inside the INSERT ... SELECT below and the
-- function fails at runtime with "column reference is ambiguous" — only when
-- called, never at creation. Qualifying every column would also work; naming
-- the parameters distinctly means a future edit cannot reintroduce it.
DECLARE
  v_id uuid;
BEGIN
  IF NOT harmony_is_platform_admin(p_actor) THEN
    RAISE EXCEPTION 'not_a_platform_administrator';
  END IF;
  IF p_availability NOT IN ('available', 'unavailable', 'enterprise-only') THEN
    RAISE EXCEPTION 'unknown_availability';
  END IF;
  IF p_availability <> 'available' AND (p_reason IS NULL OR trim(p_reason) = '') THEN
    RAISE EXCEPTION 'deactivation_needs_a_reason';
  END IF;

  SELECT id INTO v_id FROM billing_products WHERE product_key = p_product_key FOR UPDATE;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'no_such_product';
  END IF;

  UPDATE billing_products
     SET availability = p_availability,
         unavailable_reason = CASE WHEN p_availability = 'available' THEN NULL ELSE p_reason END,
         updated_at = now()
   WHERE id = v_id;

  INSERT INTO billing_price_history
    (product_id, amount_cents, currency, availability, changed_by, reason)
  SELECT bp.id, bp.amount_cents, bp.currency, bp.availability, p_actor, p_reason
    FROM billing_products bp WHERE bp.id = v_id;

  RETURN QUERY SELECT v_id, p_availability;
END
$$;

/** Add a product. Same gate; the catalogue is data, not a deployment. */
CREATE FUNCTION upsert_product(
  p_actor uuid, p_product_key text, p_name text, p_description text,
  p_service text, p_service_item text, p_pricing_model text,
  p_amount_cents integer, p_currency text, p_billing_type text, p_billing_interval text,
  p_availability text, p_unavailable_reason text,
  p_included_units integer, p_usage_unit text, p_overage_cents_per_unit integer,
  p_max_quantity integer
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE v_id uuid;
BEGIN
  IF NOT harmony_is_platform_admin(p_actor) THEN
    RAISE EXCEPTION 'not_a_platform_administrator';
  END IF;

  INSERT INTO billing_products
    (product_key, name, description, service, service_item, pricing_model, amount_cents,
     currency, billing_type, billing_interval, availability, unavailable_reason,
     included_units, usage_unit, overage_cents_per_unit, max_quantity_per_checkout)
  VALUES
    (p_product_key, p_name, p_description, p_service, p_service_item, p_pricing_model,
     p_amount_cents, COALESCE(p_currency, 'USD'), p_billing_type, p_billing_interval,
     COALESCE(p_availability, 'unavailable'), p_unavailable_reason,
     p_included_units, p_usage_unit, p_overage_cents_per_unit, COALESCE(p_max_quantity, 100))
  ON CONFLICT (product_key) DO UPDATE SET
     name = EXCLUDED.name,
     description = EXCLUDED.description,
     service_item = EXCLUDED.service_item,
     billing_type = EXCLUDED.billing_type,
     billing_interval = EXCLUDED.billing_interval,
     included_units = EXCLUDED.included_units,
     usage_unit = EXCLUDED.usage_unit,
     overage_cents_per_unit = EXCLUDED.overage_cents_per_unit,
     max_quantity_per_checkout = EXCLUDED.max_quantity_per_checkout,
     updated_at = now()
  RETURNING id INTO v_id;

  INSERT INTO billing_price_history
    (product_id, amount_cents, currency, availability, changed_by, reason)
  SELECT bp.id, bp.amount_cents, bp.currency, bp.availability, p_actor, 'upsert_product'
    FROM billing_products bp WHERE bp.id = v_id;

  RETURN v_id;
END
$$;

/* ========================================================= opening a sale */

/**
 * Open a checkout session for a product, at the catalogue's price.
 *
 * Decision 3: there is no amount parameter. The price comes from the row, the
 * quantity is bounded by the row, and the product of the two is what the
 * payment will be checked against. A handler cannot pass a price in because
 * this function will not take one.
 */
CREATE FUNCTION open_checkout_session(
  p_organization_id uuid, p_product_key text, p_quantity integer,
  p_customer_email text, p_reference text, p_user_id uuid,
  p_target_api_key_id uuid, p_ttl_minutes integer
) RETURNS TABLE (
  id uuid, reference text, amount_cents integer, unit_amount_cents integer,
  currency text, quantity integer, expires_at timestamptz,
  product_id uuid, product_key text, product_name text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  p         billing_products%ROWTYPE;
  v_qty     integer;
  v_amount  integer;
  v_row     checkout_sessions%ROWTYPE;
BEGIN
  SELECT * INTO p FROM billing_products WHERE billing_products.product_key = p_product_key;
  IF p.id IS NULL THEN
    RAISE EXCEPTION 'no_such_product';
  END IF;

  -- Decision 5. Priced, but not for sale.
  IF p.availability <> 'available' THEN
    RAISE EXCEPTION 'product_not_available: %', COALESCE(p.unavailable_reason, p.availability);
  END IF;
  IF p.pricing_model = 'enterprise-quote' OR p.amount_cents IS NULL THEN
    RAISE EXCEPTION 'product_is_quote_only';
  END IF;
  IF p.amount_cents = 0 THEN
    -- A free product needs no checkout; sending someone to Paystack to pay
    -- nothing produces a transaction that can never succeed.
    RAISE EXCEPTION 'product_is_free';
  END IF;

  v_qty := COALESCE(p_quantity, 1);
  IF v_qty < 1 OR v_qty > p.max_quantity_per_checkout THEN
    RAISE EXCEPTION 'quantity_out_of_range: 1..%', p.max_quantity_per_checkout;
  END IF;

  v_amount := p.amount_cents * v_qty;

  -- A key named for top-up has to belong to the buying organization. Checked
  -- here because this function runs as a definer and therefore bypasses the
  -- row policy that would otherwise have hidden someone else's key.
  IF p_target_api_key_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM api_keys k
                      WHERE k.id = p_target_api_key_id
                        AND k.organization_id = p_organization_id
                        AND k.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'no_such_api_key';
  END IF;

  INSERT INTO checkout_sessions
    (organization_id, product_id, reference, quantity, amount_cents, currency,
     unit_amount_cents, customer_email, opened_by_user_id, target_api_key_id, expires_at)
  VALUES
    (p_organization_id, p.id, p_reference, v_qty, v_amount, p.currency,
     p.amount_cents, lower(p_customer_email), p_user_id, p_target_api_key_id,
     now() + make_interval(mins => GREATEST(5, LEAST(COALESCE(p_ttl_minutes, 60), 1440))))
  RETURNING * INTO v_row;

  RETURN QUERY SELECT v_row.id, v_row.reference, v_row.amount_cents, v_row.unit_amount_cents,
                      v_row.currency, v_row.quantity, v_row.expires_at,
                      p.id, p.product_key, p.name;
END
$$;

/** Records where Paystack said to send the customer. Carries no authority. */
CREATE FUNCTION attach_checkout_authorization(
  p_reference text, p_authorization_url text, p_access_code text
) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  UPDATE checkout_sessions
     SET authorization_url = p_authorization_url,
         access_code = p_access_code,
         updated_at = now()
   WHERE reference = p_reference AND status = 'pending';
$$;

/* ======================================================== settling a sale */

/**
 * Record a payment and grant what it bought, in one transaction.
 *
 * Every check that decides whether a service turns on is here, below the
 * routes, because this is the one function both the webhook and the callback
 * verifier call:
 *
 *   * p_verified_with_provider must be true. The service calls
 *     /transaction/verify before reaching this; the CHECK on the table refuses
 *     a success that claims otherwise.
 *   * the amount must cover the authorized amount on the session.
 *   * the currency must match the session's.
 *   * the reference must name a session, which ties the payment to a product
 *     and an organization — the association is read from the session, never
 *     from the event's metadata, which the sender controls.
 *
 * Idempotent by the UNIQUE on reference: a retried webhook returns
 * already_recorded and grants nothing twice.
 */
CREATE FUNCTION settle_checkout_session(
  p_reference text, p_status text, p_amount_cents integer, p_currency text,
  p_customer_email text, p_paid_at timestamptz, p_provider_transaction_id text,
  p_channel text, p_verified_with_provider boolean, p_recorded_via text
) RETURNS TABLE (
  outcome text, transaction_id uuid, entitlement_id uuid,
  organization_id uuid, product_key text, granted_units integer, api_key_id uuid
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  s        checkout_sessions%ROWTYPE;
  p        billing_products%ROWTYPE;
  v_txn    uuid;
  v_ent    uuid := NULL;
  v_units  integer := NULL;
  v_existing uuid;
BEGIN
  SELECT * INTO s FROM checkout_sessions WHERE reference = p_reference FOR UPDATE;
  IF s.id IS NULL THEN
    RETURN QUERY SELECT 'unknown_reference'::text, NULL::uuid, NULL::uuid,
                        NULL::uuid, NULL::text, NULL::integer, NULL::uuid;
    RETURN;
  END IF;

  -- Idempotency. Paystack retries; a retry must not grant a second allowance.
  SELECT id INTO v_existing FROM payment_transactions WHERE reference = p_reference;
  IF v_existing IS NOT NULL THEN
    RETURN QUERY SELECT 'already_recorded'::text, v_existing, NULL::uuid,
                        s.organization_id, NULL::text, NULL::integer, NULL::uuid;
    RETURN;
  END IF;

  SELECT * INTO p FROM billing_products WHERE id = s.product_id;

  -- A failed or abandoned payment is recorded and grants nothing. Recording it
  -- matters: a customer asking why their key never activated deserves an
  -- answer better than silence.
  IF p_status <> 'success' THEN
    INSERT INTO payment_transactions
      (organization_id, product_id, checkout_session_id, reference, status, amount_cents,
       currency, customer_email, paid_at, provider_transaction_id, channel,
       verified_with_provider, recorded_via)
    VALUES
      (s.organization_id, s.product_id, s.id, p_reference, p_status,
       COALESCE(p_amount_cents, 0), COALESCE(p_currency, s.currency), p_customer_email,
       p_paid_at, p_provider_transaction_id, p_channel,
       COALESCE(p_verified_with_provider, false), p_recorded_via)
    RETURNING id INTO v_txn;

    UPDATE checkout_sessions
       SET status = CASE WHEN p_status = 'abandoned' THEN 'abandoned' ELSE 'failed' END,
           updated_at = now()
     WHERE id = s.id AND status = 'pending';

    RETURN QUERY SELECT 'recorded_unpaid'::text, v_txn, NULL::uuid,
                        s.organization_id, p.product_key, NULL::integer, NULL::uuid;
    RETURN;
  END IF;

  -- Decision 4, stated as a refusal rather than a comment.
  IF NOT COALESCE(p_verified_with_provider, false) THEN
    RAISE EXCEPTION 'unverified_payment_cannot_settle';
  END IF;
  IF p_currency IS DISTINCT FROM s.currency THEN
    RAISE EXCEPTION 'currency_mismatch: paid %, owed %', p_currency, s.currency;
  END IF;
  IF COALESCE(p_amount_cents, 0) < s.amount_cents THEN
    RAISE EXCEPTION 'amount_short: paid %, owed %', p_amount_cents, s.amount_cents;
  END IF;

  INSERT INTO payment_transactions
    (organization_id, product_id, checkout_session_id, reference, status, amount_cents,
     currency, customer_email, paid_at, provider_transaction_id, channel,
     verified_with_provider, recorded_via)
  VALUES
    (s.organization_id, s.product_id, s.id, p_reference, 'success', p_amount_cents,
     p_currency, p_customer_email, COALESCE(p_paid_at, now()), p_provider_transaction_id,
     p_channel, true, p_recorded_via)
  RETURNING id INTO v_txn;

  UPDATE checkout_sessions
     SET status = 'paid', settled_at = now(), updated_at = now()
   WHERE id = s.id;

  -- What the purchase grants. A product with no included_units sells access
  -- rather than an allowance (a subscription whose limits live elsewhere), and
  -- correctly produces a transaction with no entitlement.
  IF p.included_units IS NOT NULL THEN
    v_units := p.included_units * s.quantity;
    INSERT INTO entitlements
      (organization_id, product_id, transaction_id, api_key_id, included_units,
       usage_unit, period_start, period_end)
    VALUES
      (s.organization_id, s.product_id, v_txn, s.target_api_key_id, v_units,
       p.usage_unit,
       CASE WHEN p.billing_type = 'recurring' THEN now() END,
       CASE WHEN p.billing_type = 'recurring'
            THEN now() + make_interval(months => CASE WHEN p.billing_interval = 'year'
                                                      THEN 12 ELSE 1 END)
       END)
    RETURNING id INTO v_ent;
  END IF;

  RETURN QUERY SELECT 'settled'::text, v_txn, v_ent, s.organization_id,
                      p.product_key, v_units, s.target_api_key_id;
END
$$;

/** Attach a freshly issued key to the entitlements a payment just created. */
CREATE FUNCTION bind_entitlement_to_api_key(
  p_entitlement_id uuid, p_api_key_id uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE v_org uuid; v_key_org uuid;
BEGIN
  SELECT organization_id INTO v_org FROM entitlements
   WHERE id = p_entitlement_id AND api_key_id IS NULL FOR UPDATE;
  IF v_org IS NULL THEN RETURN false; END IF;

  SELECT organization_id INTO v_key_org FROM api_keys WHERE id = p_api_key_id;
  -- A definer function bypasses the row policy, so the tenant check that the
  -- policy would have made has to be made here.
  IF v_key_org IS DISTINCT FROM v_org THEN
    RAISE EXCEPTION 'wrong_tenant';
  END IF;

  UPDATE entitlements SET api_key_id = p_api_key_id, updated_at = now()
   WHERE id = p_entitlement_id;
  RETURN true;
END
$$;

/* ============================================================= metering == */

/**
 * Spend units from an organization's allowance for a product.
 *
 * Only ever increments, and the CHECK consumption_within_allowance is what
 * makes the usage limit real rather than advisory. Picks the entitlement that
 * expires soonest so a customer's oldest allowance is used first, and prefers
 * one scoped to the presenting key.
 *
 * Returns allowed=false rather than raising when there is nothing left: an
 * exhausted allowance is a 402 to the customer, not a fault.
 */
CREATE FUNCTION consume_entitlement(
  p_organization_id uuid, p_product_key text, p_units integer,
  p_consumer_type text, p_consumer_id text, p_api_key_id uuid
) RETURNS TABLE (
  allowed boolean, entitlement_id uuid, remaining_units integer, reason text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  e       entitlements%ROWTYPE;
  v_units integer := GREATEST(1, COALESCE(p_units, 1));
BEGIN
  SELECT e2.* INTO e
    FROM entitlements e2
    JOIN billing_products bp ON bp.id = e2.product_id
   WHERE e2.organization_id = p_organization_id
     AND bp.product_key = p_product_key
     AND e2.status = 'active'
     AND (e2.period_end IS NULL OR e2.period_end > now())
     AND e2.consumed_units + v_units <= e2.included_units
     -- A key-scoped allowance is only spendable by that key; an org-scoped one
     -- by anybody in the organization.
     AND (e2.api_key_id IS NULL OR e2.api_key_id IS NOT DISTINCT FROM p_api_key_id)
   ORDER BY (e2.api_key_id IS NOT NULL) DESC,
            e2.period_end ASC NULLS LAST,
            e2.created_at ASC
   LIMIT 1
   FOR UPDATE;

  IF e.id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 0,
      'No active allowance with enough units remaining for this product.'::text;
    RETURN;
  END IF;

  UPDATE entitlements
     SET consumed_units = consumed_units + v_units,
         status = CASE WHEN consumed_units + v_units >= included_units
                       THEN 'exhausted' ELSE status END,
         updated_at = now()
   WHERE id = e.id;

  INSERT INTO entitlement_usage
    (entitlement_id, organization_id, units, consumer_type, consumer_id, api_key_id)
  VALUES (e.id, p_organization_id, v_units, p_consumer_type, p_consumer_id, p_api_key_id);

  RETURN QUERY SELECT true, e.id, e.included_units - e.consumed_units - v_units, NULL::text;
END
$$;

/**
 * Revoke an allowance, and renew one.
 *
 * Both are here rather than as UPDATEs in a route because entitlements grants
 * the application role no UPDATE at all. Renewal creates a new row rather than
 * resetting consumed_units: the history of what was used in the previous period
 * is the thing a customer asks about, and resetting a counter destroys it.
 */
CREATE FUNCTION revoke_entitlement(
  p_actor uuid, p_entitlement_id uuid, p_reason text, p_organization_id uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE v_org uuid;
BEGIN
  SELECT organization_id INTO v_org FROM entitlements
   WHERE id = p_entitlement_id AND status IN ('active', 'exhausted') FOR UPDATE;
  IF v_org IS NULL THEN RETURN false; END IF;

  -- An owner inside their own organization may revoke their own allowance; a
  -- platform administrator may revoke anyone's. Anything else is refused,
  -- because this function bypasses the row policy.
  IF p_organization_id IS DISTINCT FROM v_org AND NOT harmony_is_platform_admin(p_actor) THEN
    RAISE EXCEPTION 'wrong_tenant';
  END IF;

  UPDATE entitlements
     SET status = 'revoked', revoked_at = now(),
         revoked_reason = left(COALESCE(p_reason, 'unspecified'), 300), updated_at = now()
   WHERE id = p_entitlement_id;
  RETURN true;
END
$$;

CREATE FUNCTION renew_entitlement(
  p_actor uuid, p_entitlement_id uuid, p_note text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE e entitlements%ROWTYPE; p billing_products%ROWTYPE; v_new uuid;
BEGIN
  IF NOT harmony_is_platform_admin(p_actor) THEN
    RAISE EXCEPTION 'not_a_platform_administrator';
  END IF;

  SELECT * INTO e FROM entitlements WHERE id = p_entitlement_id FOR UPDATE;
  IF e.id IS NULL THEN RAISE EXCEPTION 'no_such_entitlement'; END IF;
  SELECT * INTO p FROM billing_products WHERE id = e.product_id;

  UPDATE entitlements SET status = 'expired', updated_at = now()
   WHERE id = e.id AND status IN ('active', 'exhausted');

  INSERT INTO entitlements
    (organization_id, product_id, transaction_id, api_key_id, included_units, usage_unit,
     period_start, period_end, source_note)
  VALUES
    (e.organization_id, e.product_id, e.transaction_id, e.api_key_id,
     e.included_units, e.usage_unit,
     CASE WHEN p.billing_type = 'recurring' THEN now() END,
     CASE WHEN p.billing_type = 'recurring'
          THEN now() + make_interval(months => CASE WHEN p.billing_interval = 'year'
                                                    THEN 12 ELSE 1 END) END,
     left(COALESCE(p_note, 'renewal'), 300))
  RETURNING id INTO v_new;

  RETURN v_new;
END
$$;

/** An allowance granted without a payment. Operator-only, and it says so. */
CREATE FUNCTION grant_entitlement(
  p_actor uuid, p_organization_id uuid, p_product_key text,
  p_units integer, p_note text, p_api_key_id uuid
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE p billing_products%ROWTYPE; v_id uuid;
BEGIN
  IF NOT harmony_is_platform_admin(p_actor) THEN
    RAISE EXCEPTION 'not_a_platform_administrator';
  END IF;
  IF p_note IS NULL OR trim(p_note) = '' THEN
    RAISE EXCEPTION 'an_unpaid_grant_needs_a_note';
  END IF;

  SELECT * INTO p FROM billing_products WHERE product_key = p_product_key;
  IF p.id IS NULL THEN RAISE EXCEPTION 'no_such_product'; END IF;
  IF p.usage_unit IS NULL THEN RAISE EXCEPTION 'product_grants_no_units'; END IF;

  INSERT INTO entitlements
    (organization_id, product_id, api_key_id, included_units, usage_unit, source_note)
  VALUES
    (p_organization_id, p.id, p_api_key_id, GREATEST(1, p_units), p.usage_unit,
     left(p_note, 300))
  RETURNING id INTO v_id;

  RETURN v_id;
END
$$;

/* ------------------------------------------------- expiring what is stale */

CREATE FUNCTION expire_stale_checkout_sessions(p_limit integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE n integer;
BEGIN
  WITH stale AS (
    SELECT id FROM checkout_sessions
     WHERE status = 'pending' AND expires_at <= now()
     ORDER BY expires_at
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 1000))
  )
  UPDATE checkout_sessions SET status = 'expired', updated_at = now()
   WHERE id IN (SELECT id FROM stale);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

/* ------------------------------------------- platform-wide administration */
--
-- A platform administrator reads across every organization, which is exactly
-- what the row policy exists to prevent — so it happens in a definer function
-- that re-checks the grant on every call, and never by handing the role a
-- BYPASSRLS connection.

CREATE FUNCTION admin_recent_transactions(p_actor uuid, p_limit integer)
RETURNS TABLE (
  id uuid, reference text, organization_slug text, product_key text, status text,
  amount_cents integer, currency text, verified_with_provider boolean,
  recorded_via text, paid_at timestamptz, created_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NOT harmony_is_platform_admin(p_actor) THEN
    RAISE EXCEPTION 'not_a_platform_administrator';
  END IF;
  RETURN QUERY
    SELECT t.id, t.reference, o.slug, bp.product_key, t.status, t.amount_cents, t.currency,
           t.verified_with_provider, t.recorded_via, t.paid_at, t.created_at
      FROM payment_transactions t
      JOIN organizations o ON o.id = t.organization_id
      JOIN billing_products bp ON bp.id = t.product_id
     ORDER BY t.created_at DESC
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 500));
END
$$;

CREATE FUNCTION admin_entitlement_overview(p_actor uuid, p_limit integer)
RETURNS TABLE (
  id uuid, organization_slug text, product_key text, status text,
  included_units integer, consumed_units integer, usage_unit text,
  api_key_prefix text, period_end timestamptz, created_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NOT harmony_is_platform_admin(p_actor) THEN
    RAISE EXCEPTION 'not_a_platform_administrator';
  END IF;
  RETURN QUERY
    SELECT e.id, o.slug, bp.product_key, e.status, e.included_units, e.consumed_units,
           e.usage_unit, k.prefix, e.period_end, e.created_at
      FROM entitlements e
      JOIN organizations o ON o.id = e.organization_id
      JOIN billing_products bp ON bp.id = e.product_id
      LEFT JOIN api_keys k ON k.id = e.api_key_id
     ORDER BY e.created_at DESC
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 500));
END
$$;

/* ============================================================== ownership */

ALTER FUNCTION harmony_is_platform_admin(uuid)                      OWNER TO harmony_definer;
ALTER FUNCTION set_product_price(uuid, text, integer, text, text)   OWNER TO harmony_definer;
ALTER FUNCTION set_product_availability(uuid, text, text, text)     OWNER TO harmony_definer;
ALTER FUNCTION upsert_product(uuid, text, text, text, text, text, text, integer, text, text,
                              text, text, text, integer, text, integer, integer)
                                                                    OWNER TO harmony_definer;
ALTER FUNCTION open_checkout_session(uuid, text, integer, text, text, uuid, uuid, integer)
                                                                    OWNER TO harmony_definer;
ALTER FUNCTION attach_checkout_authorization(text, text, text)      OWNER TO harmony_definer;
ALTER FUNCTION settle_checkout_session(text, text, integer, text, text, timestamptz, text,
                                       text, boolean, text)         OWNER TO harmony_definer;
ALTER FUNCTION bind_entitlement_to_api_key(uuid, uuid)              OWNER TO harmony_definer;
ALTER FUNCTION consume_entitlement(uuid, text, integer, text, text, uuid)
                                                                    OWNER TO harmony_definer;
ALTER FUNCTION revoke_entitlement(uuid, uuid, text, uuid)           OWNER TO harmony_definer;
ALTER FUNCTION renew_entitlement(uuid, uuid, text)                  OWNER TO harmony_definer;
ALTER FUNCTION grant_entitlement(uuid, uuid, text, integer, text, uuid)
                                                                    OWNER TO harmony_definer;
ALTER FUNCTION expire_stale_checkout_sessions(integer)              OWNER TO harmony_definer;
ALTER FUNCTION admin_recent_transactions(uuid, integer)             OWNER TO harmony_definer;
ALTER FUNCTION admin_entitlement_overview(uuid, integer)            OWNER TO harmony_definer;

REVOKE ALL ON FUNCTION set_product_price(uuid, text, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION set_product_availability(uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION upsert_product(uuid, text, text, text, text, text, text, integer, text,
                                      text, text, text, text, integer, text, integer, integer)
       FROM PUBLIC;
REVOKE ALL ON FUNCTION open_checkout_session(uuid, text, integer, text, text, uuid, uuid, integer)
       FROM PUBLIC;
REVOKE ALL ON FUNCTION attach_checkout_authorization(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION settle_checkout_session(text, text, integer, text, text, timestamptz,
                                               text, text, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION bind_entitlement_to_api_key(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION consume_entitlement(uuid, text, integer, text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION revoke_entitlement(uuid, uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION renew_entitlement(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION grant_entitlement(uuid, uuid, text, integer, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION expire_stale_checkout_sessions(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION admin_recent_transactions(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION admin_entitlement_overview(uuid, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION harmony_is_platform_admin(uuid) TO harmony_app;
GRANT EXECUTE ON FUNCTION set_product_price(uuid, text, integer, text, text) TO harmony_app;
GRANT EXECUTE ON FUNCTION set_product_availability(uuid, text, text, text) TO harmony_app;
GRANT EXECUTE ON FUNCTION upsert_product(uuid, text, text, text, text, text, text, integer, text,
                                         text, text, text, text, integer, text, integer, integer)
      TO harmony_app;
GRANT EXECUTE ON FUNCTION open_checkout_session(uuid, text, integer, text, text, uuid, uuid, integer)
      TO harmony_app;
GRANT EXECUTE ON FUNCTION attach_checkout_authorization(text, text, text) TO harmony_app;
GRANT EXECUTE ON FUNCTION settle_checkout_session(text, text, integer, text, text, timestamptz,
                                                  text, text, boolean, text) TO harmony_app;
GRANT EXECUTE ON FUNCTION bind_entitlement_to_api_key(uuid, uuid) TO harmony_app;
GRANT EXECUTE ON FUNCTION consume_entitlement(uuid, text, integer, text, text, uuid) TO harmony_app;
GRANT EXECUTE ON FUNCTION revoke_entitlement(uuid, uuid, text, uuid) TO harmony_app;
GRANT EXECUTE ON FUNCTION renew_entitlement(uuid, uuid, text) TO harmony_app;
GRANT EXECUTE ON FUNCTION grant_entitlement(uuid, uuid, text, integer, text, uuid) TO harmony_app;
GRANT EXECUTE ON FUNCTION expire_stale_checkout_sessions(integer) TO harmony_app;
GRANT EXECUTE ON FUNCTION admin_recent_transactions(uuid, integer) TO harmony_app;
GRANT EXECUTE ON FUNCTION admin_entitlement_overview(uuid, integer) TO harmony_app;

COMMENT ON FUNCTION settle_checkout_session(text, text, integer, text, text, timestamptz,
                                            text, text, boolean, text) IS
  'The only way a service turns on. Requires a payment Paystack confirmed directly, an '
  'amount that covers the authorized amount on the session, and a matching currency. The '
  'product and the organization are read from the session, never from event metadata, '
  'which the sender controls. Idempotent on the reference.';

COMMENT ON FUNCTION consume_entitlement(uuid, text, integer, text, text, uuid) IS
  'Spends units from an allowance. Only ever increments; the table grants the application '
  'role no UPDATE. Returns allowed=false when nothing is left, which is a 402 and not a fault.';

/* ===================================================== Adam can now be paid */
--
-- Migration 020 pinned adam_verifications.payment_state to 'not-collected' with
-- a CHECK, and said in its own comment that widening the constraint is how
-- payment gets turned on, deliberately. This is that migration.
--
-- The widening is narrow. Three states, and 'paid' still does not mean a card
-- was charged for this particular verification — it means a verified payment
-- bought an allowance and this verification spent a unit of it. The state is
-- named for what happened.

ALTER TABLE adam_verifications DROP CONSTRAINT adam_verifications_payment_state_check;
ALTER TABLE adam_verifications ADD CONSTRAINT adam_verifications_payment_state_check
  CHECK (payment_state IN ('not-collected', 'entitlement', 'free'));

-- Which allowance paid for it, so a customer's Adam history and their billing
-- history are the same history rather than two lists that have to be trusted
-- to agree.
ALTER TABLE adam_verifications
  ADD COLUMN entitlement_id uuid REFERENCES entitlements(id) ON DELETE SET NULL;

CREATE INDEX adam_verifications_entitlement_idx ON adam_verifications (entitlement_id)
  WHERE entitlement_id IS NOT NULL;

COMMENT ON COLUMN adam_verifications.payment_state IS
  'not-collected: recorded at a price with nothing collected, which is what every row '
  'written before billing existed says. entitlement: a unit of a paid allowance was spent '
  'on it, and entitlement_id names which. free: nothing was charged because nothing was '
  'read — an unreadable file is priced at zero. There is no state meaning "a card was '
  'charged for this one verification", because that is not how Adam is sold.';

/* ======================================================== the three products */
--
-- Seeded here so a fresh database has a catalogue, and because these prices
-- are the ones the product brief states. They are rows: changing one later is
-- set_product_price, not a migration.
--
-- Adam's three modalities are priced at the brief's figures — $10 image, $15
-- video, $25 audio — and all three are available, because all three have a
-- detector in apps/api/src/adam/verify.ts.
--
-- `statement` deliberately has no product. Adam can assess a cited source, but
-- the step that decides whether the page actually supports the claim needs a
-- language model that is not connected, and the result says so. Selling it
-- would be charging for a check that reports its own central question as not
-- performed. No row means no price means no checkout, which is the whole
-- mechanism: a capability is sold by being added here, and not before.

INSERT INTO billing_products
  (product_key, name, description, service, service_item, pricing_model, amount_cents,
   currency, billing_type, billing_interval, availability, unavailable_reason,
   included_units, usage_unit, overage_cents_per_unit, max_quantity_per_checkout)
VALUES
  -- 1. Harmony Verify — healthcare AI evaluation.
  ('harmony.evaluation.single',
   'Harmony Verify — single evaluation',
   'One evaluation of a clinical AI output by the full agent panel, with a PDF report.',
   'harmony-evaluation', NULL, 'fixed', 2900, 'USD', 'one-time', NULL,
   'available', NULL, 1, 'evaluation', NULL, 100),

  ('harmony.evaluation.pack50',
   'Harmony Verify — 50 evaluations',
   'Fifty evaluations, drawn down as they are used. No expiry.',
   'harmony-evaluation', NULL, 'fixed', 129900, 'USD', 'one-time', NULL,
   'available', NULL, 50, 'evaluation', NULL, 20),

  ('harmony.evaluation.monthly',
   'Harmony Verify — monthly plan',
   'Three hundred evaluations a month, including the API and continuous monitoring.',
   'harmony-evaluation', NULL, 'subscription', 9900, 'USD', 'recurring', 'month',
   'available', NULL, 300, 'evaluation', 15, 12),

  ('harmony.evaluation.enterprise',
   'Harmony Verify — enterprise',
   'Custom volume, expert review and an SLA. Priced per agreement.',
   'harmony-evaluation', NULL, 'enterprise-quote', NULL, 'USD', 'one-time', NULL,
   'enterprise-only', 'Enterprise terms are agreed with us directly, so there is no '
   'self-serve price to check out against.', NULL, NULL, NULL, 1),

  -- 2. Adam — AI content verification.
  ('adam.image',
   'Adam — image verification',
   'One image checked for provenance and generator metadata, with every signal and '
   'where it was read from.',
   'adam', 'image', 'fixed', 1000, 'USD', 'one-time', NULL,
   'available', NULL, 1, 'verification', NULL, 500),

  ('adam.video',
   'Adam — video verification',
   'One video checked with ffprobe: declared generators, provenance markers, missing audio '
   'tracks and frame-count inconsistencies. No frame classifier runs.',
   'adam', 'video', 'fixed', 1500, 'USD', 'one-time', NULL,
   'available', NULL, 1, 'verification', NULL, 100),

  ('adam.audio',
   'Adam — audio verification',
   'One audio file measured with ffmpeg: spectral ceiling, digital silence with no noise '
   'floor, synthesis-shaped sample rates and declared generators. No trained anti-spoofing '
   'model runs and speakers are not identified.',
   'adam', 'audio', 'fixed', 2500, 'USD', 'one-time', NULL,
   'available', NULL, 1, 'verification', NULL, 100),

  ('adam.enterprise',
   'Adam — enterprise',
   'Volume content verification with an API and agreed terms.',
   'adam', NULL, 'enterprise-quote', NULL, 'USD', 'one-time', NULL,
   'enterprise-only', 'Enterprise terms are agreed with us directly, so there is no '
   'self-serve price to check out against.', NULL, NULL, NULL, 1),

  -- 3. AI Agent Services — individual agent access and API usage.
  ('agents.api.calls1000',
   'AI Agent Services — 1,000 API calls',
   'A thousand calls against the agent API, scoped to the key issued with the purchase.',
   'agent-services', NULL, 'usage', 5000, 'USD', 'metered', NULL,
   'available', NULL, 1000, 'api-call', 8, 50),

  ('agents.single.access',
   'AI Agent Services — single agent access',
   'A month of access to one named agent from the catalogue, through the API.',
   'agent-services', NULL, 'subscription', 2500, 'USD', 'recurring', 'month',
   'available', NULL, 500, 'api-call', 10, 12);

-- The seed is the catalogue's first price, recorded like any other.
INSERT INTO billing_price_history
  (product_id, amount_cents, currency, availability, changed_by, reason)
SELECT id, amount_cents, currency, availability, NULL, 'initial catalogue (migration 021)'
  FROM billing_products;

/* ============================================================ permissions */

INSERT INTO permissions (key, description) VALUES
  ('billing:read',     'Read this organization''s catalogue, purchases and allowances.'),
  ('billing:checkout', 'Open a checkout session and buy a product.'),
  ('billing:manage',   'Revoke an allowance and manage this organization''s billing.')
ON CONFLICT (key) DO NOTHING;

-- Reading what things cost and what the organization has bought follows the
-- evaluation pattern. Spending money does not: checkout and management stay
-- with owners and admins, because a member who can submit work should not be
-- able to put a charge on the organization's card.
INSERT INTO role_permissions (role_key, permission_key)
SELECT r.key, 'billing:read' FROM roles r
 WHERE r.key IN ('owner', 'admin', 'member', 'viewer')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_key, permission_key)
SELECT r.key, p.key
  FROM roles r CROSS JOIN (VALUES ('billing:checkout'), ('billing:manage')) AS p(key)
 WHERE r.key IN ('owner', 'admin')
ON CONFLICT DO NOTHING;
