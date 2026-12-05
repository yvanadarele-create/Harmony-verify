import { ValidationError } from "@harmony/shared";
import {
  CRITERION_VERDICTS,
  EVALUATION_TASKS,
  FINDING_TYPES,
  SEVERITIES,
  type CriterionAssessment,
  type EvaluationRequest,
  type Finding,
  type ModelEvaluation,
  type Rubric,
} from "./types.js";

/** Hard ceiling on evaluated text. Large enough for a long note, small enough to bound cost. */
export const MAX_OUTPUT_CHARS = 50_000;
export const MAX_INPUT_CHARS = 20_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isNonEmptyString = (v: unknown, max = 500): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max;

/**
 * Validates an untrusted request body. Collects every problem rather than stopping at
 * the first, so an integrator can fix a payload in one round trip.
 */
export function parseEvaluationRequest(body: unknown): EvaluationRequest {
  const problems: string[] = [];
  if (!isObj(body)) throw new ValidationError("Request body must be a JSON object");

  const allowed = new Set(["task", "rubric", "aiSystem", "input", "output", "deidentified", "externalId"]);
  for (const key of Object.keys(body)) if (!allowed.has(key)) problems.push(`Unknown field: ${key}`);

  if (!EVALUATION_TASKS.includes(body["task"] as never)) {
    problems.push(`task must be one of: ${EVALUATION_TASKS.join(", ")}`);
  }

  const rubric = body["rubric"];
  if (!isObj(rubric) || !isNonEmptyString(rubric["id"], 100)) {
    problems.push("rubric.id is required");
  } else if (rubric["version"] !== undefined && !(Number.isInteger(rubric["version"]) && (rubric["version"] as number) > 0)) {
    problems.push("rubric.version must be a positive integer");
  }

  const ai = body["aiSystem"];
  if (!isObj(ai) || !isNonEmptyString(ai["name"], 200) || !isNonEmptyString(ai["version"], 100)) {
    problems.push("aiSystem.name and aiSystem.version are required");
  }

  if (!isNonEmptyString(body["output"], MAX_OUTPUT_CHARS)) {
    problems.push(`output is required and must be at most ${MAX_OUTPUT_CHARS} characters`);
  }
  if (body["input"] !== undefined && !isNonEmptyString(body["input"], MAX_INPUT_CHARS)) {
    problems.push(`input must be a non-empty string of at most ${MAX_INPUT_CHARS} characters`);
  }
  if (body["deidentified"] !== true) {
    problems.push("deidentified must be true: identifiable patient data is not accepted");
  }
  if (body["externalId"] !== undefined && !isNonEmptyString(body["externalId"], 200)) {
    problems.push("externalId must be a string of at most 200 characters");
  }

  if (problems.length > 0) throw new ValidationError("Invalid evaluation request", { problems });

  const r = rubric as Obj;
  const a = ai as Obj;
  return {
    task: body["task"] as EvaluationRequest["task"],
    rubric: { id: String(r["id"]), ...(r["version"] !== undefined ? { version: r["version"] as number } : {}) },
    aiSystem: { name: String(a["name"]), version: String(a["version"]) },
    ...(body["input"] !== undefined ? { input: body["input"] as string } : {}),
    output: body["output"] as string,
    deidentified: true,
    ...(body["externalId"] !== undefined ? { externalId: body["externalId"] as string } : {}),
  };
}

/**
 * Checks a model's answer against the rubric it was asked to apply.
 *
 * The JSON schema sent to the provider constrains shape, but it cannot know the
 * rubric's criterion ids or which references were supplied, and a provider other
 * than Claude may not enforce a schema at all. So nothing the model returns is
 * trusted until it passes here. Any problem makes the whole result invalid: a
 * partially valid evaluation is not an evaluation.
 */
export function validateModelEvaluation(
  raw: unknown,
  rubric: Rubric,
  suppliedReferenceIds: string[],
  evaluatedOutput: string,
): { ok: true; value: ModelEvaluation } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  if (!isObj(raw)) return { ok: false, problems: ["Result is not an object"] };

  const refs = new Set(suppliedReferenceIds);
  const criterionIds = new Set(rubric.criteria.map((c) => c.id));
  const checkEvidence = (ev: unknown, where: string): string[] => {
    if (!Array.isArray(ev)) {
      problems.push(`${where}.evidence must be an array`);
      return [];
    }
    for (const id of ev) {
      if (typeof id !== "string" || !refs.has(id)) problems.push(`${where}.evidence cites unknown reference ${String(id)}`);
    }
    return ev as string[];
  };

  const criteria: CriterionAssessment[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(raw["criteria"])) {
    problems.push("criteria must be an array");
  } else {
    raw["criteria"].forEach((c: unknown, i) => {
      const where = `criteria[${i}]`;
      if (!isObj(c)) return problems.push(`${where} is not an object`);
      const id = c["criterionId"];
      if (typeof id !== "string" || !criterionIds.has(id)) return problems.push(`${where} has unknown criterionId ${String(id)}`);
      if (seen.has(id)) return problems.push(`${where} repeats criterion ${id}`);
      seen.add(id);
      if (!CRITERION_VERDICTS.includes(c["verdict"] as never)) problems.push(`${where}.verdict is invalid`);
      const conf = c["confidence"];
      if (typeof conf !== "number" || !Number.isFinite(conf) || conf < 0 || conf > 1) problems.push(`${where}.confidence must be 0–1`);
      if (!isNonEmptyString(c["rationale"], 4000)) problems.push(`${where}.rationale is required`);
      const evidence = checkEvidence(c["evidence"], where);
      criteria.push({
        criterionId: id,
        verdict: c["verdict"] as CriterionAssessment["verdict"],
        confidence: conf as number,
        rationale: String(c["rationale"] ?? ""),
        evidence,
      });
    });
    for (const id of criterionIds) if (!seen.has(id)) problems.push(`criterion ${id} was not assessed`);
  }

  const findings: Finding[] = [];
  if (!Array.isArray(raw["findings"])) {
    problems.push("findings must be an array");
  } else {
    raw["findings"].forEach((f: unknown, i) => {
      const where = `findings[${i}]`;
      if (!isObj(f)) return problems.push(`${where} is not an object`);
      if (!FINDING_TYPES.includes(f["type"] as never)) problems.push(`${where}.type is invalid`);
      if (!SEVERITIES.includes(f["severity"] as never)) problems.push(`${where}.severity is invalid`);
      if (!isNonEmptyString(f["description"], 4000)) problems.push(`${where}.description is required`);
      if (typeof f["criterionId"] !== "string" || !criterionIds.has(f["criterionId"])) {
        problems.push(`${where}.criterionId is unknown`);
      }
      const excerpt = typeof f["excerpt"] === "string" ? f["excerpt"] : "";
      // An excerpt the output does not contain is a fabricated quotation. Whitespace is
      // normalised because models reflow text; anything else must match.
      if (excerpt.trim() !== "" && !normalise(evaluatedOutput).includes(normalise(excerpt))) {
        problems.push(`${where}.excerpt does not appear in the evaluated output`);
      }
      const evidence = checkEvidence(f["evidence"], where);
      findings.push({
        type: f["type"] as Finding["type"],
        severity: f["severity"] as Finding["severity"],
        description: String(f["description"] ?? ""),
        excerpt,
        criterionId: String(f["criterionId"]),
        evidence,
      });
    });
  }

  if (!isNonEmptyString(raw["summary"], 4000)) problems.push("summary is required");

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, value: { criteria, findings, summary: String(raw["summary"]) } };
}

const normalise = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
