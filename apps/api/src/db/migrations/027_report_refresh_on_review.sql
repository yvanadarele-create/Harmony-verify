-- A submitted review makes the evaluation's report out of date.
--
-- The report a customer downloads is already merged with reviews when it is
-- served, so this is not about what they SEE. It is about the stored record:
-- an evidence document that is versioned and reproducible should have a
-- version that contains the sign-off, not only a rendering that happens to
-- include it.
--
-- Done as a job rather than as a write from the expert's request, for one
-- reason that decides it: an expert is not a member of the customer's
-- organization. Letting their request write a report document into that
-- organization means a door through which report CONTENT crosses the tenant
-- boundary. This door carries none: it takes an assignment id, checks the
-- assignment belongs to the caller, and enqueues. The worker then rebuilds
-- the report inside the customer's own scope, as it already does.
--
-- Dedupe is per review, not per evaluation. Two reviewers on one evaluation
-- are two reasons to refresh, and collapsing them would leave the second
-- review out of the stored version.

CREATE OR REPLACE FUNCTION enqueue_report_refresh(p_user_id uuid, p_assignment_id uuid, p_review_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_evaluation_id   uuid;
  v_organization_id uuid;
  v_job_id          uuid;
BEGIN
  -- The assignment is the grant, exactly as it is for submitting the review.
  SELECT a.evaluation_request_id, a.organization_id
    INTO v_evaluation_id, v_organization_id
    FROM expert_assignments a
    JOIN experts e ON e.id = a.expert_id
   WHERE a.id = p_assignment_id
     AND e.user_id = p_user_id;

  IF v_evaluation_id IS NULL THEN
    RAISE EXCEPTION 'assignment not found for this user'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- A report that does not exist yet needs no refreshing: the worker will
  -- build it, and it will be merged with reviews when served.
  IF NOT EXISTS (SELECT 1 FROM evaluation_reports WHERE evaluation_request_id = v_evaluation_id) THEN
    RETURN NULL;
  END IF;

  INSERT INTO evaluation_jobs (evaluation_request_id, organization_id, kind, dedupe_key)
  VALUES (v_evaluation_id, v_organization_id, 'report-refresh',
          'report-refresh:' || v_evaluation_id::text || ':' || p_review_id::text)
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id INTO v_job_id;

  RETURN v_job_id;
END
$$;

-- Ownership is the enforcement under FORCE row-level security, not a note in
-- a README. A definer function owned by the table owner silently stops being
-- a door; the hardening test asserts every one of them is owned by this role.
ALTER FUNCTION enqueue_report_refresh(uuid, uuid, uuid) OWNER TO harmony_definer;
REVOKE ALL ON FUNCTION enqueue_report_refresh(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION enqueue_report_refresh(uuid, uuid, uuid) TO harmony_app;
