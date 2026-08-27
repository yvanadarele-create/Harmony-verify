-- Harmony Verify schema.
--
-- Constraints are declared in the database rather than left to application code:
-- an invalid status or a review pointing at a missing submission should be
-- impossible to persist, not merely unlikely.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role          TEXT NOT NULL CHECK (role IN ('customer','expert','admin')),
  organisation  TEXT,
  created_at    TEXT NOT NULL
);

-- Split from users so a query that returns a user can never leak a hash.
CREATE TABLE IF NOT EXISTS user_credentials (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('customer','expert','admin')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS experts (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name                   TEXT NOT NULL,
  specialty              TEXT NOT NULL CHECK (specialty IN
                           ('cardiology','oncology','neurology','radiology','general-medicine','other')),
  sub_specialty          TEXT,
  credentials            TEXT NOT NULL,
  years_experience       INTEGER NOT NULL CHECK (years_experience >= 0),
  availability           TEXT NOT NULL CHECK (availability IN ('available','busy','unavailable')),
  rating                 REAL NOT NULL DEFAULT 0 CHECK (rating >= 0 AND rating <= 5),
  rating_count           INTEGER NOT NULL DEFAULT 0,
  status                 TEXT NOT NULL CHECK (status IN ('pending','active','suspended')),
  conflicts_of_interest  TEXT NOT NULL DEFAULT '[]',
  license_number         TEXT,
  institution            TEXT,
  cv_url                 TEXT,
  -- Agreement gate: assignment checks BOTH status and these two, so an expert
  -- flipped to 'active' by hand still cannot receive work unsigned.
  agreement_signed_url   TEXT,
  agreement_signed_at    TEXT,
  suspension_reason      TEXT,
  active_case_count      INTEGER NOT NULL DEFAULT 0 CHECK (active_case_count >= 0),
  max_concurrent_cases   INTEGER NOT NULL DEFAULT 5 CHECK (max_concurrent_cases > 0),
  created_at             TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experts_routing ON experts(specialty, status, availability);

CREATE TABLE IF NOT EXISTS submissions (
  id                 TEXT PRIMARY KEY,
  customer_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title              TEXT NOT NULL,
  ai_system          TEXT NOT NULL,
  content            TEXT NOT NULL,
  file_url           TEXT,
  specialty          TEXT NOT NULL CHECK (specialty IN
                       ('cardiology','oncology','neurology','radiology','general-medicine','other')),
  review_type        TEXT NOT NULL CHECK (review_type IN
                       ('single-verification','deep-clinical-review','continuous-monitoring')),
  priority           TEXT NOT NULL CHECK (priority IN ('standard','urgent','critical')),
  complexity         TEXT CHECK (complexity IN ('low','medium','high')),
  risk_level         TEXT CHECK (risk_level IN ('low','medium','high')),
  status             TEXT NOT NULL CHECK (status IN
                       ('submitted','analyzing','expert-assigned','under-review','completed','cancelled')),
  assigned_expert_id TEXT REFERENCES experts(id) ON DELETE SET NULL,
  price_cents        INTEGER CHECK (price_cents IS NULL OR price_cents >= 0),
  eta                TEXT,
  report_url         TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_submissions_customer ON submissions(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_expert   ON submissions(assigned_expert_id, status);
CREATE INDEX IF NOT EXISTS idx_submissions_status   ON submissions(status);

CREATE TABLE IF NOT EXISTS reviews (
  id                          TEXT PRIMARY KEY,
  submission_id               TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  expert_id                   TEXT NOT NULL REFERENCES experts(id) ON DELETE CASCADE,
  status                      TEXT NOT NULL CHECK (status IN ('assigned','accepted','rejected','submitted')),
  accuracy                    TEXT CHECK (accuracy IN ('accurate','minor-issues','incorrect')),
  hallucination_detected      INTEGER CHECK (hallucination_detected IN (0,1)),
  hallucination_details       TEXT,
  missing_information         INTEGER CHECK (missing_information IN (0,1)),
  missing_information_details TEXT,
  safety_level                TEXT CHECK (safety_level IN ('safe','needs-revision','unsafe')),
  clinical_reasoning          TEXT CHECK (clinical_reasoning IN ('strong','questionable','poor')),
  verdict                     TEXT CHECK (verdict IN ('verified','needs-revision','unsafe')),
  comments                    TEXT,
  assigned_at                 TEXT NOT NULL,
  accepted_at                 TEXT,
  submitted_at                TEXT,
  -- One review per expert per submission.
  UNIQUE (submission_id, expert_id)
);
CREATE INDEX IF NOT EXISTS idx_reviews_expert ON reviews(expert_id, status);

CREATE TABLE IF NOT EXISTS reports (
  id                 TEXT PRIMARY KEY,
  submission_id      TEXT NOT NULL UNIQUE REFERENCES submissions(id) ON DELETE CASCADE,
  verification_score INTEGER NOT NULL CHECK (verification_score BETWEEN 0 AND 100),
  summary            TEXT NOT NULL,
  pdf_url            TEXT,
  created_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id            TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  amount_cents  INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency      TEXT NOT NULL DEFAULT 'USD',
  status        TEXT NOT NULL CHECK (status IN ('pending','paid','failed','refunded')),
  provider      TEXT NOT NULL,
  reference     TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_submission ON payments(submission_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT NOT NULL,
  actor_role  TEXT NOT NULL CHECK (actor_role IN ('customer','expert','admin')),
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  metadata    TEXT,
  at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_target ON audit_log(target_type, target_id);

-- Expert wallet and payouts -------------------------------------------------

CREATE TABLE IF NOT EXISTS wallets (
  id                    TEXT PRIMARY KEY,
  expert_id             TEXT NOT NULL UNIQUE REFERENCES experts(id) ON DELETE CASCADE,
  balance_cents         INTEGER NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
  total_earned_cents    INTEGER NOT NULL DEFAULT 0 CHECK (total_earned_cents >= 0),
  pending_payout_cents  INTEGER NOT NULL DEFAULT 0 CHECK (pending_payout_cents >= 0),
  total_withdrawn_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_withdrawn_cents >= 0),
  created_at            TEXT NOT NULL
);

-- Separate table so a wallet query never returns bank details, and so this row
-- can carry a stricter retention and access policy than the balance itself.
CREATE TABLE IF NOT EXISTS payout_details (
  expert_id           TEXT PRIMARY KEY REFERENCES experts(id) ON DELETE CASCADE,
  account_holder_name TEXT NOT NULL,
  bank_name           TEXT NOT NULL,
  -- Encrypted at rest. Only the last four digits are ever shown in the UI.
  account_number_enc  TEXT NOT NULL,
  account_last4       TEXT NOT NULL,
  swift_bic           TEXT,
  payout_method       TEXT NOT NULL CHECK (payout_method IN ('bank-transfer','mobile-money','paystack')),
  paystack_recipient  TEXT,
  updated_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payouts (
  id           TEXT PRIMARY KEY,
  expert_id    TEXT NOT NULL REFERENCES experts(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  status       TEXT NOT NULL CHECK (status IN ('pending','completed','rejected')),
  requested_at TEXT NOT NULL,
  resolved_at  TEXT,
  note         TEXT
);
CREATE INDEX IF NOT EXISTS idx_payouts_expert ON payouts(expert_id, status);

CREATE TABLE IF NOT EXISTS expert_ratings (
  id            TEXT PRIMARY KEY,
  expert_id     TEXT NOT NULL REFERENCES experts(id) ON DELETE CASCADE,
  review_id     TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  quality       INTEGER NOT NULL CHECK (quality BETWEEN 1 AND 5),
  deadline      INTEGER NOT NULL CHECK (deadline BETWEEN 1 AND 5),
  professionalism INTEGER NOT NULL CHECK (professionalism BETWEEN 1 AND 5),
  created_at    TEXT NOT NULL,
  UNIQUE (review_id)
);
CREATE INDEX IF NOT EXISTS idx_ratings_expert ON expert_ratings(expert_id);

-- Outreach ------------------------------------------------------------------
--
-- Two pipelines run over these tables and never mix: 'expert' recruits
-- reviewers, 'customer' recruits pilot accounts. They have different messages,
-- different qualification rules and different funnel targets, so `pipeline` is
-- part of every query and every count.
--
-- Nothing here sends anything. A row reaches a mailbox only after a human moves
-- its message from 'pending-approval' to 'approved' — the schema enforces the
-- states, the queue enforces the transitions.

CREATE TABLE IF NOT EXISTS outreach_contacts (
  id             TEXT PRIMARY KEY,
  pipeline       TEXT NOT NULL CHECK (pipeline IN ('expert','customer')),
  full_name      TEXT NOT NULL,
  email          TEXT COLLATE NOCASE,
  title          TEXT,
  organisation   TEXT,
  country        TEXT,
  domain         TEXT,
  -- Mapped onto the platform's clinical taxonomy so a recruited reviewer can be
  -- routed by the same specialty the submission pipeline already speaks.
  specialty      TEXT CHECK (specialty IS NULL OR specialty IN
                   ('cardiology','oncology','neurology','radiology','general-medicine','other')),
  seniority      TEXT NOT NULL DEFAULT 'unknown' CHECK (seniority IN
                   ('executive','professor','senior-faculty','faculty','researcher','clinician',
                    'institutional','unknown')),
  tier           TEXT NOT NULL DEFAULT 'c' CHECK (tier IN ('a','b','c')),
  -- Where this contact came from, in words. Required: a contact with no stated
  -- public source cannot be qualified, and therefore can never be mailed.
  source         TEXT NOT NULL,
  source_url     TEXT,
  sourced_at     TEXT,
  status         TEXT NOT NULL CHECK (status IN
                   ('new','qualified','disqualified','queued','contacted','responded',
                    'converted','closed')),
  disqualified_reason TEXT,
  -- Lower-cased email, or name+organisation when there is no email. One row per
  -- real person: re-importing the same spreadsheet must not double-mail anyone.
  dedupe_key     TEXT NOT NULL UNIQUE,
  phone          TEXT,
  notes          TEXT,
  touch_count    INTEGER NOT NULL DEFAULT 0 CHECK (touch_count >= 0),
  first_contacted_at TEXT,
  last_touch_at  TEXT,
  responded_at   TEXT,
  outcome        TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contacts_pipeline ON outreach_contacts(pipeline, status, tier);
CREATE INDEX IF NOT EXISTS idx_contacts_email    ON outreach_contacts(email);

CREATE TABLE IF NOT EXISTS outreach_messages (
  id              TEXT PRIMARY KEY,
  contact_id      TEXT NOT NULL REFERENCES outreach_contacts(id) ON DELETE CASCADE,
  pipeline        TEXT NOT NULL CHECK (pipeline IN ('expert','customer')),
  -- 0 is the first approach; 1 and 2 are follow-ups. There is no step 3.
  step            INTEGER NOT NULL CHECK (step >= 0 AND step <= 2),
  subject         TEXT NOT NULL,
  body_text       TEXT NOT NULL,
  body_html       TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN
                    ('draft','pending-approval','approved','rejected','sent','failed','cancelled')),
  approved_by     TEXT,
  approved_at     TEXT,
  rejected_reason TEXT,
  edited          INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0,1)),
  scheduled_for   TEXT,
  sent_at         TEXT,
  provider_id     TEXT,
  failure_reason  TEXT,
  created_at      TEXT NOT NULL,
  -- One message per contact per step: a re-run of the generator updates the draft
  -- rather than queueing a second copy of the same approach.
  UNIQUE (contact_id, step)
);
CREATE INDEX IF NOT EXISTS idx_messages_status ON outreach_messages(status, pipeline);

CREATE TABLE IF NOT EXISTS outreach_responses (
  id             TEXT PRIMARY KEY,
  contact_id     TEXT NOT NULL REFERENCES outreach_contacts(id) ON DELETE CASCADE,
  message_id     TEXT REFERENCES outreach_messages(id) ON DELETE SET NULL,
  received_at    TEXT NOT NULL,
  body           TEXT NOT NULL,
  classification TEXT NOT NULL CHECK (classification IN
                   ('interested','meeting-requested','referral','question','not-now',
                    'not-interested','unsubscribe','bounce','auto-reply','unclear')),
  confidence     REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  next_action    TEXT NOT NULL CHECK (next_action IN
                   ('schedule-call','send-materials','record-referral','follow-up-later',
                    'close-lost','suppress','human-review')),
  handled        INTEGER NOT NULL DEFAULT 0 CHECK (handled IN (0,1)),
  handled_note   TEXT
);
CREATE INDEX IF NOT EXISTS idx_responses_contact ON outreach_responses(contact_id, received_at DESC);

-- The list that outranks everything else. Checked immediately before every send,
-- not merely at queue time, because an unsubscribe that arrives while a message
-- sits in the approved queue must still stop it.
CREATE TABLE IF NOT EXISTS outreach_suppressions (
  email      TEXT PRIMARY KEY COLLATE NOCASE,
  reason     TEXT NOT NULL CHECK (reason IN
               ('unsubscribe','bounce','complaint','manual','do-not-contact')),
  note       TEXT,
  created_at TEXT NOT NULL
);
