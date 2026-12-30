/*
 * Two changes, both about what a result set is allowed to carry.
 *
 * 1. The curriculum read now says how big the FINAL examination is.
 *
 *    The website could show the modules but had no way to know whether the
 *    programme's final paper existed, so it carried a hard-coded "modules
 *    written of modules planned" count and a note saying the examination
 *    "opens when the programme is complete". Both were guesses in the
 *    browser about the state of the database, and the first one went stale
 *    the moment the course was finished.
 *
 *    `final_question_count` is the honest version of that: zero means there
 *    is nothing to sit, any other number means the examination is there and
 *    a credential is reachable. The page can now be wrong only if the
 *    database is.
 *
 *    It counts questions, never their keys: the answer key is still not in
 *    this query, because `correct` is not selected and the count aggregates
 *    rows rather than reading them.
 *
 * 2. The public verification no longer returns the examination score.
 *
 *    The API layer already dropped it before answering, so nothing leaked.
 *    But a public function that SELECTs a private column is a leak waiting
 *    for the next person who writes `SELECT *` and serialises the lot. A
 *    verifier needs to know the credential is real and current; what the
 *    holder scored is the holder's own record, and they still see it through
 *    `credentials_for`.
 *
 * Both functions have to be dropped and recreated: Postgres will not change
 * the return type of an existing function in place. Neither change breaks the
 * running application mid-deploy, because both callers read columns by name.
 */

-- 1 -------------------------------------------------------------------------

DROP FUNCTION certification_curriculum(text);

CREATE FUNCTION certification_curriculum(p_programme_key text)
RETURNS TABLE (
  programme_key        text,
  programme_name       text,
  description          text,
  level                text,
  passing_score        numeric,
  max_attempts         integer,
  validity_months      integer,
  -- How many questions the final examination holds. Repeated on every row,
  -- like the other programme-level columns.
  final_question_count bigint,
  -- `ordinal`, not `position`: the latter is reserved in a RETURNS TABLE
  -- clause and fails at CREATE with a bare "syntax error". Same trap as 028.
  module_key           text,
  ordinal              integer,
  title                text,
  objectives           text[],
  body                 text,
  question_count       bigint
)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT p.key, p.name, p.description, p.level, p.passing_score, p.max_attempts, p.validity_months,
         (SELECT count(*) FROM assessment_questions f
           WHERE f.programme_id = p.id AND f.module_id IS NULL),
         m.key, m.position, m.title, m.objectives, m.body,
         (SELECT count(*) FROM assessment_questions q WHERE q.module_id = m.id)
    FROM certification_programmes p
    JOIN certification_modules m ON m.programme_id = p.id
   WHERE p.key = p_programme_key AND p.published
   ORDER BY m.position
$$;

ALTER FUNCTION certification_curriculum(text) OWNER TO harmony_definer;
REVOKE ALL ON FUNCTION certification_curriculum(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION certification_curriculum(text) TO harmony_app;

-- 2 -------------------------------------------------------------------------

DROP FUNCTION verify_credential(text, text);

CREATE FUNCTION verify_credential(p_public_id text, p_source text DEFAULT 'web')
RETURNS TABLE (public_id text, recipient_name text, programme_name text, level text,
               issued_at timestamptz, expires_at timestamptz, status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE v_id uuid;
BEGIN
  SELECT c.id INTO v_id FROM credentials c WHERE c.public_id = p_public_id;
  IF v_id IS NULL THEN RETURN; END IF;

  -- The lookup is recorded so an issuer can see a credential being checked.
  -- WHO checked is not recorded: verification is usually anonymous and should
  -- stay that way.
  INSERT INTO credential_verifications (credential_id, source) VALUES (v_id, p_source);

  RETURN QUERY
    SELECT c.public_id, c.recipient_name, c.programme_name, c.level,
           c.issued_at, c.expires_at,
           CASE WHEN c.status <> 'valid' THEN c.status
                WHEN c.expires_at IS NOT NULL AND c.expires_at < now() THEN 'expired'
                ELSE 'valid' END
      FROM credentials c WHERE c.id = v_id;
END
$$;

ALTER FUNCTION verify_credential(text, text) OWNER TO harmony_definer;
REVOKE ALL ON FUNCTION verify_credential(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION verify_credential(text, text) TO harmony_app;
