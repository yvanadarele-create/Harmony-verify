-- What each evaluation actually ran on, and what each agent cost.
--
-- Two gaps this closes, both of which made honest reporting impossible.
--
-- 1. NOTHING RECORDED HOW AN EVALUATION WAS PRODUCED. The deployment runs
--    AI_PROVIDER=mock, so every score in the database today came from a
--    handful of regular expressions — and nothing in the row says so. A
--    dashboard reading these rows would present deterministic stand-in
--    output as model judgment. execution_mode makes the distinction a
--    column rather than a thing you have to know.
--
-- 2. COST WAS RECORDED PER EVALUATION, NEVER PER AGENT. evaluation_results
--    carries tokens and cost for the whole run; agent_runs carries the
--    provider and model but no usage at all. There was no way to answer
--    "what does the safety agent cost to operate".
--
-- THE HARD PART, STATED PLAINLY. The orchestrator composes every
-- model-judgment agent into ONE provider call — that is a deliberate design
-- choice and the reason adding an agent adds a question rather than a bill.
-- It also means the provider reports one token count for seven agents, and
-- no amount of engineering turns that into seven measurements. Per-agent
-- cost here is therefore an ATTRIBUTION of a shared call, by a documented
-- method, and the schema refuses to let it be called anything else:
-- cost_basis is NOT NULL, and a row claiming 'measured' must carry the
-- tokens that measured it.
--
-- Mock execution records no cost at all rather than zero. A zero would
-- average into a cost-per-evaluation figure as though a real call had been
-- made cheaply, which is the specific way this table could start lying.

/* ============================================ how an evaluation was run == */

ALTER TABLE evaluation_results
  ADD COLUMN execution_mode text NOT NULL DEFAULT 'mock'
    CHECK (execution_mode IN ('mock', 'deterministic', 'real_provider'));

COMMENT ON COLUMN evaluation_results.execution_mode IS
  'mock: a deterministic stand-in produced the judgment, and no model was called. '
  'deterministic: the result follows from its inputs by rule, with no model involved. '
  'real_provider: a language model was called. The default is mock because every row '
  'written before this migration was produced that way.';

-- Backfill is the default, which is correct: AI_PROVIDER has been mock for
-- the whole life of this table. Stated here rather than left implicit,
-- because a reader checking later deserves to know the backfill was a fact
-- about the deployment and not a guess.

/* ====================================== what each agent execution cost == */

CREATE TABLE agent_executions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  evaluation_request_id uuid NOT NULL REFERENCES evaluation_requests(id) ON DELETE CASCADE,
  agent_run_id          uuid REFERENCES agent_runs(id) ON DELETE CASCADE,

  agent_id              text NOT NULL CHECK (length(agent_id) BETWEEN 1 AND 120),
  agent_version         text NOT NULL CHECK (length(agent_version) BETWEEN 1 AND 40),
  execution_mode        text NOT NULL
                          CHECK (execution_mode IN ('mock', 'deterministic', 'real_provider')),

  provider              text CHECK (provider IS NULL OR length(provider) <= 40),
  model                 text CHECK (model IS NULL OR length(model) <= 120),
  model_version         text CHECK (model_version IS NULL OR length(model_version) <= 120),

  -- Usage as the provider reported it for the call this agent took part in.
  -- Null where the provider reported none, never zero standing in for null.
  input_tokens          bigint CHECK (input_tokens  IS NULL OR input_tokens  >= 0),
  output_tokens         bigint CHECK (output_tokens IS NULL OR output_tokens >= 0),
  cached_tokens         bigint CHECK (cached_tokens IS NULL OR cached_tokens >= 0),

  /* How the cost figure was arrived at. The whole point of the table.
       measured           this agent had a provider call to itself
       attributed-share   a share of a call shared with other agents
       not-applicable     no provider was involved (mock or deterministic)
       unknown            a call happened and usage was not reported */
  cost_basis            text NOT NULL
                          CHECK (cost_basis IN ('measured', 'attributed-share', 'not-applicable', 'unknown')),
  /* Required when the basis is a share: names the rule, so the figure can be
     recomputed and argued with rather than taken on trust. */
  attribution_method    text CHECK (attribution_method IS NULL OR length(attribution_method) <= 200),
  attributed_share      numeric(6, 5) CHECK (attributed_share IS NULL
                          OR (attributed_share >= 0 AND attributed_share <= 1)),
  /* Which rate card produced the money figure, so a later price change does
     not retroactively alter what last quarter cost. */
  pricing_version       text CHECK (pricing_version IS NULL OR length(pricing_version) <= 60),
  cost_millicents       integer CHECK (cost_millicents IS NULL OR cost_millicents >= 0),

  duration_ms           integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  retries               integer NOT NULL DEFAULT 0 CHECK (retries >= 0),
  outcome               text NOT NULL CHECK (outcome IN ('ok', 'skipped', 'failed')),
  skipped_reason        text CHECK (skipped_reason IS NULL OR length(skipped_reason) <= 500),

  created_at            timestamptz NOT NULL DEFAULT now(),

  /* A measured cost has to have been measured. Without this, 'measured' is a
     label anyone can apply to an estimate. */
  CONSTRAINT measured_has_usage CHECK (
    cost_basis <> 'measured'
    OR (input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND cost_millicents IS NOT NULL)
  ),
  /* A share has to say what rule produced it. */
  CONSTRAINT share_names_its_method CHECK (
    cost_basis <> 'attributed-share'
    OR (attribution_method IS NOT NULL AND attributed_share IS NOT NULL)
  ),
  /* Mock and deterministic execution cost no provider money, and must not
     record a zero that a dashboard would average in as a cheap real call. */
  CONSTRAINT no_pretend_cost_without_a_provider CHECK (
    execution_mode = 'real_provider'
    OR (cost_basis = 'not-applicable' AND cost_millicents IS NULL)
  ),
  /* A skip is not a silent gap. */
  CONSTRAINT skipped_says_why CHECK (outcome <> 'skipped' OR skipped_reason IS NOT NULL)
);

CREATE INDEX agent_executions_eval_idx  ON agent_executions (evaluation_request_id);
CREATE INDEX agent_executions_agent_idx ON agent_executions (agent_id, created_at DESC);
CREATE INDEX agent_executions_org_idx   ON agent_executions (organization_id, created_at DESC);

COMMENT ON TABLE agent_executions IS
  'One row per agent per evaluation. Because the orchestrator composes every '
  'model-judgment agent into a single provider call, a per-agent money figure is an '
  'attribution of a shared call and not a measurement; cost_basis says which, on every row.';

COMMENT ON COLUMN agent_executions.attributed_share IS
  'This agent''s share of a provider call it did not have to itself. The shares of all '
  'agents on one call are expected to sum to 1; recordAgentExecutions enforces that so a '
  'shared call cannot be counted twice.';

/* ============================================================== access == */

ALTER TABLE agent_executions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON agent_executions
  USING (organization_id = harmony_current_org())
  WITH CHECK (organization_id = harmony_current_org());
-- Migration 018 forced RLS on the tables that existed then; a table added
-- later and left unforced has no isolation from the owner role at all.
ALTER TABLE agent_executions FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON agent_executions TO harmony_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_executions TO harmony_definer;
-- Deliberately no UPDATE or DELETE for the application role: a cost record
-- that can be edited after the fact is not an accounting record.
