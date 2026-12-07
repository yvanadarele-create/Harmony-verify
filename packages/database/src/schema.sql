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

-- Clinical Output Evaluation Engine ------------------------------------------
--
-- Tenants are API customers. Every evaluation and audit row carries a tenant id
-- and every read filters on it.

CREATE TABLE IF NOT EXISTS tenants (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

-- Only a SHA-256 of each key is stored. The plaintext is shown once, at creation.
CREATE TABLE IF NOT EXISTS api_keys (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL REFERENCES tenants(id),
  label       TEXT NOT NULL,
  key_hash    TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL,
  revoked_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON api_keys(tenant_id);

-- Written once, when the evaluation finishes. A correction is a new evaluation,
-- never an edit, so the triggers below refuse UPDATE and DELETE outright.
CREATE TABLE IF NOT EXISTS evaluations (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  status          TEXT NOT NULL CHECK (status IN ('completed','escalated')),
  rubric_id       TEXT NOT NULL,
  rubric_version  INTEGER NOT NULL,
  output_sha256   TEXT NOT NULL,
  record          TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evaluations_tenant ON evaluations(tenant_id, created_at);

CREATE TRIGGER IF NOT EXISTS evaluations_no_update BEFORE UPDATE ON evaluations
BEGIN SELECT RAISE(ABORT, 'evaluations are immutable'); END;
CREATE TRIGGER IF NOT EXISTS evaluations_no_delete BEFORE DELETE ON evaluations
BEGIN SELECT RAISE(ABORT, 'evaluations are immutable'); END;

-- Append-only, hash-chained audit trail. Each row's hash covers its own content
-- and the previous row's hash, so a removed or altered row breaks the chain even
-- if someone bypasses the triggers with direct file access.
CREATE TABLE IF NOT EXISTS evaluation_audit (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id      TEXT NOT NULL,
  evaluation_id  TEXT NOT NULL,
  event          TEXT NOT NULL,
  data           TEXT NOT NULL,
  at             TEXT NOT NULL,
  prev_hash      TEXT NOT NULL,
  hash           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evaluation_audit_eval ON evaluation_audit(tenant_id, evaluation_id);

CREATE TRIGGER IF NOT EXISTS evaluation_audit_no_update BEFORE UPDATE ON evaluation_audit
BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS evaluation_audit_no_delete BEFORE DELETE ON evaluation_audit
BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
