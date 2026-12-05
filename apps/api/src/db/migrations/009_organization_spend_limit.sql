-- M5. A per-evaluation estimate was the only thing standing in front of the
-- provider bill: actual cost was recorded and never enforced, and nothing
-- limited an organization in aggregate. A submission loop, or a model that
-- returned far more tokens than estimated, had nothing to stop it.

ALTER TABLE organizations
  ADD COLUMN daily_spend_limit_millicents bigint
    CHECK (daily_spend_limit_millicents IS NULL OR daily_spend_limit_millicents >= 0);

COMMENT ON COLUMN organizations.daily_spend_limit_millicents IS
  'Ceiling on provider spend per UTC day for this organization. NULL means '
  'the deployment-wide default applies, which is deliberately low: a limit '
  'nobody set should still be a limit. Enforced against cost already recorded '
  'today plus the estimate for the evaluation about to run, so it binds on '
  'actual spend rather than on a forecast alone.';

-- Reading today's spend is a scoped SELECT over evaluation_results, which the
-- tenant policy already constrains. No new privilege and no new index: the
-- existing eval_results_org_idx is on (organization_id, created_at DESC),
-- which is exactly this query's shape.
