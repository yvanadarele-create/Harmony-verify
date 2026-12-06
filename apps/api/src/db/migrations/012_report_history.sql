-- Report history.
--
-- evaluation_reports held one row per evaluation, upserted on conflict, so
-- regenerating a report destroyed the one a customer had already been sent.
-- "Consistent report history and traceability" means an earlier report stays
-- readable after a later one is produced: a customer quoting a reference must
-- get the document they were given, not today's rendering of it.
--
-- So reports become versioned and append-only to the application: version 1 is
-- the first, each regeneration adds the next, and the newest is what a plain
-- request serves.

ALTER TABLE evaluation_reports DROP CONSTRAINT IF EXISTS evaluation_reports_evaluation_request_id_key;

ALTER TABLE evaluation_reports
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS report_id text,
  ADD COLUMN IF NOT EXISTS superseded_at timestamptz;

-- Backfill the reference for rows written before the cover existed, so the
-- column can be relied on from here rather than being nullable in practice.
UPDATE evaluation_reports
   SET report_id = COALESCE(report_id, document->>'reportId', 'HV-LEGACY-' || left(evaluation_request_id::text, 8))
 WHERE report_id IS NULL;

ALTER TABLE evaluation_reports ALTER COLUMN report_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS eval_reports_version_idx
  ON evaluation_reports (evaluation_request_id, version);

-- The current report: exactly one per evaluation, enforced rather than
-- implied by an ORDER BY somewhere.
CREATE UNIQUE INDEX IF NOT EXISTS eval_reports_current_idx
  ON evaluation_reports (evaluation_request_id)
  WHERE superseded_at IS NULL;

-- Append-only to the application, like audit_events. A report that has been
-- delivered is a record of what was said; the application supersedes it by
-- writing a new version, never by editing this one.
--
-- LIMIT OF THIS PROTECTION: the table owner and any superuser can still modify
-- or delete rows, and nothing here makes such a change detectable. There is no
-- hash chain over report content.
REVOKE UPDATE, DELETE, TRUNCATE ON evaluation_reports FROM harmony_app;
REVOKE DELETE, TRUNCATE ON evaluation_reports FROM PUBLIC;

-- Superseding is the one permitted mutation, through a narrow door, so that
-- "append-only" does not have to mean "cannot ever be superseded".
CREATE OR REPLACE FUNCTION supersede_reports(p_evaluation_request_id uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  affected integer;
BEGIN
  UPDATE evaluation_reports
     SET superseded_at = now()
   WHERE evaluation_request_id = p_evaluation_request_id
     AND superseded_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END
$$;

REVOKE ALL ON FUNCTION supersede_reports(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION supersede_reports(uuid) TO harmony_app;

COMMENT ON TABLE evaluation_reports IS
  'Versioned and append-only to the application role. The current report is the '
  'row with superseded_at IS NULL, enforced by a partial unique index. Earlier '
  'versions stay readable so a customer quoting an old reference gets the '
  'document they were given.';
