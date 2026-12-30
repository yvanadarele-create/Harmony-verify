-- The Adam certification programme: learning, assessment, credentials.
--
-- Shaped by one rule from the brief, which decides the whole design: a
-- learner must demonstrate competence rather than watch videos or buy access.
-- So a credential is not a row somebody inserts. It is derived from a PASSED
-- assessment attempt, and the attempt it rests on is recorded on it. Issuing
-- a credential with no passing attempt behind it is not an API this schema
-- offers.
--
-- Learner data follows the expert-network precedent rather than the tenant
-- one. A learner is a person, not a customer organization — they may hold a
-- credential while belonging to no organization at all — so these tables are
-- closed to the application role entirely and reached only through the
-- definer functions below, exactly as `experts` is. Row-level security keyed
-- on an organization would be the wrong tool: there is no organization to key
-- on.

/* ------------------------------------------------------ programmes ---- */

CREATE TABLE certification_programmes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key             text NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9-]{3,64}$'),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description     text NOT NULL DEFAULT '',
  -- Levels are configurable rather than an enum: the brief asks for multiple
  -- certification levels set from the admin dashboard.
  level           text NOT NULL DEFAULT 'foundation',
  passing_score   numeric(5,2) NOT NULL DEFAULT 70 CHECK (passing_score > 0 AND passing_score <= 100),
  max_attempts    integer CHECK (max_attempts IS NULL OR max_attempts >= 1),
  -- NULL means the credential does not expire. Stated rather than implied,
  -- because a public verification page has to say which it is.
  validity_months integer CHECK (validity_months IS NULL OR validity_months >= 1),
  -- An unpublished programme can be built without being enrollable.
  published       boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE certification_modules (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id uuid NOT NULL REFERENCES certification_programmes(id) ON DELETE CASCADE,
  key          text NOT NULL CHECK (key ~ '^[a-z0-9-]{3,64}$'),
  position     integer NOT NULL,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  objectives   text[] NOT NULL DEFAULT '{}',
  body         text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (programme_id, key),
  UNIQUE (programme_id, position)
);

/* ------------------------------------------------------ assessment ---- */

-- A question with no module is part of the final examination.
CREATE TABLE assessment_questions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id uuid NOT NULL REFERENCES certification_programmes(id) ON DELETE CASCADE,
  module_id    uuid REFERENCES certification_modules(id) ON DELETE CASCADE,
  position     integer NOT NULL,
  prompt       text NOT NULL CHECK (length(prompt) BETWEEN 1 AND 4000),
  kind         text NOT NULL CHECK (kind IN ('single', 'multiple')),
  -- [{ "key": "a", "text": "..." }, ...]
  options      jsonb NOT NULL,
  -- The keys that score. Never sent to a learner; the grading happens in the
  -- API, and the route that lists questions does not select this column.
  correct      jsonb NOT NULL,
  explanation  text NOT NULL DEFAULT '',
  points       integer NOT NULL DEFAULT 1 CHECK (points >= 1),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) >= 2),
  CHECK (jsonb_typeof(correct) = 'array' AND jsonb_array_length(correct) >= 1)
);

CREATE INDEX assessment_questions_scope ON assessment_questions (programme_id, module_id, position);

CREATE TABLE assessment_attempts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id   uuid NOT NULL REFERENCES certification_programmes(id) ON DELETE CASCADE,
  module_id      uuid REFERENCES certification_modules(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  score          numeric(5,2) NOT NULL CHECK (score >= 0 AND score <= 100),
  passed         boolean NOT NULL,
  points_awarded integer NOT NULL,
  points_possible integer NOT NULL CHECK (points_possible > 0),
  submitted_at   timestamptz NOT NULL DEFAULT now(),
  -- A learner's attempts at one assessment are numbered, so a retake is
  -- visible as a retake rather than replacing the record of the first try.
  UNIQUE (programme_id, user_id, module_id, attempt_number)
);

CREATE INDEX assessment_attempts_learner ON assessment_attempts (user_id, programme_id);

CREATE TABLE assessment_answers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id     uuid NOT NULL REFERENCES assessment_attempts(id) ON DELETE CASCADE,
  question_id    uuid NOT NULL REFERENCES assessment_questions(id) ON DELETE CASCADE,
  response       jsonb NOT NULL,
  correct        boolean NOT NULL,
  points_awarded integer NOT NULL,
  UNIQUE (attempt_id, question_id)
);

/* ----------------------------------------------------- credentials ---- */

CREATE TABLE credentials (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The public identifier. Random and non-sequential, because it appears in
  -- a URL and a QR code that anyone may hold: a guessable id would let a
  -- stranger enumerate every person the programme has certified.
  public_id       text NOT NULL UNIQUE CHECK (public_id ~ '^[0-9a-hjkmnp-tv-z]{26}$'),
  programme_id    uuid NOT NULL REFERENCES certification_programmes(id) ON DELETE RESTRICT,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- The attempt that earned it. A credential with no passing attempt cannot
  -- be represented, which is the point.
  attempt_id      uuid NOT NULL REFERENCES assessment_attempts(id) ON DELETE RESTRICT,
  -- Snapshots, taken at issuance. The name printed on a certificate must not
  -- change because an account was later renamed, and the level must not
  -- change because the programme was later reconfigured.
  recipient_name  text NOT NULL CHECK (length(recipient_name) BETWEEN 1 AND 200),
  level           text NOT NULL,
  programme_name  text NOT NULL,
  score           numeric(5,2) NOT NULL,
  issued_at       timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz,
  status          text NOT NULL DEFAULT 'valid'
                    CHECK (status IN ('valid', 'expired', 'revoked', 'suspended')),
  -- One credential per person per programme. Issuance is idempotent: asking
  -- twice returns the first one rather than minting a second.
  UNIQUE (programme_id, user_id)
);

CREATE INDEX credentials_learner ON credentials (user_id);

CREATE TABLE credential_revocations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credential_id uuid NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  reason        text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  revoked_by    uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  revoked_at    timestamptz NOT NULL DEFAULT now()
);

-- Who looked a credential up, and when. Not who they are — a verification is
-- usually anonymous and should stay that way — but that it happened, so an
-- issuer can see a credential being checked.
CREATE TABLE credential_verifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credential_id uuid NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  verified_at   timestamptz NOT NULL DEFAULT now(),
  source        text NOT NULL DEFAULT 'web' CHECK (length(source) <= 40)
);

CREATE INDEX credential_verifications_credential ON credential_verifications (credential_id, verified_at DESC);

/* ---------------------------------------------------------- access ---- */

-- Closed to the application role, like the expert tables. A learner's
-- attempts, answers and credentials are personal records; the only way in is
-- a definer function that takes the acting user and returns their own.
REVOKE ALL ON assessment_attempts      FROM harmony_app, PUBLIC;
REVOKE ALL ON assessment_answers       FROM harmony_app, PUBLIC;
REVOKE ALL ON credentials              FROM harmony_app, PUBLIC;
REVOKE ALL ON credential_revocations   FROM harmony_app, PUBLIC;
REVOKE ALL ON credential_verifications FROM harmony_app, PUBLIC;

-- Programme structure is catalogue data: readable, never writable from the
-- application role. `correct` is readable here only because the grading
-- function runs as definer; no route selects it.
REVOKE INSERT, UPDATE, DELETE ON certification_programmes FROM harmony_app;
REVOKE INSERT, UPDATE, DELETE ON certification_modules    FROM harmony_app;
REVOKE ALL                     ON assessment_questions    FROM harmony_app, PUBLIC;

/* -------------------------------------------------------- the doors --- */

-- The questions a learner may see. `correct` is absent by construction, not
-- by a route remembering to leave it out.
CREATE FUNCTION assessment_questions_for(p_programme_key text, p_module_key text)
RETURNS TABLE (question_id uuid, ordinal integer, prompt text, kind text, options jsonb, points integer)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT q.id, q.position AS ordinal, q.prompt, q.kind, q.options, q.points
    FROM assessment_questions q
    JOIN certification_programmes p ON p.id = q.programme_id
    LEFT JOIN certification_modules m ON m.id = q.module_id
   WHERE p.key = p_programme_key
     AND p.published
     AND ((p_module_key IS NULL AND q.module_id IS NULL)
       OR (p_module_key IS NOT NULL AND m.key = p_module_key))
   ORDER BY q.position
$$;

-- Grading, done in the database so the answer key never crosses the wire.
--
-- `p_responses` is [{ "questionId": "...", "keys": ["a","c"] }, ...]. A
-- question not answered scores nothing rather than failing the submission: a
-- blank is a wrong answer, not an error.
CREATE FUNCTION grade_assessment(
  p_user_id uuid, p_programme_key text, p_module_key text, p_responses jsonb)
RETURNS TABLE (attempt_id uuid, attempt_number integer, score numeric, passed boolean,
               points_awarded integer, points_possible integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_programme    certification_programmes%ROWTYPE;
  v_module_id    uuid;
  v_attempt_no   integer;
  v_possible     integer;
  v_awarded      integer := 0;
  v_attempt      uuid;
  v_score        numeric(5,2);
  v_passed       boolean;
  r              record;
BEGIN
  SELECT * INTO v_programme FROM certification_programmes WHERE key = p_programme_key AND published;
  IF v_programme.id IS NULL THEN
    RAISE EXCEPTION 'no published programme with that key' USING ERRCODE = 'no_data_found';
  END IF;

  IF p_module_key IS NOT NULL THEN
    SELECT id INTO v_module_id FROM certification_modules
      WHERE programme_id = v_programme.id AND key = p_module_key;
    IF v_module_id IS NULL THEN
      RAISE EXCEPTION 'no module with that key in this programme' USING ERRCODE = 'no_data_found';
    END IF;
  END IF;

  SELECT COALESCE(max(a.attempt_number), 0) + 1 INTO v_attempt_no
    FROM assessment_attempts a
   WHERE a.programme_id = v_programme.id AND a.user_id = p_user_id
     AND a.module_id IS NOT DISTINCT FROM v_module_id;

  IF v_programme.max_attempts IS NOT NULL AND v_attempt_no > v_programme.max_attempts THEN
    RAISE EXCEPTION 'no attempts remaining' USING ERRCODE = 'check_violation';
  END IF;

  SELECT COALESCE(sum(q.points), 0) INTO v_possible
    FROM assessment_questions q
   WHERE q.programme_id = v_programme.id AND q.module_id IS NOT DISTINCT FROM v_module_id;

  IF v_possible = 0 THEN
    RAISE EXCEPTION 'this assessment has no questions' USING ERRCODE = 'no_data_found';
  END IF;

  INSERT INTO assessment_attempts
    (programme_id, module_id, user_id, attempt_number, score, passed, points_awarded, points_possible)
  VALUES (v_programme.id, v_module_id, p_user_id, v_attempt_no, 0, false, 0, v_possible)
  RETURNING id INTO v_attempt;

  FOR r IN
    SELECT q.id, q.points, q.correct,
           COALESCE((SELECT jsonb_agg(x) FROM jsonb_array_elements(resp.value->'keys') x), '[]'::jsonb) AS given
      FROM assessment_questions q
      LEFT JOIN LATERAL (
        SELECT value FROM jsonb_array_elements(p_responses) value
         WHERE value->>'questionId' = q.id::text
         LIMIT 1
      ) resp ON true
     WHERE q.programme_id = v_programme.id AND q.module_id IS NOT DISTINCT FROM v_module_id
  LOOP
    -- Exact set match. A partially correct multiple-answer question scores
    -- nothing: "most of the right answers" is not a demonstration of
    -- competence, and half-credit would let someone pass by selecting
    -- everything.
    DECLARE v_correct boolean;
    BEGIN
      v_correct := (
        SELECT COALESCE(
          (SELECT array_agg(a ORDER BY a) FROM jsonb_array_elements_text(r.correct) a)
          = (SELECT array_agg(b ORDER BY b) FROM jsonb_array_elements_text(r.given) b),
          false));
      INSERT INTO assessment_answers (attempt_id, question_id, response, correct, points_awarded)
      VALUES (v_attempt, r.id, r.given, v_correct, CASE WHEN v_correct THEN r.points ELSE 0 END);
      IF v_correct THEN v_awarded := v_awarded + r.points; END IF;
    END;
  END LOOP;

  v_score := round((v_awarded::numeric / v_possible) * 100, 2);
  v_passed := v_score >= v_programme.passing_score;

  UPDATE assessment_attempts
     SET score = v_score, passed = v_passed, points_awarded = v_awarded
   WHERE id = v_attempt;

  RETURN QUERY SELECT v_attempt, v_attempt_no, v_score, v_passed, v_awarded, v_possible;
END
$$;

-- Issuance. Derived from a passing FINAL attempt, never from a request.
CREATE FUNCTION issue_credential(p_user_id uuid, p_programme_key text, p_recipient_name text)
RETURNS TABLE (credential_id uuid, public_id text, issued boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_programme certification_programmes%ROWTYPE;
  v_attempt   assessment_attempts%ROWTYPE;
  v_existing  credentials%ROWTYPE;
  v_public    text;
  v_id        uuid;
BEGIN
  SELECT * INTO v_programme FROM certification_programmes WHERE key = p_programme_key AND published;
  IF v_programme.id IS NULL THEN
    RAISE EXCEPTION 'no published programme with that key' USING ERRCODE = 'no_data_found';
  END IF;

  -- Idempotent: asking twice returns the first credential rather than
  -- minting a second. Duplicate issuance is a defect, not a feature.
  SELECT * INTO v_existing FROM credentials
   WHERE programme_id = v_programme.id AND user_id = p_user_id;
  IF v_existing.id IS NOT NULL THEN
    RETURN QUERY SELECT v_existing.id, v_existing.public_id, false;
    RETURN;
  END IF;

  -- The FINAL examination, which is the attempt with no module.
  SELECT * INTO v_attempt FROM assessment_attempts
   WHERE programme_id = v_programme.id AND user_id = p_user_id
     AND module_id IS NULL AND passed
   ORDER BY score DESC, submitted_at ASC
   LIMIT 1;

  IF v_attempt.id IS NULL THEN
    RAISE EXCEPTION 'no passing final assessment for this learner'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- 26 hex characters of a cryptographically random uuid: non-sequential and
  -- not guessable, because this id is the URL anyone may hold.
  v_public := substr(replace(gen_random_uuid()::text, '-', ''), 1, 26);

  INSERT INTO credentials
    (public_id, programme_id, user_id, attempt_id, recipient_name, level,
     programme_name, score, expires_at)
  VALUES (v_public, v_programme.id, p_user_id, v_attempt.id, p_recipient_name,
          v_programme.level, v_programme.name, v_attempt.score,
          CASE WHEN v_programme.validity_months IS NULL THEN NULL
               ELSE now() + make_interval(months => v_programme.validity_months) END)
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, v_public, true;
END
$$;

-- The public verification page's only source.
--
-- Returns what a stranger may see and nothing else: no email, no account id,
-- no answers, no attempt history. Expiry is computed here rather than stored,
-- because nothing sweeps the table on a schedule and a credential that has
-- lapsed must read as expired the moment it does.
CREATE FUNCTION verify_credential(p_public_id text, p_source text DEFAULT 'web')
RETURNS TABLE (public_id text, recipient_name text, programme_name text, level text,
               issued_at timestamptz, expires_at timestamptz, status text, score numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE v_id uuid;
BEGIN
  SELECT c.id INTO v_id FROM credentials c WHERE c.public_id = p_public_id;
  IF v_id IS NULL THEN RETURN; END IF;

  INSERT INTO credential_verifications (credential_id, source) VALUES (v_id, p_source);

  RETURN QUERY
    SELECT c.public_id, c.recipient_name, c.programme_name, c.level,
           c.issued_at, c.expires_at,
           CASE WHEN c.status <> 'valid' THEN c.status
                WHEN c.expires_at IS NOT NULL AND c.expires_at < now() THEN 'expired'
                ELSE 'valid' END,
           c.score
      FROM credentials c WHERE c.id = v_id;
END
$$;

CREATE FUNCTION revoke_credential(p_credential_id uuid, p_actor uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE credentials SET status = 'revoked' WHERE id = p_credential_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no credential with that id' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO credential_revocations (credential_id, reason, revoked_by)
  VALUES (p_credential_id, p_reason, p_actor);
END
$$;

-- A learner's own credentials and attempts.
CREATE FUNCTION credentials_for(p_user_id uuid)
RETURNS TABLE (credential_id uuid, public_id text, programme_key text, programme_name text,
               level text, issued_at timestamptz, expires_at timestamptz, status text, score numeric)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT c.id, c.public_id, p.key, c.programme_name, c.level, c.issued_at, c.expires_at,
         CASE WHEN c.status <> 'valid' THEN c.status
              WHEN c.expires_at IS NOT NULL AND c.expires_at < now() THEN 'expired'
              ELSE 'valid' END,
         c.score
    FROM credentials c JOIN certification_programmes p ON p.id = c.programme_id
   WHERE c.user_id = p_user_id
   ORDER BY c.issued_at DESC
$$;

CREATE FUNCTION assessment_history_for(p_user_id uuid, p_programme_key text)
RETURNS TABLE (attempt_id uuid, module_key text, attempt_number integer, score numeric,
               passed boolean, submitted_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT a.id, m.key, a.attempt_number, a.score, a.passed, a.submitted_at
    FROM assessment_attempts a
    JOIN certification_programmes p ON p.id = a.programme_id
    LEFT JOIN certification_modules m ON m.id = a.module_id
   WHERE a.user_id = p_user_id AND p.key = p_programme_key
   ORDER BY a.submitted_at DESC
$$;

/* --- ownership: the enforcement under FORCE row-level security -------- */

ALTER FUNCTION assessment_questions_for(text, text)        OWNER TO harmony_definer;
ALTER FUNCTION grade_assessment(uuid, text, text, jsonb)   OWNER TO harmony_definer;
ALTER FUNCTION issue_credential(uuid, text, text)          OWNER TO harmony_definer;
ALTER FUNCTION verify_credential(text, text)               OWNER TO harmony_definer;
ALTER FUNCTION revoke_credential(uuid, uuid, text)         OWNER TO harmony_definer;
ALTER FUNCTION credentials_for(uuid)                       OWNER TO harmony_definer;
ALTER FUNCTION assessment_history_for(uuid, text)          OWNER TO harmony_definer;

REVOKE ALL ON FUNCTION assessment_questions_for(text, text)      FROM PUBLIC;
REVOKE ALL ON FUNCTION grade_assessment(uuid, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION issue_credential(uuid, text, text)        FROM PUBLIC;
REVOKE ALL ON FUNCTION verify_credential(text, text)             FROM PUBLIC;
REVOKE ALL ON FUNCTION revoke_credential(uuid, uuid, text)       FROM PUBLIC;
REVOKE ALL ON FUNCTION credentials_for(uuid)                     FROM PUBLIC;
REVOKE ALL ON FUNCTION assessment_history_for(uuid, text)        FROM PUBLIC;

GRANT EXECUTE ON FUNCTION assessment_questions_for(text, text)      TO harmony_app;
GRANT EXECUTE ON FUNCTION grade_assessment(uuid, text, text, jsonb) TO harmony_app;
GRANT EXECUTE ON FUNCTION issue_credential(uuid, text, text)        TO harmony_app;
GRANT EXECUTE ON FUNCTION verify_credential(text, text)             TO harmony_app;
GRANT EXECUTE ON FUNCTION revoke_credential(uuid, uuid, text)       TO harmony_app;
GRANT EXECUTE ON FUNCTION credentials_for(uuid)                     TO harmony_app;
GRANT EXECUTE ON FUNCTION assessment_history_for(uuid, text)        TO harmony_app;
