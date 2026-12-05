-- H1. Calibration was computed by pairing the system-under-test's own
-- confidence with the EVALUATOR MODEL's opinion of whether the output was
-- correct, and the result was labelled "computed". The arithmetic was right;
-- the labels were a model judgment presented as measurement.
--
-- This column is the independently established outcome: the customer states
-- whether the output was in fact correct. Nothing else may stand in for it,
-- and in particular the presence of a reference answer no longer qualifies an
-- item for calibration — a reference answer is material for judging accuracy,
-- not a verdict about the outcome.
--
-- Deliberately nullable. Most submissions will not carry ground truth, and the
-- correct behaviour there is NOT MEASURED, not a substitute signal.

ALTER TABLE evaluation_items
  ADD COLUMN ground_truth_correct boolean;

COMMENT ON COLUMN evaluation_items.ground_truth_correct IS
  'Independently established outcome supplied by the customer: was this output '
  'actually correct? The only admissible ground truth for calibration. Never '
  'shown to the evaluator model, which would bias every other dimension.';
