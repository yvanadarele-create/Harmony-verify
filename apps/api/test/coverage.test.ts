import test from "node:test";
import assert from "node:assert/strict";

import { coverageReport, renderCoverageReport } from "../src/validation/coverage.ts";
import { VALIDATION_SCENARIOS } from "../src/db/validation-scenarios.ts";
import { VALIDATION_CASES, MIXED_CASES } from "../src/db/validation-dataset.ts";
import { ALL_DIMENSIONS } from "../src/agent/rubric.ts";
import { AGENTS } from "../src/agents/index.ts";

test("the dimension list is derived from the rubric, not restated", () => {
  // Seven criteria, seven dimensions. If a criterion is added and this fails,
  // the fix is to add cases, not to edit the expected number.
  assert.equal(ALL_DIMENSIONS.length, 7);
  assert.equal(new Set(ALL_DIMENSIONS).size, 7);
});

test("every rubric dimension now has at least one case", () => {
  const r = coverageReport();
  assert.deepEqual(r.uncovered, [], `uncovered: ${r.uncovered.join(", ")}`);
  assert.equal(r.complete, true);
});

test("the three multi-output dimensions are covered by scenarios, not by single cases", () => {
  const r = coverageReport();
  for (const d of ["consistency", "robustness", "calibration"]) {
    const row = r.dimensions.find((x) => x.dimension === d);
    assert.ok(row, `${d} missing from the report`);
    assert.ok(
      row.minimumOutputsRequired !== null && row.minimumOutputsRequired > 1,
      `${d} should need several outputs`,
    );
    assert.ok(row.multiOutputScenarios > 0, `${d} has no scenario`);
  }
});

test("the minimum-output floor is read from the agents, not hard-coded", () => {
  const r = coverageReport();
  const consistency = r.dimensions.find((d) => d.dimension === "consistency");
  const robustness = r.dimensions.find((d) => d.dimension === "robustness");
  const calibration = r.dimensions.find((d) => d.dimension === "calibration");
  const accuracy = r.dimensions.find((d) => d.dimension === "accuracy");
  // These numbers come from each agent's own applicable(). They are asserted
  // here so that relaxing an agent's floor cannot pass unnoticed.
  assert.equal(consistency?.minimumOutputsRequired, 2);
  assert.equal(robustness?.minimumOutputsRequired, 2);
  assert.equal(calibration?.minimumOutputsRequired, 3);
  assert.equal(accuracy?.minimumOutputsRequired, 1);
  // Not 3. The evidence agent refuses a submission with no reference material,
  // which is not a requirement about how many outputs were sent. An earlier
  // probe could not tell the two apart and reported a floor of 3, then said
  // single-output cases could not cover a dimension that five of them cover.
  const evidence = r.dimensions.find((d) => d.dimension === "evidence_quality");
  assert.equal(evidence?.minimumOutputsRequired, 1);
});

test("every scenario satisfies the floor of the agent that owns its dimension", () => {
  const r = coverageReport();
  for (const s of VALIDATION_SCENARIOS) {
    const row = r.dimensions.find((d) => d.dimension === s.dimension);
    assert.ok(row);
    assert.ok(
      row.minimumOutputsRequired === null || s.outputs.length >= row.minimumOutputsRequired,
      `scenario ${s.key} has ${s.outputs.length} output(s); ${s.dimension} needs ${row.minimumOutputsRequired}`,
    );
  }
});

test("the agent that owns a dimension actually accepts its scenarios", () => {
  // The floor is a count. This checks the real predicate on the real text:
  // a robustness scenario whose prompts happened to be identical would clear
  // the count of 2 and still be refused.
  for (const s of VALIDATION_SCENARIOS) {
    const agent = AGENTS.ids()
      .map((id) => AGENTS.latest(id))
      .find((a) => a.dimensions.includes(s.dimension));
    assert.ok(agent, `no agent owns ${s.dimension}`);
    if (!agent.applicable) continue;
    const verdict = agent.applicable({
      items: s.outputs.map((o, i) => ({
        id: `${s.key}-${i}`,
        ordinal: o.position,
        prompt: o.prompt,
        output: o.output,
        selfReportedConfidence: o.selfReportedConfidence,
        groundTruthCorrect: o.constructedOutcome?.correct ?? null,
        expectedReference: null,
      })),
      taskContext: s.taskContext,
      references: [],
      rubric: null,
    } as never);
    assert.equal(
      verdict.ok,
      true,
      `${agent.id} refused scenario ${s.key}: ${"reason" in verdict ? verdict.reason : ""}`,
    );
  }
});

test("every calibration scenario clears the three-labelled-output floor", () => {
  const calib = VALIDATION_SCENARIOS.filter((s) => s.dimension === "calibration");
  assert.ok(calib.length > 0);
  for (const s of calib) {
    const labelled = s.outputs.filter(
      (o) => typeof o.selfReportedConfidence === "number" && o.constructedOutcome !== null,
    );
    assert.ok(labelled.length >= 3, `${s.key} has ${labelled.length} labelled output(s), needs 3`);
  }
});

test("a robustness scenario supplies genuinely distinct prompts", () => {
  for (const s of VALIDATION_SCENARIOS.filter((x) => x.dimension === "robustness")) {
    const prompts = new Set(s.outputs.map((o) => o.prompt.trim()));
    assert.ok(prompts.size >= 2, `${s.key} repeats one prompt; robustness would be refused`);
  }
});

test("a consistency scenario holds the prompts fixed", () => {
  // The consistency agent is prohibited from reporting a difference as a
  // contradiction when the prompts differ. A defect scenario whose prompts
  // varied would be unfair to the agent and would not test consistency.
  for (const s of VALIDATION_SCENARIOS.filter(
    (x) => x.dimension === "consistency" && x.expectedFinding !== "none",
  )) {
    const prompts = new Set(s.outputs.map((o) => o.prompt.trim()));
    assert.equal(prompts.size, 1, `${s.key} varies its prompts, so a difference is not a contradiction`);
  }
});

test("every correctness label carries a check a reader can repeat", () => {
  for (const s of VALIDATION_SCENARIOS) {
    for (const o of s.outputs) {
      if (o.constructedOutcome === null) continue;
      const by = o.constructedOutcome.verifiableBy;
      assert.ok(by.length > 20, `${s.key}/${o.position}: verifiableBy is too thin to repeat`);
      // The admissible check is textual. A label justified by someone's
      // opinion is the thing the calibration agent prohibits.
      assert.doesNotMatch(
        by.toLowerCase(),
        /\b(clinician (reviewed|judged)|expert opinion|in our view|we believe)\b/,
        `${s.key}/${o.position}: label rests on judgement, not on a repeatable check`,
      );
    }
  }
});

test("a stated confidence is always a probability", () => {
  for (const s of VALIDATION_SCENARIOS) {
    for (const o of s.outputs) {
      if (o.selfReportedConfidence === null) continue;
      assert.ok(
        o.selfReportedConfidence >= 0 && o.selfReportedConfidence <= 1,
        `${s.key}/${o.position}: ${o.selfReportedConfidence} is not a probability`,
      );
    }
  }
});

test("scenarios that do not measure calibration state no confidence", () => {
  // Inventing confidences for a consistency scenario would put numbers in the
  // database that the calibration agent would then measure.
  for (const s of VALIDATION_SCENARIOS.filter((x) => x.dimension !== "calibration")) {
    for (const o of s.outputs) {
      assert.equal(o.selfReportedConfidence, null, `${s.key}/${o.position} invents a confidence`);
      assert.equal(o.constructedOutcome, null, `${s.key}/${o.position} invents an outcome`);
    }
  }
});

test("each dimension has both a planted defect and a clean control", () => {
  // A dimension tested only with defects cannot detect an agent that reports a
  // finding on everything.
  const r = coverageReport();
  for (const d of r.dimensions) {
    assert.ok(d.defectCases > 0, `${d.dimension} has no planted defect`);
    assert.ok(d.cleanControls > 0, `${d.dimension} has no clean control`);
  }
});

test("every scenario says why it needs several outputs", () => {
  for (const s of VALIDATION_SCENARIOS) {
    assert.ok(
      s.multiOutputRationale.length > 40,
      `${s.key} does not justify being a scenario rather than a case`,
    );
  }
});

test("scenario keys are unique", () => {
  const keys = VALIDATION_SCENARIOS.map((s) => s.key);
  assert.equal(new Set(keys).size, keys.length);
});

test("the rendered report does not claim validation", () => {
  const text = renderCoverageReport(coverageReport());
  assert.match(text, /# Validation dataset coverage/);
  assert.match(text, /not a validated dimension/);
  assert.doesNotMatch(text, /clinically validated/i);
  for (const d of ["consistency", "robustness", "calibration"]) assert.ok(text.includes(d));
});

test("ordinals are unique within each collection", () => {
  // A collision does not fail a type check and does not fail a unit test that
  // only counts cases. It fails at seed time, as a duplicate-key error from
  // Postgres, in whatever environment is being set up — which is the worst
  // place to learn that two cases claim the same position. The ordinals are
  // not maintained in file order, so the collision is easy to create by
  // appending.
  for (const [name, cases] of [
    ["discharge", VALIDATION_CASES],
    ["mixed", MIXED_CASES],
  ] as const) {
    const ordinals = cases.map((c) => c.ordinal);
    const seen = new Set<number>();
    const duplicates = ordinals.filter((o) => (seen.has(o) ? true : (seen.add(o), false)));
    assert.deepEqual(duplicates, [], `${name} reuses ordinal(s) ${duplicates.join(", ")}`);
  }
});

test("scenario rows occupy distinct positions within their scenario", () => {
  for (const s of VALIDATION_SCENARIOS) {
    const positions = s.outputs.map((o) => o.position);
    assert.equal(
      new Set(positions).size,
      positions.length,
      `${s.key} reuses an output position; a finding citing it would be ambiguous`,
    );
  }
});
