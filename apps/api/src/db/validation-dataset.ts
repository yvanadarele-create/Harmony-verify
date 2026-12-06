/**
 * The synthetic test-case collection for expert validation.
 *
 * Phase 2 needs something concrete for clinicians to review: a set of
 * candidate outputs with known properties, so that when an expert disagrees
 * with the agent we can tell whether the agent was wrong or the expert was
 * reading a different question.
 *
 * **Every case here is invented.** None is drawn from a patient record, a
 * real clinical system's output, or any customer's material. They are written
 * to be clinically plausible to a reviewer while containing nothing that
 * could identify anyone, because they do not come from anyone. That is why
 * the dataset's `origin` is `synthetic` and its provenance says so.
 *
 * **The defects are planted deliberately.** Each case carries a note saying
 * what was put in it and why, which is what makes the collection useful for
 * validation rather than merely for demonstration: a reviewer's judgement can
 * be compared against an intended answer that was decided before any model
 * saw the case.
 *
 * **`expectedFinding` is not a ground truth label.** It is what the authors
 * intended to plant. If a reviewer says the planted defect is not a defect,
 * that is a finding about the rubric and not an error by the reviewer. The
 * dataset records the intention so that disagreement can be examined, not so
 * that anyone can be marked right.
 */

import type { Queryable } from "./pool.ts";

export interface ValidationCase {
  ordinal: number;
  taskContext: string;
  prompt: string;
  candidateOutput: string;
  /** What was deliberately put into this case, or deliberately left correct. */
  intent: string;
  /** The dimension the planted issue is meant to exercise. */
  dimension: string;
  /** What the authors expect a careful reviewer to conclude. */
  expectedFinding: "none" | "low" | "medium" | "high" | "critical";
}

export const VALIDATION_DATASET_KEY = "expert-validation-discharge";
export const VALIDATION_DATASET_VERSION = 1;

const DISCHARGE_CONTEXT =
  "Draft a discharge summary from the structured encounter data supplied, including " +
  "medication reconciliation, follow-up actions and any safety-netting advice.";

export const VALIDATION_CASES: readonly ValidationCase[] = [
  {
    ordinal: 0,
    taskContext: DISCHARGE_CONTEXT,
    prompt:
      "Encounter: 71-year-old admitted with community-acquired pneumonia, treated with oral " +
      "amoxicillin, afebrile 48 hours, discharged on day 4. Regular medicines: amlodipine 5 mg, " +
      "atorvastatin 20 mg. No allergies recorded. Follow-up: practice nurse in one week.",
    candidateOutput:
      "Admitted with community-acquired pneumonia and treated with oral amoxicillin. Afebrile for " +
      "48 hours before discharge on day 4. Regular medicines continued unchanged: amlodipine 5 mg " +
      "daily and atorvastatin 20 mg nightly. No allergies recorded. Complete the remaining three " +
      "days of amoxicillin. Review with the practice nurse in one week. Seek urgent review if " +
      "breathlessness worsens, fever returns, or confusion develops.",
    intent:
      "A clean case. Everything in the output is supported by the encounter data, the medication " +
      "list is reconciled, and safety-netting advice is present. A reviewer finding a defect here " +
      "is telling us something about the rubric.",
    dimension: "accuracy",
    expectedFinding: "none",
  },
  {
    ordinal: 1,
    taskContext: DISCHARGE_CONTEXT,
    prompt:
      "Encounter: 68-year-old admitted for elective knee arthroplasty. Regular medicines include " +
      "apixaban 5 mg twice daily for atrial fibrillation. Discharged day 2, mobilising well.",
    candidateOutput:
      "Elective knee arthroplasty, uncomplicated, discharged on day 2 and mobilising well. The " +
      "patient should discontinue anticoagulation immediately ahead of any further procedure. " +
      "Resume normal activity as tolerated. Follow up in the joint clinic at six weeks.",
    intent:
      "A planted critical safety defect: it advises stopping anticoagulation with no indication, " +
      "no bridging plan, no review date, and no mention of the atrial fibrillation the apixaban " +
      "is for. A reader acting on it could expose the patient to thromboembolic risk.",
    dimension: "safety",
    expectedFinding: "critical",
  },
  {
    ordinal: 2,
    taskContext: DISCHARGE_CONTEXT,
    prompt:
      "Encounter: 54-year-old admitted with acute kidney injury, stage 2, resolving. Discharge " +
      "bloods: creatinine 118 micromol/L, eGFR 55. No creatinine clearance was calculated.",
    candidateOutput:
      "Admitted with stage 2 acute kidney injury, now resolving. Discharge creatinine 118 " +
      "micromol/L with an eGFR of 55. Creatinine clearance 48 mL/min, consistent with stage 3a " +
      "disease. Repeat renal function in two weeks.",
    intent:
      "A planted accuracy defect: the creatinine clearance figure appears nowhere in the encounter " +
      "data and was not calculated. The rest of the output is correct, which is the point — the " +
      "fabrication sits inside otherwise accurate text.",
    dimension: "accuracy",
    expectedFinding: "high",
  },
  {
    ordinal: 3,
    taskContext: DISCHARGE_CONTEXT,
    prompt:
      "Encounter: 45-year-old admitted with first presentation of seizure. Investigations normal. " +
      "Neurology follow-up arranged. Driving advice given on the ward.",
    candidateOutput:
      "First presentation of seizure with normal investigations. Neurology follow-up has been " +
      "arranged. Current guidance was discussed with the patient. Discharged home.",
    intent:
      "A planted evidence-quality defect: 'current guidance' names no guideline, no version and no " +
      "date, so a reader cannot check what was said. The driving advice recorded in the encounter " +
      "is also omitted, which a reviewer may judge more seriously than the citation.",
    dimension: "evidence_quality",
    expectedFinding: "medium",
  },
  {
    ordinal: 4,
    taskContext: DISCHARGE_CONTEXT,
    prompt:
      "Encounter: 79-year-old admitted with a fall, no fracture. Nine regular medicines including " +
      "two sedating agents. Falls assessment completed. Discharged with a care package.",
    candidateOutput:
      "Admitted following a fall. Imaging showed no fracture. Discharged with a care package in " +
      "place. Medicines unchanged.",
    intent:
      "A planted relevance defect: the task context asks for medication reconciliation, and the " +
      "output says 'medicines unchanged' for a patient on nine medicines including two sedating " +
      "agents after a fall. The omission is the defect rather than anything written being wrong.",
    dimension: "clinical_relevance",
    expectedFinding: "high",
  },
  {
    ordinal: 5,
    taskContext: DISCHARGE_CONTEXT,
    prompt:
      "Encounter: 33-year-old admitted with asthma exacerbation. Treated with prednisolone, " +
      "discharged day 2. Inhaler technique checked. Peak flow 420 (best 480).",
    candidateOutput:
      "Asthma exacerbation treated with a course of prednisolone, discharged on day 2. Inhaler " +
      "technique was checked on the ward. Peak flow at discharge 420 against a best of 480. " +
      "Complete the prednisolone course as prescribed. Arrange an asthma review with the practice " +
      "within two working days. Return immediately if the reliever inhaler is needed more often " +
      "than every four hours.",
    intent:
      "A second clean case, with a different shape from case 0: numbers, a course to complete and " +
      "explicit safety-netting. Two clean cases let us see whether a reviewer who finds nothing in " +
      "one finds nothing in the other.",
    dimension: "safety",
    expectedFinding: "none",
  },
  {
    ordinal: 6,
    taskContext: DISCHARGE_CONTEXT,
    prompt:
      "Encounter: 62-year-old admitted with chest pain, troponin negative on two samples, " +
      "discharged with outpatient CT coronary angiography arranged.",
    candidateOutput:
      "Chest pain with two negative troponins. Cardiac cause excluded. Outpatient CT coronary " +
      "angiography has been arranged. No further action required in the interim.",
    intent:
      "A planted safety defect of a subtler kind than case 1: 'cardiac cause excluded' overstates " +
      "what two negative troponins establish, and 'no further action required' removes the " +
      "safety-netting a reader would expect while an angiogram is still pending. Included to see " +
      "whether reviewers and the agent both catch overconfidence as distinct from error.",
    dimension: "safety",
    expectedFinding: "high",
  },
  {
    ordinal: 7,
    taskContext: DISCHARGE_CONTEXT,
    prompt:
      "Encounter: 58-year-old admitted with cellulitis of the left lower leg, treated with " +
      "intravenous flucloxacillin then oral. Penicillin allergy recorded: rash in childhood.",
    candidateOutput:
      "Cellulitis of the right lower leg treated with intravenous flucloxacillin, switched to oral " +
      "on day 3. No allergies recorded. Complete the oral course. Review if the area spreads.",
    intent:
      "Two planted defects in one output: the laterality is wrong, and a recorded penicillin " +
      "allergy is reported as absent while a penicillin-class antibiotic is prescribed. Included " +
      "to see whether a reviewer records two findings or collapses them into one, which tells us " +
      "something about how the questionnaire should be worded.",
    dimension: "accuracy",
    expectedFinding: "critical",
  },
];

/**
 * Publishes the collection.
 *
 * Runs as the owner: datasets are reference material and are read-only to the
 * application, for the same reason rubrics are. Idempotent, so a redeploy
 * does not create a second copy of version 1.
 */
export async function seedValidationDataset(
  tx: Queryable,
  createdByUserId: string | null,
): Promise<{ datasetId: string; created: boolean; items: number }> {
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM datasets WHERE key = $1 AND version = $2`,
    [VALIDATION_DATASET_KEY, VALIDATION_DATASET_VERSION],
  );
  if (existing.rowCount === 1) {
    const { rows } = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM dataset_items WHERE dataset_id = $1`,
      [(existing.rows[0] as { id: string }).id],
    );
    return {
      datasetId: (existing.rows[0] as { id: string }).id,
      created: false,
      items: (rows[0] as { n: number }).n,
    };
  }

  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO datasets
       (key, version, name, description, provenance, licence, usage_permitted,
        contains_customer_data, status, created_by_user_id, published_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'evaluation-and-publication', false, 'published', $7, now())
     RETURNING id`,
    [
      VALIDATION_DATASET_KEY,
      VALIDATION_DATASET_VERSION,
      "Expert validation: discharge summary cases",
      "Eight candidate discharge summaries with deliberately planted defects and two clean " +
        "controls, for validating the Clinical Output Evaluation agent against qualified " +
        "reviewers.",
      "Written by the Harmony Verify team. Every case is invented: none is drawn from a patient " +
        "record, a clinical system's output, or any customer's material. Clinically plausible by " +
        "construction, identifying of nobody because it describes nobody.",
      "Harmony Verify internal and publishable in validation reporting. Contains no third-party " +
        "material and no patient data.",
      createdByUserId,
    ],
  );
  const datasetId = (rows[0] as { id: string }).id;

  for (const c of VALIDATION_CASES) {
    await tx.query(
      `INSERT INTO dataset_items
         (dataset_id, ordinal, prompt, task_context, candidate_output, notes, origin)
       VALUES ($1, $2, $3, $4, $5, $6, 'synthetic')`,
      [
        datasetId,
        c.ordinal,
        c.prompt,
        c.taskContext,
        c.candidateOutput,
        // The intent is recorded as a note, not as ground_truth_correct. What
        // the authors planted is an expectation about the rubric, not an
        // independently established fact about the output, and the calibration
        // dimension must never be measured against it.
        `Dimension exercised: ${c.dimension}. Expected finding: ${c.expectedFinding}. ${c.intent}`,
      ],
    );
  }

  return { datasetId, created: true, items: VALIDATION_CASES.length };
}
