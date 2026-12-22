-- The learning platform, part 1: learners, lessons, access and submitted work.
--
-- "De la direction à la création" (working title; the product name is the
-- founder's decision) is a course for individuals, not a tool for
-- organizations. It reuses the platform's users, sessions and password
-- hashing, and adds:
--
--   * a platform organization every learner joins, because a Principal is
--     always pinned to exactly one organization (auth/principal.ts);
--   * a 'learner' role with no permissions at all, so joining that
--     organization grants nothing in the evaluation product;
--   * a second request setting, harmony.user_id, so learners' own work is
--     isolated by person the way tenant rows are isolated by organization;
--   * lessons, versioned lesson content, entitlements and submissions.
--
-- The rules that matter are enforced here rather than in route handlers:
--
--   * a paid lesson's content is unreadable without a live entitlement for
--     the person asking — whatever the handler's SQL says;
--   * the application can READ entitlements but never create one: access is
--     granted by a payment confirmation or an audited administrator action,
--     never by a request from the browser;
--   * submitted work is append-only. Editing an assignment writes a new
--     revision; nothing a learner submitted is ever overwritten or deleted by
--     the application.
--
-- Everything here is additive. No existing table changes shape.

/* --------------------------------------------- the platform organization -- */

-- A fixed id, so application code can name it without a lookup. The insert
-- runs under FORCE ROW LEVEL SECURITY, so the policy on organizations needs
-- the setting to match the row being written.
SELECT set_config('harmony.organization_id', 'd1ec0000-0000-4000-8000-00000000d7c0', true);
INSERT INTO organizations (id, name, slug)
VALUES ('d1ec0000-0000-4000-8000-00000000d7c0', 'De la direction à la création', 'direction-creation')
ON CONFLICT (id) DO NOTHING;
SELECT set_config('harmony.organization_id', '', true);

-- Rank 0, no rows in role_permissions: a learner can do nothing in the
-- evaluation product, even inside the platform organization.
INSERT INTO roles (key, description, rank)
VALUES ('learner', 'Follows the course. Has no permissions in the evaluation product.', 0)
ON CONFLICT (key) DO NOTHING;

/* ------------------------------------------------------------ the person -- */

CREATE OR REPLACE FUNCTION harmony_current_user() RETURNS uuid
  LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('harmony.user_id', true), '')::uuid $$;

/* --------------------------------------------------------------- lessons -- */

-- Catalogue metadata: the same for everyone, so it is deliberately global
-- (listed in the drift guard's EXPECTED_GLOBAL). The application may read it
-- and nothing else; lessons are written by the import command as the owner,
-- and later by the authoring tools through a privileged door.
CREATE TABLE learn_lessons (
  id                text        NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  locale            text        NOT NULL CHECK (locale IN ('fr', 'en')),
  series            text        NOT NULL,
  stage             text        NOT NULL,
  position          int         NOT NULL CHECK (position > 0),
  -- free: anyone may read the content. paid: needs an entitlement to `product`.
  access            text        NOT NULL CHECK (access IN ('free', 'paid')),
  product           text        NOT NULL,
  status            text        NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'review', 'published', 'archived')),
  title             text        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  central_question  text        NOT NULL,
  objective         text        NOT NULL,
  duration_label    text,
  -- Null until a video is hosted. The lesson page says so rather than
  -- showing a player that plays nothing.
  video_url         text        CHECK (video_url IS NULL OR video_url ~ '^https://'),
  current_version   int         NOT NULL DEFAULT 1 CHECK (current_version > 0),
  published_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, locale),
  UNIQUE (series, locale, position),
  -- A published lesson says when it was published.
  CHECK (status <> 'published' OR published_at IS NOT NULL)
);

-- The content itself, versioned: an edit adds a version and never rewrites
-- the one a learner already worked against, so their submission still points
-- at the text they actually read.
CREATE TABLE learn_lesson_contents (
  lesson_id   text        NOT NULL,
  locale      text        NOT NULL,
  version     int         NOT NULL CHECK (version > 0),
  body_md     text        NOT NULL,
  -- The assignment: fields to fill in and the checks that decide completion.
  -- Shape validated by the application (learn/assignments.ts).
  assignment  jsonb       NOT NULL CHECK (jsonb_typeof(assignment) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lesson_id, locale, version),
  FOREIGN KEY (lesson_id, locale) REFERENCES learn_lessons (id, locale) ON DELETE CASCADE
);

/* ---------------------------------------------------------- entitlements -- */

CREATE TABLE learn_entitlements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product     text        NOT NULL,
  -- payment: a server-verified payment confirmation (a later phase).
  -- admin_grant: an administrator, by name, with a reason, through the CLI.
  source      text        NOT NULL CHECK (source IN ('payment', 'admin_grant')),
  -- The payment reference, or the administrator's reason. Never empty: an
  -- entitlement nobody can explain is the thing an audit looks for.
  reference   text        NOT NULL CHECK (length(btrim(reference)) > 0),
  granted_by  text        NOT NULL CHECK (length(btrim(granted_by)) > 0),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  revoked_reason text,
  CHECK (revoked_at IS NULL OR length(btrim(coalesce(revoked_reason, ''))) > 0)
);
CREATE UNIQUE INDEX learn_entitlements_live_key
  ON learn_entitlements (user_id, product) WHERE revoked_at IS NULL;

/* ----------------------------------------------------------- submissions -- */

CREATE TABLE learn_submissions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid        NOT NULL DEFAULT harmony_current_user()
                                 REFERENCES users(id) ON DELETE CASCADE,
  lesson_id        text        NOT NULL,
  locale           text        NOT NULL,
  content_version  int         NOT NULL,
  -- 1 for the first submission of this assignment, then 2, 3… Every edit is
  -- a new row; the latest revision is the learner's current work.
  revision         int         NOT NULL CHECK (revision > 0),
  answers          jsonb       NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  -- Decided by the server from the assignment's checks, never sent by the
  -- client. The report says which check passed or failed, for the learner.
  meets_criteria   boolean     NOT NULL,
  criteria_report  jsonb       NOT NULL CHECK (jsonb_typeof(criteria_report) = 'array'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, lesson_id, locale, revision),
  FOREIGN KEY (lesson_id, locale, content_version)
    REFERENCES learn_lesson_contents (lesson_id, locale, version)
);
CREATE INDEX learn_submissions_user_idx ON learn_submissions (user_id, lesson_id, locale);

/* ----------------------------------------------------------- row security -- */

-- learn_lessons stays global (see above). Everything else is secured and
-- FORCED, so the policies bind the table owner too.

ALTER TABLE learn_entitlements ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_entitlements ON learn_entitlements
  USING (user_id = harmony_current_user())
  WITH CHECK (user_id = harmony_current_user());
ALTER TABLE learn_entitlements FORCE ROW LEVEL SECURITY;

-- Content is readable when its lesson is published and either free or covered
-- by a live entitlement of the person asking. The entitlement subquery is
-- itself row-secured, so it can only ever find the asker's own rows.
ALTER TABLE learn_lesson_contents ENABLE ROW LEVEL SECURITY;
CREATE POLICY readable_content ON learn_lesson_contents FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM learn_lessons l
     WHERE l.id = learn_lesson_contents.lesson_id
       AND l.locale = learn_lesson_contents.locale
       AND l.status = 'published'
       AND (l.access = 'free' OR EXISTS (
             SELECT 1 FROM learn_entitlements e
              WHERE e.user_id = harmony_current_user()
                AND e.product = l.product
                AND e.revoked_at IS NULL))));
-- The owner writes content through the import command. It sets
-- harmony.content_author so that an ordinary request — which never sets it —
-- cannot write content even through a privilege granted by mistake.
CREATE POLICY author_writes_content ON learn_lesson_contents
  USING (current_setting('harmony.content_author', true) = 'on')
  WITH CHECK (current_setting('harmony.content_author', true) = 'on');
ALTER TABLE learn_lesson_contents FORCE ROW LEVEL SECURITY;

-- A learner sees and adds only their own work, and only against content they
-- are allowed to read (the subquery is row-secured by readable_content).
ALTER TABLE learn_submissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_submissions_read ON learn_submissions FOR SELECT
  USING (user_id = harmony_current_user());
CREATE POLICY own_submissions_add ON learn_submissions FOR INSERT
  WITH CHECK (
    user_id = harmony_current_user()
    AND EXISTS (SELECT 1 FROM learn_lesson_contents c
                 WHERE c.lesson_id = learn_submissions.lesson_id
                   AND c.locale = learn_submissions.locale
                   AND c.version = learn_submissions.content_version));
ALTER TABLE learn_submissions FORCE ROW LEVEL SECURITY;

/* ---------------------------------------------------------------- grants -- */

-- Default privileges (migration 002) gave the application full DML on every
-- new table. Take back everything these rules say it must not have.
REVOKE INSERT, UPDATE, DELETE ON learn_lessons, learn_lesson_contents, learn_entitlements
  FROM harmony_app;
REVOKE UPDATE, DELETE ON learn_submissions FROM harmony_app;

/* ------------------------------------------------ registering a learner -- */
--
-- users is closed to the application role (migration 018), so creating an
-- account needs a privileged door, the same way register_organization is one.
-- This one can do exactly one thing: create a new person as a learner in the
-- platform organization. It refuses an address that already has an account,
-- so it can never attach a learner membership to someone else's account.

CREATE FUNCTION learn_register_learner(
  p_email text, p_full_name text, p_password_hash text, p_password_salt text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE v_user uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE lower(email) = lower(p_email)) THEN
    RAISE EXCEPTION 'learn_register_learner: email already registered'
      USING ERRCODE = 'unique_violation';
  END IF;

  INSERT INTO users (email, full_name, password_hash, password_salt)
  VALUES (p_email, p_full_name, p_password_hash, p_password_salt)
  RETURNING id INTO v_user;

  INSERT INTO organization_memberships (organization_id, user_id, role_key)
  VALUES ('d1ec0000-0000-4000-8000-00000000d7c0', v_user, 'learner');

  RETURN v_user;
END
$$;
REVOKE ALL ON FUNCTION learn_register_learner(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION learn_register_learner(text, text, text, text) TO harmony_app;
ALTER FUNCTION learn_register_learner(text, text, text, text) OWNER TO harmony_definer;

COMMENT ON TABLE learn_lessons IS
  'Course catalogue. Global by design; the application may only read it.';
COMMENT ON TABLE learn_lesson_contents IS
  'Versioned lesson content. Paid content is readable only with a live entitlement.';
COMMENT ON TABLE learn_entitlements IS
  'Access to a paid product. Never created by the application: payment confirmation or audited admin grant only.';
COMMENT ON TABLE learn_submissions IS
  'Learners'' assignment work. Append-only: every edit is a new revision.';
