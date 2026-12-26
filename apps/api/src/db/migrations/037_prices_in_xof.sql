/*
 * What each product costs, in the currency the merchant account collects.
 *
 * Three decisions by the founder, recorded here because a price is a
 * commercial fact and not a technical one:
 *
 * 1. ADAM IS UNCHANGED in substance — $10, $15 and $25 were judged fair and
 *    stay fair, expressed in francs.
 *
 * 2. THE EVALUATION LADDER IS REPAIRED. It contradicted itself: a single
 *    evaluation cost $29, fifty cost $25.98 each, and the monthly plan gave
 *    three hundred for $99 — 33 cents each, seventy-nine times cheaper than
 *    the pack it sat beside. Any customer who did that arithmetic bought the
 *    monthly plan and nothing else, which made two of the three products
 *    unsellable. Now the price per evaluation falls as commitment rises, as a
 *    ladder is supposed to: about 30,000 francs for one, 18,000 inside the
 *    pilot, 5,000 inside the monthly plan.
 *
 * 3. THE NUMBERS ARE PRICED AGAINST WHAT THEY REPLACE, not against what they
 *    cost to run. Three hundred clinical outputs reviewed properly is roughly
 *    seventy-five clinician hours; the monthly plan is a fraction of that.
 *    The compute behind one evaluation is about four tenths of a cent, and
 *    pricing from that number would have produced a figure nobody could
 *    charge for serious work.
 *
 * THE CONVERSION. A round 600 XOF to the dollar, then rounded to clean francs.
 * It is a working rate, not a quotation, and from here the franc prices stand
 * on their own rather than tracking the dollar.
 *
 * The CFA franc has no hundredth, so these integers are whole francs:
 * 900000 is nine hundred thousand francs. src/billing/money.ts holds that
 * ratio for every currency and everything that shows or sends an amount reads
 * it from there.
 */

UPDATE billing_products SET amount_cents = 6000,    currency = 'XOF' WHERE product_key = 'adam.image';
UPDATE billing_products SET amount_cents = 9000,    currency = 'XOF' WHERE product_key = 'adam.video';
UPDATE billing_products SET amount_cents = 15000,   currency = 'XOF' WHERE product_key = 'adam.audio';
UPDATE billing_products SET amount_cents = 15000,   currency = 'XOF' WHERE product_key = 'agents.single.access';
UPDATE billing_products SET amount_cents = 30000,   currency = 'XOF' WHERE product_key = 'agents.api.calls1000';
UPDATE billing_products SET amount_cents = 30000,   currency = 'XOF' WHERE product_key = 'harmony.evaluation.single';
UPDATE billing_products SET amount_cents = 900000,  currency = 'XOF' WHERE product_key = 'harmony.evaluation.pack50';
UPDATE billing_products SET amount_cents = 1500000, currency = 'XOF' WHERE product_key = 'harmony.evaluation.monthly';

-- The two enterprise products carry no list price and gain none. Only the
-- currency moves, so a quote is expressed in what the account can collect.
UPDATE billing_products SET currency = 'XOF'
 WHERE product_key IN ('adam.enterprise', 'harmony.evaluation.enterprise');

/*
 * Two descriptions, while the prices are being set.
 *
 * The pack of fifty is what gets sold first, and "50 evaluations" describes a
 * quantity rather than what it is for. It is a pilot: enough of a customer's
 * real output to say something defensible about their system.
 */
UPDATE billing_products
   SET name = 'Harmony Verify — pilot, 50 evaluations',
       description = 'Fifty of your real clinical outputs evaluated by the full agent panel, '
                     'with a report per evaluation. The fifty do not expire.'
 WHERE product_key = 'harmony.evaluation.pack50';

/*
 * And the monthly plan said it included "continuous monitoring", which the
 * FAQ on the same site says is on the roadmap. One of those had to be wrong,
 * and it was the one a customer pays for. Selling a capability that does not
 * exist is the failure this project exists to refuse, so the claim goes and
 * the two that are true stay.
 */
UPDATE billing_products
   SET description = 'Three hundred evaluations a month, through the API or the workspace.'
 WHERE product_key = 'harmony.evaluation.monthly';

-- Every price change is recorded, including this one.
INSERT INTO billing_price_history
  (product_id, amount_cents, currency, availability, changed_by, reason)
SELECT id, amount_cents, currency, availability, NULL,
       'repriced in XOF: the merchant account collects francs and refuses USD, '
       'and the evaluation ladder was repaired (migration 037)'
  FROM billing_products
 WHERE product_key IN (
   'adam.image', 'adam.video', 'adam.audio', 'adam.enterprise',
   'agents.single.access', 'agents.api.calls1000',
   'harmony.evaluation.single', 'harmony.evaluation.pack50',
   'harmony.evaluation.monthly', 'harmony.evaluation.enterprise');
