/*
 * The agent services are sold as top-ups, per agent, and not as a monthly fee.
 *
 * WHAT WAS WRONG. The catalogue held two agent products: a thousand API calls
 * for a flat price, and "single agent access" — a month of access to one
 * named agent, charged as a subscription. The second one was a different
 * shape from the first for no reason a customer could act on, and a monthly
 * fee invites exactly the arithmetic that kills it: divide it by the number of
 * agents and each agent looks nearly free, which is not what a clinical-grade
 * agent is. The founder's decision is that an agent is used, not subscribed
 * to: you top up, you spend what you spend, and the key stops when the
 * balance does.
 *
 * WHAT CHANGES. 'agents.single.access' becomes 'agents.api.calls500': five
 * hundred calls for 15,000 XOF, the same shape as the thousand-call top-up
 * and at the same rate per call — 30 francs either way. The smaller size is
 * there so a customer can start without committing to a thousand, not because
 * it is a worse deal; a top-up is a wallet, not a ladder, and pretending the
 * small one is a penalty would be a false scarcity.
 *
 * WHERE IT STOPS. A top-up is a hard ceiling and always has been: consumption
 * cannot exceed the allowance at the database, and a call past it is refused
 * with 402 rather than silently billed. No overage is sold on either product
 * (overage_cents_per_unit stays NULL), so there is no way to spend more than
 * was paid. That is the answer to "where do we stop" — the stop is the
 * balance, and it is enforced where it cannot be refactored away.
 *
 * The key is renamed rather than replaced. Nothing outside this table stores a
 * product key — entitlements, checkout sessions and price history all point at
 * the row's id — and no customer has ever bought this product, so the rename
 * carries no history with it and destroys nothing.
 */

UPDATE billing_products
   SET product_key   = 'agents.api.calls500',
       name          = 'AI Agent Services — 500 API calls',
       description   = 'Five hundred calls against the agent API, scoped to the agents the key '
                       'is issued for. Drawn down as they are used. When they are gone the key '
                       'refuses further calls until it is topped up again — there is no overage '
                       'and no surprise invoice.',
       pricing_model = 'usage',
       billing_type  = 'metered',
       -- Required together with billing_type by recurring_has_an_interval.
       billing_interval = NULL,
       amount_cents  = 15000,
       currency      = 'XOF',
       included_units = 500,
       usage_unit    = 'api-call',
       overage_cents_per_unit = NULL
 WHERE product_key = 'agents.single.access';

/*
 * And the thousand-call top-up says the same thing about the ceiling, so the
 * two products read as one decision rather than two.
 */
UPDATE billing_products
   SET description = 'A thousand calls against the agent API, scoped to the agents the key is '
                     'issued for. Drawn down as they are used. When they are gone the key '
                     'refuses further calls until it is topped up again — there is no overage '
                     'and no surprise invoice.',
       -- A description that promises no overage must not sit beside a column
       -- that names an overage rate. The monthly evaluation plan keeps its
       -- configured rate, because nothing has been promised about it and the
       -- route's guard needs a live subject to prove it refuses to advertise.
       overage_cents_per_unit = NULL
 WHERE product_key = 'agents.api.calls1000';

-- Recorded like every other price change.
INSERT INTO billing_price_history
  (product_id, amount_cents, currency, availability, changed_by, reason)
SELECT id, amount_cents, currency, availability, NULL,
       'agent services are sold as prepaid top-ups per agent, not as a monthly '
       'subscription: 500 calls for 15,000 XOF beside 1,000 for 30,000 XOF, '
       'both at 30 XOF per call (migration 038)'
  FROM billing_products
 WHERE product_key IN ('agents.api.calls500', 'agents.api.calls1000');
