-- M1, M2 and the users-table exposure.
--
-- Migration 002 granted the application role SELECT, INSERT, UPDATE and DELETE
-- on every table, then revoked the writes on roles and permissions. The three
-- other pieces of reference data were missed, and so was the users table.

-- ---------------------------------------------------------------- M1, M2 --
--
-- Rubrics, their versions, model pricing and migration history are reference
-- data. The application reads them and must never write them: a published
-- rubric version is what makes a historical score reproducible, and a model's
-- price is what makes a cost figure true. Both are written by migrations and
-- by the seed command, which run as the owner.

REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON rubrics, rubric_versions, model_profiles, schema_migrations
  FROM harmony_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON rubrics, rubric_versions, model_profiles, schema_migrations
  FROM PUBLIC;

COMMENT ON TABLE rubric_versions IS
  'Read-only to the application role. A published version is immutable because '
  'every score recorded against it means nothing if its definition can change. '
  'Written by migrations and by `db:seed`, both of which run as the owner.';

-- ------------------------------------------------------------------ users --
--
-- users cannot carry a tenant column: one person may belong to several
-- organizations, so the row has no single owner and a policy has nothing to
-- compare. The audit showed the practical consequence — the application role
-- could read every address in the table.
--
-- The application only ever needs two things from it, and both are narrow
-- enough to express as a function. With those in place the table itself can be
-- closed entirely.

-- 1. Sign-in: fetch one account's credentials by address.
CREATE OR REPLACE FUNCTION find_user_credentials(p_email text)
RETURNS TABLE (id uuid, email text, password_hash text, password_salt text, status text)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT u.id, u.email, u.password_hash, u.password_salt, u.status
  FROM users u
  WHERE lower(u.email) = lower(p_email);
$$;

-- 2. Stamp the successful sign-in.
CREATE OR REPLACE FUNCTION record_user_login(p_user_id uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = p_user_id;
$$;

REVOKE ALL ON FUNCTION find_user_credentials(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION record_user_login(uuid)     FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_user_credentials(text) TO harmony_app;
GRANT EXECUTE ON FUNCTION record_user_login(uuid)     TO harmony_app;

-- With both paths covered, the table is closed. Foreign keys that reference
-- users keep working: Postgres checks those internally as the table owner and
-- does not require the writing role to hold any privilege on the parent.
REVOKE ALL ON users FROM harmony_app;
REVOKE ALL ON users FROM PUBLIC;

COMMENT ON TABLE users IS
  'Not reachable by the application role at all. It has no tenant column to '
  'write a policy against, so access is through find_user_credentials, '
  'record_user_login, register_organization and resolve_session only. '
  'That is a narrower surface than a policy would give, not a weaker one, '
  'but it does depend on nobody granting the table back.';
