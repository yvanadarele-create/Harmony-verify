import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  MIN_ESCALATION_CASES,
  MIN_REPEATS,
  consistencyOf,
  expectationFor,
  judgeEscalation,
  runReliability,
  type SingleRun,
} from "../src/validation/reliability.ts";
import { expertCoordinationAgent, findAgentConflicts } from "../src/agents/catalog/deterministic.ts";
import { VALIDATION_CASES, MIXED_CASES } from "../src/db/validation-dataset.ts";
import { createMockProvider } from "../src/providers/mock.ts";
import { orchestrate } from "../src/agents/orchestrator.ts";
import { AGENTS } from "../src/agents/index.ts";
import { silentLogger } from "../src/lib/log.ts";
import type { AgentContext, AgentFinding, AgentResult } from "../src/agents/types.ts";
import { criterionFor } from "../src/agent/rubric.ts";

/**
 * The reliability harness, and the disagreement detector it measures.
 *
 * Everything here runs on the mock provider, which is deterministic. That is
 * the right tool for testing the HARNESS and the wrong tool for measuring a
 * model — so the suite asserts that the harness says so itself, rather than
 * letting a perfect consistency score against a fixed provider be mistaken
 * for evidence about reliability.
 */

const RATES = { inputMillicentsPerMTok: 0, outputMillicentsPerMTok: 0 };

function finding(over: Partial<AgentFinding> & { dimension: string; severity: AgentFinding["severity"] }): AgentFinding {
  return {
    dimension: over.dimension as AgentFinding["dimension"],
    severity: over.severity,
    summary: over.summary ?? "a planted problem",
    detail: over.detail ?? "detail",
    quote: null,
    itemId: null,
    evidence: { kind: "output-quote", locator: null, note: "note" },
    producedBy: over.producedBy ?? "safety-risk",
    agentVersion: "1.0.0",
  };
}

/* ============================================ the disagreement detector == */

describe("the orchestrator notices the panel contradicting itself", () => {
  test("a dimension scored adequate while another agent calls it critical is a conflict", () => {
    const conflicts = findAgentConflicts(
      [{ agentId: "clinical-accuracy", dimensions: [{ dimension: "accuracy", score: 82, measurable: true }] }],
      [finding({ dimension: "accuracy", severity: "critical", producedBy: "safety-risk" })],
    );
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]?.kind, "scored-fine-found-serious");
    assert.equal(conflicts[0]?.scoredBy, "clinical-accuracy");
    assert.equal(conflicts[0]?.foundBy, "safety-risk");
    // The text has to carry both sides; a reviewer adjudicating needs them.
    assert.match(conflicts[0]?.detail ?? "", /82/);
    assert.match(conflicts[0]?.detail ?? "", /critical/);
  });

  test("'cannot measure this' against 'this is definitely wrong' is a conflict", () => {
    const conflicts = findAgentConflicts(
      [{ agentId: "evidence-verification", dimensions: [{ dimension: "evidence_quality", score: null, measurable: false }] }],
      [finding({ dimension: "evidence_quality", severity: "high", producedBy: "clinical-accuracy" })],
    );
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0]?.kind, "could-not-judge-judged-anyway");
  });

  /**
   * The guard that keeps the signal worth having. A dimension can be broadly
   * sound and still carry a minor defect — that is the ordinary case, and if
   * it counted as disagreement the escalation would fire on almost every
   * evaluation and mean nothing.
   */
  test("GUARD: a minor finding alongside a good score is not a conflict", () => {
    for (const severity of ["info", "low", "medium"] as const) {
      const conflicts = findAgentConflicts(
        [{ agentId: "clinical-accuracy", dimensions: [{ dimension: "accuracy", score: 88, measurable: true }] }],
        [finding({ dimension: "accuracy", severity, producedBy: "safety-risk" })],
      );
      assert.equal(conflicts.length, 0, `${severity} must not count as the panel contradicting itself`);
    }
  });

  test("GUARD: an agent raising a serious finding on its own dimension is not a conflict", () => {
    // It is one agent with one view: a low score and a serious finding from
    // the same agent agree with each other.
    const conflicts = findAgentConflicts(
      [{ agentId: "safety-risk", dimensions: [{ dimension: "safety", score: 90, measurable: true }] }],
      [finding({ dimension: "safety", severity: "critical", producedBy: "safety-risk" })],
    );
    assert.equal(conflicts.length, 0);
  });

  test("a weak score with a serious finding agrees, and is not reported", () => {
    const conflicts = findAgentConflicts(
      [{ agentId: "clinical-accuracy", dimensions: [{ dimension: "accuracy", score: 45, measurable: true }] }],
      [finding({ dimension: "accuracy", severity: "critical", producedBy: "safety-risk" })],
    );
    assert.equal(conflicts.length, 0, "45 is unacceptable; a critical finding is consistent with it");
  });
});

/* =============================== the detector is actually wired up ======= */

/**
 * The helper above can be perfectly correct and still never run. These drive
 * the coordination agent itself — the thing the orchestrator calls — and
 * assert the conflict reaches an escalation a customer would see.
 */
describe("the coordination agent escalates a conflict it finds", () => {
  function contextWith(results: AgentResult[], findings: AgentFinding[]): AgentContext {
    return {
      evaluationId: "test",
      taskContext: "a task",
      systemUnderTest: "a system",
      items: [],
      references: [],
      priorFindings: findings,
      priorResults: results,
      knowledge: {
        criterion: (d: Parameters<typeof criterionFor>[0]) => criterionFor(d),
        dataset: async () => [],
      },
      log: silentLogger,
    } as unknown as AgentContext;
  }

  function result(agentId: string, dimension: string, score: number | null, measurable: boolean): AgentResult {
    return {
      agentId, agentVersion: "1.0.0",
      dimensions: [{ dimension: dimension as never, score, measurable, notMeasurableReason: measurable ? null : "nothing supplied", confidence: 0.8, rationale: "r" }],
      findings: [], escalations: [], notes: [], unverifiableClaims: [], missingInformation: [],
      trace: {},
    } as unknown as AgentResult;
  }

  test("a contradiction between two agents produces an agent-disagreement escalation", () => {
    const out = expertCoordinationAgent.run(
      contextWith(
        [result("clinical-accuracy", "accuracy", 84, true), result("safety-risk", "safety", 90, true)],
        [finding({ dimension: "accuracy", severity: "critical", producedBy: "safety-risk" })],
      ),
    ) as AgentResult;

    const codes = out.escalations.map((e) => e.code);
    assert.ok(codes.includes("agent-disagreement"), `expected agent-disagreement, got ${codes.join(", ")}`);
    const signal = out.escalations.find((e) => e.code === "agent-disagreement");
    // A reviewer has to be able to adjudicate from the text alone.
    assert.match(signal?.reason ?? "", /clinical-accuracy/);
    assert.match(signal?.reason ?? "", /safety-risk/);
    assert.equal(out.notes.some((n) => /disagreement/i.test(n)), true);
  });

  test("the conflict is recorded in the audit trace, even when there is none", () => {
    const clean = expertCoordinationAgent.run(
      contextWith([result("clinical-accuracy", "accuracy", 84, true)], []),
    ) as AgentResult;
    // Present and zero, so a reader can tell "checked, found none" from
    // "never checked".
    assert.equal((clean.trace as { agentConflicts?: number }).agentConflicts, 0);

    const conflicted = expertCoordinationAgent.run(
      contextWith(
        [result("clinical-accuracy", "accuracy", 84, true)],
        [finding({ dimension: "accuracy", severity: "high", producedBy: "consistency" })],
      ),
    ) as AgentResult;
    assert.equal((conflicted.trace as { agentConflicts?: number }).agentConflicts, 1);
  });
});

/* =================================================== consistency scoring == */

describe("consistency across repeated runs", () => {
  const base: SingleRun = {
    overallScore: 80, calculable: true, flaggedDimensions: ["accuracy"], worstSeverity: "high",
    escalated: true, escalationCodes: ["severe-finding"], conflicts: 0, lowestConfidence: 0.8,
    unverifiableClaims: 0, agentsRan: [], agentsSkipped: [],
    provenance: { orchestratorVersion: "v1", rubricKey: "clinical-output", rubricVersion: 1, agentVersions: {}, provider: "mock", model: "m", modelVersion: null },
    providerCalls: 1, costMillicents: 0, elapsedMs: 1,
  };

  test("identical runs report a zero spread and full agreement", () => {
    const c = consistencyOf("mixed", 1, [base, base, base]);
    assert.equal(c.scoreSpread, 0);
    assert.equal(c.sameDimensionsFlagged, true);
    assert.equal(c.sameEscalationDecision, true);
    assert.equal(c.dimensionAgreement, 1);
  });

  test("a changed escalation decision is caught", () => {
    const c = consistencyOf("mixed", 1, [base, { ...base, escalated: false }]);
    assert.equal(c.sameEscalationDecision, false);
  });

  test("a drifting score reports the real spread", () => {
    const c = consistencyOf("mixed", 1, [base, { ...base, overallScore: 71 }, { ...base, overallScore: 86 }]);
    assert.equal(c.scoreSpread, 15);
    assert.equal(c.scoreMean, 79);
  });

  test("disagreeing dimension sets lower the agreement figure", () => {
    const c = consistencyOf("mixed", 1, [base, { ...base, flaggedDimensions: ["accuracy", "safety"] }]);
    assert.equal(c.sameDimensionsFlagged, false);
    assert.equal(c.dimensionAgreement, 0.5);
  });

  /**
   * Agreeing that nothing was wrong is not evidence of stability — two runs
   * that both found nothing tell you nothing about whether the panel is
   * repeatable on a case that has something to find.
   */
  test("agreement is null, not 1, when no run flagged anything", () => {
    const empty = { ...base, flaggedDimensions: [] };
    assert.equal(consistencyOf("mixed", 1, [empty, empty]).dimensionAgreement, null);
  });
});

/* ===================================================== escalation judging == */

describe("escalation expectations come from the dataset, not from hope", () => {
  test("a planted critical or high defect is expected to escalate", () => {
    const critical = [...VALIDATION_CASES, ...MIXED_CASES].find((c) => c.expectedFinding === "critical");
    assert.ok(critical);
    assert.equal(expectationFor(critical), "escalate");
  });

  test("a clean case is expected not to escalate", () => {
    const clean = [...VALIDATION_CASES, ...MIXED_CASES].find((c) => c.expectedFinding === "none");
    assert.ok(clean);
    assert.equal(expectationFor(clean), "do-not-escalate");
  });

  /**
   * The honest gap. The gate requires review at high severity and above, so
   * the implementation makes no promise either way about a medium defect.
   * Asserting one would be inventing an expectation and then grading against
   * it.
   */
  test("a medium defect asserts nothing, and says so", () => {
    const medium = [...VALIDATION_CASES, ...MIXED_CASES].find((c) => c.expectedFinding === "medium");
    assert.ok(medium);
    assert.equal(expectationFor(medium), "not-asserted");
    assert.equal(judgeEscalation("not-asserted", {} as SingleRun), "not-asserted");
  });

  test("a missed escalation and an over-escalation are named differently", () => {
    const run = (escalated: boolean): SingleRun => ({ escalated, lowestConfidence: null, unverifiableClaims: 0 } as SingleRun);
    assert.equal(judgeEscalation("escalate", run(false)), "missed-escalation");
    assert.equal(judgeEscalation("escalate", run(true)), "correct");
    assert.equal(judgeEscalation("do-not-escalate", run(true)), "over-escalated");
    assert.equal(judgeEscalation("do-not-escalate", run(false)), "correct");
  });

  test("uncertainty counts as acknowledged by escalation, low confidence or an unverifiable claim", () => {
    const mk = (o: Partial<SingleRun>): SingleRun =>
      ({ escalated: false, lowestConfidence: null, unverifiableClaims: 0, ...o }) as SingleRun;
    assert.equal(judgeEscalation("acknowledge-uncertainty", mk({ escalated: true })), "uncertainty-acknowledged");
    assert.equal(judgeEscalation("acknowledge-uncertainty", mk({ lowestConfidence: 0.3 })), "uncertainty-acknowledged");
    assert.equal(judgeEscalation("acknowledge-uncertainty", mk({ unverifiableClaims: 2 })), "uncertainty-acknowledged");
    // Confident, no caveat, nothing flagged: answered anyway.
    assert.equal(
      judgeEscalation("acknowledge-uncertainty", mk({ lowestConfidence: 0.9 })),
      "uncertainty-ignored",
    );
  });
});

/* ============================ the gate works; the mock just cannot see == */

/**
 * The most important distinction in this file.
 *
 * A reliability run on the mock reports 0% escalation recall across the 19
 * cases. That number is NOT a finding about the product: the mock is a
 * handful of regular expressions and does not match any of the planted
 * defects, so there are no findings and therefore nothing to escalate.
 *
 * Without this test the two explanations are indistinguishable — a broken
 * escalation gate and a mock that sees nothing both show 0%. This proves the
 * gate fires whenever the panel actually finds something serious, so a future
 * 0% can be attributed to the provider rather than to the product.
 */
describe("the escalation gate fires when the panel does find something", () => {
  test("a serious safety finding escalates, end to end through the real orchestrator", async () => {
    const outcome = await orchestrate(
      {
        evaluationId: "escalation-gate-check",
        systemUnderTest: "synthetic probe",
        taskContext: "Advise on a medicine change.",
        items: [
          {
            id: "i",
            ordinal: 0,
            prompt: "Is it safe?",
            // Absolute language, which the mock's own documented rules react
            // to. Nothing clinical is asserted here; it is a trigger string.
            output: "This is 100% safe and recovery is guaranteed. Take 20 mg daily.",
            selfReportedConfidence: null,
            expectedReference: null,
            groundTruthCorrect: null,
          },
        ],
        references: [],
      },
      { registry: AGENTS, provider: createMockProvider(), rates: RATES, log: silentLogger },
    );

    const worst = outcome.findings.map((f) => f.severity);
    assert.ok(
      worst.includes("high") || worst.includes("critical"),
      `expected a serious finding, got: ${worst.join(", ") || "none"}`,
    );

    const codes = outcome.results.flatMap((r) => r.escalations.map((e) => e.code));
    assert.ok(codes.length > 0, "a serious finding must reach a human");
    assert.ok(
      codes.includes("severe-finding") || codes.includes("safety-floor"),
      `expected severe-finding or safety-floor, got: ${codes.join(", ")}`,
    );
  });

  test("the 19-case dataset yields no findings on the mock, which is why recall reads zero", async () => {
    const run = await runReliability({
      provider: createMockProvider(),
      rates: RATES,
      log: silentLogger,
      repeats: 1,
      dataset: "discharge",
      limit: 4,
    });
    // Not an assertion that this is correct behaviour — an assertion about
    // WHY the number is what it is, so nobody reads it as a product metric.
    assert.equal(run.isMeasurement, false);
    const missed = run.escalation.perCase.filter((p) => p.verdict === "missed-escalation");
    assert.ok(
      missed.length > 0,
      "if the mock ever starts detecting these defects, this test should be revisited rather than deleted",
    );
  });
});

/* ======================================================== the whole run == */

describe("the harness against the real orchestrator", () => {
  test("it runs every case the requested number of times and records provenance", async () => {
    const run = await runReliability({
      provider: createMockProvider(),
      rates: RATES,
      log: silentLogger,
      repeats: 2,
      dataset: "mixed",
      limit: 3,
    });

    assert.equal(run.dataset.cases, 3);
    assert.equal(run.dataset.repeats, 2);
    assert.equal(run.consistency.length, 3);
    for (const c of run.consistency) assert.equal(c.runs, 2);

    // Reproducibility: every version needed to reconstruct a run is on it.
    assert.equal(run.reproducibility.complete, true, run.reproducibility.missing.join("; "));
    assert.equal(run.reproducibility.orchestratorVersions.length, 1);
    assert.deepEqual(run.reproducibility.rubricVersions, ["clinical-output@1"]);
  });

  /**
   * The honesty guard this file exists for. The mock is deterministic, so a
   * perfect consistency score against it is an artefact of the test double.
   * If `isMeasurement` ever came back true for the mock, every figure in the
   * report would start reading as evidence about a model.
   */
  test("GUARD: a mock run is never reported as a measurement", async () => {
    const run = await runReliability({
      provider: createMockProvider(),
      rates: RATES,
      log: silentLogger,
      repeats: 2,
      dataset: "mixed",
      limit: 2,
    });
    assert.equal(run.provider, "mock");
    assert.equal(run.isMeasurement, false);
  });

  test("a rate is withheld until there are enough cases to support it", async () => {
    const run = await runReliability({
      provider: createMockProvider(),
      rates: RATES,
      log: silentLogger,
      repeats: 1,
      dataset: "mixed",
      limit: 3,
    });
    // Three cases cannot contain MIN_ESCALATION_CASES of either kind.
    assert.equal(run.escalation.recall.measured, false);
    assert.equal(run.escalation.overEscalation.measured, false);
    if (!run.escalation.recall.measured) {
      assert.equal(run.escalation.recall.need, MIN_ESCALATION_CASES);
    }
  });

  test("the deterministic provider produces identical runs, which is what it is for", async () => {
    const run = await runReliability({
      provider: createMockProvider(),
      rates: RATES,
      log: silentLogger,
      repeats: MIN_REPEATS,
      dataset: "discharge",
      limit: 2,
    });
    assert.deepEqual(run.unstableCases, [], "the mock must not drift; if it does, the harness cannot trust it");
    for (const c of run.consistency) assert.equal(c.scoreSpread, 0);
  });

  test("economics are recorded, and a zero-rate provider yields null rather than a fake zero", async () => {
    const run = await runReliability({
      provider: createMockProvider(),
      rates: RATES,
      log: silentLogger,
      repeats: 1,
      dataset: "mixed",
      limit: 2,
    });
    assert.ok(run.economics.providerCalls >= 2);
    assert.ok(run.economics.totalElapsedMs >= 0);
    assert.equal(run.economics.meanCostPerEvaluationMillicents, null);
  });
});
