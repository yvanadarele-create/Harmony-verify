import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  ATTRIBUTION_BY_PROMPT_SHARE,
  ATTRIBUTION_EQUAL,
  CostAttributionInvalid,
  assertNoDoubleCounting,
  attributeSharedCall,
  executionModeFor,
  type AgentShare,
  type SharedCall,
} from "../src/agents/cost.ts";

/**
 * Per-agent cost attribution.
 *
 * The orchestrator composes every model-judgment agent into one provider
 * call, so a per-agent money figure is an attribution of a shared bill. The
 * tests below are mostly guards against the ways that attribution could
 * quietly become a lie: by double-counting, by calling itself a
 * measurement, or by recording mock runs as cheap real inference.
 */

const CALL: SharedCall = {
  provider: "anthropic",
  billing: "billable",
  model: "claude-haiku-5-5",
  modelVersion: "v1",
  inputTokens: 1000,
  outputTokens: 400,
  cachedTokens: null,
  costMillicents: 1000,
  pricingVersion: "model_profiles:anthropic/claude-haiku-5-5",
};

const MOCK_CALL: SharedCall = {
  ...CALL,
  provider: "mock",
  billing: "simulated",
  model: "mock-deterministic-v1",
  costMillicents: 0,
};

/**
 * A simulated provider wearing a vendor's name.
 *
 * Not a hypothetical: the spend-limit tests in remediation.test.ts use a mock
 * called "anthropic" so that cost accrues without anyone paying for it. Under
 * the first version of executionModeFor, which compared the name against
 * "mock", every row those tests wrote claimed a real model had been consulted
 * — and a dashboard reading them would stop reporting live-provider
 * evaluation as pending.
 */
const DISGUISED_MOCK: SharedCall = { ...CALL, provider: "anthropic", billing: "simulated" };

function agent(over: Partial<AgentShare> & { agentId: string }): AgentShare {
  return {
    agentVersion: "1.0.0",
    kind: "model-judgment",
    promptChars: 100,
    outcome: "ok",
    skippedReason: null,
    durationMs: 10,
    retries: 0,
    ...over,
  };
}

/* ======================================================= execution mode = */

describe("execution mode records what ran, not what was configured", () => {
  const billable = (name: string) => ({ name, billing: "billable" as const });
  const simulated = (name: string) => ({ name, billing: "simulated" as const });

  test("a deterministic agent is deterministic whatever the provider", () => {
    assert.equal(executionModeFor(billable("anthropic"), "deterministic"), "deterministic");
    assert.equal(executionModeFor(simulated("mock"), "deterministic"), "deterministic");
  });

  test("a model agent on a billable provider is real_provider", () => {
    assert.equal(executionModeFor(billable("anthropic"), "model-judgment"), "real_provider");
    assert.equal(executionModeFor(billable("openai"), "model-judgment"), "real_provider");
  });

  test("a simulated provider is mock however it is named", () => {
    // The regression. An earlier version read the mode off the name, so a
    // mock called "anthropic" was recorded as a real provider call and the
    // dashboard stopped saying that live-provider evaluation was pending.
    // Whether a vendor was actually paid is not something a string can
    // settle, so the provider has to declare it.
    assert.equal(executionModeFor(simulated("mock"), "model-judgment"), "mock");
    assert.equal(executionModeFor(simulated("anthropic"), "model-judgment"), "mock");
    assert.equal(executionModeFor(simulated("openai"), "model-judgment"), "mock");
  });

  test("a disguised mock is attributed no cost at all", () => {
    // The mode is only half of it. If the call were still treated as real,
    // the mock's token counts would be divided into per-agent money figures.
    const records = attributeSharedCall(
      [agent({ agentId: "clinical-accuracy" }), agent({ agentId: "safety-risk" })],
      DISGUISED_MOCK,
    );
    for (const r of records) {
      assert.equal(r.executionMode, "mock", `${r.agentId} claims ${r.executionMode}`);
      assert.equal(r.costBasis, "not-applicable");
      assert.equal(r.costMillicents, null, `${r.agentId} was attributed a cost`);
    }
  });
});

/* ========================================================== attribution = */

describe("a shared call is divided by prompt share", () => {
  test("shares follow the characters each agent contributed", () => {
    const records = attributeSharedCall(
      [agent({ agentId: "a", promptChars: 300 }), agent({ agentId: "b", promptChars: 100 })],
      CALL,
    );
    const a = records.find((r) => r.agentId === "a");
    const b = records.find((r) => r.agentId === "b");
    assert.equal(a?.attributedShare, 0.75);
    assert.equal(b?.attributedShare, 0.25);
    assert.equal(a?.costMillicents, 750);
    assert.equal(b?.costMillicents, 250);
    assert.equal(a?.attributionMethod, ATTRIBUTION_BY_PROMPT_SHARE);
  });

  test("tokens are apportioned by the same share as the money", () => {
    const records = attributeSharedCall(
      [agent({ agentId: "a", promptChars: 300 }), agent({ agentId: "b", promptChars: 100 })],
      CALL,
    );
    const a = records.find((r) => r.agentId === "a");
    // 75% of 1000 in, 75% of 400 out. Tokens and cost must not tell
    // different stories about the same row.
    assert.equal(a?.inputTokens, 750);
    assert.equal(a?.outputTokens, 300);
  });

  test("with no prompt sizes recorded it falls back to an equal share, and says so", () => {
    const records = attributeSharedCall(
      [agent({ agentId: "a", promptChars: 0 }), agent({ agentId: "b", promptChars: 0 })],
      CALL,
    );
    assert.equal(records[0]?.attributedShare, 0.5);
    assert.equal(records[0]?.attributionMethod, ATTRIBUTION_EQUAL);
  });

  /**
   * The central guard. If shares do not sum to 1 then the per-agent costs
   * either exceed the bill or fall short of it, and every figure built on
   * them is wrong in a way nobody would notice.
   */
  test("GUARD: shares across one call always sum to 1", () => {
    for (const n of [1, 2, 3, 7, 10]) {
      const agents = Array.from({ length: n }, (_, i) =>
        agent({ agentId: `a${String(i)}`, promptChars: 10 + i * 37 }),
      );
      const records = attributeSharedCall(agents, CALL);
      const total = records.reduce((acc, r) => acc + (r.attributedShare ?? 0), 0);
      assert.ok(Math.abs(total - 1) < 0.001, `${String(n)} agents summed to ${String(total)}`);
    }
  });

  test("GUARD: attributed cost reconciles with the bill", () => {
    const agents = Array.from({ length: 7 }, (_, i) => agent({ agentId: `a${String(i)}`, promptChars: 13 + i * 29 }));
    const records = attributeSharedCall(agents, CALL);
    const attributed = records.reduce((n, r) => n + (r.costMillicents ?? 0), 0);
    // Rounding to whole millicents across seven agents can drift by at most six.
    assert.ok(Math.abs(attributed - 1000) <= 7, `attributed ${String(attributed)} against a 1000 bill`);
  });

  test("the double-counting check rejects shares that do not sum to 1", () => {
    assert.throws(
      () =>
        assertNoDoubleCounting(
          [
            { attributedShare: 0.8, costMillicents: 800 } as never,
            { attributedShare: 0.8, costMillicents: 800 } as never,
          ],
          CALL,
        ),
      CostAttributionInvalid,
    );
  });

  test("never claims 'measured' for a shared call", () => {
    const records = attributeSharedCall([agent({ agentId: "a" }), agent({ agentId: "b" })], CALL);
    for (const r of records) {
      assert.notEqual(r.costBasis, "measured", `${r.agentId} claimed a measurement of a shared call`);
    }
  });

  test("a call with no reported cost is 'unknown', not zero", () => {
    const records = attributeSharedCall([agent({ agentId: "a" })], { ...CALL, costMillicents: null });
    assert.equal(records[0]?.costBasis, "unknown");
    assert.equal(records[0]?.costMillicents, null);
  });
});

/* ===================================================== who pays nothing = */

describe("work that cost no provider money records none", () => {
  /**
   * The specific failure this prevents: a zero would average into a
   * cost-per-evaluation figure as though a real call had been made cheaply.
   */
  test("GUARD: a mock run records no cost at all, not a zero", () => {
    const records = attributeSharedCall([agent({ agentId: "a" }), agent({ agentId: "b" })], MOCK_CALL);
    for (const r of records) {
      assert.equal(r.executionMode, "mock");
      assert.equal(r.costBasis, "not-applicable");
      assert.equal(r.costMillicents, null, "a mock execution must not record 0 as a cost");
      assert.equal(r.inputTokens, null);
    }
  });

  test("a deterministic agent takes no share of a real call", () => {
    const records = attributeSharedCall(
      [agent({ agentId: "model-one" }), agent({ agentId: "reporting", kind: "deterministic", promptChars: 0 })],
      CALL,
    );
    const det = records.find((r) => r.agentId === "reporting");
    assert.equal(det?.costBasis, "not-applicable");
    assert.equal(det?.costMillicents, null);
    assert.equal(det?.executionMode, "deterministic");
    // And the model agent still carries the whole bill.
    assert.equal(records.find((r) => r.agentId === "model-one")?.attributedShare, 1);
  });

  test("a skipped agent is recorded with its reason and no cost", () => {
    const records = attributeSharedCall(
      [
        agent({ agentId: "ran" }),
        agent({ agentId: "skipped", outcome: "skipped", skippedReason: "no references supplied" }),
      ],
      CALL,
    );
    const s = records.find((r) => r.agentId === "skipped");
    assert.equal(s?.outcome, "skipped");
    assert.equal(s?.skippedReason, "no references supplied");
    assert.equal(s?.costMillicents, null);
    // The agent that did run carries the whole bill, not half of it.
    assert.equal(records.find((r) => r.agentId === "ran")?.attributedShare, 1);
  });

  test("every agent in the plan gets a row, including the ones that did not run", () => {
    const records = attributeSharedCall(
      [agent({ agentId: "a" }), agent({ agentId: "b", outcome: "skipped", skippedReason: "r" }), agent({ agentId: "c", kind: "deterministic" })],
      CALL,
    );
    assert.equal(records.length, 3);
    assert.deepEqual(records.map((r) => r.agentId).sort(), ["a", "b", "c"]);
  });
});

/* ============================================================ provenance */

describe("a cost figure can be traced back", () => {
  test("every costed row names its pricing version", () => {
    const records = attributeSharedCall([agent({ agentId: "a" })], CALL);
    assert.equal(records[0]?.pricingVersion, "model_profiles:anthropic/claude-haiku-5-5");
  });

  test("retries are carried onto the row", () => {
    const records = attributeSharedCall([agent({ agentId: "a", retries: 2 })], CALL);
    assert.equal(records[0]?.retries, 2);
  });
});

/* ============================================= what a skipped agent is = */

describe("a skipped agent reports which agent it was", () => {
  test("a skipped model-judgment agent is not recorded as deterministic", () => {
    // evidence-verification is a model-judgment agent, and it is skipped on
    // every submission that carries no references — the common case. An
    // earlier version labelled every skipped agent "deterministic" because it
    // had not run, so the dashboard showed a model agent as though a rule had
    // declined. Whether it ran is `outcome`; this field says what it is.
    const records = attributeSharedCall(
      [
        agent({
          agentId: "evidence-verification",
          kind: "model-judgment",
          outcome: "skipped",
          skippedReason: "No reference material was supplied.",
          promptChars: 0,
        }),
      ],
      MOCK_CALL,
    );
    const r = records[0];
    assert.ok(r);
    assert.equal(r.outcome, "skipped");
    assert.equal(r.executionMode, "mock", "a skipped model agent on the mock is mock, not deterministic");
    // Skipped either way means nothing was spent on it.
    assert.equal(r.costMillicents, null);
    assert.equal(r.costBasis, "not-applicable");
  });

  test("a skipped deterministic agent is still deterministic", () => {
    const records = attributeSharedCall(
      [
        agent({
          agentId: "calibration",
          kind: "deterministic",
          outcome: "skipped",
          skippedReason: "Fewer than three labelled outputs.",
          promptChars: 0,
        }),
      ],
      MOCK_CALL,
    );
    assert.equal(records[0]?.executionMode, "deterministic");
  });

  test("a skipped agent always says why", () => {
    // The database constraint skipped_says_why refuses a row that does not,
    // so a record built without a reason fails at insert rather than here.
    const records = attributeSharedCall(
      [agent({ agentId: "robustness", outcome: "skipped", skippedReason: "Needs two distinct prompts." })],
      MOCK_CALL,
    );
    assert.equal(records[0]?.skippedReason, "Needs two distinct prompts.");
  });
});
