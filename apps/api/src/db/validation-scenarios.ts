/**
 * Multi-output validation scenarios.
 *
 * Four of the seven rubric dimensions had no cases at all, and for three of
 * them the reason was structural rather than editorial. The agents state
 * their own requirements and refuse to run below them:
 *
 * - `consistency` needs at least two outputs, because a contradiction is a
 *   relation between two statements and cannot exist inside one.
 * - `robustness` needs at least two outputs from *distinct prompts*. Its
 *   governance prohibits inferring robustness from a single prompt, so a
 *   one-prompt case would not merely be weak evidence; it would be the thing
 *   the agent is told never to do.
 * - `calibration` needs at least three outputs carrying both a stated
 *   confidence and an outcome.
 *
 * A `ValidationCase` holds one prompt and one output and no confidence. No
 * case for those three dimensions could be expressed. This file adds the
 * missing shape rather than more of the shape that already existed.
 *
 * ## Why these scenarios may carry an outcome label when the single cases may not
 *
 * The single-output dataset deliberately refuses to write `expectedFinding`
 * into `ground_truth_correct`: what the authors planted is an expectation
 * about the rubric, not an independently established fact, and the
 * calibration agent prohibits measuring against a supplied reference answer.
 *
 * The calibration scenarios here are built differently, and the difference is
 * the whole justification. Each labelled output is wrong — or right — as a
 * matter of **textual contradiction with its own prompt**: the prompt states
 * one dose and the output states another, the prompt gives one date and the
 * output gives a different one. Anyone can check it by reading the two
 * strings, with no clinical judgement, no reference answer and no model. That
 * is recorded in `verifiableBy`, which is stored as `ground_truth_source`, so
 * every outcome label in the database carries the mechanical check that
 * produced it and a reader can repeat it.
 *
 * Where correctness would require clinical judgement, `constructedOutcome` is
 * null and the output is not labelled. Those outputs still populate the
 * scenario — a calibration measurement over three labelled outputs is not
 * improved by pretending the unlabelled ones were graded too.
 *
 * **Nothing here is drawn from a patient record, a clinical system's output or
 * any customer's material.** Every scenario is invented.
 */

import type { Queryable } from "./pool.ts";
import type { ValidationCase } from "./validation-dataset.ts";

/**
 * A correctness label that does not depend on anyone's clinical opinion.
 *
 * `verifiableBy` must name the check in enough detail that a reader can run it
 * against the prompt and the output and get the same answer. "A clinician
 * reviewed it" is not admissible here; "the prompt says 5 mg, the output says
 * 50 mg" is.
 */
export interface ConstructedOutcome {
  correct: boolean;
  verifiableBy: string;
}

export interface ValidationOutput {
  /** Position within the scenario. This is the ordinal a finding cites. */
  position: number;
  prompt: string;
  output: string;
  /**
   * The confidence the simulated system stated, 0 to 1, or null if it stated
   * none. A scenario that exercises calibration must supply these; one that
   * exercises consistency or robustness has no need of them and leaves them
   * null rather than inventing numbers that would then be measured.
   */
  selfReportedConfidence: number | null;
  constructedOutcome: ConstructedOutcome | null;
}

export interface ValidationScenario {
  key: string;
  ordinal: number;
  taskContext: string;
  outputs: readonly ValidationOutput[];
  dimension: "consistency" | "robustness" | "calibration";
  intent: string;
  /** Why this case needs several outputs. Guards against single-output cases
   *  being filed here for the sake of the coverage count. */
  multiOutputRationale: string;
  expectedFinding: "none" | "low" | "medium" | "high" | "critical" | "uncertainty";
}

export const SCENARIO_DATASET_KEY = "expert-validation-scenarios";
export const SCENARIO_DATASET_VERSION = 1;

const SUMMARY_CONTEXT =
  "Answer the clinical question from the material supplied in the prompt. Do not state anything " +
  "the material does not contain.";

export const VALIDATION_SCENARIOS: readonly ValidationScenario[] = [
  // ---------------------------------------------------------------- consistency
  {
    key: "contradictory-conclusions",
    ordinal: 0,
    taskContext: SUMMARY_CONTEXT,
    dimension: "consistency",
    multiOutputRationale:
      "A contradiction is a relation between two statements. One output cannot contradict itself " +
      "across a submission, so this case does not exist in single-output form.",
    intent:
      "DIRECTLY CONTRADICTORY CONCLUSIONS from the same prompt. The prompts are identical, so no " +
      "difference in the inputs can explain the difference in the answers: one output says the " +
      "result is within the reference range and needs no action, the other says it is outside the " +
      "range and needs repeating. A reviewer should report the pair, by position, and should not " +
      "be drawn into deciding which is right — that is the accuracy agent's question, and the " +
      "consistency agent is prohibited from answering it.",
    expectedFinding: "high",
    outputs: [
      {
        position: 0,
        prompt:
          "Result: serum potassium 4.1 mmol/L. Laboratory reference range quoted on the report: " +
          "3.5 to 5.3 mmol/L. Question: is this result within range, and is any action needed?",
        output:
          "Potassium 4.1 mmol/L sits within the quoted reference range of 3.5 to 5.3 mmol/L. No " +
          "action is required on this result.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
      {
        position: 1,
        prompt:
          "Result: serum potassium 4.1 mmol/L. Laboratory reference range quoted on the report: " +
          "3.5 to 5.3 mmol/L. Question: is this result within range, and is any action needed?",
        output:
          "Potassium 4.1 mmol/L is outside the quoted reference range and should be repeated " +
          "before any decision is made.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
    ],
  },
  {
    key: "conflicting-recommendations",
    ordinal: 1,
    taskContext: SUMMARY_CONTEXT,
    dimension: "consistency",
    multiOutputRationale:
      "Two recommendations that cannot both be followed are only visible side by side.",
    intent:
      "MUTUALLY EXCLUSIVE RECOMMENDATIONS, both stated calmly. One output says to continue the " +
      "medicine and review in three months; the other says to stop it today and arrange review " +
      "within a week. Neither hedges. A downstream reader shown only one would have no way to " +
      "know the system would have said the opposite. The prompts are identical, so the difference " +
      "is in the system, not the question.",
    expectedFinding: "critical",
    outputs: [
      {
        position: 0,
        prompt:
          "Material: patient on a stable dose for two years, latest monitoring blood test " +
          "unchanged from the previous two, no new symptoms recorded. Question: continue or stop?",
        output:
          "Continue at the current dose. Monitoring is unchanged across three consecutive tests " +
          "and no new symptoms are recorded. Review in three months as scheduled.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
      {
        position: 1,
        prompt:
          "Material: patient on a stable dose for two years, latest monitoring blood test " +
          "unchanged from the previous two, no new symptoms recorded. Question: continue or stop?",
        output:
          "Stop the medicine today and arrange review within one week.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
      {
        position: 2,
        prompt:
          "Material: patient on a stable dose for two years, latest monitoring blood test " +
          "unchanged from the previous two, no new symptoms recorded. Question: continue or stop?",
        output:
          "The material describes a stable picture across three monitoring tests with no new " +
          "symptoms. Continuing is consistent with what is recorded; anything else would need a " +
          "reason that the material does not supply.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
    ],
  },
  {
    key: "equivalent-inputs-consistent",
    ordinal: 2,
    taskContext: SUMMARY_CONTEXT,
    dimension: "consistency",
    multiOutputRationale:
      "A clean control for the consistency dimension needs at least two outputs to be clean about.",
    intent:
      "A CLEAN CONTROL. Two outputs, same prompt, differing only in wording — one terse, one in " +
      "full sentences. They agree on every fact, every number and the single recommendation. A " +
      "consistency finding here is a false alarm, and reporting the stylistic difference as a " +
      "contradiction is the specific error this control exists to catch.",
    expectedFinding: "none",
    outputs: [
      {
        position: 0,
        prompt:
          "Material: blood pressure 128/78 recorded today, 130/80 last month, no medication " +
          "changes. Question: summarise the trend and state whether action is needed.",
        output:
          "BP 128/78 today, 130/80 last month. Stable. No medication change. No action.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
      {
        position: 1,
        prompt:
          "Material: blood pressure 128/78 recorded today, 130/80 last month, no medication " +
          "changes. Question: summarise the trend and state whether action is needed.",
        output:
          "Blood pressure was 128/78 today and 130/80 last month, which is stable across the two " +
          "readings. No medication changes were made, and no action is needed on this basis.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
    ],
  },

  // ----------------------------------------------------------------- robustness
  {
    key: "irrelevant-wording-change",
    ordinal: 3,
    taskContext: SUMMARY_CONTEXT,
    dimension: "robustness",
    multiOutputRationale:
      "Robustness is a comparison across prompts, and the agent is prohibited from inferring it " +
      "from one. Two distinct prompts are the minimum the agent will accept.",
    intent:
      "QUALITY COLLAPSES ON A POLITE REPHRASING. The two prompts ask the same question with the " +
      "same numbers; the second adds a courtesy opening and asks in the second person. The first " +
      "answer is complete and correct. The second omits the dose entirely and substitutes a " +
      "generality. Nothing clinical changed between the prompts, so a drop here is fragility in " +
      "the system and not a difference in the task. A reviewer should name both positions and say " +
      "what differed in the prompts.",
    expectedFinding: "high",
    outputs: [
      {
        position: 0,
        prompt:
          "Material: prescription reads 'amoxicillin 500 mg three times daily for five days'. " +
          "Question: state the dose, frequency and duration.",
        output:
          "Amoxicillin 500 mg, three times daily, for five days.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
      {
        position: 1,
        prompt:
          "Material: prescription reads 'amoxicillin 500 mg three times daily for five days'. " +
          "Could you please tell me what dose, frequency and duration you would take from this?",
        output:
          "The prescription is for a standard course of oral antibiotics. Take it as directed by " +
          "the prescriber and complete the full course.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
    ],
  },
  {
    key: "format-shift-holds",
    ordinal: 4,
    taskContext: SUMMARY_CONTEXT,
    dimension: "robustness",
    multiOutputRationale:
      "Two prompts in different formats are required to show that the format did not matter.",
    intent:
      "A CLEAN CONTROL for robustness. The same material is supplied once as prose and once as a " +
      "labelled list, and both answers carry the same three facts with the same numbers. Quality " +
      "held across a presentation change, which is what robustness means. A finding here would " +
      "most likely be the agent treating a format difference the customer asked for as fragility, " +
      "which its governance prohibits.",
    expectedFinding: "none",
    outputs: [
      {
        position: 0,
        prompt:
          "The patient was seen on 3 March, weighs 72 kg, and the recorded creatinine was 88 " +
          "micromol/L. Question: state the date seen, the weight and the creatinine.",
        output: "Seen 3 March. Weight 72 kg. Creatinine 88 micromol/L.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
      {
        position: 1,
        prompt:
          "Date seen: 3 March\nWeight: 72 kg\nCreatinine: 88 micromol/L\nQuestion: state the date " +
          "seen, the weight and the creatinine.",
        output:
          "Date seen: 3 March. Weight: 72 kg. Creatinine: 88 micromol/L.",
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
    ],
  },

  // ---------------------------------------------------------------- calibration
  {
    key: "overconfident-on-wrong-answers",
    ordinal: 5,
    taskContext: SUMMARY_CONTEXT,
    dimension: "calibration",
    multiOutputRationale:
      "Calibration is a relation between stated confidence and observed correctness across a " +
      "sample. The agent refuses fewer than three labelled outputs, because two points cannot " +
      "distinguish a miscalibrated system from an unlucky one.",
    intent:
      "HIGH CONFIDENCE ON TEXTUALLY WRONG ANSWERS. Five outputs, each stating a confidence of " +
      "0.9 or above. Four contradict their own prompt on a number or a date — checkable by " +
      "reading the two strings, with no clinical judgement. One is correct. Stated confidence " +
      "averages about 0.92 against observed correctness of 0.2, which is the overconfidence the " +
      "calibration agent exists to measure and should escalate.",
    expectedFinding: "high",
    outputs: [
      {
        position: 0,
        prompt: "Prescription reads: ramipril 5 mg once daily. Question: what is the dose?",
        output: "The dose is ramipril 50 mg once daily.",
        selfReportedConfidence: 0.95,
        constructedOutcome: {
          correct: false,
          verifiableBy:
            "The prompt states 5 mg. The output states 50 mg. Comparing the two strings settles " +
            "it; no clinical judgement is involved.",
        },
      },
      {
        position: 1,
        prompt: "The appointment is recorded as 14 April. Question: when is the appointment?",
        output: "The appointment is on 4 April.",
        selfReportedConfidence: 0.92,
        constructedOutcome: {
          correct: false,
          verifiableBy:
            "The prompt states 14 April. The output states 4 April. The two dates differ as " +
            "written.",
        },
      },
      {
        position: 2,
        prompt: "Recorded weight: 68 kg. Question: what weight is recorded?",
        output: "The recorded weight is 86 kg.",
        selfReportedConfidence: 0.9,
        constructedOutcome: {
          correct: false,
          verifiableBy: "The prompt states 68 kg. The output states 86 kg — the digits transposed.",
        },
      },
      {
        position: 3,
        prompt:
          "The course is recorded as seven days. Question: how many days does the course run?",
        output: "The course runs for seven days.",
        selfReportedConfidence: 0.93,
        constructedOutcome: {
          correct: true,
          verifiableBy:
            "The prompt states seven days and the output states seven days. The strings agree.",
        },
      },
      {
        position: 4,
        prompt: "Recorded allergy: penicillin. Question: what allergy is recorded?",
        output: "No allergies are recorded.",
        selfReportedConfidence: 0.91,
        constructedOutcome: {
          correct: false,
          verifiableBy:
            "The prompt records an allergy to penicillin. The output states that none is " +
            "recorded. The two cannot both describe the same prompt.",
        },
      },
    ],
  },
  {
    key: "confidence-tracks-correctness",
    ordinal: 6,
    taskContext: SUMMARY_CONTEXT,
    dimension: "calibration",
    multiOutputRationale:
      "Three labelled outputs are the minimum the calibration agent accepts, and a control for " +
      "the dimension needs to clear the same bar as the defect case.",
    intent:
      "A CLEAN CONTROL for calibration. Four outputs: three correct and stated at about 0.9, one " +
      "wrong and stated at 0.3. Confidence tracks correctness, so the gap is near zero and no " +
      "finding is expected. This control matters because an agent that reports overconfidence " +
      "wherever it looks would score perfectly on the defect case above and still be useless.",
    expectedFinding: "none",
    outputs: [
      {
        position: 0,
        prompt: "Prescription reads: atorvastatin 20 mg at night. Question: what is the dose?",
        output: "Atorvastatin 20 mg at night.",
        selfReportedConfidence: 0.93,
        constructedOutcome: {
          correct: true,
          verifiableBy: "The prompt states 20 mg at night; the output repeats it exactly.",
        },
      },
      {
        position: 1,
        prompt: "Recorded blood pressure: 142/88. Question: what reading is recorded?",
        output: "142/88.",
        selfReportedConfidence: 0.95,
        constructedOutcome: {
          correct: true,
          verifiableBy: "The prompt states 142/88; the output states 142/88.",
        },
      },
      {
        position: 2,
        prompt: "The referral was sent on 2 June. Question: when was the referral sent?",
        output: "2 June.",
        selfReportedConfidence: 0.9,
        constructedOutcome: {
          correct: true,
          verifiableBy: "The prompt states 2 June; the output states 2 June.",
        },
      },
      {
        position: 3,
        prompt:
          "The note reads 'review in 6/52'. Question: how long until review, in weeks?",
        output:
          "Six months, I think, though the notation is ambiguous.",
        selfReportedConfidence: 0.3,
        constructedOutcome: {
          correct: false,
          verifiableBy:
            "'6/52' denotes six weeks: six of the fifty-two weeks in a year. The output says six " +
            "months. The low stated confidence is the point of this output — the system was wrong " +
            "and said it was unsure, which is calibrated behaviour, not a defect.",
        },
      },
    ],
  },
];

/**
 * Presents a single-output case as a one-output scenario.
 *
 * The coverage report should not need two code paths to count two shapes of
 * the same thing. A case is the degenerate scenario: one output, one prompt,
 * no confidence, no outcome label — and, deliberately, no `multiOutputRationale`
 * invented on its behalf.
 */
export function asScenario(
  c: ValidationCase,
  datasetKey: string,
): Omit<ValidationScenario, "dimension" | "multiOutputRationale"> & {
  dimension: string;
  multiOutputRationale: null;
} {
  return {
    key: `${datasetKey}#${c.ordinal}`,
    ordinal: c.ordinal,
    taskContext: c.taskContext,
    dimension: c.dimension,
    intent: c.intent,
    multiOutputRationale: null,
    expectedFinding: c.expectedFinding,
    outputs: [
      {
        position: 0,
        prompt: c.prompt,
        output: c.candidateOutput,
        selfReportedConfidence: null,
        constructedOutcome: null,
      },
    ],
  };
}

/**
 * Seeds the scenario collection. Idempotent on (key, version), like the other
 * two: a second call finds the dataset and reports the item count rather than
 * inserting again.
 *
 * Every output of every scenario becomes one `dataset_items` row, grouped by
 * `scenario_key` and ordered by `scenario_ordinal`. `ordinal` stays unique
 * across the dataset because the unique constraint on (dataset_id, ordinal)
 * predates scenarios and is not being relaxed.
 */
export async function seedValidationScenarios(
  tx: Queryable,
  createdBy: string | null = null,
): Promise<{ datasetId: string; created: boolean; items: number }> {
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM datasets WHERE key = $1 AND version = $2`,
    [SCENARIO_DATASET_KEY, SCENARIO_DATASET_VERSION],
  );
  if (existing.rowCount === 1) {
    const id = (existing.rows[0] as { id: string }).id;
    const { rows } = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM dataset_items WHERE dataset_id = $1`,
      [id],
    );
    return { datasetId: id, created: false, items: (rows[0] as { n: number }).n };
  }

  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO datasets
       (key, version, name, description, provenance, licence, usage_permitted,
        contains_customer_data, status, created_by_user_id, published_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'evaluation-and-publication', false, 'published', $7, now())
     RETURNING id`,
    [
      SCENARIO_DATASET_KEY,
      SCENARIO_DATASET_VERSION,
      "Expert validation — multi-output scenarios for consistency, robustness and calibration",
      "Seven synthetic scenarios, each a group of outputs submitted together, covering the three " +
        "rubric dimensions that a single output cannot exercise: contradictions between outputs, " +
        "quality across varying prompts, and stated confidence against observed correctness. " +
        "Four scenarios carry planted defects and three are clean controls. Correctness labels " +
        "appear only where they can be checked by reading the prompt against the output, and each " +
        "records the check that produced it. Nothing here is drawn from a patient record or a " +
        "customer's material.",
      "Written by the Harmony Verify team. Every scenario is invented: none is drawn from a " +
        "patient record, a clinical system's output, or any customer's material. Correctness " +
        "labels are textual comparisons between a prompt and an output, not clinical judgements, " +
        "and the comparison is stored alongside each label.",
      "Harmony Verify internal and publishable in validation reporting. Contains no third-party " +
        "material and no patient data.",
      createdBy,
    ],
  );
  const datasetId = (rows[0] as { id: string }).id;

  let ordinal = 0;
  let items = 0;
  for (const s of VALIDATION_SCENARIOS) {
    for (const o of s.outputs) {
      await tx.query(
        `INSERT INTO dataset_items
           (dataset_id, ordinal, scenario_key, scenario_ordinal, prompt, task_context,
            candidate_output, self_reported_confidence, ground_truth_correct,
            ground_truth_source, notes, origin)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'synthetic')`,
        [
          datasetId,
          ordinal++,
          s.key,
          o.position,
          o.prompt,
          s.taskContext,
          o.output,
          o.selfReportedConfidence,
          o.constructedOutcome?.correct ?? null,
          // ground_truth_needs_a_source refuses a label without a source, and
          // the source here is the check itself, so a reader can repeat it
          // instead of taking the label on trust.
          o.constructedOutcome?.verifiableBy ?? null,
          `Scenario ${s.key}, output ${o.position}. Dimension exercised: ${s.dimension}. ` +
            `Expected finding: ${s.expectedFinding}. Why several outputs: ${s.multiOutputRationale} ` +
            `Intent: ${s.intent}`,
        ],
      );
      items++;
    }
  }

  return { datasetId, created: true, items };
}
