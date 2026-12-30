/*
 * A door out of the database for the teaching material.
 *
 * The certification tables are closed to the application role, which is right
 * for attempts, answers and credentials — those are personal records. But it
 * left the LESSONS unreachable too: `certification_modules.body` was written
 * by the seeder and read by nothing, so a course nobody could open was being
 * stored very carefully.
 *
 * This function is the one read of that content, and it is deliberately
 * public: the programme is free, and a course an employer or a prospective
 * learner cannot read without an account is a brochure. Signing in is for
 * SITTING the assessment and claiming a credential, which is where a person's
 * identity actually matters.
 *
 * What it will not return: anything from assessment_questions. The answer key
 * is not in this result set because the table is not in this query, which is
 * a stronger guarantee than remembering to leave a column out.
 *
 * Only a published programme is served. An unpublished one is a draft, and a
 * draft under the founder's name is not something a public route should hand
 * out.
 */

CREATE FUNCTION certification_curriculum(p_programme_key text)
RETURNS TABLE (
  programme_key   text,
  programme_name  text,
  description     text,
  level           text,
  passing_score   numeric,
  max_attempts    integer,
  validity_months integer,
  -- `ordinal`, not `position`: the latter is reserved in a RETURNS TABLE
  -- clause and fails at CREATE with a bare "syntax error". Same trap as 028.
  module_key      text,
  ordinal         integer,
  title           text,
  objectives      text[],
  body            text,
  question_count  bigint
)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT p.key, p.name, p.description, p.level, p.passing_score, p.max_attempts, p.validity_months,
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
