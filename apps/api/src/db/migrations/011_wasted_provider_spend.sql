-- Money spent on evaluations that produced no result.
--
-- cost_millicents lives on evaluation_results, so it only exists when there is
-- a result. A provider can be called, billed, and return something unusable —
-- three times over, and then the job itself retries. None of that reached any
-- cost figure in the system, and the daily ceiling added up evaluation_results
-- alone. Real spend was therefore always at least recorded spend and could be
-- several times it, in the one direction a cost figure must never be wrong in.
--
-- A column rather than a ledger table. The information is one number per
-- evaluation request, the request row already exists, and the index that the
-- daily total needs is already there. A separate spend ledger would be the
-- right shape if spend ever stopped being per-evaluation; it is not that yet.

ALTER TABLE evaluation_requests
  ADD COLUMN wasted_cost_millicents bigint NOT NULL DEFAULT 0
    CHECK (wasted_cost_millicents >= 0);

COMMENT ON COLUMN evaluation_requests.wasted_cost_millicents IS
  'Provider spend on attempts for this request that produced no scored result: '
  'responses billed and discarded, and attempts of a job that later failed '
  'outright. Counted against the organization daily ceiling alongside '
  'evaluation_results.cost_millicents. It is a floor, not a total: a request '
  'that never reached the vendor may still have been billed vendor-side, and '
  'nothing we can observe would show it.';

CREATE INDEX eval_requests_spend_idx
  ON evaluation_requests (organization_id, created_at DESC)
  WHERE wasted_cost_millicents > 0;
