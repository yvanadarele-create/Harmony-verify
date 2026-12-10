-- Statement verification has its own vocabulary.
--
-- adam_verifications.outcome holds the four media answers — whether a file
-- shows evidence of generation. A statement asks a different question:
-- whether a claim is supported by the source cited for it. "A statement is
-- evidence-of-generation" is not a sentence that means anything, so widening
-- the existing CHECK to cover both would make the column unreadable and let
-- a nonsense pairing be stored.
--
-- A separate column, with its own constraint, and a rule that each kind of
-- row carries exactly the verdict that applies to it.

ALTER TABLE adam_verifications
  ADD COLUMN IF NOT EXISTS statement_verdict text;

ALTER TABLE adam_verifications
  DROP CONSTRAINT IF EXISTS adam_statement_verdict_check;
ALTER TABLE adam_verifications
  ADD CONSTRAINT adam_statement_verdict_check
    CHECK (statement_verdict IS NULL
           OR statement_verdict IN ('supported', 'contradicted', 'misleading', 'unverified'));

-- A statement row may not carry a media outcome, and a media row may not
-- carry a statement verdict. Without this the two vocabularies drift into
-- each other the first time a caller sets the wrong field.
ALTER TABLE adam_verifications
  DROP CONSTRAINT IF EXISTS verdict_matches_the_kind;
ALTER TABLE adam_verifications
  ADD CONSTRAINT verdict_matches_the_kind
    CHECK (
      CASE
        WHEN kind = 'statement' THEN outcome IS NULL
        ELSE statement_verdict IS NULL
      END
    );

-- completed_has_an_outcome predates statements and requires `outcome`, which
-- a completed statement row will never have. Replaced with a rule that asks
-- for whichever verdict the row's kind actually uses.
ALTER TABLE adam_verifications
  DROP CONSTRAINT IF EXISTS completed_has_an_outcome;
ALTER TABLE adam_verifications
  ADD CONSTRAINT completed_has_a_verdict
    CHECK (
      status <> 'completed'
      OR (
        detector_version IS NOT NULL
        AND (summary IS NOT NULL OR content_deleted_at IS NOT NULL)
        AND (
          CASE WHEN kind = 'statement' THEN statement_verdict IS NOT NULL
               ELSE outcome IS NOT NULL END
        )
      )
    );

-- The statement and the source it was checked against. Kept because a
-- verification nobody can re-read is not auditable; the submitted text is
-- subject to the same retention rules as an uploaded file.
ALTER TABLE adam_verifications
  ADD COLUMN IF NOT EXISTS statement_text text,
  ADD COLUMN IF NOT EXISTS source_url text;

ALTER TABLE adam_verifications
  DROP CONSTRAINT IF EXISTS statement_text_length;
ALTER TABLE adam_verifications
  ADD CONSTRAINT statement_text_length
    CHECK (statement_text IS NULL OR length(statement_text) BETWEEN 1 AND 5000);

ALTER TABLE adam_verifications
  DROP CONSTRAINT IF EXISTS source_url_length;
ALTER TABLE adam_verifications
  ADD CONSTRAINT source_url_length
    CHECK (source_url IS NULL OR length(source_url) <= 2048);
