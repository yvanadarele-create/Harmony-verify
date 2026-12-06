-- Deletion and retention.
--
-- Audit findings 17.1 and 17.3: a customer could not delete their own data,
-- and nothing expired. For a company selling to healthcare AI teams both are
-- contractual problems as much as technical ones, and both are far cheaper to
-- build before the tables hold anyone's data than after.
--
-- Three things pull against each other here, and the design is where they
-- land:
--
--   **Erasure vs. the audit trail.** audit_events is append-only by design.
--   Deleting an evaluation must not delete the record that it existed, was
--   scored and was erased — that record is what makes the erasure itself
--   auditable. So the content goes and a tombstone stays.
--
--   **Erasure vs. the spend ledger.** The daily ceiling sums cost from
--   evaluation_results and evaluation_requests. If deletion removed those
--   rows, an organization could delete its way back under the ceiling and
--   spend without limit. Cost figures are not customer content and they stay.
--
--   **Erasure vs. reports already delivered.** A report is append-only to the
--   application. Erasure has to reach it anyway, through one privileged door
--   rather than by handing the application role DELETE on the table.

-- --------------------------------------------------------------- retention --

ALTER TABLE organizations
  ADD COLUMN retention_days integer
    CHECK (retention_days IS NULL OR (retention_days >= 1 AND retention_days <= 3650));

COMMENT ON COLUMN organizations.retention_days IS
  'How long this organization''s evaluation content is kept before it is '
  'erased, in days. NULL means the deployment default applies. Content is '
  'erased; the evaluation row, its scores and its cost survive as a tombstone '
  'so the audit trail and the spend ledger stay intact.';

ALTER TABLE evaluation_requests
  ADD COLUMN retention_until timestamptz,
  ADD COLUMN content_deleted_at timestamptz,
  ADD COLUMN content_deleted_reason text
    CHECK (content_deleted_reason IS NULL
           OR content_deleted_reason IN ('customer-request', 'retention-policy'));

COMMENT ON COLUMN evaluation_requests.retention_until IS
  'When this evaluation''s content becomes eligible for erasure. Set at '
  'submission from the organization''s retention_days, or the deployment '
  'default. NULL means it was submitted before retention existed and will be '
  'backfilled on the next purge run.';

COMMENT ON COLUMN evaluation_requests.content_deleted_at IS
  'When the content was erased. The row itself is a tombstone: it keeps its '
  'id, its organization, its timestamps and its cost, so that an audit event '
  'referring to it still resolves and so that erasure cannot be used to reset '
  'the daily spend ceiling.';

-- The purge sweep reads this; the partial index keeps it cheap as the table
-- grows, because only un-erased rows are ever candidates.
CREATE INDEX eval_requests_retention_idx
  ON evaluation_requests (retention_until)
  WHERE content_deleted_at IS NULL;

-- ----------------------------------------------------------- the erasure --
--
-- One function, because erasure has to be atomic and has to reach a table the
-- application role deliberately cannot write. Doing it as nine statements in
-- application code would mean nine chances to leave half of someone's data
-- behind, and would need DELETE on evaluation_reports granted back.
--
-- It is written to be safe to call twice: a second call over an already-erased
-- evaluation changes nothing and reports 0.

CREATE OR REPLACE FUNCTION erase_evaluation_content(
  p_evaluation_request_id uuid,
  p_organization_id uuid,
  p_reason text
)
RETURNS TABLE (erased boolean, items integer, references_ integer, reports integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_items integer := 0;
  v_refs  integer := 0;
  v_reps  integer := 0;
  v_found boolean := false;
BEGIN
  IF p_reason NOT IN ('customer-request', 'retention-policy') THEN
    RAISE EXCEPTION 'unknown erasure reason: %', p_reason;
  END IF;

  -- The organization is passed explicitly and checked here. This function
  -- runs as the owner, so row-level security does not apply to it: without
  -- this check it would erase any evaluation in the deployment for any caller
  -- that knew an id.
  SELECT true INTO v_found
    FROM evaluation_requests
   WHERE id = p_evaluation_request_id
     AND organization_id = p_organization_id
     AND content_deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0, 0;
    RETURN;
  END IF;

  -- The clinical text itself.
  DELETE FROM evaluation_items WHERE evaluation_request_id = p_evaluation_request_id;
  GET DIAGNOSTICS v_items = ROW_COUNT;

  DELETE FROM evaluation_references WHERE evaluation_request_id = p_evaluation_request_id;
  GET DIAGNOSTICS v_refs = ROW_COUNT;

  -- Reports carry the whole document, quotes included.
  DELETE FROM evaluation_reports WHERE evaluation_request_id = p_evaluation_request_id;
  GET DIAGNOSTICS v_reps = ROW_COUNT;

  -- Findings quote the output. The finding row survives so the result's shape
  -- is still legible, but everything quoted or described goes.
  UPDATE evaluation_findings f
     SET summary = '[erased]', detail = '[erased]', quote = NULL
   WHERE f.evaluation_result_id IN (
           SELECT r.id FROM evaluation_results r
            WHERE r.evaluation_request_id = p_evaluation_request_id);

  UPDATE evaluation_evidence e
     SET locator = NULL, note = '[erased]'
   WHERE e.finding_id IN (
           SELECT f.id FROM evaluation_findings f
            JOIN evaluation_results r ON r.id = f.evaluation_result_id
           WHERE r.evaluation_request_id = p_evaluation_request_id);

  -- A rationale is the evaluator's prose about the output and can quote it.
  UPDATE evaluation_dimension_scores s
     SET rationale = '[erased]'
   WHERE s.evaluation_result_id IN (
           SELECT r.id FROM evaluation_results r
            WHERE r.evaluation_request_id = p_evaluation_request_id);

  -- The customer's own description of what they submitted.
  UPDATE evaluation_requests
     SET title = '[erased]',
         system_under_test = '[erased]',
         task_context = '[erased]',
         failure_reason = NULL,
         idempotency_key = NULL,
         content_deleted_at = now(),
         content_deleted_reason = p_reason,
         updated_at = now()
   WHERE id = p_evaluation_request_id;

  -- Deliberately untouched: evaluation_results (scores, tokens, cost) and
  -- evaluation_requests.wasted_cost_millicents. They are not customer content
  -- and the daily spend ceiling reads them. Erasure must not be a way to spend
  -- without limit.

  RETURN QUERY SELECT true, v_items, v_refs, v_reps;
END
$$;

REVOKE ALL ON FUNCTION erase_evaluation_content(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION erase_evaluation_content(uuid, uuid, text) TO harmony_app;

-- ------------------------------------------------------------ permission --

INSERT INTO permissions (key, description) VALUES
  ('evaluation:delete', 'Erase the content of an evaluation this organization submitted.')
ON CONFLICT (key) DO NOTHING;

-- Owners and admins only. Erasure is irreversible and is a data-rights
-- decision, not routine work; a member who can submit should not be able to
-- destroy a colleague's evidence.
INSERT INTO role_permissions (role_key, permission_key)
SELECT r.key, 'evaluation:delete' FROM roles r WHERE r.key IN ('owner', 'admin')
ON CONFLICT DO NOTHING;
