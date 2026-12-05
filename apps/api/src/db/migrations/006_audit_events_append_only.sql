-- H2. The application role held UPDATE and DELETE on audit_events, so any
-- request-path bug, injection or stolen credential could erase the record of
-- what it had just done. An audit trail the application can rewrite is not
-- evidence of anything.
--
-- INSERT and SELECT stay: the application has to write events and show an
-- organization its own trail. Everything that edits history goes.

REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM harmony_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM PUBLIC;

-- Migration 002 set default privileges that grant UPDATE and DELETE on tables
-- created later. That is right for ordinary tables and wrong for this one, so
-- the revoke above is re-asserted here rather than relying on it never being
-- undone. Any future migration that recreates this table must repeat it.

COMMENT ON TABLE audit_events IS
  'Append-only to the application role: INSERT and SELECT only, with tenant '
  'isolation by policy. LIMIT OF THIS PROTECTION: the table owner and any '
  'superuser can still modify or delete rows, and nothing here makes such a '
  'change detectable — there is no hash chain yet. Protection against a '
  'privileged operator requires shipping the audit rows off-box to storage '
  'this database role cannot reach.';
