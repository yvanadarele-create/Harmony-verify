-- Correct a stale migration number in the catalogue's first price record.
--
-- The seed in the billing migration stamped every initial price with the reason
-- 'initial catalogue (migration 021)'. That migration was numbered 021 while it
-- was being written, and became 029 when it was rebased onto work that had
-- already taken 021 through 028. The seeded text kept the old number.
--
-- Small, and worth a migration rather than an edit, for two reasons.
--
-- First, the file cannot be edited now: 029 has been applied to staging, and
-- migrate() compares a checksum against what was recorded and refuses a file
-- that changed after it ran. Editing it would not quietly fix anything — it
-- would stop the next deployment dead. That rule is the reason this file
-- exists, and following it is cheaper than discovering it during a release.
--
-- Second, the text is not decoration. billing_price_history is what a customer
-- disputing an invoice is shown, and 'reason' is the column that explains why a
-- price was what it was. A reference to a migration that is not in the
-- repository sends whoever checks it looking for a file that does not exist.
--
-- Scoped to the exact string so it cannot touch a price changed by a person.

UPDATE billing_price_history
   SET reason = 'initial catalogue (migration 029)'
 WHERE reason = 'initial catalogue (migration 021)';
