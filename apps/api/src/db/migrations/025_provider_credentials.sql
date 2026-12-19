-- Bring your own key: a customer's own model-provider credential, held for
-- their organization and used only for their evaluations.
--
-- WHY THIS EXISTS. Running the agents needs a model provider, and a provider
-- needs a key somebody pays for. Holding one central key means Harmony Verify
-- funds every customer's inference before it has revenue, which it cannot do.
-- Letting a customer supply their own key removes that blocker entirely: they
-- pay their own vendor directly, and the agents run today.
--
-- It is also what a careful enterprise buyer prefers. Their data goes to a
-- provider they already have an agreement with, billed to their account,
-- visible in their own usage console, revocable by them without asking us.
--
-- WHAT THE COLUMNS DO AND DO NOT HOLD.
--
-- `ciphertext` is the key sealed with AES-256-GCM. The plaintext is never
-- stored, never logged, and never returned by any route — not to the customer
-- who set it, not to an administrator. A key that can be read back out of a
-- product is a key that leaks from the product.
--
-- `last_four` exists so a person can tell which key is loaded without the
-- product being able to show them the key. Four characters identifies it to
-- someone who already has it and is useless to anyone who does not.
--
-- `key_version` records which encryption key sealed this row, so the
-- encryption key can be rotated without a flag day: new rows seal with the
-- new version while old rows still open with the old one.
--
-- THE CIPHERTEXT IS BOUND TO THE ORGANIZATION. The organization id is passed
-- to AES-GCM as additional authenticated data, so a ciphertext lifted from
-- one organization's row and written into another's fails to open rather than
-- decrypting into the wrong tenant's provider call. Row-level security below
-- is the first defence; this is the one that holds if RLS is ever misapplied.

CREATE TABLE IF NOT EXISTS organization_provider_credentials (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,

  provider          text NOT NULL,
  -- Which model this organization's key should be used with. Their key, their
  -- choice: a customer paying for inference picks what they are paying for.
  model             text NOT NULL,

  ciphertext        bytea NOT NULL,
  iv                bytea NOT NULL,
  auth_tag          bytea NOT NULL,
  key_version       integer NOT NULL DEFAULT 1,
  last_four         text NOT NULL,

  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- Stamped when an evaluation actually used it. A key that has never been
  -- used and one that failed yesterday are different problems.
  last_used_at      timestamptz,

  CONSTRAINT provider_is_supported
    CHECK (provider IN ('anthropic', 'openai')),
  -- Exactly one credential per provider per organization. Replacing a key is
  -- an update, not a second row, so there is never an ambiguous "which key
  -- are we using" question at call time.
  CONSTRAINT one_credential_per_provider
    UNIQUE (organization_id, provider),
  -- GCM's nonce and tag are fixed widths. A row that does not carry them
  -- cannot be opened, so it is refused at write time rather than discovered
  -- at the moment an evaluation needs it.
  CONSTRAINT iv_is_a_gcm_nonce    CHECK (octet_length(iv) = 12),
  CONSTRAINT tag_is_a_gcm_tag     CHECK (octet_length(auth_tag) = 16),
  CONSTRAINT ciphertext_not_empty CHECK (octet_length(ciphertext) > 0),
  CONSTRAINT last_four_is_four    CHECK (char_length(last_four) = 4)
);

CREATE INDEX IF NOT EXISTS organization_provider_credentials_org_idx
  ON organization_provider_credentials (organization_id);

/* ============================================================== access == */

ALTER TABLE organization_provider_credentials ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON organization_provider_credentials
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());

-- Forced, so the owner role is subject to it too. A table holding other
-- people's provider keys is the last place to leave an owner-role bypass.
ALTER TABLE organization_provider_credentials FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON organization_provider_credentials TO harmony_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON organization_provider_credentials TO harmony_definer;

/* ========================================================= permissions == */

INSERT INTO permissions (key, description) VALUES
  ('provider:read',   'See which model-provider credentials this organization has configured.'),
  ('provider:manage', 'Add, replace or remove this organization''s model-provider credential.')
ON CONFLICT (key) DO NOTHING;

-- Reading tells you a provider and four characters, which is safe for anyone
-- who can run an evaluation: they need to know whose key pays for it.
INSERT INTO role_permissions (role_key, permission_key)
SELECT r.key, 'provider:read'
  FROM roles r
 WHERE r.key IN ('owner', 'admin', 'member')
ON CONFLICT DO NOTHING;

-- Setting a key commits the organization to a bill with a third party, and
-- removing one stops every evaluation. Owners and admins only.
INSERT INTO role_permissions (role_key, permission_key)
SELECT r.key, 'provider:manage'
  FROM roles r
 WHERE r.key IN ('owner', 'admin')
ON CONFLICT DO NOTHING;
