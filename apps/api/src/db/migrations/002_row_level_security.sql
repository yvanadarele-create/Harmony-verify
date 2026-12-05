-- Organization isolation, enforced by Postgres rather than by remembering to
-- write a WHERE clause.
--
-- How it works: every request opens a transaction and issues
--   SET LOCAL harmony.organization_id = '<the authenticated org>';
-- Every policy below compares that to the row's organization_id. When the
-- setting is absent, current_setting(..., true) is NULL, the comparison is
-- NULL, and the row is not visible. The safe default is therefore "no rows",
-- which is the behaviour you want from a bug.
--
-- The application connects as harmony_app, which owns nothing. Policies do not
-- apply to a table's owner, so the migration role keeps full access and the
-- worker's one privileged door (claim_evaluation_job, below) can run as owner.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'harmony_app') THEN
    CREATE ROLE harmony_app NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO harmony_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES    IN SCHEMA public TO harmony_app;
GRANT USAGE, SELECT                  ON ALL SEQUENCES IN SCHEMA public TO harmony_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO harmony_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO harmony_app;

-- Reference data is global and read-only to the application.
REVOKE INSERT, UPDATE, DELETE ON roles, permissions, role_permissions FROM harmony_app;

CREATE OR REPLACE FUNCTION harmony_current_org() RETURNS uuid
  LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('harmony.organization_id', true), '')::uuid $$;

-- Tables keyed directly on organization_id.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'organization_memberships', 'api_keys',
    'evaluation_requests', 'evaluation_items', 'evaluation_references',
    'evaluation_jobs', 'evaluation_results', 'evaluation_dimension_scores',
    'evaluation_findings', 'evaluation_evidence', 'evaluation_reports',
    'audit_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (organization_id = harmony_current_org())
         WITH CHECK (organization_id = harmony_current_org())', t);
  END LOOP;
END
$$;

-- The organization row itself is keyed on its own id.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organizations
  USING (id = harmony_current_org())
  WITH CHECK (id = harmony_current_org());

-- users and sessions are deliberately not organization-scoped: one person may
-- belong to several organizations, so the row cannot carry a single owner.
-- They are reached only through the authenticated principal, never by search.

-- --------------------------------------------------------------------------
-- The worker's one privileged door.
--
-- Claiming work is the single operation that must look across organizations,
-- so it is the single operation that runs as the owner. It hands back the job
-- together with its organization_id; the worker then sets that for the rest of
-- the transaction and is subject to the ordinary policies from there on.
--
-- FOR UPDATE SKIP LOCKED is what lets two workers run without coordinating:
-- each claims a different row instead of queueing behind the same one.
-- --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION claim_evaluation_job(p_worker text, p_stale_seconds int)
RETURNS TABLE (
  id uuid, evaluation_request_id uuid, organization_id uuid,
  kind text, attempts int, max_attempts int
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  RETURN QUERY
  WITH claimed AS (
    SELECT j.id FROM evaluation_jobs j
    WHERE (j.state = 'pending' AND j.run_after <= now())
       -- A worker that died mid-job left its row in 'processing'. After the
       -- stale window it is reclaimed, which is what makes restart recovery
       -- automatic rather than a manual chore.
       OR (j.state = 'processing' AND j.locked_at < now() - make_interval(secs => p_stale_seconds))
    ORDER BY j.run_after
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  UPDATE evaluation_jobs j
     SET state = 'processing',
         attempts = j.attempts + 1,
         locked_at = now(),
         locked_by = p_worker,
         started_at = COALESCE(j.started_at, now()),
         updated_at = now()
    FROM claimed
   WHERE j.id = claimed.id
  RETURNING j.id, j.evaluation_request_id, j.organization_id, j.kind, j.attempts, j.max_attempts;
END
$$;

REVOKE ALL ON FUNCTION claim_evaluation_job(text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_evaluation_job(text, int) TO harmony_app;

-- --------------------------------------------------------------------------
-- The other two privileged doors.
--
-- With tenant isolation on, three operations legitimately have to act before
-- a tenant is known, or across tenants. Rather than weakening the policies for
-- all of them, each is a single SECURITY DEFINER function with a narrow
-- signature. These three, plus claim_evaluation_job above, are the complete
-- list of places where organization isolation does not apply — which makes
-- reviewing that list a finite job.
-- --------------------------------------------------------------------------

-- 1. Registration: creates the organization, so it cannot already be inside it.
CREATE OR REPLACE FUNCTION register_organization(
  p_org_name text, p_org_slug text, p_email text,
  p_full_name text, p_password_hash text, p_password_salt text
) RETURNS TABLE (organization_id uuid, user_id uuid, role_key text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE v_org uuid; v_user uuid;
BEGIN
  INSERT INTO organizations (name, slug) VALUES (p_org_name, p_org_slug) RETURNING id INTO v_org;

  SELECT u.id INTO v_user FROM users u WHERE lower(u.email) = lower(p_email);
  IF v_user IS NULL THEN
    INSERT INTO users (email, full_name, password_hash, password_salt)
    VALUES (p_email, p_full_name, p_password_hash, p_password_salt)
    RETURNING id INTO v_user;
  END IF;

  -- Whoever creates the organization owns it.
  INSERT INTO organization_memberships (organization_id, user_id, role_key)
  VALUES (v_org, v_user, 'owner');

  RETURN QUERY SELECT v_org, v_user, 'owner'::text;
END
$$;

-- 2. Session lookup: a cookie names a user, not yet an organization.
CREATE OR REPLACE FUNCTION resolve_session(p_token_hash text)
RETURNS TABLE (
  session_id uuid, user_id uuid, email text, organization_id uuid,
  organization_slug text, role_key text, permissions text[]
)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT s.id, u.id, u.email, o.id, o.slug, m.role_key,
         COALESCE(array_agg(rp.permission_key) FILTER (WHERE rp.permission_key IS NOT NULL), '{}')
  FROM sessions s
  JOIN users u                     ON u.id = s.user_id
  JOIN organizations o             ON o.id = s.organization_id
  JOIN organization_memberships m  ON m.organization_id = o.id AND m.user_id = u.id
  LEFT JOIN role_permissions rp    ON rp.role_key = m.role_key
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND u.status = 'active'
    AND o.status = 'active'
  GROUP BY s.id, u.id, u.email, o.id, o.slug, m.role_key;
$$;

-- 3. API key lookup: a machine caller presents a key, not a session.
CREATE OR REPLACE FUNCTION resolve_api_key(p_prefix text)
RETURNS TABLE (
  api_key_id uuid, token_hash text, organization_id uuid,
  organization_slug text, role_key text, permissions text[]
)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  -- An API key acts with the rights of the member who created it, falling back
  -- to 'member' when that person has since left the organization.
  SELECT k.id, k.token_hash, o.id, o.slug,
         COALESCE(m.role_key, 'member'),
         COALESCE(array_agg(rp.permission_key) FILTER (WHERE rp.permission_key IS NOT NULL), '{}')
  FROM api_keys k
  JOIN organizations o                 ON o.id = k.organization_id
  LEFT JOIN organization_memberships m ON m.organization_id = o.id AND m.user_id = k.created_by
  LEFT JOIN role_permissions rp        ON rp.role_key = COALESCE(m.role_key, 'member')
  WHERE k.prefix = p_prefix
    AND k.revoked_at IS NULL
    AND (k.expires_at IS NULL OR k.expires_at > now())
    AND o.status = 'active'
  GROUP BY k.id, k.token_hash, o.id, o.slug, m.role_key;
$$;

REVOKE ALL ON FUNCTION register_organization(text, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION resolve_session(text)  FROM PUBLIC;
REVOKE ALL ON FUNCTION resolve_api_key(text)  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION register_organization(text, text, text, text, text, text) TO harmony_app;
GRANT EXECUTE ON FUNCTION resolve_session(text) TO harmony_app;
GRANT EXECUTE ON FUNCTION resolve_api_key(text) TO harmony_app;
