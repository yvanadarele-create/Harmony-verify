-- Adam: somewhere to put a verification.
--
-- The image detector (apps/api/src/adam/) works and had nowhere to write. This
-- gives it a table, a history a customer can read, and a retention path. Four
-- decisions in here are not obvious, so each is stated.
--
-- 1. THE FILE ITSELF IS NOT STORED. Not in a bytea column, not on a disk, not
--    in a bucket. A customer uploading a photograph to ask whether it was
--    generated is handing over something they may care about a great deal, and
--    the strongest possible answer to "could this leak" is that there is
--    nothing to leak. It costs nothing: the detector is deterministic and
--    reads only what the file declares about itself, so the signals below ARE
--    the evidence — re-reading the bytes later would produce exactly this row
--    again. What is kept is a description: a digest so a customer can prove
--    which file this was, its size, its media type, its dimensions.
--
--    The consequence, accepted deliberately: a verification cannot be re-run
--    against a better detector later without the customer uploading again.
--    That is the right trade. The alternative is a permanent archive of other
--    people's images in exchange for a convenience nobody has asked for.
--
-- 2. THERE IS NO QUEUE HERE. The status column carries the full lifecycle —
--    queued, processing, completed, failed — because video and audio will need
--    it when a detector exists. But nothing enqueues anything today: the image
--    path finishes inside the request, and video, audio and statements are
--    refused at the door with a reason. A queue that accepts a 400MB video and
--    parks it forever, because no worker can ever process it, would be a lie
--    told in a progress bar. The column is the shape; the jobs come with the
--    detector.
--
-- 3. PAYMENT IS NOT COLLECTED, AND THE DATABASE WILL NOT PRETEND IT WAS. The
--    price a verification would cost is recorded, because the pricing has to
--    be visible and measurable before it can be charged. payment_state has a
--    CHECK constraint pinning it to 'not-collected'. No code path, present or
--    future-careless, can mark an Adam verification paid until a migration
--    widens that constraint — which is a review, not a detail.
--
-- 4. SIGNALS ARE ROWS, NOT A JSON BLOB. They are the evidence; the whole
--    product is "here is what was found and where". Rows mean they can be
--    counted, queried across verifications, and erased by retention with
--    everything else. The ones that are genuinely shapeless — the limits, and
--    the list of checks that could not run — stay as jsonb.

/* ========================================================= the record == */

CREATE TABLE adam_verifications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,

  kind                text NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'statement')),
  status              text NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued', 'processing', 'completed', 'failed')),

  -- What was submitted, described rather than kept. See decision 1 above.
  content_sha256      char(64) CHECK (content_sha256 IS NULL OR content_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size           bigint   CHECK (byte_size IS NULL OR byte_size >= 0),
  media_type          text     CHECK (media_type IS NULL OR length(media_type) <= 120),
  -- Sanitised before it arrives here. Customer-supplied text, kept only so a
  -- person recognises their own submission in a list weeks later, and erased
  -- by retention along with everything else that came from them.
  original_filename   text     CHECK (original_filename IS NULL OR length(original_filename) <= 200),
  pixel_width         integer  CHECK (pixel_width  IS NULL OR pixel_width  BETWEEN 0 AND 1000000),
  pixel_height        integer  CHECK (pixel_height IS NULL OR pixel_height BETWEEN 0 AND 1000000),

  -- The verdict. One of exactly four, matching Outcome in adam/types.ts.
  outcome             text CHECK (outcome IS NULL OR outcome IN
                        ('evidence-of-generation', 'possible-indicators',
                         'no-indicators-found', 'insufficient-evidence')),
  summary             text CHECK (summary IS NULL OR length(summary) <= 4000),
  -- What this result does not establish, and what could not be checked. Both
  -- always populated by the detector, and both part of the answer rather than
  -- a footnote to it.
  limits              jsonb NOT NULL DEFAULT '[]'::jsonb,
  not_checked         jsonb NOT NULL DEFAULT '[]'::jsonb,
  detector_version    text CHECK (detector_version IS NULL OR length(detector_version) <= 120),
  failure_reason      text CHECK (failure_reason IS NULL OR length(failure_reason) <= 2000),

  -- What this would cost, recorded and not charged. See decision 3.
  price_cents         integer NOT NULL CHECK (price_cents >= 0),
  price_tier          text    NOT NULL CHECK (price_tier IN ('basic', 'multimedia', 'enterprise')),
  payment_state       text    NOT NULL DEFAULT 'not-collected'
                        CHECK (payment_state = 'not-collected'),

  created_by_user_id    uuid REFERENCES users(id),
  created_by_api_key_id uuid REFERENCES api_keys(id),
  idempotency_key       text CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 8 AND 200),

  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  -- Retention, on the same footing as an evaluation's: a date, a sweep that
  -- honours it, and a column recording that it happened.
  retention_until     timestamptz,
  content_deleted_at  timestamptz,
  content_deleted_reason text CHECK (content_deleted_reason IS NULL OR length(content_deleted_reason) <= 200),

  -- A completed verification has an answer. Without this a bug could leave a
  -- row reading "completed" with no outcome, which a customer would read as
  -- "nothing found".
  --
  -- The summary is the one part erasure may take, because it is assembled from
  -- the signals and so quotes the customer's own file back at them. The
  -- outcome and the detector version are never optional: a row that says
  -- "completed" always says what it concluded and what concluded it. The
  -- erasure function writes a fixed replacement sentence rather than leaving
  -- the field empty, so this branch should not be reachable in practice — it
  -- is here so the next erasure path that forgets cannot produce a result with
  -- no explanation at all.
  CONSTRAINT completed_has_an_outcome CHECK (
    status <> 'completed'
    OR (outcome IS NOT NULL
        AND detector_version IS NOT NULL
        AND (summary IS NOT NULL OR content_deleted_at IS NOT NULL))
  ),
  CONSTRAINT failed_says_why CHECK (status <> 'failed' OR failure_reason IS NOT NULL),
  -- A retried submission returns the original rather than verifying twice.
  CONSTRAINT adam_idempotency_per_org UNIQUE (organization_id, idempotency_key)
);

CREATE INDEX adam_verifications_org_idx ON adam_verifications (organization_id, created_at DESC);
CREATE INDEX adam_verifications_expiry_idx ON adam_verifications (retention_until)
  WHERE content_deleted_at IS NULL;

COMMENT ON TABLE adam_verifications IS
  'One request to Adam. Never holds the submitted file: only a digest, a size, '
  'a media type and the dimensions. The signals table holds the evidence.';

COMMENT ON COLUMN adam_verifications.payment_state IS
  'Pinned to not-collected by a CHECK constraint. Adam''s prices are recorded so '
  'they can be measured, and no customer payment collection exists in this service. '
  'Widening this constraint is how payments get turned on, deliberately.';

COMMENT ON COLUMN adam_verifications.status IS
  'The full lifecycle, because video and audio will be asynchronous when they have a '
  'detector. Today the image path completes inside the request and the other modalities '
  'are refused before anything is read, so nothing ever sits in queued.';

/* ========================================================== the evidence = */

CREATE TABLE adam_signals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_id uuid NOT NULL REFERENCES adam_verifications(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- Order as the detector reported it: strongest finding first.
  ordinal         integer NOT NULL CHECK (ordinal >= 0),

  code            text NOT NULL CHECK (length(code) BETWEEN 1 AND 120),
  strength        text NOT NULL CHECK (strength IN ('conclusive', 'strong', 'weak', 'informational')),
  -- Whether this points toward generation, away from it, or neither. The
  -- distinction is load-bearing: a pile of 'away' signals must never add up
  -- to a clean verdict, because absence of a marker proves nothing.
  direction       text NOT NULL CHECK (direction IN ('toward', 'away', 'neutral')),
  summary         text NOT NULL CHECK (length(summary) BETWEEN 1 AND 1000),
  -- Where in the file this was read, so the customer can check it themselves.
  locator         text NOT NULL CHECK (length(locator) BETWEEN 1 AND 300),
  observed        text CHECK (observed IS NULL OR length(observed) <= 500),

  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT adam_signal_order UNIQUE (verification_id, ordinal)
);

CREATE INDEX adam_signals_verification_idx ON adam_signals (verification_id, ordinal);

COMMENT ON TABLE adam_signals IS
  'What Adam found, one row per observation, with where it was read from. Rows rather '
  'than a jsonb blob: this is the evidence the product exists to show, and it has to be '
  'countable, queryable and erasable like everything else.';

/* ============================================================== access == */

ALTER TABLE adam_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE adam_signals       ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON adam_verifications
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());
CREATE POLICY tenant_isolation ON adam_signals
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());

-- Migration 018 forced row-level security on the tables that existed then. A
-- table created afterwards and left unforced has no isolation at all from the
-- owner role, silently. Preflight checks for this, which is why these two
-- lines are here rather than discovered in production.
ALTER TABLE adam_verifications FORCE ROW LEVEL SECURITY;
ALTER TABLE adam_signals       FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON adam_verifications, adam_signals TO harmony_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON adam_verifications, adam_signals TO harmony_definer;

/* ========================================================= permissions == */

INSERT INTO permissions (key, description) VALUES
  ('adam:verify', 'Submit content to Adam for verification.'),
  ('adam:read',   'Read this organization''s Adam verifications.'),
  ('adam:delete', 'Erase the content of an Adam verification.')
ON CONFLICT (key) DO NOTHING;

-- Verifying and reading follow the evaluation pattern: anyone who can submit
-- work can submit work. Erasure is irreversible, so it stays with owners and
-- admins, exactly as evaluation:delete does.
INSERT INTO role_permissions (role_key, permission_key)
SELECT r.key, p.key
  FROM roles r CROSS JOIN (VALUES ('adam:verify'), ('adam:read')) AS p(key)
 WHERE r.key IN ('owner', 'admin', 'member')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_key, permission_key)
SELECT r.key, 'adam:read' FROM roles r WHERE r.key = 'viewer'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_key, permission_key)
SELECT r.key, 'adam:delete' FROM roles r WHERE r.key IN ('owner', 'admin')
ON CONFLICT DO NOTHING;

/* =========================================================== retention == */
--
-- The same three-part shape as evaluations, for the same reason: a retention
-- policy that is written down and never runs is a false sentence in a
-- contract. Erasure goes through one function so the customer-facing delete
-- route and the nightly sweep cannot disagree about what erasure means.

CREATE OR REPLACE FUNCTION erase_adam_verification_content(
  p_id uuid, p_actor uuid, p_reason text
) RETURNS TABLE (erased boolean, signals integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_org     uuid;
  v_signals integer;
BEGIN
  SELECT organization_id INTO v_org
    FROM adam_verifications
   WHERE id = p_id AND content_deleted_at IS NULL
     FOR UPDATE;

  IF v_org IS NULL THEN
    RETURN QUERY SELECT false, 0;
    RETURN;
  END IF;

  -- Called from inside withOrg by the customer route, and with no tenant set
  -- by the sweep. Both are legitimate; what must not happen is one tenant
  -- erasing another's row, so when a tenant IS set it has to match.
  IF harmony_current_org() IS NOT NULL AND harmony_current_org() <> v_org THEN
    RAISE EXCEPTION 'wrong_tenant';
  END IF;

  -- The signals go entirely. They name generator software and the offsets it
  -- was found at; that is derived from the customer's file and belongs to
  -- them, so it is content.
  DELETE FROM adam_signals WHERE verification_id = p_id;
  GET DIAGNOSTICS v_signals = ROW_COUNT;

  -- The summary goes, and a fixed sentence takes its place. Leaving it empty
  -- would be the schema's business but not a reader's answer: someone opening
  -- this row next year would find a verdict with no evidence and no
  -- explanation. The replacement contains nothing drawn from the file.
  UPDATE adam_verifications
     SET original_filename = NULL,
         content_sha256    = NULL,
         summary           = 'The evidence for this result has been erased. The outcome was reached '
                             'before the erasure and is kept; the signals that produced it, and the '
                             'description of the file that was submitted, are gone.',
         not_checked       = '[]'::jsonb,
         content_deleted_at     = now(),
         content_deleted_reason = left(COALESCE(p_reason, 'unspecified'), 200),
         updated_at        = now()
   WHERE id = p_id;

  -- Deliberately kept: the outcome, the kind, the dimensions, the byte size,
  -- the price and the dates. None of it is the customer's content, and a
  -- history that forgets whether Adam found anything is not a history. The
  -- outcome without the signals reads as what it is — a conclusion whose
  -- evidence has been erased — which the API says in those words.
  RETURN QUERY SELECT true, v_signals;
END
$$;

CREATE OR REPLACE FUNCTION expired_adam_content(p_limit integer)
RETURNS TABLE (id uuid, organization_id uuid, retention_until timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  SELECT v.id, v.organization_id, v.retention_until
    FROM adam_verifications v
   WHERE v.content_deleted_at IS NULL
     AND v.retention_until IS NOT NULL
     AND v.retention_until <= now()
   ORDER BY v.retention_until
   LIMIT greatest(1, least(p_limit, 1000));
$$;

ALTER FUNCTION erase_adam_verification_content(uuid, uuid, text) OWNER TO harmony_definer;
ALTER FUNCTION expired_adam_content(integer)                     OWNER TO harmony_definer;

REVOKE ALL ON FUNCTION erase_adam_verification_content(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION expired_adam_content(integer)                     FROM PUBLIC;
GRANT EXECUTE ON FUNCTION erase_adam_verification_content(uuid, uuid, text) TO harmony_app;
GRANT EXECUTE ON FUNCTION expired_adam_content(integer)                     TO harmony_app;

COMMENT ON FUNCTION erase_adam_verification_content(uuid, uuid, text) IS
  'Erases a verification''s filename, digest, summary and every signal. Keeps the '
  'outcome, dimensions, price and dates, which are not customer content and which the '
  'usage history reads. One definition of erasure, shared by the customer route and the '
  'retention sweep. Refuses to touch another tenant''s row when a tenant is set.';

COMMENT ON FUNCTION expired_adam_content(integer) IS
  'Adam verifications whose retention window has passed, across all organizations. '
  'Read-only, and the bound is clamped so a caller cannot ask for the whole table.';
