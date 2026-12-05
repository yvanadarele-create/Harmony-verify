-- The spend ceiling was still writable by the application role.
--
-- organizations carries the tenant policy, and the policy is satisfied for the
-- caller's own row — so from inside its own scope the application role could
-- raise its own daily_spend_limit_millicents to any value it liked. Verified
-- by hand before this migration: the UPDATE returned 1. There is no route that
-- exposes it, but "no route exists today" is not a privilege boundary, and a
-- limit the limited party can raise is not a limit.
--
-- The application makes no write to this table at all. register_organization
-- is SECURITY DEFINER and inserts as the owner; nothing else touches it. So
-- the privileges go rather than being narrowed to a column: a future route
-- that needs to rename an organization should be granted UPDATE (name) and
-- nothing more.

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON organizations FROM harmony_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON organizations FROM PUBLIC;

COMMENT ON TABLE organizations IS
  'Read-only to the application role. Created by register_organization, which '
  'runs as the owner. The daily spend ceiling lives here precisely so that the '
  'party it limits cannot change it.';
