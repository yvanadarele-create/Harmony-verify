/*
 * The CFA franc, because that is the currency the merchant account collects.
 *
 * Found by installing the real Paystack key and opening one checkout: the
 * provider answered 403 "Currency not supported by merchant" on a USD amount.
 * The account is registered in Côte d'Ivoire and settles in XOF, so a price
 * in dollars cannot be charged at all — not converted, not approximated,
 * refused before any money moves.
 *
 * XOF has no subdivision in circulation. The `amount_cents` columns hold a
 * whole number of the currency's MINOR unit, which for XOF is the franc
 * itself: 6000 means six thousand francs, not sixty. src/billing/money.ts
 * holds that ratio for every currency, and everything that formats or sends
 * an amount reads it from there rather than dividing by 100 on faith.
 *
 * Only the constraint is widened here. No price is changed: what each product
 * costs in francs is a commercial decision and is set through the catalogue,
 * not invented by a migration.
 */

ALTER TABLE billing_products DROP CONSTRAINT IF EXISTS billing_products_currency_check;
ALTER TABLE billing_products
  ADD CONSTRAINT billing_products_currency_check
  CHECK (currency IN ('USD', 'NGN', 'GHS', 'ZAR', 'KES', 'XOF'));

ALTER TABLE checkout_sessions DROP CONSTRAINT IF EXISTS checkout_sessions_currency_check;
ALTER TABLE checkout_sessions
  ADD CONSTRAINT checkout_sessions_currency_check
  CHECK (currency IN ('USD', 'NGN', 'GHS', 'ZAR', 'KES', 'XOF'));
