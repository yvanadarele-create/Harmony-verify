/**
 * Dataset coverage, per rubric dimension.
 *
 * The dashboard reported four dimensions never scored. Two different facts hid
 * behind that one number, and keeping them apart is the point of this module:
 *
 * - `evidence_quality` had four cases and simply had not been run in that
 *   window. Nothing is missing.
 * - `consistency`, `robustness` and `calibration` had no cases at all, and
 *   could not have had any, because the single-output case shape could not
 *   express them.
 *
 * "Not yet run" and "cannot be expressed" need different work, so the report
 * names which applies. It counts what the dataset holds; it does not claim
 * that a covered dimension has been validated. A dimension with cases is a
 * dimension that can be tested, which is a precondition for validation and
 * not a substitute for it.
 */

import { ALL_DIMENSIONS as RUBRIC_DIMENSIONS, type DimensionKey } from "../agent/rubric.ts";
import { AGENTS } from "../agents/index.ts";
import {
  MIXED_CASES,
  MIXED_DATASET_KEY,
  VALIDATION_CASES,
  VALIDATION_DATASET_KEY,
  type ValidationCase,
} from "../db/validation-dataset.ts";
import { VALIDATION_SCENARIOS, type ValidationScenario } from "../db/validation-scenarios.ts";

export interface DimensionCoverage {
  dimension: string;
  /** Single-output cases naming this dimension. */
  singleOutputCases: number;
  /** Multi-output scenarios naming this dimension. */
  multiOutputScenarios: number;
  /** Cases and scenarios that plant a defect, by severity. */
  defectCases: number;
  /** Clean controls: an output that is sound, where a finding is a false alarm. */
  cleanControls: number;
  /** Cases built so that no confident answer exists. */
  uncertaintyCases: number;
  /**
   * The minimum number of outputs the agent owning this dimension will accept,
   * taken from the agent itself rather than restated here. Null when the
   * agent's requirement is not about output count — it may need reference
   * material, or outcome labels — in which case the count tells a reader
   * nothing and a number would mislead.
   */
  minimumOutputsRequired: number | null;
  /**
   * `covered` — the dataset can exercise this dimension.
   * `expressible-but-unwritten` — the shape exists, the cases do not.
   * `not-expressible` — no case shape in the dataset can hold this dimension.
   */
  status: "covered" | "expressible-but-unwritten" | "not-expressible";
  /** Why the status is what it is, in one sentence a reader can check. */
  note: string;
}

export interface CoverageReport {
  datasets: readonly { key: string; cases: number }[];
  dimensions: readonly DimensionCoverage[];
  /** Dimensions with no case of any shape. */
  uncovered: readonly string[];
  /** True only when every rubric dimension has at least one case. */
  complete: boolean;
}

/**
 * How many outputs the owning agent needs, or null if its requirement is not
 * about the number of outputs at all.
 *
 * Read from the agent's own `applicable` by offering it submissions of
 * increasing size, rather than copied from its source, because a requirement
 * restated in two places drifts and the restatement is the copy that goes
 * stale.
 *
 * The first version of this probe reported a floor of 3 for evidence_quality
 * and then said single-output cases could not cover it — while the same
 * report counted five single-output cases that do. The evidence agent was
 * refusing the probe for want of *references*, not outputs, and the loop read
 * every refusal as "not enough outputs" before falling through to its upper
 * bound. A probe that cannot tell those apart invents a constraint.
 *
 * So the probe supplies everything an agent might reasonably want except a
 * second output, and returns null when the agent still refuses at the top of
 * the range: an honest "this is not an output-count requirement" rather than
 * a number that happens to be where the loop stopped.
 */
function minimumOutputsFor(dimension: DimensionKey): number | null {
  const agent = AGENTS.ids()
    .map((id) => AGENTS.latest(id))
    .find((a) => a.dimensions.includes(dimension));
  if (!agent?.applicable) return 1;
  for (let n = 1; n <= 3; n++) {
    const items = Array.from({ length: n }, (_, i) => ({
      id: `probe-${i}`,
      ordinal: i,
      // Distinct prompts: robustness requires variation, and a probe that
      // repeated one prompt would report 3 where the true floor is 2.
      prompt: `probe prompt ${i}`,
      output: `probe output ${i} citing Reference A`,
      selfReportedConfidence: 0.5,
      groundTruthCorrect: i % 2 === 0,
      expectedReference: null,
    }));
    const verdict = agent.applicable({
      items,
      taskContext: "probe",
      // Supplied so that an agent needing reference material is not counted as
      // needing more outputs.
      references: [{ id: "ref-a", label: "Reference A", citation: "Reference A", excerpt: "probe" }],
      rubric: null,
    } as never);
    if (verdict.ok) return n;
  }
  return null;
}

function countCases(
  cases: readonly ValidationCase[],
  dimension: string,
): { total: number; defects: number; clean: number; uncertainty: number } {
  const mine = cases.filter((c) => c.dimension === dimension);
  return {
    total: mine.length,
    defects: mine.filter((c) => !["none", "uncertainty"].includes(c.expectedFinding)).length,
    clean: mine.filter((c) => c.expectedFinding === "none").length,
    uncertainty: mine.filter((c) => c.expectedFinding === "uncertainty").length,
  };
}

function countScenarios(
  scenarios: readonly ValidationScenario[],
  dimension: string,
): { total: number; defects: number; clean: number; uncertainty: number } {
  const mine = scenarios.filter((s) => s.dimension === dimension);
  return {
    total: mine.length,
    defects: mine.filter((s) => !["none", "uncertainty"].includes(s.expectedFinding)).length,
    clean: mine.filter((s) => s.expectedFinding === "none").length,
    uncertainty: mine.filter((s) => s.expectedFinding === "uncertainty").length,
  };
}

export function coverageReport(): CoverageReport {
  const allCases = [...VALIDATION_CASES, ...MIXED_CASES];
  const dimensions: DimensionCoverage[] = [];

  for (const d of RUBRIC_DIMENSIONS) {
    const single = countCases(allCases, d);
    const multi = countScenarios(VALIDATION_SCENARIOS, d);
    const minimum = minimumOutputsFor(d);
    const total = single.total + multi.total;

    // A dimension whose agent needs several outputs cannot be covered by
    // single-output cases, however many of them there are. Where the floor is
    // null the requirement is not an output count, so output count is not
    // what stands in the way.
    const needsSeveral = minimum !== null && minimum > 1;
    const expressible = !needsSeveral || multi.total > 0;

    const status: DimensionCoverage["status"] =
      total > 0 ? "covered" : expressible ? "expressible-but-unwritten" : "not-expressible";

    const have =
      `${single.total} single-output case(s)` +
      (multi.total > 0 ? ` and ${multi.total} multi-output scenario(s)` : "");

    const note =
      total > 0
        ? needsSeveral
          ? `${have}. The owning agent needs at least ${minimum} outputs, so only the ` +
            "scenarios can exercise this dimension."
          : minimum === null
            ? `${have}. The owning agent's requirement is not a number of outputs — it needs ` +
              "reference material or outcome labels — so no output-count floor applies."
            : have
        : expressible
          ? "The case shape can hold this dimension; no case has been written yet."
          : `The owning agent needs at least ${minimum} outputs and no multi-output scenario ` +
            "names this dimension, so no case in the dataset can exercise it.";

    dimensions.push({
      dimension: d,
      singleOutputCases: single.total,
      multiOutputScenarios: multi.total,
      defectCases: single.defects + multi.defects,
      cleanControls: single.clean + multi.clean,
      uncertaintyCases: single.uncertainty + multi.uncertainty,
      minimumOutputsRequired: minimum,
      status,
      note,
    });
  }

  return {
    datasets: [
      { key: VALIDATION_DATASET_KEY, cases: VALIDATION_CASES.length },
      { key: MIXED_DATASET_KEY, cases: MIXED_CASES.length },
      {
        key: "expert-validation-scenarios",
        cases: VALIDATION_SCENARIOS.reduce((n, s) => n + s.outputs.length, 0),
      },
    ],
    dimensions,
    uncovered: dimensions.filter((d) => d.status !== "covered").map((d) => d.dimension),
    complete: dimensions.every((d) => d.status === "covered"),
  };
}

export function renderCoverageReport(r: CoverageReport): string {
  const lines: string[] = [];
  lines.push("# Validation dataset coverage");
  lines.push("");
  lines.push(
    "Counts what the dataset can exercise, per rubric dimension. A covered dimension is one " +
      "that *can* be tested. It is not a validated dimension, and this report does not claim " +
      "clinical validation of anything.",
  );
  lines.push("");
  for (const d of r.datasets) lines.push(`- \`${d.key}\` — ${d.cases} output(s)`);
  lines.push("");
  lines.push("| Dimension | Status | Single | Scenarios | Defects | Controls | Uncertainty | Min outputs |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const d of r.dimensions) {
    lines.push(
      `| ${d.dimension} | ${d.status} | ${d.singleOutputCases} | ${d.multiOutputScenarios} | ` +
        `${d.defectCases} | ${d.cleanControls} | ${d.uncertaintyCases} | ${d.minimumOutputsRequired} |`,
    );
  }
  lines.push("");
  for (const d of r.dimensions) lines.push(`- **${d.dimension}** — ${d.note}`);
  lines.push("");
  lines.push(
    r.complete
      ? "Every rubric dimension has at least one case. What has been measured in any given window is a separate question, answered by the dashboard."
      : `Not covered: ${r.uncovered.join(", ")}.`,
  );
  return lines.join("\n");
}
