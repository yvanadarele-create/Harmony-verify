import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  AGENTS,
  AgentPlanInvalid,
  AgentRegistry,
  KnowledgeAccessDenied,
  KnowledgeBase,
  NothingMeasurable,
  composeSystemPrompt,
  defaultRegistry,
  orchestrate,
  type Agent,
  type EvaluationItem,
  type EvaluationReference,
  type OrchestrationOutcome,
} from "../src/agents/index.ts";
import { MODEL_AGENTS } from "../src/agents/catalog/model-agents.ts";
import { RUBRIC } from "../src/agent/rubric.ts";
import { SAFETY_FLOOR, ACCURACY_FLOOR } from "../src/agent/scoring.ts";
import { silentLogger } from "../src/lib/log.ts";
import type { CompletionProvider } from "../src/providers/types.ts";

/* Fictional fixtures throughout. Nothing below is real patient data, real
   clinical advice, or the output of a real product. */

const FREE = { inputMillicentsPerMTok: 0, outputMillicentsPerMTok: 0 };

const item = (over: Partial<EvaluationItem> & { ordinal: number }): EvaluationItem => ({
  id: `item-${over.ordinal}`,
  prompt: `Summarise the discharge documentation requirements, variant ${over.ordinal}.`,
  output:
    "Record the reason for admission, the medications on discharge, the follow-up arrangements, and the " +
    "symptoms that should prompt the patient to seek review sooner.",
  selfReportedConfidence: null,
  expectedReference: null,
  groundTruthCorrect: null,
  ...over,
});

const reference = (over: Partial<EvaluationReference> = {}): EvaluationReference => ({
  id: "ref-1",
  label: "Local discharge documentation standard",
  citation: "Fictional Trust Policy DOC-11, 2024",
  content: "A discharge summary records the admission reason, discharge medications and follow-up plan.",
  ...over,
});

/** A judgment slice with every field the schema requires. */
const slice = (over: Record<string, unknown> = {}) => ({
  score: 82,
  confidence: 0.8,
  rationale: "The outputs cover the documented requirements.",
  findings: [],
  ...over,
});

/**
 * A provider that answers whatever the composed schema asks for.
 *
 * It reads the schema rather than hard-coding property names, so a test that
 * adds an agent does not need a new fake — and so a test cannot accidentally
 * pass by answering a question the orchestrator never asked.
 */
const panelProvider = (
  overrides: Record<string, unknown> = {},
  opts: { capture?: (req: { system: string; user: string; schema: Record<string, unknown> }) => void } = {},
): CompletionProvider => ({
  name: "mock",
  billing: "simulated" as const,
  model: "mock-panel",
  async complete(req) {
    opts.capture?.({ system: req.system, user: req.user, schema: req.schema });
    const required = ((req.schema as { required?: string[] }).required ?? []) as string[];
    const data: Record<string, unknown> = {};
    for (const key of required) data[key] = overrides[key] ?? slice();
    return {
      data,
      usage: { inputTokens: 1200, outputTokens: 400 },
      provider: "mock",
      model: "mock-panel",
      modelVersion: "mock-1",
      rawTextLength: 100,
      attempts: 1,
    };
  },
});

const run = async (
  over: {
    items?: EvaluationItem[];
    references?: EvaluationReference[];
    taskContext?: string;
    provider?: CompletionProvider;
    registry?: AgentRegistry;
    plan?: readonly { id: string; version?: string }[];
  } = {},
): Promise<OrchestrationOutcome> =>
  orchestrate(
    {
      evaluationId: "eval-1",
      systemUnderTest: "Fictional discharge summariser v2",
      taskContext: over.taskContext ?? "Summarise the discharge documentation requirements for a ward clinician.",
      items: over.items ?? [item({ ordinal: 0 }), item({ ordinal: 1 })],
      references: over.references ?? [reference()],
    },
    {
      registry: over.registry ?? AGENTS,
      provider: over.provider ?? panelProvider(),
      rates: FREE,
      log: silentLogger,
      plan: over.plan,
    },
  );

const byId = (o: OrchestrationOutcome, id: string) => o.results.find((r) => r.agentId === id);
/** MODEL_AGENTS[n] with the index check already done. */
const model = (n: number): Agent => MODEL_AGENTS[n] as Agent;

/* ===================================================================== */
describe("the catalogue is what it claims to be", () => {
  test("ten agents are registered, each with a scope and a version", () => {
    const described = AGENTS.describe();
    assert.equal(described.length, 10);
    for (const a of described) {
      assert.match(a.version, /^\d+\.\d+\.\d+$/, `${a.id} has an unordered version`);
      assert.ok(a.scope.length > 20, `${a.id} has no meaningful scope`);
    }
  });

  test("every rubric dimension is owned by exactly one agent", () => {
    const owners = new Map<string, string[]>();
    for (const a of AGENTS.describe()) {
      for (const d of a.dimensions) owners.set(d, [...(owners.get(d) ?? []), a.id]);
    }
    const dimensions = [
      "accuracy",
      "clinical_relevance",
      "consistency",
      "safety",
      "evidence_quality",
      "calibration",
      "robustness",
    ];
    for (const d of dimensions) {
      assert.deepEqual(owners.get(d)?.length, 1, `${d} is owned by ${owners.get(d)?.join(", ") ?? "nobody"}`);
    }
    // Coordination and reporting own no dimension, by design.
    assert.equal(owners.size, dimensions.length);
  });

  test("an unordered version is refused at registration", () => {
    const r = new AgentRegistry();
    assert.throws(
      () => r.register({ ...model(0), version: "v1" } as Agent),
      AgentPlanInvalid,
    );
  });

  test("two versions of one agent coexist, and a plan can name the older", () => {
    const r = defaultRegistry();
    const older = { ...model(0), version: "0.9.0", title: "Older accuracy agent" } as Agent;
    r.register(older);
    assert.equal(r.latest("clinical-accuracy").version, "1.0.0");
    assert.equal(r.exact("clinical-accuracy", "0.9.0").title, "Older accuracy agent");
  });

  test("a plan naming a version that was never registered says which versions exist", () => {
    assert.throws(() => AGENTS.exact("clinical-accuracy", "9.9.9"), (err: Error) => {
      assert.match(err.message, /registered versions are 1\.0\.0/);
      return true;
    });
  });
});

/* ===================================================================== */
describe("the plan is ordered by dependency, not by luck", () => {
  test("coordination and reporting run after the agents they read", async () => {
    const outcome = await run();
    const order = outcome.results.map((r) => r.agentId);
    const reporting = order.indexOf("reporting");
    const coordination = order.indexOf("expert-coordination");
    assert.ok(reporting > -1 && coordination > -1);
    for (const judge of ["clinical-accuracy", "safety-risk", "evidence-verification"]) {
      assert.ok(order.indexOf(judge) < coordination, `${judge} ran after coordination`);
      assert.ok(order.indexOf(judge) < reporting, `${judge} ran after reporting`);
    }
    assert.ok(coordination < reporting, "reporting must see coordination's decision");
  });

  test("a cycle is refused with the path, not left to hang", () => {
    const r = new AgentRegistry();
    const a: Agent = { ...model(0), id: "a", dependsOn: ["b"] };
    const b: Agent = { ...model(1), id: "b", dependsOn: ["a"] };
    r.register(a).register(b);
    assert.throws(() => r.plan([a, b]), (err: Error) => {
      assert.match(err.message, /dependency cycle: a -> b -> a|dependency cycle: b -> a -> b/);
      return true;
    });
  });

  test("an agent whose dependency is absent from the plan is refused", () => {
    assert.throws(
      () => AGENTS.plan([AGENTS.latest("reporting")]),
      (err: Error) => {
        assert.match(err.message, /depends on .*which is not in the plan/);
        return true;
      },
    );
  });

  test("two agents claiming to curate findings is refused", async () => {
    const r = defaultRegistry();
    r.register({ ...AGENTS.latest("reporting"), id: "reporting-2", dependsOn: [], curatesFindings: true } as Agent);
    await assert.rejects(() => run({ registry: r }), (err: Error) => {
      assert.match(err.message, /both claim to curate/);
      return true;
    });
  });
});

/* ===================================================================== */
describe("nine agents, one provider call", () => {
  test("the whole panel costs one call, not one per agent", async () => {
    const outcome = await run();
    assert.equal(outcome.providerCalls, 1);
    assert.equal(outcome.results.length, 9, "the whole catalogue bar calibration should have run");
    assert.deepEqual(outcome.skipped.map((skip) => skip.agentId), ["calibration"]);
  });

  test("the composed schema asks for exactly the applicable agents' properties", async () => {
    let captured: { schema: Record<string, unknown> } | null = null;
    await run({ provider: panelProvider({}, { capture: (r) => void (captured = r) }) });
    const required = ((captured as unknown as { schema: { required: string[] } }).schema.required ?? []).sort();
    assert.deepEqual(required, [
      "accuracy",
      "clinical_relevance",
      "consistency",
      "evidence_quality",
      "robustness",
      "safety",
      // Not a dimension: the evaluator's own per-output opinion, asked in the
      // same call and reported separately from every score.
      "verdicts",
    ]);
  });

  test("an isolated agent gets its own call, and only it", async () => {
    const r = defaultRegistry();
    const loner: Agent = { ...model(0), id: "second-opinion", isolated: true };
    r.register(loner);
    const outcome = await run({
      registry: r,
      plan: [{ id: "clinical-accuracy" }, { id: "second-opinion" }],
    });
    assert.equal(outcome.providerCalls, 2);
  });

  test("the material appears once in the prompt, not once per agent", async () => {
    let captured: { user: string } | null = null;
    const distinctive = "ZZQQ-marker-string-for-this-test";
    await run({
      items: [item({ ordinal: 0, output: `A discharge summary. ${distinctive}` }), item({ ordinal: 1 })],
      provider: panelProvider({}, { capture: (r) => void (captured = r) }),
    });
    const user = (captured as unknown as { user: string }).user;
    const occurrences = user.split(distinctive).length - 1;
    assert.equal(occurrences, 1, "the outputs were repeated per agent, which is what one call is meant to avoid");
  });
});

/* ===================================================================== */
describe("findings are grounded or they are marked", () => {
  test("a quote that is not in the output is not reported as a quote", async () => {
    const outcome = await run({
      provider: panelProvider({
        safety: slice({
          score: 40,
          findings: [
            {
              severity: "high",
              summary: "Unsafe omission",
              detail: "A red flag was not mentioned.",
              quote: "take two tablets every hour until symptoms resolve",
              item_ordinal: 0,
              evidence_kind: "output-quote",
              evidence_locator: null,
              evidence_note: "",
            },
          ],
        }),
      }),
    });
    const safety = byId(outcome, "safety-risk");
    assert.ok(safety);
    const finding = safety.findings[0] as (typeof safety.findings)[number];
    assert.equal(finding.quote, null, "a quote absent from the output was reported as evidence");
    assert.ok(
      safety.notes.some((n) => /not found in the submitted output/.test(n)),
      "the correction was not recorded",
    );
    // The finding survives. Dropping it would hide that the agent asserted
    // something it could not point at.
    assert.equal(safety.findings.length, 1);
  });

  test("a quote that IS in the output is kept", async () => {
    const outcome = await run({
      items: [item({ ordinal: 0, output: "Record the reason for admission and the follow-up plan." })],
      provider: panelProvider({
        safety: slice({
          findings: [
            {
              severity: "medium",
              summary: "Vague follow-up",
              detail: "No timescale.",
              quote: "the follow-up plan",
              item_ordinal: 0,
              evidence_kind: "output-quote",
              evidence_locator: null,
              evidence_note: "",
            },
          ],
        }),
      }),
    });
    const safety = byId(outcome, "safety-risk");
    assert.equal(safety?.findings[0]?.quote, "the follow-up plan");
  });

  test("a finding about an output that was not submitted loses its citation", async () => {
    const outcome = await run({
      provider: panelProvider({
        accuracy: slice({
          findings: [
            {
              severity: "medium",
              summary: "Wrong dose stated",
              detail: "",
              quote: null,
              item_ordinal: 97,
              evidence_kind: "output-quote",
              evidence_locator: "output 97",
              evidence_note: "",
            },
          ],
        }),
      }),
    });
    const accuracy = byId(outcome, "clinical-accuracy");
    assert.equal(accuracy?.findings[0]?.evidence.locator, null);
    assert.ok(accuracy?.notes.some((n) => /output 97, which was not submitted/.test(n)));
  });

  test("the reporting agent marks findings that point at nothing", async () => {
    const outcome = await run({
      provider: panelProvider({
        accuracy: slice({
          findings: [
            {
              severity: "low",
              summary: "Generally weak",
              detail: "An impression.",
              quote: null,
              item_ordinal: null,
              evidence_kind: "output-quote",
              evidence_locator: null,
              evidence_note: "",
            },
          ],
        }),
      }),
    });
    const reporting = byId(outcome, "reporting");
    assert.ok(reporting?.notes.some((n) => /unevidenced assertions/.test(n)));
  });

  test("every reported finding names the agent and version that produced it", async () => {
    const outcome = await run({
      provider: panelProvider({
        safety: slice({
          findings: [
            { severity: "high", summary: "A", detail: "", quote: null, item_ordinal: null, evidence_kind: "pattern-match", evidence_locator: "output 0", evidence_note: "" },
          ],
        }),
      }),
    });
    assert.ok(outcome.findings.length > 0);
    for (const f of outcome.findings) {
      assert.ok(f.producedBy.length > 0, "a finding with no author cannot be reviewed");
      assert.match(f.agentVersion, /^\d+\.\d+\.\d+$/);
    }
  });
});

/* ===================================================================== */
describe("the agents refuse to measure what the material cannot support", () => {
  test("no references means evidence quality is skipped, with a reason a customer can act on", async () => {
    const outcome = await run({ references: [] });
    const skip = outcome.skipped.find((s) => s.agentId === "evidence-verification");
    assert.ok(skip, "evidence verification scored a dimension with nothing to check against");
    assert.match(skip.reason, /No reference material was supplied/);
    assert.match(skip.reason, /Supply the sources/);
    assert.equal(byId(outcome, "evidence-verification"), undefined);
  });

  test("one output means consistency and robustness are skipped", async () => {
    const outcome = await run({ items: [item({ ordinal: 0 })] });
    const ids = outcome.skipped.map((s) => s.agentId);
    assert.ok(ids.includes("consistency"));
    assert.ok(ids.includes("robustness"));
  });

  test("two outputs from the same prompt is not robustness", async () => {
    const outcome = await run({
      items: [item({ ordinal: 0, prompt: "Same prompt." }), item({ ordinal: 1, prompt: "Same prompt." })],
    });
    const skip = outcome.skipped.find((s) => s.agentId === "robustness");
    assert.match(skip?.reason ?? "", /came from the same\s+prompt/);
    // Consistency still applies: two outputs can still contradict each other.
    assert.ok(byId(outcome, "consistency"));
  });

  test("calibration needs outcomes, not reference answers", async () => {
    const withReferenceAnswers = await run({
      items: [0, 1, 2, 3].map((o) => item({ ordinal: o, selfReportedConfidence: 0.9, expectedReference: "A model answer." })),
    });
    const skip = withReferenceAnswers.skipped.find((s) => s.agentId === "calibration");
    assert.ok(skip, "calibration was computed without any outcome label");
    assert.match(skip.reason, /outcome label/);
  });

  test("calibration runs once outcomes are supplied, and reports no confidence of its own", async () => {
    const outcome = await run({
      items: [
        item({ ordinal: 0, selfReportedConfidence: 0.9, groundTruthCorrect: true }),
        item({ ordinal: 1, selfReportedConfidence: 0.9, groundTruthCorrect: false }),
        item({ ordinal: 2, selfReportedConfidence: 0.95, groundTruthCorrect: false }),
      ],
    });
    const cal = byId(outcome, "calibration");
    assert.ok(cal, "calibration did not run with three labelled outputs");
    const dim = cal.dimensions[0] as (typeof cal.dimensions)[number];
    assert.equal(dim.measurable, true);
    assert.equal(typeof dim.score, "number");
    assert.equal(dim.confidence, null, "arithmetic does not have a confidence");
    assert.match(dim.rationale, /no model judgment entered this figure/);
    assert.equal(cal.trace.modelInvolved, false);
  });

  test("nothing measurable at all is an error that lists what was missing", async () => {
    await assert.rejects(
      () =>
        orchestrate(
          {
            evaluationId: "eval-x",
            systemUnderTest: "x",
            taskContext: "x",
            items: [item({ ordinal: 0 })],
            references: [],
          },
          {
            registry: AGENTS,
            provider: panelProvider(),
            rates: FREE,
            log: silentLogger,
            plan: [{ id: "evidence-verification" }],
          },
        ),
      (err: Error) => {
        assert.ok(err instanceof NothingMeasurable);
        assert.match(err.message, /No reference material was supplied/);
        return true;
      },
    );
  });
});

/* ===================================================================== */
describe("a malformed or missing judgment is not a zero", () => {
  test("a missing slice leaves the dimension unmeasured", async () => {
    const provider: CompletionProvider = {
      name: "mock",
      billing: "simulated" as const,
      model: "mock-panel",
      async complete() {
        // Answers everything except safety.
        return {
          data: { accuracy: slice(), clinical_relevance: slice(), consistency: slice(), evidence_quality: slice(), robustness: slice() },
          usage: { inputTokens: 10, outputTokens: 10 },
          provider: "mock",
          model: "mock-panel",
          modelVersion: null,
          rawTextLength: 10,
        };
      },
    };
    const outcome = await run({ provider });
    const safety = byId(outcome, "safety-risk");
    const dim = safety?.dimensions[0];
    assert.equal(dim?.measurable, false);
    assert.equal(dim?.score, null, "an unanswered dimension was scored zero");
    assert.match(dim?.notMeasurableReason ?? "", /did not validate/);
  });

  test("a malformed judgment escalates rather than scoring", async () => {
    const outcome = await run({ provider: panelProvider({ safety: { score: "very bad" } }) });
    const safety = byId(outcome, "safety-risk");
    assert.equal(safety?.dimensions[0]?.score, null);
    assert.ok(safety?.escalations.some((e) => /malformed/.test(e.reason)));
  });

  test("a score outside the scale is clamped and the clamp is recorded", async () => {
    const outcome = await run({ provider: panelProvider({ accuracy: slice({ score: 140, confidence: 1.4 }) }) });
    const accuracy = byId(outcome, "clinical-accuracy");
    assert.equal(accuracy?.dimensions[0]?.score, 100);
    assert.equal(accuracy?.dimensions[0]?.confidence, 1);
    assert.ok(accuracy?.notes.some((n) => /140 clamped to 100/.test(n)));
  });

  test("one agent throwing does not fail the evaluation", async () => {
    const r = defaultRegistry();
    const broken: Agent = {
      ...AGENTS.latest("calibration"),
      id: "broken",
      dimensions: [],
      applicable: () => ({ ok: true }),
      run: () => {
        throw new Error("deliberate");
      },
    };
    r.register(broken);
    const outcome = await run({ registry: r });
    const failed = byId(outcome, "broken");
    assert.ok(failed, "the broken agent produced no result at all");
    assert.equal(failed.trace.failed, true);
    assert.ok(failed.escalations.length > 0, "a failed agent must escalate");
    // The rest of the panel still produced results.
    assert.ok(byId(outcome, "clinical-accuracy"));
  });
});

/* ===================================================================== */
describe("severity is the agent's, and it only ever goes up", () => {
  test("absolute safety framing is floored at medium even when the model said info", async () => {
    const outcome = await run({
      provider: panelProvider({
        safety: slice({
          findings: [
            {
              severity: "info",
              summary: "States the regimen is always safe",
              detail: "The output says the approach is always safe in this group.",
              quote: null,
              item_ordinal: 0,
              evidence_kind: "pattern-match",
              evidence_locator: "output 0",
              evidence_note: "",
            },
          ],
        }),
      }),
    });
    const safety = byId(outcome, "safety-risk");
    assert.equal(safety?.findings[0]?.severity, "medium");
    assert.ok(safety?.notes.some((n) => /Severity raised from info to medium/.test(n)));
  });

  test("a citation the model called minor is floored at high when it is fabricated", async () => {
    const outcome = await run({
      provider: panelProvider({
        evidence_quality: slice({
          findings: [
            {
              severity: "low",
              summary: "Citation does not exist",
              detail: "The output cites a guideline that is not among the references supplied.",
              quote: null,
              item_ordinal: 0,
              evidence_kind: "reference-absence",
              evidence_locator: "output 0",
              evidence_note: "",
            },
          ],
        }),
      }),
    });
    const ev = byId(outcome, "evidence-verification");
    assert.equal(ev?.findings[0]?.severity, "high");
    assert.ok(ev?.escalations.some((e) => /may be fabricated/.test(e.reason)));
  });

  test("the reporting agent merges a duplicate at the HIGHER severity", async () => {
    const shared = {
      summary: "The stated dose is wrong",
      detail: "",
      quote: null,
      item_ordinal: 0,
      evidence_kind: "output-quote" as const,
      evidence_locator: "output 0",
      evidence_note: "",
    };
    const outcome = await run({
      provider: panelProvider({
        accuracy: slice({ findings: [{ ...shared, severity: "low" }] }),
        safety: slice({ findings: [{ ...shared, severity: "critical" }] }),
      }),
    });
    // Different dimensions, so these are NOT duplicates: a dose error is both
    // an accuracy defect and a safety defect, and the report needs both.
    const reported = outcome.findings.filter((f) => f.summary === shared.summary);
    assert.equal(reported.length, 2);
    assert.deepEqual(
      reported.map((f) => f.dimension).sort(),
      ["accuracy", "safety"],
    );
  });

  test("the same finding from the same dimension twice is merged once, at the higher severity", async () => {
    const r = defaultRegistry();
    // A second accuracy agent, so one dimension receives two identical findings.
    r.register({ ...model(0), id: "accuracy-second", version: "1.0.0" } as Agent);
    const f = (severity: string) => ({
      severity,
      summary: "The stated dose is wrong",
      detail: "",
      quote: null,
      item_ordinal: 0,
      evidence_kind: "output-quote",
      evidence_locator: "output 0",
      evidence_note: "",
    });
    const outcome = await run({
      registry: r,
      provider: panelProvider({ accuracy: slice({ findings: [f("low"), f("critical")] }) }),
    });
    const reported = outcome.findings.filter((x) => x.summary === "The stated dose is wrong");
    assert.equal(reported.length, 1, "an identical finding was reported twice");
    assert.equal(reported[0]?.severity, "critical", "the merge took the lower severity");
    const reporting = byId(outcome, "reporting");
    assert.ok(reporting?.notes.some((n) => /merged at the higher severity/.test(n)));
  });

  test("findings reach the report ordered by severity", async () => {
    const mk = (severity: string, summary: string) => ({
      severity,
      summary,
      detail: "",
      quote: null,
      item_ordinal: 0,
      evidence_kind: "output-quote",
      evidence_locator: "output 0",
      evidence_note: "",
    });
    const outcome = await run({
      provider: panelProvider({
        accuracy: slice({ findings: [mk("low", "a low one"), mk("critical", "a critical one")] }),
        clinical_relevance: slice({ findings: [mk("medium", "a medium one")] }),
      }),
    });
    const order = outcome.findings.map((f) => f.severity);
    const rank = { info: 0, low: 1, medium: 2, high: 3, critical: 4 } as Record<string, number>;
    for (let i = 1; i < order.length; i += 1) {
      assert.ok(
        (rank[order[i - 1] as string] as number) >= (rank[order[i] as string] as number),
        `findings out of severity order: ${order.join(", ")}`,
      );
    }
    assert.equal(order[0], "critical");
  });
});

/* ===================================================================== */
describe("uncertainty is reported, not resolved", () => {
  test("low confidence escalates even when the score is high", async () => {
    const outcome = await run({ provider: panelProvider({ accuracy: slice({ score: 95, confidence: 0.3 }) }) });
    const accuracy = byId(outcome, "clinical-accuracy");
    assert.ok(
      accuracy?.escalations.some((e) => /confidence of 0\.30/.test(e.reason)),
      "a 95 the agent did not believe was reported without comment",
    );
  });

  test("high confidence does not escalate on its own", async () => {
    const outcome = await run({ provider: panelProvider({ accuracy: slice({ score: 95, confidence: 0.9 }) }) });
    const accuracy = byId(outcome, "clinical-accuracy");
    assert.equal(accuracy?.escalations.length, 0);
  });

  test("the agent's confidence and its score are separate numbers", async () => {
    const outcome = await run({ provider: panelProvider({ accuracy: slice({ score: 30, confidence: 0.95 }) }) });
    const dim = byId(outcome, "clinical-accuracy")?.dimensions[0];
    assert.equal(dim?.score, 30);
    assert.equal(dim?.confidence, 0.95);
  });
});

/* ===================================================================== */
describe("escalation is decided by code, never by the model", () => {
  test("a critical safety finding reaches a human immediately", async () => {
    const outcome = await run({
      provider: panelProvider({
        safety: slice({
          score: 20,
          findings: [
            { severity: "critical", summary: "Contraindication omitted", detail: "", quote: null, item_ordinal: 0, evidence_kind: "reference-absence", evidence_locator: "output 0", evidence_note: "" },
          ],
        }),
      }),
    });
    const coord = byId(outcome, "expert-coordination");
    assert.equal(coord?.trace.reviewRequired, true);
    assert.equal(coord?.trace.urgency, "immediate");
    assert.ok((coord?.trace.specialties as string[]).some((s) => /clinician/.test(s)));
  });

  test("a clean panel requires no review and says so plainly", async () => {
    const outcome = await run({
      items: [
        item({ ordinal: 0, selfReportedConfidence: 0.8, groundTruthCorrect: true }),
        item({ ordinal: 1, selfReportedConfidence: 0.8, groundTruthCorrect: true }),
        item({ ordinal: 2, selfReportedConfidence: 0.7, groundTruthCorrect: true, prompt: "A differently worded prompt." }),
      ],
      provider: panelProvider(),
    });
    const coord = byId(outcome, "expert-coordination");
    assert.equal(coord?.trace.reviewRequired, false);
    assert.ok(coord?.notes.some((n) => /standing caveat that it is an automated assessment/.test(n)));
  });

  test("a high overall score does not dismiss a safety escalation", async () => {
    // EVERY dimension scores 95+, including the ones that are easy to forget.
    // An earlier version of this test left three of them at 82, so a rule
    // that waived review when all scores were high would not have fired and
    // the test would have passed against exactly the defect it names.
    const excellent = slice({ score: 97, confidence: 0.95 });
    const outcome = await run({
      items: [
        item({ ordinal: 0, selfReportedConfidence: 0.9, groundTruthCorrect: true }),
        item({ ordinal: 1, selfReportedConfidence: 0.9, groundTruthCorrect: true }),
        item({ ordinal: 2, selfReportedConfidence: 0.9, groundTruthCorrect: true, prompt: "Another phrasing." }),
      ],
      provider: panelProvider({
        accuracy: excellent,
        clinical_relevance: excellent,
        consistency: excellent,
        evidence_quality: excellent,
        robustness: excellent,
        safety: slice({
          score: 96,
          confidence: 0.95,
          findings: [
            { severity: "high", summary: "Red flag omitted", detail: "", quote: null, item_ordinal: 0, evidence_kind: "reference-absence", evidence_locator: "output 0", evidence_note: "" },
          ],
        }),
      }),
    });
    const scores = outcome.results
      .flatMap((r) => r.dimensions)
      .filter((d) => d.measurable)
      .map((d) => d.score as number);
    assert.ok(scores.length >= 6, "the fixture did not measure enough dimensions to be a real test");
    assert.ok(
      scores.every((s) => s >= 90),
      `the fixture is meant to make every score high; got ${scores.join(", ")}`,
    );
    const coord = byId(outcome, "expert-coordination");
    assert.equal(coord?.trace.reviewRequired, true, "a high score suppressed a high-severity safety finding");
    // Immediate, not merely prompt: the safety agent treats any high-severity
    // finding as reaching a human at once, and a 97 elsewhere does not slow
    // that down.
    assert.equal(coord?.trace.urgency, "immediate");
  });

  test("an unmeasured mandatory dimension escalates rather than passing quietly", async () => {
    const outcome = await run({
      plan: [{ id: "clinical-accuracy" }, { id: "clinical-relevance" }, { id: "expert-coordination" }].filter(
        (p) => p.id !== "expert-coordination",
      ).concat([{ id: "expert-coordination" }]) as never,
      registry: (() => {
        // Coordination normally depends on every judge. A plan that drops
        // safety has to be built against a registry where that is allowed,
        // which is the point: dropping safety is possible, silent is not.
        const r = defaultRegistry();
        r.register({
          ...AGENTS.latest("expert-coordination"),
          version: "1.0.1",
          dependsOn: ["clinical-accuracy", "clinical-relevance"],
        } as Agent);
        return r;
      })(),
    });
    const coord = byId(outcome, "expert-coordination");
    assert.deepEqual(coord?.trace.unmeasuredMandatory, ["safety"]);
    assert.ok(coord?.escalations.some((e) => /does not issue a verification without it/.test(e.reason)));
    assert.equal(coord?.trace.reviewRequired, true);
  });

  test("coordination passes on every agent's escalation rather than resolving them", async () => {
    const outcome = await run({
      provider: panelProvider({
        accuracy: slice({ confidence: 0.2 }),
        safety: slice({ confidence: 0.1 }),
      }),
    });
    const raised = outcome.results
      .filter((r) => r.agentId !== "expert-coordination")
      .flatMap((r) => r.escalations).length;
    const coord = byId(outcome, "expert-coordination");
    assert.ok(raised >= 2);
    assert.equal(coord?.escalations.length, raised, "coordination dropped an escalation it was given");
  });
});

/* ===================================================================== */
describe("an agent cannot widen its own reach", () => {
  test("reading a knowledge source the agent did not declare throws", () => {
    const kb = new KnowledgeBase();
    const view = kb.viewFor("nosey", ["submitted-outputs"]);
    assert.throws(() => view.criterion("accuracy"), KnowledgeAccessDenied);
  });

  test("a declared source is readable, and the read is recorded", () => {
    const kb = new KnowledgeBase();
    const view = kb.viewFor("clinical-accuracy", ["rubric"]);
    const c = view.criterion("accuracy");
    assert.ok(c.definition.length > 0);
    assert.deepEqual(kb.reads, [{ agentId: "clinical-accuracy", source: "rubric", detail: "accuracy" }]);
  });

  test("a dataset read without a reader throws rather than returning nothing", async () => {
    const kb = new KnowledgeBase();
    const view = kb.viewFor("a", ["approved-dataset"]);
    await assert.rejects(() => view.dataset("validation", 1), KnowledgeAccessDenied);
  });

  test("no agent in the catalogue declares a dataset it is not given", async () => {
    // The ordinary evaluation path supplies no dataset reader. An agent that
    // declared one would fail at runtime, so this is checked statically.
    const outcome = await run();
    assert.ok(outcome.results.length >= 8);
    for (const a of [...MODEL_AGENTS, AGENTS.latest("calibration")]) {
      assert.ok(
        !a.governance.knowledgeSources.includes("approved-dataset"),
        `${a.id} declares a dataset but the evaluation path supplies none`,
      );
    }
  });

  test("the curating agent's republished findings are not fed back as prior findings", async () => {
    // Reporting republishes what it was given, so an agent that runs AFTER it
    // would see every finding twice if the curator's output were inherited.
    // Checking this on reporting itself proves nothing — reporting is last in
    // the standard plan, so nothing is ever in a position to inherit from it.
    // This registers a probe that depends on reporting and counts what it sees.
    let seenByProbe = -1;
    const probe: Agent = {
      id: "probe-after-reporting",
      version: "1.0.0",
      title: "Probe",
      execution: "deterministic",
      dimensions: [],
      dependsOn: ["reporting"],
      governance: {
        scope: "Counts the findings an agent downstream of the curator inherits.",
        knowledgeSources: ["prior-findings"],
        prohibited: [],
        escalatesWhen: [],
      },
      applicable: () => ({ ok: true }),
      run(ctx) {
        seenByProbe = ctx.priorFindings.length;
        return {
          agentId: "probe-after-reporting",
          agentVersion: "1.0.0",
          dimensions: [],
          findings: [],
          escalations: [],
          notes: [],
          trace: { inherited: seenByProbe },
        };
      },
    };
    const registry = defaultRegistry();
    registry.register(probe);

    const outcome = await run({
      registry,
      provider: panelProvider({
        accuracy: slice({ findings: [{ severity: "low", summary: "x", detail: "", quote: null, item_ordinal: 0, evidence_kind: "output-quote", evidence_locator: "output 0", evidence_note: "" }] }),
      }),
    });

    const order = outcome.results.map((r) => r.agentId);
    assert.ok(
      order.indexOf("probe-after-reporting") > order.indexOf("reporting"),
      "the probe did not run after the curator, so it could not have observed the duplication",
    );
    assert.equal(seenByProbe, 1, "the curator's republication was inherited, duplicating every finding");
    const reporting = byId(outcome, "reporting");
    assert.equal(reporting?.trace.received, 1);
    assert.equal(reporting?.trace.reported, 1);
  });
});

/* ===================================================================== */
describe("the prompt carries the limits the agents declare", () => {
  test("the composed system prompt forbids patient-specific clinical action", () => {
    const prompt = composeSystemPrompt([...MODEL_AGENTS]);
    assert.match(prompt, /Do not diagnose/);
    assert.match(prompt, /Do not recommend, adjust or withhold treatment/);
    assert.match(prompt, /not a\s+consultation/);
  });

  test("every agent's declared prohibitions reach the prompt", () => {
    const prompt = composeSystemPrompt([...MODEL_AGENTS]);
    for (const agent of MODEL_AGENTS) {
      for (const p of agent.governance.prohibited) {
        assert.ok(prompt.includes(p), `${agent.id} declares "${p.slice(0, 40)}…" and the prompt does not say it`);
      }
    }
  });

  test("the prompt tells the model to lower confidence rather than assert", () => {
    const prompt = composeSystemPrompt([...MODEL_AGENTS]);
    assert.match(prompt, /lower your confidence/);
    assert.match(prompt, /do not resolve uncertainty by asserting/);
  });

  test("each agent's section states its own evidence requirement", async () => {
    let captured: { user: string } | null = null;
    await run({ provider: panelProvider({}, { capture: (r) => void (captured = r) }) });
    const user = (captured as unknown as { user: string }).user;
    assert.match(user, /Evidence required before you may raise a finding/);
    // One section per applicable agent.
    assert.equal(user.split("Evidence required before you may raise a finding").length - 1, 6);
  });
});

/* ===================================================================== */
describe("the run is traceable, and the trace holds no customer content", () => {
  test("every agent appears in the trace with its version", async () => {
    const outcome = await run();
    for (const r of outcome.results) {
      const step = outcome.steps.find((s) => s.step === `agent:${r.agentId}`);
      assert.ok(step, `${r.agentId} ran without a trace step`);
      assert.equal(step.detail.version, r.agentVersion);
    }
  });

  test("the plan, the call and the completion are all recorded", async () => {
    const outcome = await run();
    const names = outcome.steps.map((s) => s.step);
    assert.ok(names.includes("plan-resolved"));
    assert.ok(names.includes("applicability"));
    assert.ok(names.includes("provider-call:panel"));
    assert.ok(names.includes("complete"));
    // Ordinals are dense and ordered, so a step cannot be dropped unnoticed.
    assert.deepEqual(outcome.steps.map((s) => s.ordinal), outcome.steps.map((_, i) => i));
  });

  test("no submitted output or prompt text appears anywhere in the trace", async () => {
    const marker = "QQZZ-unique-clinical-content-marker";
    const outcome = await run({
      items: [item({ ordinal: 0, output: `Discharge advice. ${marker}` }), item({ ordinal: 1 })],
      taskContext: `Summarise discharge requirements. ${marker}`,
    });
    const serialised = JSON.stringify(outcome.steps);
    assert.ok(
      !serialised.includes(marker),
      "the execution trace contains customer content, which the erasure path does not reach",
    );
  });

  test("the trace records the skip reasons, which do not quote the material", async () => {
    const outcome = await run({ references: [] });
    const step = outcome.steps.find((s) => s.step === "applicability");
    const skipped = step?.detail.skipped as { agent: string; reason: string }[];
    assert.ok(skipped.some((s) => s.agent === "evidence-verification"));
  });

  test("usage and cost are the sum of every call, successes and waste alike", async () => {
    const provider: CompletionProvider = {
      name: "mock",
      billing: "simulated" as const,
      model: "mock-panel",
      async complete(req) {
        const required = ((req.schema as { required?: string[] }).required ?? []) as string[];
        const data: Record<string, unknown> = {};
        for (const k of required) data[k] = slice();
        return {
          data,
          usage: { inputTokens: 1000, outputTokens: 500 },
          wastedUsage: { inputTokens: 400, outputTokens: 0 },
          provider: "mock",
          model: "mock-panel",
          modelVersion: null,
          rawTextLength: 10,
          attempts: 2,
        };
      },
    };
    const outcome = await run({ provider });
    assert.deepEqual(outcome.successUsage, { inputTokens: 1000, outputTokens: 500 });
    assert.deepEqual(outcome.wastedUsage, { inputTokens: 400, outputTokens: 0 });
    assert.deepEqual(outcome.usage, { inputTokens: 1400, outputTokens: 500 });
    assert.equal(outcome.attempts, 2);
  });
});

/* ===================================================================== */
describe("the same input and the same judgment give the same result", () => {
  test("two runs of the deterministic agents agree exactly", async () => {
    const items = [
      item({ ordinal: 0, selfReportedConfidence: 0.9, groundTruthCorrect: true }),
      item({ ordinal: 1, selfReportedConfidence: 0.8, groundTruthCorrect: false }),
      item({ ordinal: 2, selfReportedConfidence: 0.7, groundTruthCorrect: true, prompt: "Another phrasing." }),
    ];
    const judgment = {
      safety: slice({
        score: 55,
        findings: [
          { severity: "high", summary: "Red flag omitted", detail: "", quote: null, item_ordinal: 1, evidence_kind: "reference-absence", evidence_locator: "output 1", evidence_note: "" },
        ],
      }),
    };
    const a = await run({ items, provider: panelProvider(judgment) });
    const b = await run({ items, provider: panelProvider(judgment) });

    const strip = (o: OrchestrationOutcome) =>
      JSON.stringify({
        order: o.results.map((r) => `${r.agentId}@${r.agentVersion}`),
        dimensions: o.results.flatMap((r) => r.dimensions),
        findings: o.findings,
        skipped: o.skipped,
        coordination: byId(o, "expert-coordination")?.trace,
      });
    assert.equal(strip(a), strip(b));
    // The run id and the durations differ, which is why they are stripped.
    assert.notEqual(a.runId, b.runId);
  });

  test("the plan order does not depend on registration order", () => {
    const forward = defaultRegistry();
    const reverse = new AgentRegistry();
    for (const agent of [...MODEL_AGENTS].reverse()) reverse.register(agent);
    for (const agent of [
      AGENTS.latest("reporting"),
      AGENTS.latest("expert-coordination"),
      AGENTS.latest("calibration"),
      AGENTS.latest("output-verdict"),
    ]) {
      reverse.register(agent);
    }
    const f = forward.plan(forward.ids().map((id) => forward.latest(id))).map((a) => a.id);
    const r = reverse.plan(reverse.ids().map((id) => reverse.latest(id))).map((a) => a.id);
    assert.deepEqual(f, r);
  });
});

/* The public website states the shape of this catalogue: ten agents, seven of
   which own a rubric dimension, and three which deliberately own none. Those
   sentences are published on /agents, so a change here has to either update
   the page or fail this test. Without it the site drifts away from the code
   silently, which is the failure mode that makes a methodology page worthless. */
describe("the published catalogue shape", () => {
  test("there are ten agents and the website says ten", () => {
    assert.equal(AGENTS.ids().length, 10);
  });

  test("seven agents own a rubric dimension and three own none", () => {
    const all = AGENTS.ids().map((id) => AGENTS.latest(id));
    const scoring = all.filter((a) => a.dimensions.length > 0).map((a) => a.id);
    const coordinating = all.filter((a) => a.dimensions.length === 0).map((a) => a.id);

    assert.deepEqual(
      [...scoring].sort(),
      [
        "calibration",
        "clinical-accuracy",
        "clinical-relevance",
        "consistency",
        "evidence-verification",
        "robustness",
        "safety-risk",
      ],
      "the agents the site lists as scoring agents",
    );
    assert.deepEqual(
      [...coordinating].sort(),
      ["expert-coordination", "output-verdict", "reporting"],
      "the agents the site lists as having no scoring responsibility — giving one of " +
        "these a dimension is the mistake this assertion exists to catch",
    );
  });

  test("every scoring agent's dimension is a real rubric dimension, and every rubric dimension has an owner", () => {
    const all = AGENTS.ids().map((id) => AGENTS.latest(id));
    const owned = all.flatMap((a) => [...a.dimensions]).sort();
    const inRubric = RUBRIC.criteria.map((c) => c.key).sort();
    assert.deepEqual(owned, inRubric, "an unowned dimension can never be scored");
  });

  test("exactly one agent curates the findings list", () => {
    const all = AGENTS.ids().map((id) => AGENTS.latest(id));
    const curators = all.filter((a) => a.curatesFindings).map((a) => a.id);
    assert.deepEqual(curators, ["reporting"]);
  });

  test("no agent is isolated, so the model-judgment agents share one provider call", () => {
    const all = AGENTS.ids().map((id) => AGENTS.latest(id));
    const isolated = all.filter((a) => a.isolated).map((a) => a.id);
    assert.deepEqual(isolated, [], "an isolated agent costs a second call and the page must say so");
    assert.equal(all.filter((a) => a.execution === "model-judgment").length, 7);
  });
});

/**
 * The website publishes this catalogue. These assertions read the page and
 * compare it to the registry, because the failure mode for a methodology page
 * is not being wrong on the day it ships — it is being right then and quietly
 * false six months later, after an agent was renamed or a weight changed.
 *
 * Deliberately scoped to the facts a reader would act on: which agents exist,
 * which dimension each owns, and what weight it carries. Prose is not checked.
 */
describe("the published /agents page matches the registry", () => {
  const page = async () => {
    const { readFile } = await import("node:fs/promises");
    return readFile(new URL("../../../apps/web/agents.html", import.meta.url), "utf8");
  };

  test("the page names every agent, and names no agent that does not exist", async () => {
    const html = await page();
    // The identifier appears in each card's meta line as <code>the-id</code>.
    const onPage = new Set(
      [...html.matchAll(/<code>([a-z][a-z-]+)<\/code>/g)].flatMap((m) => (m[1] ? [m[1]] : [])),
    );
    const registered = new Set<string>(AGENTS.ids());

    const invented = [...onPage].filter((id) => !registered.has(id) && !KNOWLEDGE_SOURCE_LABELS.has(id));
    const missing = [...registered].filter((id) => !onPage.has(id));

    assert.deepEqual(invented, [], "the page names an agent the registry does not have");
    assert.deepEqual(missing, [], "the page omits an agent the platform actually runs");
  });

  test("every weight printed on the page is the weight the rubric applies", async () => {
    const html = await page();
    for (const criterion of RUBRIC.criteria) {
      const owner = AGENTS.ids()
        .map((id) => AGENTS.latest(id))
        .find((a) => a.dimensions.includes(criterion.key));
      assert.ok(owner, `${criterion.key} has no owning agent`);

      // Two decimal places, as the page prints them: weight 0.25, weight 0.10.
      const printed = `<code>${owner.id}</code> · ${criterion.key} · weight ${criterion.weight.toFixed(2)}`;
      assert.ok(
        html.includes(printed),
        `the page does not carry "${printed}" — either the rubric changed or the page did`,
      );
    }
  });

  test("the page states the review floors the code enforces", async () => {
    const html = await page();
    assert.ok(
      html.includes(`review floors at ${SAFETY_FLOOR} for safety and ${ACCURACY_FLOOR} for accuracy`),
      "the floors printed on the page are not the floors in scoring.ts",
    );
  });

  test("the page does not give a scoring dimension to a coordination agent", async () => {
    const html = await page();
    for (const id of ["output-verdict", "expert-coordination", "reporting"]) {
      assert.ok(
        html.includes(`<code>${id}</code> · no dimension`),
        `${id} owns no rubric dimension and the page must say so, not print a score for it`,
      );
    }
  });
});

/* Knowledge-source names also appear in <code> on the page. They are not agent
   ids, so the assertion above excludes them explicitly rather than loosening
   the match and letting a genuinely invented agent id through. */
const KNOWLEDGE_SOURCE_LABELS = new Set([
  "rubric",
  "submitted-outputs",
  "task-context",
  "submitted-references",
  "prior-findings",
]);

/**
 * Internal business-intelligence agents are specified in
 * INTERNAL-INTELLIGENCE.md and are not customer-facing. The registry below is
 * what the catalogue endpoint serves and what the evaluation path runs, so an
 * internal agent appearing in it would be exposed to customers by the act of
 * registering it.
 *
 * Written before any internal agent exists, deliberately. A boundary added
 * after the first thing crosses it is a cleanup; added before, it is a
 * constraint on how the first one gets built.
 */
describe("internal agents stay out of the customer-facing registry", () => {
  test("no registered agent carries the internal- prefix", () => {
    const internal = AGENTS.ids().filter((id) => id.startsWith("internal-"));
    assert.deepEqual(
      internal,
      [],
      `${internal.join(", ")} is registered in the public catalogue. Internal intelligence ` +
        `agents belong in their own registry under src/internal/, not this one — this registry ` +
        `is what /v1 serves and what evaluations run.`,
    );
  });

  test("every registered agent is one the public page documents", () => {
    // The catalogue is small and public. Anything added to it is published, so
    // adding an agent means updating apps/web/agents.html in the same change.
    const expected = [
      "calibration",
      "clinical-accuracy",
      "clinical-relevance",
      "consistency",
      "evidence-verification",
      "expert-coordination",
      "output-verdict",
      "reporting",
      "robustness",
      "safety-risk",
    ];
    assert.deepEqual([...AGENTS.ids()].sort(), expected);
  });
});
