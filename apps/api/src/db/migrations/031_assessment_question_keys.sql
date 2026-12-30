/*
 * A stable identifier for an assessment question.
 *
 * Curriculum content is seeded from source on every deploy, which needs a way
 * to say "this is the same question, reworded" as distinct from "this is a new
 * question". Position cannot do that: moving question 5 to position 3 would
 * read as two edits and, matched on position, would rewrite one question into
 * another.
 *
 * Without it the only idempotent seed is delete-and-reinsert, and
 * assessment_answers cascades from assessment_questions — so re-seeding would
 * silently erase the answers every learner had recorded. A learner's attempt
 * is a record of what they did; it is not ours to discard because the wording
 * of a question changed.
 *
 * Nullable, because the column is added to a table that already has rows and
 * because a question written directly in a test needs no key. Postgres allows
 * repeated NULLs under a UNIQUE constraint, so those rows coexist with keyed
 * ones without a backfill.
 */

ALTER TABLE assessment_questions ADD COLUMN key text;

ALTER TABLE assessment_questions
  ADD CONSTRAINT assessment_questions_key_shape
  CHECK (key IS NULL OR key ~ '^[a-z0-9-]{3,64}$');

ALTER TABLE assessment_questions
  ADD CONSTRAINT assessment_questions_key_unique UNIQUE (programme_id, key);
