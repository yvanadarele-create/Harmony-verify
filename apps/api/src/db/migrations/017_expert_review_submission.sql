-- An expert acting on an assignment.
--
-- Accepting, declining and submitting a review all write to tenant-scoped
-- tables on behalf of someone who is not in that tenant. Each goes through a
-- function that re-derives the organization from the assignment rather than
-- taking it as an argument, so a caller cannot name a tenant they were not
-- assigned to.

CREATE OR REPLACE FUNCTION expert_respond_to_assignment(
  p_user_id uuid, p_assignment_id uuid, p_response text, p_reason text
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_updated integer;
BEGIN
  IF p_response NOT IN ('accepted', 'declined') THEN
    RAISE EXCEPTION 'response must be accepted or declined';
  END IF;
  IF p_response = 'declined' AND (p_reason IS NULL OR length(trim(p_reason)) = 0) THEN
    RAISE EXCEPTION 'declining an assignment requires a reason';
  END IF;

  UPDATE expert_assignments a
     SET status = p_response,
         decline_reason = CASE WHEN p_response = 'declined' THEN p_reason ELSE NULL END
   WHERE a.id = p_assignment_id
     AND a.status = 'assigned'
     AND EXISTS (SELECT 1 FROM experts e
                  WHERE e.id = a.expert_id AND e.user_id = p_user_id AND e.status = 'approved');
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END
$$;

/**
 * Submitting a review.
 *
 * Two things this records that are easy to leave out. The expert's verified
 * credentials are snapshotted into the review, because a credential verified
 * or revoked next year must not silently change what a past review was worth.
 * And every per-finding verdict is written in the same transaction as the
 * review, so a review never exists without the verdicts it summarises.
 *
 * Nothing here touches the agent's own result. A reviewer who disagrees
 * produces a second record beside the first, never an edit of it.
 */
CREATE OR REPLACE FUNCTION submit_expert_review(
  p_user_id uuid,
  p_assignment_id uuid,
  p_agreement text,
  p_recommended_status text,
  p_comment text,
  p_minutes integer,
  p_verdicts jsonb
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_expert uuid;
  v_eval uuid;
  v_org uuid;
  v_review uuid;
  v_snapshot jsonb;
  v_verdict jsonb;
  v_finding uuid;
BEGIN
  -- The assignment is the authority. The organization comes from it, never
  -- from the caller.
  SELECT a.expert_id, a.evaluation_request_id, a.organization_id
    INTO v_expert, v_eval, v_org
    FROM expert_assignments a
    JOIN experts e ON e.id = a.expert_id
   WHERE a.id = p_assignment_id
     AND e.user_id = p_user_id
     AND e.status = 'approved'
     AND a.status IN ('assigned', 'accepted');

  IF v_expert IS NULL THEN
    RAISE EXCEPTION 'no open assignment for this reviewer';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'kind', c.kind, 'issuingBody', c.issuing_body, 'country', c.country,
           'verifiedAt', c.verified_at, 'method', c.verification_method)), '[]'::jsonb)
    INTO v_snapshot
    FROM expert_credentials c
   WHERE c.expert_id = v_expert AND c.verification_status = 'verified';

  INSERT INTO expert_reviews
    (assignment_id, expert_id, evaluation_request_id, organization_id,
     agreement, recommended_status, comment, minutes_spent, credentials_snapshot)
  VALUES (p_assignment_id, v_expert, v_eval, v_org,
          p_agreement, p_recommended_status, p_comment, p_minutes, v_snapshot)
  RETURNING id INTO v_review;

  FOR v_verdict IN SELECT * FROM jsonb_array_elements(COALESCE(p_verdicts, '[]'::jsonb))
  LOOP
    v_finding := (v_verdict->>'findingId')::uuid;

    -- A verdict may only concern a finding of the evaluation under review.
    IF NOT EXISTS (
      SELECT 1 FROM evaluation_findings f
        JOIN evaluation_results r ON r.id = f.evaluation_result_id
       WHERE f.id = v_finding AND r.evaluation_request_id = v_eval
    ) THEN
      RAISE EXCEPTION 'finding % does not belong to this evaluation', v_finding;
    END IF;

    INSERT INTO expert_review_findings
      (review_id, finding_id, organization_id, verdict, corrected_severity, comment)
    VALUES (v_review, v_finding, v_org, v_verdict->>'verdict',
            NULLIF(v_verdict->>'correctedSeverity', ''), NULLIF(v_verdict->>'comment', ''));
  END LOOP;

  UPDATE expert_assignments
     SET status = 'completed', completed_at = now()
   WHERE id = p_assignment_id;

  RETURN v_review;
END
$$;

REVOKE ALL ON FUNCTION expert_respond_to_assignment(uuid, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION submit_expert_review(uuid, uuid, text, text, text, integer, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION expert_respond_to_assignment(uuid, uuid, text, text) TO harmony_app;
GRANT EXECUTE ON FUNCTION submit_expert_review(uuid, uuid, text, text, text, integer, jsonb) TO harmony_app;

-- Reviews are a record of what a clinician said. The application may write
-- one and must never edit or delete one afterwards.
REVOKE UPDATE, DELETE, TRUNCATE ON expert_reviews, expert_review_findings FROM harmony_app;
REVOKE UPDATE, DELETE, TRUNCATE ON expert_reviews, expert_review_findings FROM PUBLIC;

COMMENT ON TABLE expert_reviews IS
  'One expert''s judgement of one evaluation, recorded beside the agent''s '
  'assessment and never over it. Append-only to the application role: a '
  'clinician''s recorded opinion is not something the service may revise. '
  'Several experts may review the same evaluation and disagree; nothing '
  'reconciles them, because a disagreement between two clinicians is a '
  'finding and not a defect.';
