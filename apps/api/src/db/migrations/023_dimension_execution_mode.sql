-- How each dimension score was actually produced.
--
-- Found by reading real output rather than by a test. A scenario run on the
-- mock provider stored these two rows side by side:
--
--   calibration   32.16  measurable = true
--   consistency   74.00  measurable = true
--
-- The first is arithmetic on figures the customer supplied: mean stated
-- confidence against observed correctness, computed by a deterministic agent,
-- reproducible by hand. The second is a mock provider's invention. Nothing in
-- the row distinguished them. A reader comparing the two numbers, or a report
-- rendering them in one table, would treat an invented number as a
-- measurement — which is the specific confusion the execution_mode work
-- exists to prevent.
--
-- evaluation_results.execution_mode cannot carry this. It describes the run,
-- and for a mixed run it is correctly the most contaminated mode present:
-- that run is labelled 'mock', which understates calibration's 32.16 as much
-- as a bare number overstated it.
--
-- So the mode belongs on the score, next to the number it qualifies.
--
-- Backfilled rather than defaulted. An existing row is stamped from its
-- result's mode, except where the owning agent is deterministic in the current
-- registry, in which case it is 'deterministic' - which is what actually
-- produced it. Nothing is deleted and no score changes.

ALTER TABLE evaluation_dimension_scores
  ADD COLUMN IF NOT EXISTS execution_mode text;

-- Only rows that carry a score. A mode on a row with no score would assert
-- that something produced a number, when the dimension was never measured;
-- the reason it was not is already in not_measurable_reason.
UPDATE evaluation_dimension_scores d
   SET execution_mode = CASE
         -- calibration is the one dimension owned by a deterministic agent.
         -- Listed explicitly because a migration cannot read the registry,
         -- and because the registry at the time of the backfill is what
         -- produced these rows - a later change to which agents are
         -- deterministic must not retroactively relabel old scores.
         WHEN d.dimension = 'calibration' THEN 'deterministic'
         ELSE r.execution_mode
       END
  FROM evaluation_results r
 WHERE r.id = d.evaluation_result_id
   AND d.execution_mode IS NULL
   AND d.score IS NOT NULL;

-- A dimension that was not measured has no mode, because nothing produced it.
-- Anything else must say which of the three produced it.
ALTER TABLE evaluation_dimension_scores
  DROP CONSTRAINT IF EXISTS dimension_execution_mode_known;
ALTER TABLE evaluation_dimension_scores
  ADD CONSTRAINT dimension_execution_mode_known
    CHECK (execution_mode IS NULL
           OR execution_mode IN ('mock', 'deterministic', 'real_provider'));

-- A score without a mode is a number with no account of where it came from.
ALTER TABLE evaluation_dimension_scores
  DROP CONSTRAINT IF EXISTS a_score_says_how_it_was_produced;
ALTER TABLE evaluation_dimension_scores
  ADD CONSTRAINT a_score_says_how_it_was_produced
    CHECK (score IS NULL OR execution_mode IS NOT NULL);
