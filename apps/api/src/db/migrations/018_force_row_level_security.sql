-- Audit finding M7: row-level security was not forced.
--
-- Policies do not apply to a table's owner unless FORCE ROW LEVEL SECURITY is
-- set. A deployment that pointed DATABASE_URL at the owner role therefore had
-- no tenant isolation at all — every customer could read every other
-- customer's evaluations, with no error and no sign.
--
-- WHY THIS WAS NOT DONE EARLIER, and what had to be solved first.
--
-- FORCE RLS applies to the owner, and all nineteen SECURITY DEFINER functions
-- were owned by the owner. Several of them are legitimately cross-tenant:
-- claim_evaluation_job looks across the whole queue, resolve_session reads a
-- session before any tenant is known, expired_evaluation_content sweeps every
-- organization. Forcing RLS without moving them would have broken all of
-- those silently — a worse bug than the one being fixed.
--
-- Verified experimentally before writing this, on a scratch database with a
-- non-superuser owner:
--   owner + FORCE RLS, no tenant set            → 0 rows  (the fix works)
--   definer owned by that owner, called by app  → 0 rows  (the breakage)
--   definer owned by a BYPASSRLS role           → all rows (the answer)
--
-- So the privileged functions move to a role of their own. That role is the
-- complete list of privileged doors, now expressed in the database as
-- ownership rather than only in a README table.
--
-- LIMIT OF THIS PROTECTION, stated plainly: a superuser bypasses row-level
-- security whether or not it is forced. In a deployment whose owner role is a
-- superuser — which the development database here is — this migration changes
-- nothing observable. It bites exactly when the owner is an ordinary role,
-- which is what the deployment runbook requires and what deploy:preflight now
-- checks.

/* ------------------------------------------------- the privileged role -- */

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'harmony_definer') THEN
    BEGIN
      CREATE ROLE harmony_definer NOLOGIN BYPASSRLS;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE EXCEPTION
        'harmony_definer must exist before this migration and only a superuser can create a '
        'BYPASSRLS role. Run once as a superuser: CREATE ROLE harmony_definer NOLOGIN BYPASSRLS; '
        'GRANT harmony_definer TO <owner role>;';
    END;
  END IF;
END
$$;

-- The migration role must be able to hand ownership over.
DO $$
BEGIN
  EXECUTE format('GRANT harmony_definer TO %I', current_user);
EXCEPTION WHEN OTHERS THEN
  NULL;  -- already a member, or not permitted; the ALTERs below will say so.
END
$$;

-- BYPASSRLS skips policies, not grants. The functions still need the
-- privileges they use.
GRANT USAGE ON SCHEMA public TO harmony_definer;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO harmony_definer;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO harmony_definer;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO harmony_definer;

/* ------------------------------------- move every privileged function -- */
--
-- Done by iterating pg_proc rather than by listing nineteen signatures,
-- because a function this migration forgot would be a function that silently
-- stops working the moment FORCE is applied below.

DO $$
DECLARE
  fn record;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO harmony_definer', fn.sig);
  END LOOP;
END
$$;

/* ----------------------------------------------------------- force it -- */

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT c.relname
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t.relname);
  END LOOP;
END
$$;

COMMENT ON SCHEMA public IS
  'Tenant tables use FORCE ROW LEVEL SECURITY, so the policies apply to the '
  'table owner too. The privileged functions are owned by harmony_definer, a '
  'NOLOGIN BYPASSRLS role that exists for exactly that purpose: its list of '
  'owned functions is the complete set of doors that may cross a tenant '
  'boundary. A superuser still bypasses all of this, which is why the owner '
  'role must not be one.';
