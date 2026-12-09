-- Multi-output validation scenarios.
--
-- Three of the seven rubric dimensions cannot be exercised by a single output,
-- and the agents say so themselves: the consistency agent refuses fewer than
-- two outputs, the robustness agent refuses fewer than two distinct prompts,
-- and the calibration agent refuses fewer than three outputs carrying both a
-- stated confidence and an outcome. A dataset_items row held one output, one
-- prompt and no confidence, so no case for those dimensions could be written
-- at all. The zero coverage was a limit of the schema, not an oversight in
-- the writing.
--
-- A scenario is a group of items submitted together. scenario_key names the
-- group and scenario_ordinal orders the outputs inside it; both are null for
-- the single-output cases already stored, which stay exactly as they are.
--
-- Additive only: every column is nullable, nothing is rewritten, nothing is
-- dropped. The existing 19 rows are untouched by this migration.

ALTER TABLE dataset_items
  ADD COLUMN IF NOT EXISTS scenario_key text,
  ADD COLUMN IF NOT EXISTS scenario_ordinal integer,
  ADD COLUMN IF NOT EXISTS self_reported_confidence numeric(4, 3);

ALTER TABLE dataset_items
  DROP CONSTRAINT IF EXISTS dataset_items_scenario_key_check;
ALTER TABLE dataset_items
  ADD CONSTRAINT dataset_items_scenario_key_check
    CHECK (scenario_key IS NULL OR (length(scenario_key) BETWEEN 1 AND 120));

-- A group needs both a name and an order, or neither. A scenario_ordinal with
-- no scenario_key would be a position in nothing.
ALTER TABLE dataset_items
  DROP CONSTRAINT IF EXISTS scenario_key_and_ordinal_travel_together;
ALTER TABLE dataset_items
  ADD CONSTRAINT scenario_key_and_ordinal_travel_together
    CHECK ((scenario_key IS NULL) = (scenario_ordinal IS NULL));

ALTER TABLE dataset_items
  DROP CONSTRAINT IF EXISTS dataset_items_scenario_ordinal_check;
ALTER TABLE dataset_items
  ADD CONSTRAINT dataset_items_scenario_ordinal_check
    CHECK (scenario_ordinal IS NULL OR scenario_ordinal >= 0);

-- A stated confidence is a probability. Anything outside [0, 1] is not one,
-- and a percentage stored as 85 would silently read as 8500% overconfident.
ALTER TABLE dataset_items
  DROP CONSTRAINT IF EXISTS confidence_is_a_probability;
ALTER TABLE dataset_items
  ADD CONSTRAINT confidence_is_a_probability
    CHECK (self_reported_confidence IS NULL
           OR (self_reported_confidence >= 0 AND self_reported_confidence <= 1));

-- Within one dataset, a scenario's outputs are ordered uniquely. Two outputs
-- at the same position would make "the contradiction is between 1 and 2"
-- ambiguous, which is the one thing a consistency finding must not be.
CREATE UNIQUE INDEX IF NOT EXISTS dataset_items_scenario_position_key
  ON dataset_items (dataset_id, scenario_key, scenario_ordinal)
  WHERE scenario_key IS NOT NULL;
