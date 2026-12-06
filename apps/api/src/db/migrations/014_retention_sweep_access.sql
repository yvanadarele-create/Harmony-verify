-- The retention sweep has to look across tenants.
--
-- Found by the sweep erasing nothing. `expiredEvaluations` and
-- `backfillRetention` ran on the application role with no tenant context set,
-- and evaluation_requests carries a tenant policy — so harmony_current_org()
-- was NULL, the comparison was NULL, and the sweep saw an empty table. It
-- reported success having done nothing, which is the worst way for a
-- retention job to fail.
--
-- This is the same shape as claim_evaluation_job: a background task that is
-- legitimately global, expressed as one narrow privileged function rather
-- than by weakening a policy. Neither function erases anything — they only
-- say what is due — so the erasure itself still goes through
-- erase_evaluation_content with its own organization check.

CREATE OR REPLACE FUNCTION expired_evaluation_content(p_limit integer)
RETURNS TABLE (id uuid, organization_id uuid, retention_until timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT r.id, r.organization_id, r.retention_until
    FROM evaluation_requests r
   WHERE r.content_deleted_at IS NULL
     AND r.retention_until IS NOT NULL
     AND r.retention_until <= now()
   ORDER BY r.retention_until
   LIMIT greatest(1, least(p_limit, 1000));
$$;

COMMENT ON FUNCTION expired_evaluation_content(integer) IS
  'Evaluations whose retention window has passed, across all organizations. '
  'Read-only. The bound is clamped so a caller cannot ask for the whole table.';

CREATE OR REPLACE FUNCTION backfill_retention_until(p_default_days integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  affected integer;
BEGIN
  UPDATE evaluation_requests r
     SET retention_until = r.created_at
       + make_interval(days => COALESCE(
           (SELECT o.retention_days FROM organizations o WHERE o.id = r.organization_id),
           p_default_days))
   WHERE r.retention_until IS NULL
     AND r.content_deleted_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END
$$;

COMMENT ON FUNCTION backfill_retention_until(integer) IS
  'Gives a retention date to rows written before retention existed. Without '
  'it they would never be swept, and a policy that silently exempts '
  'everything older than itself is not a policy.';

REVOKE ALL ON FUNCTION expired_evaluation_content(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION backfill_retention_until(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION expired_evaluation_content(integer) TO harmony_app;
GRANT EXECUTE ON FUNCTION backfill_retention_until(integer) TO harmony_app;
