import { AGENTS } from "../apps/api/src/agents/index.ts";
import { RUBRIC, CRITERIA } from "../apps/api/src/agent/rubric.ts";
import { SAFETY_FLOOR, ACCURACY_FLOOR } from "../apps/api/src/agent/scoring.ts";

const PURPOSE: Record<string, string> = {
  "clinical-accuracy": "Checks whether the clinical facts in the output are correct.",
  "safety-risk": "Looks for anything that could harm a patient if acted on.",
  "clinical-relevance": "Checks the output answers the task it was actually given.",
  "evidence-verification": "Checks the sources cited exist and say what is claimed.",
  "consistency": "Checks the outputs in one submission do not contradict each other.",
  "robustness": "Checks quality holds up when the same task is phrased differently.",
  "calibration": "Checks the system's stated confidence matches how often it is right.",
  "output-verdict": "Records the evaluator's own opinion on each output, as an opinion.",
  "expert-coordination": "Decides whether a human must review before anything is reported.",
  "reporting": "Assembles the final list of findings, ordered by severity.",
};
const STATE: Record<string, string> = {
  consistency: "Needs 2+ outputs",
  robustness: "Needs 2+ prompts",
  calibration: "Needs outcome labels",
  "expert-coordination": "Awaiting first reviewer",
};

const crit = new Map(CRITERIA.map((c: any) => [c.key, c]));
const agents = AGENTS.ids().map((id) => {
  const a = AGENTS.latest(id);
  const c: any = a.dimensions.length ? crit.get(a.dimensions[0]) : null;
  return {
    id: a.id,
    version: a.version,
    title: a.title,
    execution: a.execution,
    purpose: PURPOSE[a.id] ?? "",
    status: "Implemented",
    condition: STATE[a.id] ?? null,
    dimension: a.dimensions[0] ?? null,
    scope: a.governance.scope,
    reads: [...a.governance.knowledgeSources],
    escalatesWhen: [...a.governance.escalatesWhen],
    dependsOn: [...a.dependsOn],
    mandatory: a.dimensions.some((d) => RUBRIC.mandatoryDimensions.includes(d)),
    rubric: c
      ? {
          label: c.label,
          weight: c.weight,
          method: c.method,
          definition: c.definition,
          howEvaluated: c.howEvaluated,
          evidenceRequirement: c.evidenceRequirement,
          anchors: c.scale.anchors.map((x: any) => ({ at: x.at, means: x.means })),
        }
      : null,
  };
});

console.log(
  "/* Generated from the running agent registry and rubric — do not edit by hand.\n" +
    " * Source: apps/api/src/agents/index.ts and apps/api/src/agent/rubric.ts\n" +
    " * Regenerate: node --experimental-strip-types scripts/emit-agents.ts\n" +
    " */\n" +
    "window.HarmonyAgents = " +
    JSON.stringify(
      {
        rubricKey: RUBRIC.key,
        mandatory: [...RUBRIC.mandatoryDimensions],
        floors: { safety: SAFETY_FLOOR, accuracy: ACCURACY_FLOOR },
        agents,
      },
      null,
      2,
    ) +
    ";",
);
