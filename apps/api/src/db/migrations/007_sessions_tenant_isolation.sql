-- H4. Twelve tables carried a tenant policy. sessions carried the tenant
-- column and no policy, so one organization's scope could read every session
-- row in the database — token hashes rather than tokens, but also a map of
-- which users belong to which organizations, and when they signed in.
--
-- The README justified the omission with "one person may belong to several
-- organizations, so the row cannot carry a single owner". That is true of
-- users. It is false of sessions: a session is issued for exactly one
-- organization and has the column to prove it.

-- A session with no organization would be invisible to every policy and so
-- could never be revoked. Nothing creates one; the constraint makes sure
-- nothing starts to.
ALTER TABLE sessions ALTER COLUMN organization_id SET NOT NULL;

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON sessions
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());

-- No new privileged function is needed. resolve_session is already SECURITY
-- DEFINER, which is the one lookup that genuinely has to run before a tenant
-- is known; creating, touching and revoking a session all happen when the
-- organization is already established, so they run inside an ordinary scoped
-- transaction like everything else.
