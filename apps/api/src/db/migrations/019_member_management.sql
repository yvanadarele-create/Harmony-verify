-- Member management.
--
-- An organization could be created and could sign people in, and there was no
-- way to see who was in it, change what they could do, or remove them. A
-- customer whose clinical lead leaves had no way to revoke their access short
-- of asking us to run SQL.
--
-- Two things make this more than four CRUD endpoints.
--
-- First, `users` is closed to the application role entirely (migration 008):
-- it has no tenant column to write a policy against, so it is reached through
-- SECURITY DEFINER functions or not at all. Listing members means reading
-- names and email addresses out of it, so that read gets a function, and the
-- function joins through organization_memberships and filters on
-- harmony_current_org(). A caller can therefore only ever see their own
-- organization's members, and cannot ask for anyone else's.
--
-- Second, AN ORGANIZATION MUST ALWAYS HAVE AN OWNER. Owner is the only role
-- carrying organization:manage, so an organization with none can never again
-- change its own members, billing or retention — by anyone, including us,
-- short of manual SQL. A single careless request would make that permanent.
--
-- The rule is enforced here rather than in the route handler. A route is one
-- code path and there will be more of them: a bulk importer, an admin tool, a
-- migration script. The guarantee belongs where every path has to pass.

-- 1. Who is in this organization.
--
-- SECURITY DEFINER, because it reads `users`. The WHERE clause is the whole
-- security argument: harmony_current_org() is set by withOrg and cannot be
-- influenced by the caller's arguments, so there is no organization id to
-- tamper with. The password hash and salt are not selected.
CREATE OR REPLACE FUNCTION organization_members()
RETURNS TABLE (
  user_id       uuid,
  email         text,
  full_name     text,
  status        text,
  role_key      text,
  last_login_at timestamptz,
  joined_at     timestamptz
)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT u.id, u.email, u.full_name, u.status,
         m.role_key, u.last_login_at, m.created_at
  FROM organization_memberships m
  JOIN users u ON u.id = m.user_id
  WHERE m.organization_id = harmony_current_org()
  ORDER BY
    -- Owners first, then by when they joined. A list that puts the owners
    -- somewhere in the middle is a list someone will misread.
    CASE m.role_key WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END,
    m.created_at;
$$;

-- 2. Add a user who already has an account.
--
-- Deliberately not an invitation. An invitation needs a token and an email,
-- and this deployment sends no email, so an "invite" endpoint would create a
-- row nobody could ever act on. Adding an existing account is the part that
-- can be made to work, and the API documentation says plainly that the person
-- must register first.
--
-- Returns the membership id, or raises:
--   no_such_user     the email has no account
--   already_a_member the user is already in this organization
--   no_such_role     the role key is not one of the four
CREATE OR REPLACE FUNCTION add_organization_member(p_email text, p_role_key text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_org  uuid := harmony_current_org();
  v_user uuid;
  v_id   uuid;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'no_tenant' USING HINT = 'This function must be called inside withOrg.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM roles WHERE key = p_role_key) THEN
    RAISE EXCEPTION 'no_such_role' USING HINT = p_role_key;
  END IF;

  SELECT id INTO v_user FROM users WHERE lower(email) = lower(p_email);
  IF v_user IS NULL THEN
    -- Deliberately the same shape of answer whether or not the address exists
    -- elsewhere on the platform. Telling an organization owner that an address
    -- has an account they cannot see would turn this into a membership oracle.
    RAISE EXCEPTION 'no_such_user';
  END IF;

  IF EXISTS (
    SELECT 1 FROM organization_memberships
     WHERE organization_id = v_org AND user_id = v_user
  ) THEN
    RAISE EXCEPTION 'already_a_member';
  END IF;

  INSERT INTO organization_memberships (organization_id, user_id, role_key)
  VALUES (v_org, v_user, p_role_key)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

-- 3. The last-owner guarantee.
--
-- A constraint cannot express it: it spans rows of one table, and a CHECK sees
-- one row. A trigger can, and a trigger covers every path — this migration's
-- own functions, a future admin tool, someone at a psql prompt during an
-- incident at two in the morning.
--
-- Fires on UPDATE and DELETE only. An INSERT cannot remove the last owner.
CREATE OR REPLACE FUNCTION assert_organization_keeps_an_owner()
RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS
$$
DECLARE
  v_owners integer;
BEGIN
  -- Only a change that moves a row away from owner can threaten the rule.
  IF TG_OP = 'UPDATE' AND (OLD.role_key <> 'owner' OR NEW.role_key = 'owner') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' AND OLD.role_key <> 'owner' THEN
    RETURN OLD;
  END IF;

  -- Counted AFTER the change, so the count reflects what the organization
  -- would actually be left with. Statement-level would be cheaper and would
  -- also let a transaction that demotes one owner and promotes another fail,
  -- so this is per row and deferred to the end of the statement.
  SELECT count(*) INTO v_owners
    FROM organization_memberships
   WHERE organization_id = COALESCE(NEW.organization_id, OLD.organization_id)
     AND role_key = 'owner';

  IF v_owners = 0 THEN
    RAISE EXCEPTION 'last_owner'
      USING HINT =
        'An organization must keep at least one owner. Owner is the only role carrying '
        'organization:manage, so an organization with none can never change its own members, '
        'billing or retention again. Promote another member to owner first.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS keep_an_owner ON organization_memberships;
CREATE CONSTRAINT TRIGGER keep_an_owner
  AFTER UPDATE OR DELETE ON organization_memberships
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION assert_organization_keeps_an_owner();

-- Migration 018 moved every SECURITY DEFINER function to harmony_definer and
-- forced row-level security on every table. A definer function created later
-- and left owned by harmony is subject to the policies it was written to step
-- around, so its cross-tenant reads return nothing — silently, with no error.
-- Preflight blocks a deployment where this has been forgotten, which is how
-- these two lines came to be here.
--
-- The trigger function above is deliberately NOT a definer function: it only
-- counts rows of organization_memberships within the organization being
-- changed, which the application role can already see under its own policy.
ALTER FUNCTION organization_members()              OWNER TO harmony_definer;
ALTER FUNCTION add_organization_member(text, text) OWNER TO harmony_definer;

REVOKE ALL ON FUNCTION organization_members()                     FROM PUBLIC;
REVOKE ALL ON FUNCTION add_organization_member(text, text)        FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organization_members()              TO harmony_app;
GRANT EXECUTE ON FUNCTION add_organization_member(text, text) TO harmony_app;

COMMENT ON FUNCTION organization_members() IS
  'Members of the caller''s organization, with the role each holds. SECURITY DEFINER '
  'because users is closed to the application role. Filtered on harmony_current_org(), '
  'which withOrg sets and the caller cannot influence, so it takes no organization '
  'argument and there is none to tamper with. Never returns password_hash or '
  'password_salt.';

COMMENT ON FUNCTION add_organization_member(text, text) IS
  'Adds a user who already has an account to the caller''s organization. Not an '
  'invitation: no email is sent, because this deployment sends none, and an invitation '
  'nobody can act on is worse than an honest refusal. Raises no_such_user for an '
  'unknown address, deliberately without saying whether that address has an account '
  'in some other organization.';

COMMENT ON FUNCTION assert_organization_keeps_an_owner() IS
  'Refuses any change that would leave an organization with no owner. A trigger rather '
  'than a route check, because owner is the only role carrying organization:manage and '
  'an organization that loses its last one is permanently unmanageable — a guarantee '
  'that strong has to hold on every path, not just the one route that exists today.';
