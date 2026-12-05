-- Reference data the application depends on to boot. Kept in a migration
-- rather than a seed script so that every environment has it by construction.

INSERT INTO roles (key, description, rank) VALUES
  ('owner',  'Full control of the organization, including billing and member management.', 40),
  ('admin',  'Manages members, API keys and evaluations.',                                  30),
  ('member', 'Submits evaluations and reads results.',                                      20),
  ('viewer', 'Reads evaluations and reports. Cannot submit.',                               10)
ON CONFLICT (key) DO NOTHING;

INSERT INTO permissions (key, description) VALUES
  ('organization:read',   'View organization details and members.'),
  ('organization:manage', 'Change organization settings and membership.'),
  ('apikey:read',         'List API keys and their metadata.'),
  ('apikey:manage',       'Create and revoke API keys.'),
  ('evaluation:create',   'Submit an evaluation request.'),
  ('evaluation:read',     'Read evaluation status and results.'),
  ('evaluation:cancel',   'Cancel a queued evaluation.'),
  ('report:read',         'Read a generated evaluation report.'),
  ('finding:verify',      'Mark an automated finding as verified by a qualified human.'),
  ('audit:read',          'Read the organization audit trail.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_key, permission_key)
SELECT r.key, p.key FROM roles r CROSS JOIN permissions p
WHERE (r.key = 'owner')
   OR (r.key = 'admin'  AND p.key <> 'organization:manage')
   OR (r.key = 'member' AND p.key IN
        ('organization:read', 'evaluation:create', 'evaluation:read', 'evaluation:cancel', 'report:read'))
   OR (r.key = 'viewer' AND p.key IN
        ('organization:read', 'evaluation:read', 'report:read'))
ON CONFLICT DO NOTHING;

-- Evaluator models. Prices are list prices in millicents per million tokens
-- (1 cent = 1000 millicents), so a $0.10/MTok rate survives as an integer.
-- They move; they are data here precisely so that correcting one is an UPDATE.
INSERT INTO model_profiles
  (provider, model, display_name, input_millicents_per_mtok, output_millicents_per_mtok, active) VALUES
  ('mock',      'mock-deterministic-v1', 'Deterministic mock (tests, no network)',        0,       0, true),
  ('anthropic', 'claude-opus-5-5',       'Claude Opus 5.5',                          400000, 2000000, true),
  ('anthropic', 'claude-sonnet-5-5',     'Claude Sonnet 5.5',                        200000, 1000000, true),
  ('anthropic', 'claude-haiku-5-5',      'Claude Haiku 5.5',                          10000,   50000, true),
  ('openai',    'gpt-5.1',               'OpenAI GPT-5.1',                           125000, 1000000, true)
ON CONFLICT (provider, model) DO NOTHING;
