-- An API key that may run only some of the agents.
--
-- The ten agents run together on one submission, in one provider call, so a
-- key "for" an agent only means something if it RESTRICTS what the key can
-- run. Ten keys that each do the same thing would be decoration.
--
-- NULL means unrestricted, which is what every existing key is and stays. An
-- empty array would be ambiguous — "no agents" reads as both "all" and
-- "none" depending on who wrote the query — so it is forbidden outright and
-- NULL carries the meaning instead.

ALTER TABLE api_keys
  ADD COLUMN agent_scope text[];

ALTER TABLE api_keys
  ADD CONSTRAINT api_keys_agent_scope_not_empty
  CHECK (agent_scope IS NULL OR array_length(agent_scope, 1) >= 1);

-- No blank entries: a stray '' would silently never match an agent id, and a
-- scope that matches nothing is a key that can run nothing while appearing
-- configured.
ALTER TABLE api_keys
  ADD CONSTRAINT api_keys_agent_scope_no_blanks
  CHECK (agent_scope IS NULL OR NOT ('' = ANY (agent_scope)));

-- The scope has to travel with the submission, not just with the key.
--
-- An evaluation is queued and run later by a worker that has no principal and
-- no request: by then the key that authorized it is gone from scope. Reading
-- the key's current scope at run time would also be wrong — revoking or
-- re-scoping a key afterwards would retroactively change what an already
-- accepted submission runs. What the submission was allowed to run is decided
-- once, at submission, and written down.
ALTER TABLE evaluation_requests
  ADD COLUMN agent_scope text[];

ALTER TABLE evaluation_requests
  ADD CONSTRAINT evaluation_requests_agent_scope_not_empty
  CHECK (agent_scope IS NULL OR array_length(agent_scope, 1) >= 1);

ALTER TABLE evaluation_requests
  ADD CONSTRAINT evaluation_requests_agent_scope_no_blanks
  CHECK (agent_scope IS NULL OR NOT ('' = ANY (agent_scope)));

COMMENT ON COLUMN api_keys.agent_scope IS
  'Agent ids this key may run. NULL means every agent.';
COMMENT ON COLUMN evaluation_requests.agent_scope IS
  'Agents this submission runs, fixed at submission from the key that made it. NULL means every agent.';

-- resolve_api_key has to carry the scope, because that is the one moment the
-- key is in hand. Replaced whole rather than patched: the body is small and a
-- reader should see what authentication returns without diffing two files.
--
-- Dropped first because the return type gains a column, and CREATE OR REPLACE
-- refuses to change one. Safe inside this migration's transaction: nothing
-- else can call the function between the drop and the create.
DROP FUNCTION IF EXISTS resolve_api_key(text);

CREATE FUNCTION resolve_api_key(p_prefix text)
RETURNS TABLE (
  api_key_id uuid, token_hash text, organization_id uuid,
  organization_slug text, role_key text, permissions text[], agent_scope text[]
)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  -- An API key acts with the rights of the member who created it, falling back
  -- to 'member' when that person has since left the organization.
  SELECT k.id, k.token_hash, o.id, o.slug,
         COALESCE(m.role_key, 'member'),
         COALESCE(array_agg(rp.permission_key) FILTER (WHERE rp.permission_key IS NOT NULL), '{}'),
         k.agent_scope
  FROM api_keys k
  JOIN organizations o                 ON o.id = k.organization_id
  LEFT JOIN organization_memberships m ON m.organization_id = o.id AND m.user_id = k.created_by
  LEFT JOIN role_permissions rp        ON rp.role_key = COALESCE(m.role_key, 'member')
  WHERE k.prefix = p_prefix
    AND k.revoked_at IS NULL
    AND (k.expires_at IS NULL OR k.expires_at > now())
    AND o.status = 'active'
  GROUP BY k.id, k.token_hash, o.id, o.slug, m.role_key, k.agent_scope;
$$;

-- Ownership, not just grants. A SECURITY DEFINER function owned by the table
-- owner silently stops working under FORCE row-level security, so the owner
-- IS the enforcement. Dropping and recreating the function above reset it to
-- whoever ran the migration, which the hardening test caught.
ALTER FUNCTION resolve_api_key(text) OWNER TO harmony_definer;

REVOKE ALL ON FUNCTION resolve_api_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_api_key(text) TO harmony_app;
