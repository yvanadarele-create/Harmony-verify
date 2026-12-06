-- Who can see what, now that there are experts.
--
-- Two different problems, and they get different answers.
--
-- THE PEOPLE. experts and expert_credentials describe clinicians, not
-- customers' work. They have no organization_id and cannot have one. A plain
-- grant would let any customer tenant read every licence number in the
-- network — the users-table finding again, in a new table. So they are closed
-- to the application role, exactly as users is, and reached only through
-- functions that answer one question each.
--
-- THE WORK. Assignments, reviews, verdicts and agent runs all concern a
-- specific customer evaluation and carry organization_id, so they take the
-- ordinary tenant policy: a customer sees the review of their own evaluation
-- and nothing else. An expert's own view across organizations is a different
-- question and goes through a function keyed on their expert id.

/* --------------------------------------------- the work: tenant-scoped */

ALTER TABLE expert_assignments     ENABLE ROW LEVEL SECURITY;
ALTER TABLE expert_reviews         ENABLE ROW LEVEL SECURITY;
ALTER TABLE expert_review_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_runs             ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_steps            ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON expert_assignments
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());
CREATE POLICY tenant_isolation ON expert_reviews
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());
CREATE POLICY tenant_isolation ON expert_review_findings
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());
CREATE POLICY tenant_isolation ON agent_runs
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());
CREATE POLICY tenant_isolation ON agent_steps
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());

GRANT SELECT, INSERT, UPDATE, DELETE
  ON expert_assignments, expert_reviews, expert_review_findings, agent_runs, agent_steps
  TO harmony_app;

/* ------------------------------------- knowledge: read-only reference */

-- Datasets are reference material, like rubrics and model prices: the
-- application reads them and never writes them, so that a published dataset's
-- provenance cannot be edited by the service that uses it.
GRANT SELECT ON datasets, dataset_items, dataset_approvals TO harmony_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON datasets, dataset_items, dataset_approvals FROM harmony_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON datasets, dataset_items, dataset_approvals FROM PUBLIC;

/* ------------------------------------------- the people: closed off */

REVOKE ALL ON experts            FROM harmony_app;
REVOKE ALL ON experts            FROM PUBLIC;
REVOKE ALL ON expert_credentials FROM harmony_app;
REVOKE ALL ON expert_credentials FROM PUBLIC;

-- 1. Who am I? A signed-in user asking about their own expert profile.
CREATE OR REPLACE FUNCTION expert_self(p_user_id uuid)
RETURNS TABLE (
  id uuid, full_name text, contact_email text, specialty text,
  years_experience integer, areas jsonb, bio text, status text,
  status_reason text, created_at timestamptz,
  verified_credentials integer, pending_credentials integer
)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT e.id, e.full_name, e.contact_email, e.specialty, e.years_experience,
         e.areas, e.bio, e.status, e.status_reason, e.created_at,
         (SELECT count(*)::int FROM expert_credentials c
           WHERE c.expert_id = e.id AND c.verification_status = 'verified'),
         (SELECT count(*)::int FROM expert_credentials c
           WHERE c.expert_id = e.id AND c.verification_status IN ('unverified', 'in-review'))
    FROM experts e
   WHERE e.user_id = p_user_id;
$$;

-- 2. My own credentials, and what was done about each.
CREATE OR REPLACE FUNCTION expert_own_credentials(p_user_id uuid)
RETURNS TABLE (
  id uuid, kind text, issuing_body text, country text, claimed_identifier text,
  claimed_valid_until date, verification_status text, verification_method text,
  verification_note text, verified_at timestamptz, created_at timestamptz
)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT c.id, c.kind, c.issuing_body, c.country, c.claimed_identifier,
         c.claimed_valid_until, c.verification_status, c.verification_method,
         c.verification_note, c.verified_at, c.created_at
    FROM expert_credentials c
    JOIN experts e ON e.id = c.expert_id
   WHERE e.user_id = p_user_id;
$$;

-- 3. Registration. Creates the profile in 'pending'; nothing here can
--    approve it, which is the point.
CREATE OR REPLACE FUNCTION register_expert(
  p_user_id uuid, p_full_name text, p_contact_email text,
  p_specialty text, p_years integer, p_areas jsonb, p_bio text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO experts (user_id, full_name, contact_email, specialty, years_experience, areas, bio)
  VALUES (p_user_id, p_full_name, p_contact_email, p_specialty, p_years,
          COALESCE(p_areas, '[]'::jsonb), p_bio)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- 4. Submitting a credential. Always lands unverified, whatever is passed:
--    the status is not an argument.
CREATE OR REPLACE FUNCTION submit_expert_credential(
  p_user_id uuid, p_kind text, p_issuing_body text, p_country text,
  p_claimed_identifier text, p_claimed_valid_until date, p_document_ref text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_expert uuid;
  v_id uuid;
BEGIN
  SELECT e.id INTO v_expert FROM experts e WHERE e.user_id = p_user_id;
  IF v_expert IS NULL THEN
    RAISE EXCEPTION 'no expert profile for this user';
  END IF;

  INSERT INTO expert_credentials
    (expert_id, kind, issuing_body, country, claimed_identifier, claimed_valid_until,
     document_ref, verification_status)
  VALUES (v_expert, p_kind, p_issuing_body, p_country, p_claimed_identifier,
          p_claimed_valid_until, p_document_ref, 'unverified')
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- 5. An expert's own assignments, across every organization that has one for
--    them. This is the one legitimately cross-tenant read on the expert side,
--    and it is filtered on the expert id the caller has authenticated as.
CREATE OR REPLACE FUNCTION expert_assignments_for(p_user_id uuid)
RETURNS TABLE (
  assignment_id uuid, evaluation_request_id uuid, organization_id uuid,
  status text, assigned_at timestamptz, due_at timestamptz,
  evaluation_title text, system_under_test text, reviewed boolean
)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT a.id, a.evaluation_request_id, a.organization_id, a.status, a.assigned_at, a.due_at,
         r.title, r.system_under_test,
         EXISTS (SELECT 1 FROM expert_reviews v WHERE v.assignment_id = a.id)
    FROM expert_assignments a
    JOIN experts e ON e.id = a.expert_id
    JOIN evaluation_requests r ON r.id = a.evaluation_request_id
   WHERE e.user_id = p_user_id
     AND r.content_deleted_at IS NULL
   ORDER BY a.assigned_at DESC;
$$;

-- 6. The material for one assignment. The assignment row is the grant: this
--    returns nothing for an evaluation the caller is not assigned to, and
--    nothing for an assignment they have declined or that was withdrawn.
CREATE OR REPLACE FUNCTION expert_assignment_detail(p_user_id uuid, p_assignment_id uuid)
RETURNS TABLE (
  evaluation_request_id uuid, organization_id uuid, title text, system_under_test text,
  task_context text, status text, overall_score numeric, overall_band text,
  requires_human_review boolean, items jsonb, findings jsonb, dimensions jsonb
)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT r.id, r.organization_id, r.title, r.system_under_test, r.task_context, a.status,
         res.overall_score, res.overall_band, res.requires_human_review,
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'id', i.id, 'ordinal', i.ordinal, 'prompt', i.prompt, 'output', i.output)
                     ORDER BY i.ordinal)
                     FROM evaluation_items i WHERE i.evaluation_request_id = r.id), '[]'::jsonb),
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'id', f.id, 'dimension', f.dimension, 'severity', f.severity,
                     'summary', f.summary, 'detail', f.detail, 'quote', f.quote, 'source', f.source)
                     ORDER BY f.created_at)
                     FROM evaluation_findings f WHERE f.evaluation_result_id = res.id), '[]'::jsonb),
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'dimension', d.dimension, 'measurable', d.measurable, 'score', d.score,
                     'rationale', d.rationale, 'notMeasurableReason', d.not_measurable_reason)
                     ORDER BY d.dimension)
                     FROM evaluation_dimension_scores d WHERE d.evaluation_result_id = res.id), '[]'::jsonb)
    FROM expert_assignments a
    JOIN experts e ON e.id = a.expert_id
    JOIN evaluation_requests r ON r.id = a.evaluation_request_id
    LEFT JOIN evaluation_results res ON res.evaluation_request_id = r.id
   WHERE e.user_id = p_user_id
     AND a.id = p_assignment_id
     AND a.status IN ('assigned', 'accepted', 'completed')
     AND e.status = 'approved'
     AND r.content_deleted_at IS NULL;
$$;

COMMENT ON FUNCTION expert_assignment_detail(uuid, uuid) IS
  'The one door through which an expert reads a customer''s evaluation. The '
  'assignment row is the grant, the expert must be approved, and erased '
  'content is not served. Without a matching assignment this returns nothing '
  'rather than refusing, so it cannot be used to discover which evaluations '
  'exist.';

REVOKE ALL ON FUNCTION expert_self(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION expert_own_credentials(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION register_expert(uuid, text, text, text, integer, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION submit_expert_credential(uuid, text, text, text, text, date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION expert_assignments_for(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION expert_assignment_detail(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION expert_self(uuid) TO harmony_app;
GRANT EXECUTE ON FUNCTION expert_own_credentials(uuid) TO harmony_app;
GRANT EXECUTE ON FUNCTION register_expert(uuid, text, text, text, integer, jsonb, text) TO harmony_app;
GRANT EXECUTE ON FUNCTION submit_expert_credential(uuid, text, text, text, text, date, text) TO harmony_app;
GRANT EXECUTE ON FUNCTION expert_assignments_for(uuid) TO harmony_app;
GRANT EXECUTE ON FUNCTION expert_assignment_detail(uuid, uuid) TO harmony_app;
