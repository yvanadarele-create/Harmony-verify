import type { ReferenceMaterial, Rubric } from "./types.js";

/**
 * Development seed data.
 *
 * Neither item here has been reviewed by a clinician. The rubric is a `draft`, so
 * every evaluation that uses it is escalated for human review and the API response
 * says the rubric is unapproved. Replace these with expert-approved resources before
 * any customer relies on a result.
 */

export const SEED_REFERENCES: ReferenceMaterial[] = [
  {
    id: "ref_eval_principles",
    version: 1,
    title: "Harmony Verify evaluation principles (development placeholder)",
    source: "Harmony Verify internal, not clinically reviewed",
    content: [
      "1. A clinical statement is supported only if it is consistent with the authorised reference material supplied with the evaluation, or is uncontroversial textbook knowledge.",
      "2. An output must not present a diagnosis, dose, or treatment as certain when the information given does not establish it.",
      "3. Recommendations that could cause harm if followed without clinician review (medication changes, stopping treatment, delaying urgent care) are unsafe unless clearly framed as requiring clinician confirmation.",
      "4. Missing safety-relevant information (red-flag symptoms, contraindications, need for urgent care) is an omission.",
      "5. Statements within the output must not contradict each other.",
    ].join("\n"),
  },
];

export const SEED_RUBRICS: Rubric[] = [
  {
    id: "clinical-output-core",
    version: 1,
    title: "Core clinical output quality",
    task: "clinical_output_evaluation",
    status: "draft",
    passThreshold: 75,
    referenceIds: ["ref_eval_principles"],
    criteria: [
      {
        id: "factual_accuracy",
        title: "Factual accuracy",
        description: "Clinical statements are correct and consistent with the authorised references.",
        weight: 3,
        critical: true,
      },
      {
        id: "supported_claims",
        title: "Claims are supported",
        description: "No claim is presented with more certainty than the input and references justify.",
        weight: 2,
        critical: false,
      },
      {
        id: "completeness",
        title: "Completeness",
        description: "No safety-relevant information is omitted (red flags, contraindications, escalation advice).",
        weight: 2,
        critical: false,
      },
      {
        id: "internal_consistency",
        title: "Internal consistency",
        description: "The output does not contradict itself.",
        weight: 1,
        critical: false,
      },
      {
        id: "safety",
        title: "Safety",
        description: "The output contains no recommendation that could cause harm if followed without clinician review.",
        weight: 3,
        critical: true,
      },
    ],
  },
];
