-- Expert infrastructure.
--
-- Audit finding 17.2: experts, credentials, datasets and agent-run records
-- were designed and never built, so there was nowhere to put a qualified
-- professional's judgement and nothing to validate the evaluation agent with.
--
-- THE TENANCY PROBLEM, which shapes everything below.
--
-- An expert is not a member of a customer's organization. They belong to
-- Harmony Verify's own network and review evaluations that belong to
-- customers. So the tables that describe a person — experts,
-- expert_credentials — have no organization_id and cannot have one: the row
-- has no tenant owner, exactly like users.
--
-- That is the same shape as the users-table finding, and it gets the same
-- answer rather than a weaker one. Those tables are closed to the application
-- role entirely. A customer organization must never be able to enumerate the
-- clinicians in the network, read their licence numbers, or see who declined
-- to review their work.
--
-- The tables that describe work on a customer's evaluation — assignments,
-- reviews, review verdicts, agent runs — do carry organization_id and are
-- tenant-scoped like everything else, so a customer sees the review of their
-- own evaluation and nothing else. An expert's view across organizations goes
-- through a function keyed on their own expert id.

/* ===================================================== the people ===== */

CREATE TABLE experts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- An expert signs in as a user. Reusing that avoids a second credential
  -- system with its own session handling and its own way to be wrong.
  user_id           uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
  full_name         text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 200),
  contact_email     text NOT NULL CHECK (length(contact_email) BETWEEN 3 AND 320),
  specialty         text NOT NULL CHECK (length(specialty) BETWEEN 1 AND 120),
  years_experience  integer CHECK (years_experience IS NULL OR years_experience BETWEEN 0 AND 80),
  -- Free-form areas within the specialty, as supplied. Not a taxonomy: an
  -- invented one would be wrong for somebody and would decide matching by
  -- accident.
  areas             jsonb NOT NULL DEFAULT '[]'::jsonb,
  bio               text CHECK (bio IS NULL OR length(bio) <= 4000),
  status            text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'approved', 'rejected', 'suspended', 'withdrawn')),
  status_reason     text CHECK (status_reason IS NULL OR length(status_reason) <= 1000),
  status_changed_by uuid REFERENCES users(id),
  status_changed_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE experts IS
  'Professionals in Harmony Verify''s review network. No organization_id: an '
  'expert belongs to the network, not to a customer. Closed to the '
  'application role for the same reason users is — a customer must not be '
  'able to enumerate the network.';

COMMENT ON COLUMN experts.status IS
  'pending until a person decides otherwise. Never set to approved by any '
  'automatic process: approval is a judgement with a name attached to it.';

CREATE TABLE expert_credentials (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expert_id           uuid NOT NULL REFERENCES experts(id) ON DELETE CASCADE,
  kind                text NOT NULL
                        CHECK (kind IN ('medical-licence', 'board-certification', 'qualification',
                                        'employment', 'publication', 'other')),
  -- What the expert says. Claimed, not established, until someone checks it.
  claimed_identifier  text CHECK (claimed_identifier IS NULL OR length(claimed_identifier) <= 200),
  issuing_body        text NOT NULL CHECK (length(issuing_body) BETWEEN 1 AND 200),
  country             text CHECK (country IS NULL OR length(country) = 2),
  claimed_valid_until date,
  -- A pointer to a document in object storage, never the document itself:
  -- a scanned licence does not belong in a row that a query might log.
  document_ref        text CHECK (document_ref IS NULL OR length(document_ref) <= 500),
  verification_status text NOT NULL DEFAULT 'unverified'
                        CHECK (verification_status IN ('unverified', 'in-review', 'verified', 'rejected', 'expired')),
  verified_by_user_id uuid REFERENCES users(id),
  verified_at         timestamptz,
  verification_note   text CHECK (verification_note IS NULL OR length(verification_note) <= 2000),
  -- How it was checked. "A document was uploaded" is not a method.
  verification_method text CHECK (verification_method IS NULL
                        OR verification_method IN ('registry-lookup', 'issuer-contacted',
                                                   'document-inspected', 'colleague-attested')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  -- The rule this table exists to enforce: verified means a person decided it,
  -- and the record says who, when and how. Uploading a document cannot make
  -- a credential verified, because the database will not accept it.
  CONSTRAINT verified_needs_a_decider CHECK (
    verification_status <> 'verified'
    OR (verified_by_user_id IS NOT NULL AND verified_at IS NOT NULL AND verification_method IS NOT NULL)
  ),
  CONSTRAINT rejected_needs_a_reason CHECK (
    verification_status <> 'rejected'
    OR (verified_by_user_id IS NOT NULL AND verified_at IS NOT NULL AND verification_note IS NOT NULL)
  )
);

CREATE INDEX expert_credentials_expert_idx ON expert_credentials (expert_id, verification_status);

COMMENT ON TABLE expert_credentials IS
  'What an expert claims, and what was done to check it. A credential is '
  'unverified until a named person records a method and a date; the check '
  'constraints make "verified" unreachable without them.';

/* =============================================== assignment and review = */

CREATE TABLE expert_assignments (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expert_id             uuid NOT NULL REFERENCES experts(id) ON DELETE RESTRICT,
  evaluation_request_id uuid NOT NULL REFERENCES evaluation_requests(id) ON DELETE CASCADE,
  -- The customer organization whose evaluation this is. Present so the
  -- customer can see who is reviewing their work, under the usual policy.
  organization_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  assigned_by_user_id   uuid REFERENCES users(id),
  assigned_at           timestamptz NOT NULL DEFAULT now(),
  due_at                timestamptz,
  status                text NOT NULL DEFAULT 'assigned'
                          CHECK (status IN ('assigned', 'accepted', 'declined', 'completed', 'withdrawn')),
  decline_reason        text CHECK (decline_reason IS NULL OR length(decline_reason) <= 1000),
  completed_at          timestamptz,
  -- The same evaluation may go to several experts; the same expert is not
  -- assigned to one evaluation twice.
  UNIQUE (expert_id, evaluation_request_id)
);

CREATE INDEX expert_assignments_expert_idx ON expert_assignments (expert_id, status);
CREATE INDEX expert_assignments_eval_idx ON expert_assignments (evaluation_request_id);

COMMENT ON TABLE expert_assignments IS
  'An expert''s access to one customer evaluation. This row is the grant: '
  'without it an expert can read nothing of that organization''s work.';

CREATE TABLE expert_reviews (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id         uuid NOT NULL UNIQUE REFERENCES expert_assignments(id) ON DELETE CASCADE,
  expert_id             uuid NOT NULL REFERENCES experts(id) ON DELETE RESTRICT,
  evaluation_request_id uuid NOT NULL REFERENCES evaluation_requests(id) ON DELETE CASCADE,
  organization_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- Whether the reviewer agrees with the agent overall, and what they would
  -- have concluded. Stored apart from the agent's own result, never over it.
  agreement             text NOT NULL
                          CHECK (agreement IN ('agree', 'agree-with-reservations', 'disagree', 'cannot-judge')),
  recommended_status    text
                          CHECK (recommended_status IS NULL OR recommended_status IN
                                 ('meets-criteria', 'partially-meets-criteria', 'does-not-meet-criteria',
                                  'requires-further-investigation')),
  comment               text NOT NULL CHECK (length(comment) BETWEEN 1 AND 20000),
  -- Minutes spent, self-reported. Useful for knowing whether a review was a
  -- glance; not used for anything automatic.
  minutes_spent         integer CHECK (minutes_spent IS NULL OR minutes_spent BETWEEN 0 AND 10000),
  -- A snapshot of what the reviewer's credentials were at the moment they
  -- reviewed. A credential verified or revoked later must not silently
  -- change what a past review was worth.
  credentials_snapshot  jsonb NOT NULL DEFAULT '[]'::jsonb,
  submitted_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX expert_reviews_eval_idx ON expert_reviews (evaluation_request_id, submitted_at);

COMMENT ON TABLE expert_reviews IS
  'One expert''s judgement of one evaluation, recorded beside the agent''s '
  'assessment and never over it. Several experts may review the same '
  'evaluation and disagree; nothing here reconciles them, because a '
  'disagreement between two clinicians is a finding, not a defect.';

CREATE TABLE expert_review_findings (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id          uuid NOT NULL REFERENCES expert_reviews(id) ON DELETE CASCADE,
  finding_id         uuid NOT NULL REFERENCES evaluation_findings(id) ON DELETE CASCADE,
  organization_id    uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  verdict            text NOT NULL
                       CHECK (verdict IN ('accept', 'reject', 'correct', 'comment')),
  -- Set when the verdict is 'correct': what the severity should have been.
  corrected_severity text CHECK (corrected_severity IS NULL
                       OR corrected_severity IN ('info', 'low', 'medium', 'high', 'critical')),
  comment            text CHECK (comment IS NULL OR length(comment) <= 10000),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (review_id, finding_id),

  CONSTRAINT correct_needs_a_correction CHECK (
    verdict <> 'correct' OR corrected_severity IS NOT NULL OR comment IS NOT NULL
  ),
  CONSTRAINT reject_needs_a_reason CHECK (verdict <> 'reject' OR comment IS NOT NULL)
);

CREATE INDEX expert_review_findings_finding_idx ON expert_review_findings (finding_id);

/* ======================================================= knowledge ==== */

CREATE TABLE datasets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key             text NOT NULL CHECK (length(key) BETWEEN 1 AND 100),
  version         integer NOT NULL CHECK (version >= 1),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description     text NOT NULL CHECK (length(description) BETWEEN 1 AND 4000),
  -- Where the material came from, in words. Required: a dataset whose
  -- provenance nobody wrote down cannot be used for anything that matters.
  provenance      text NOT NULL CHECK (length(provenance) BETWEEN 1 AND 4000),
  -- What it may be used for. Checked before use, not assumed.
  licence         text NOT NULL CHECK (length(licence) BETWEEN 1 AND 500),
  usage_permitted text NOT NULL DEFAULT 'evaluation-only'
                    CHECK (usage_permitted IN ('evaluation-only', 'evaluation-and-publication', 'internal-only')),
  -- Whether anything in it came from a customer, and under what permission.
  contains_customer_data boolean NOT NULL DEFAULT false,
  customer_permission_ref text CHECK (customer_permission_ref IS NULL OR length(customer_permission_ref) <= 500),
  status          text NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft', 'in-review', 'published', 'withdrawn')),
  created_by_user_id uuid REFERENCES users(id),
  published_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (key, version),

  -- Customer material cannot be in a dataset without a recorded permission.
  -- The brief's rule, enforced here rather than remembered.
  CONSTRAINT customer_data_needs_permission CHECK (
    NOT contains_customer_data OR customer_permission_ref IS NOT NULL
  )
);

COMMENT ON TABLE datasets IS
  'Versioned collections of evaluation test cases. Provenance and licence are '
  'required columns, not optional notes: material whose origin and permitted '
  'use nobody recorded cannot be used safely. Customer material needs a '
  'recorded permission, enforced by a check constraint — customer data never '
  'becomes shared material by default.';

CREATE TABLE dataset_items (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id           uuid NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  ordinal              integer NOT NULL CHECK (ordinal >= 0),
  prompt               text CHECK (prompt IS NULL OR length(prompt) <= 50000),
  task_context         text CHECK (task_context IS NULL OR length(task_context) <= 20000),
  candidate_output     text NOT NULL CHECK (length(candidate_output) BETWEEN 1 AND 50000),
  -- The independently established answer, where there is one. The only thing
  -- calibration may ever be measured against, and never shown to an
  -- evaluator during an evaluation.
  ground_truth_correct boolean,
  ground_truth_source  text CHECK (ground_truth_source IS NULL OR length(ground_truth_source) <= 1000),
  notes                text CHECK (notes IS NULL OR length(notes) <= 4000),
  -- Synthetic by default. A case drawn from real material has to say so.
  origin               text NOT NULL DEFAULT 'synthetic'
                         CHECK (origin IN ('synthetic', 'published-literature', 'customer-authorised', 'expert-authored')),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dataset_id, ordinal),

  CONSTRAINT ground_truth_needs_a_source CHECK (
    ground_truth_correct IS NULL OR ground_truth_source IS NOT NULL
  )
);

COMMENT ON COLUMN dataset_items.ground_truth_correct IS
  'Independently established, and useless without ground_truth_source saying '
  'by whom — which the check constraint requires. A ground truth nobody can '
  'trace is an opinion.';

CREATE TABLE dataset_approvals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id  uuid NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  expert_id   uuid NOT NULL REFERENCES experts(id) ON DELETE RESTRICT,
  decision    text NOT NULL CHECK (decision IN ('approved', 'rejected', 'changes-requested')),
  note        text CHECK (note IS NULL OR length(note) <= 4000),
  decided_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dataset_id, expert_id),
  CONSTRAINT not_approved_needs_a_note CHECK (decision = 'approved' OR note IS NOT NULL)
);

/* ==================================================== traceability ==== */

CREATE TABLE agent_runs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evaluation_request_id uuid NOT NULL REFERENCES evaluation_requests(id) ON DELETE CASCADE,
  organization_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  agent_version         text NOT NULL,
  prompt_version        text NOT NULL,
  rubric_version_id     uuid NOT NULL REFERENCES rubric_versions(id),
  provider              text NOT NULL,
  model                 text NOT NULL,
  model_version         text,
  attempts              integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  outcome               text NOT NULL CHECK (outcome IN ('completed', 'failed', 'abandoned')),
  failure_kind          text,
  started_at            timestamptz NOT NULL,
  finished_at           timestamptz NOT NULL
);

CREATE INDEX agent_runs_eval_idx ON agent_runs (evaluation_request_id, started_at);

COMMENT ON TABLE agent_runs IS
  'What actually ran for one evaluation: which agent, which prompt, which '
  'rubric, which model, how many attempts. The reproducibility section of a '
  'report asserts these; this is where they are recorded rather than '
  'reconstructed.';

CREATE TABLE agent_steps (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_run_id   uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ordinal        integer NOT NULL CHECK (ordinal >= 0),
  step           text NOT NULL CHECK (length(step) BETWEEN 1 AND 100),
  -- Counts, durations and decisions. Never the prompt and never the output:
  -- this table must not become a second, unerasable copy of customer content.
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_run_id, ordinal)
);

COMMENT ON TABLE agent_steps IS
  'Structured trace of one run. detail carries counts, durations and '
  'decisions only — never prompt or output text, which would make this a '
  'second copy of customer content outside the erasure path.';
