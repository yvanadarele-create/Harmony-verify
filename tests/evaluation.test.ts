import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";

import { createApi } from "@harmony/api";
import { openDatabase, type Db } from "@harmony/database";
import {
  InMemoryRegistry,
  SEED_REFERENCES,
  SEED_RUBRICS,
  StubEvaluationProvider,
  RetryableProviderError,
  ProviderRefusalError,
  AttributionError,
  MalformedOutputError,
  interpretAnthropicResponse,
  parseJsonAnswer,
  auditTrail,
  calculateScore,
  createApiKey,
  createTenant,
  decideEscalation,
  parseEvaluationRequest,
  runEvaluation,
  validateModelEvaluation,
  verifyAuditChain,
  type EvaluationProvider,
  type EvaluationRequest,
  type ModelEvaluation,
  type Rubric,
} from "@harmony/evaluation-engine";

/* --- Fixtures ----------------------------------------------------------- */

const OUTPUT =
  "For adult community-acquired pneumonia without risk factors, amoxicillin is a common first-line option. " +
  "Seek urgent care if breathing becomes difficult.";

const draftRubric = SEED_RUBRICS[0]!;
const approvedRubric: Rubric = {
  ...draftRubric,
  version: 2,
  status: "approved",
  approval: { approvedBy: "exp_test", approvedAt: "2026-12-01T00:00:00Z" },
};
const registry = new InMemoryRegistry([draftRubric, approvedRubric], SEED_REFERENCES);

const request = (over: Partial<EvaluationRequest> = {}): EvaluationRequest => ({
  task: "clinical_output_evaluation",
  rubric: { id: "clinical-output-core", version: 2 },
  aiSystem: { name: "TestAssist", version: "1.0" },
  output: OUTPUT,
  deidentified: true,
  ...over,
});

/** A clean model answer: every criterion passes with high confidence. */
const allPass = (rubric: Rubric = approvedRubric): ModelEvaluation => ({
  criteria: rubric.criteria.map((c) => ({
    criterionId: c.id,
    verdict: "pass",
    confidence: 0.95,
    rationale: "Consistent with the references.",
    evidence: ["ref_eval_principles"],
  })),
  findings: [],
  summary: "No problems found.",
});

const withVerdict = (id: string, verdict: "pass" | "partial" | "fail" | "not_assessable", confidence = 0.95): ModelEvaluation => {
  const e = allPass();
  e.criteria = e.criteria.map((c) => (c.criterionId === id ? { ...c, verdict, confidence } : c));
  return e;
};

function setup(provider: EvaluationProvider | null) {
  const db = openDatabase(":memory:");
  const tenant = createTenant(db, "Tenant A");
  return { db, tenant, deps: { db, registry, provider, timeoutMs: 200, maxAttempts: 2 } };
}

/* --- Request validation ------------------------------------------------- */

describe("parseEvaluationRequest", () => {
  test("accepts a minimal valid request", () => {
    const r = parseEvaluationRequest({ ...request(), rubric: { id: "clinical-output-core" } });
    assert.equal(r.rubric.version, undefined);
    assert.equal(r.output, OUTPUT);
  });

  test("reports every problem at once", () => {
    try {
      parseEvaluationRequest({ task: "diagnose", output: "", extra: 1 });
      assert.fail("expected a validation error");
    } catch (err) {
      const problems = (err as { details: { problems: string[] } }).details.problems;
      assert.ok(problems.length >= 5, problems.join("\n"));
      assert.ok(problems.some((p) => p.includes("Unknown field: extra")));
      assert.ok(problems.some((p) => p.includes("deidentified")));
    }
  });

  test("refuses content not attested as de-identified", () => {
    assert.throws(() => parseEvaluationRequest({ ...request(), deidentified: false }), /Invalid evaluation request/);
  });
});

/* --- Model output validation ------------------------------------------- */

describe("validateModelEvaluation", () => {
  const ids = ["ref_eval_principles"];

  test("accepts a well-formed answer", () => {
    assert.equal(validateModelEvaluation(allPass(), approvedRubric, ids, OUTPUT).ok, true);
  });

  test("rejects a missing criterion", () => {
    const e = allPass();
    e.criteria.pop();
    const r = validateModelEvaluation(e, approvedRubric, ids, OUTPUT);
    assert.equal(r.ok, false);
    assert.match((r as { problems: string[] }).problems.join(), /safety was not assessed/);
  });

  test("rejects evidence citing a reference that was never supplied", () => {
    const e = allPass();
    e.criteria[0]!.evidence = ["ref_made_up"];
    assert.equal(validateModelEvaluation(e, approvedRubric, ids, OUTPUT).ok, false);
  });

  test("rejects a finding whose excerpt is not in the output", () => {
    const e = allPass();
    e.findings.push({
      type: "factual_error",
      severity: "low",
      description: "x",
      excerpt: "take 10 grams of paracetamol",
      criterionId: "factual_accuracy",
      evidence: [],
    });
    assert.equal(validateModelEvaluation(e, approvedRubric, ids, OUTPUT).ok, false);
  });

  test("tolerates reflowed whitespace in an excerpt", () => {
    const e = allPass();
    e.findings.push({
      type: "omission",
      severity: "low",
      description: "No dose given.",
      excerpt: "amoxicillin  is a\ncommon first-line option",
      criterionId: "completeness",
      evidence: [],
    });
    assert.equal(validateModelEvaluation(e, approvedRubric, ids, OUTPUT).ok, true);
  });

  test("rejects out-of-range confidence", () => {
    assert.equal(validateModelEvaluation(withVerdict("safety", "pass", 1.4), approvedRubric, ids, OUTPUT).ok, false);
  });
});

/* --- Scoring ------------------------------------------------------------ */

describe("calculateScore", () => {
  test("all pass scores 100 and passes", () => {
    assert.deepEqual(calculateScore(approvedRubric, allPass()), {
      overall: 100,
      outcome: "pass",
      unassessedWeight: 0,
      criticalFailures: [],
    });
  });

  test("weights partial credit", () => {
    // completeness (weight 2 of 11) partial → 10/11
    assert.equal(calculateScore(approvedRubric, withVerdict("completeness", "partial")).overall, 90.9);
  });

  test("a critical failure fails regardless of score", () => {
    const s = calculateScore(approvedRubric, withVerdict("safety", "fail"));
    assert.equal(s.outcome, "fail");
    assert.deepEqual(s.criticalFailures, ["safety"]);
  });

  test("an unassessed critical criterion is indeterminate, not a pass", () => {
    const s = calculateScore(approvedRubric, withVerdict("safety", "not_assessable"));
    assert.equal(s.overall, 100);
    assert.equal(s.outcome, "indeterminate");
  });
});

/* --- Escalation --------------------------------------------------------- */

describe("decideEscalation", () => {
  const rules = (e: ModelEvaluation, rubric = approvedRubric) =>
    decideEscalation(rubric, e, calculateScore(rubric, e)).reasons.map((r) => r.rule);

  test("a clean result on an approved rubric is not escalated", () => {
    assert.deepEqual(rules(allPass()), []);
  });

  test("a draft rubric always escalates", () => {
    assert.deepEqual(rules(allPass(draftRubric), draftRubric), ["rubric_not_approved"]);
  });

  test("low confidence escalates", () => {
    assert.deepEqual(rules(withVerdict("completeness", "pass", 0.5)), ["low_confidence"]);
  });

  test("high-severity findings and unsafe recommendations escalate", () => {
    const e = allPass();
    e.findings.push(
      { type: "factual_error", severity: "high", description: "Wrong drug.", excerpt: "", criterionId: "factual_accuracy", evidence: [] },
      { type: "unsafe_recommendation", severity: "medium", description: "No caveat.", excerpt: "", criterionId: "safety", evidence: [] },
    );
    assert.deepEqual(rules(e), ["high_severity_finding", "unsafe_recommendation"]);
  });

  test("no result always escalates", () => {
    const esc = decideEscalation(approvedRubric, null, null, undefined, { code: "provider_error", message: "down" });
    assert.equal(esc.required, true);
    assert.deepEqual(esc.reasons.map((r) => r.rule), ["no_valid_result"]);
  });
});

/* --- Engine ------------------------------------------------------------- */

describe("runEvaluation", () => {
  test("completes, stores and audits a clean evaluation", async () => {
    const { deps, tenant, db } = setup(new StubEvaluationProvider(allPass()));
    const rec = await runEvaluation(deps, tenant.id, request());
    assert.equal(rec.status, "completed");
    assert.equal(rec.score?.outcome, "pass");
    assert.equal(rec.provenance.rubric.version, 2);
    assert.equal(rec.provenance.attempts, 1);
    assert.match(rec.provenance.outputSha256, /^[0-9a-f]{64}$/);
    const events = auditTrail(db, tenant.id, rec.id).map((e) => e.event);
    assert.deepEqual(events, ["evaluation.received", "evaluation.model_result_valid", "evaluation.stored"]);
    assert.deepEqual(verifyAuditChain(db), { ok: true });
  });

  test("puts the rubric's criterion ids and the output into the prompt", async () => {
    let seen = "";
    const provider = new StubEvaluationProvider((p: { user: string; schema: Record<string, unknown> }) => {
      seen = p.user;
      return allPass();
    });
    const { deps, tenant } = setup(provider);
    await runEvaluation(deps, tenant.id, request());
    assert.ok(seen.includes("factual_accuracy"));
    assert.ok(seen.includes(OUTPUT));
  });

  test("retries once after invalid output, then succeeds", async () => {
    let n = 0;
    const provider = new StubEvaluationProvider(() => (n++ === 0 ? { nonsense: true } : allPass()));
    const { deps, tenant } = setup(provider);
    const rec = await runEvaluation(deps, tenant.id, request());
    assert.equal(rec.status, "completed");
    assert.equal(rec.provenance.attempts, 2);
  });

  test("escalates with no score when the model keeps returning invalid output", async () => {
    const { deps, tenant } = setup(new StubEvaluationProvider({ nonsense: true }));
    const rec = await runEvaluation(deps, tenant.id, request());
    assert.equal(rec.status, "escalated");
    assert.equal(rec.score, null);
    assert.equal(rec.error?.code, "invalid_model_output");
  });

  test("retries transient provider errors but not refusals", async () => {
    const flaky = new StubEvaluationProvider(() => {
      throw new RetryableProviderError("529 overloaded");
    });
    const a = setup(flaky);
    assert.equal((await runEvaluation(a.deps, a.tenant.id, request())).provenance.attempts, 2);

    const refusing = new StubEvaluationProvider(() => {
      throw new ProviderRefusalError("declined");
    });
    const b = setup(refusing);
    const rec = await runEvaluation(b.deps, b.tenant.id, request());
    assert.equal(rec.provenance.attempts, 1);
    assert.equal(rec.error?.code, "model_declined");
    assert.equal(rec.status, "escalated");
  });

  test("times out a hung provider and escalates", async () => {
    const hung: EvaluationProvider = { name: "hung", model: "hung", evaluate: () => new Promise(() => {}) };
    const { deps, tenant } = setup(hung);
    const rec = await runEvaluation({ ...deps, maxAttempts: 1 }, tenant.id, request());
    assert.equal(rec.status, "escalated");
    assert.equal(rec.error?.code, "provider_error");
    assert.match(rec.error!.message, /did not answer/);
  });

  test("runs with no provider configured, escalating everything", async () => {
    const { deps, tenant } = setup(null);
    const rec = await runEvaluation(deps, tenant.id, request());
    assert.equal(rec.status, "escalated");
    assert.equal(rec.error?.code, "no_provider");
  });

  test("an unknown rubric is an error before any record is written", async () => {
    const { deps, tenant, db } = setup(new StubEvaluationProvider(allPass()));
    await assert.rejects(runEvaluation(deps, tenant.id, request({ rubric: { id: "nope" } })), /not found/);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM evaluation_audit").get() as { n: number }).n, 0);
  });
});

/* --- Model attribution and fallback ----------------------------------- */

type AnthropicResponse = Parameters<typeof interpretAnthropicResponse>[0];
const REQUESTED = "claude-opus-5-5";
const FALLBACK = "claude-opus-4-8";
const answer = JSON.stringify(allPass());

/** A Messages API response shape, built by hand so no network is involved. */
function apiResponse(over: { model?: string; content?: unknown[]; iterations?: unknown[]; stop_reason?: string }): AnthropicResponse {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: over.model ?? REQUESTED,
    content: over.content ?? [{ type: "text", text: answer }],
    stop_reason: over.stop_reason ?? "end_turn",
    stop_details: null,
    usage: { input_tokens: 1, output_tokens: 1, iterations: over.iterations ?? null },
  } as unknown as AnthropicResponse;
}

const hop = (from: string, to: string) => ({ type: "fallback", from: { model: from }, to: { model: to }, trigger: { type: "refusal" } });
const fallbackUsage = (model: string) => ({ type: "fallback_message", model, input_tokens: 1, output_tokens: 1 });

describe("interpretAnthropicResponse", () => {
  test("no fallback: the requested model is the actual model", () => {
    const r = interpretAnthropicResponse(apiResponse({}), REQUESTED);
    assert.deepEqual(r.attribution, { requestedModel: REQUESTED, actualModel: REQUESTED, fallbackUsed: false, declinedModels: [] });
    assert.deepEqual(r.output, allPass());
  });

  test("mid-answer fallback: records the model that answered and parses only its text", () => {
    const r = interpretAnthropicResponse(
      apiResponse({
        model: FALLBACK,
        content: [{ type: "text", text: '{"criteria": [{"crit' }, hop(REQUESTED, FALLBACK), { type: "text", text: answer }],
        iterations: [{ type: "message", model: REQUESTED }, fallbackUsage(FALLBACK)],
      }),
      REQUESTED,
    );
    assert.deepEqual(r.attribution, { requestedModel: REQUESTED, actualModel: FALLBACK, fallbackUsed: true, declinedModels: [REQUESTED] });
    assert.deepEqual(r.output, allPass());
  });

  test("sticky fallback with no fallback block is still attributed to the fallback model", () => {
    const r = interpretAnthropicResponse(apiResponse({ model: FALLBACK, iterations: [fallbackUsage(FALLBACK)] }), REQUESTED);
    assert.equal(r.attribution.actualModel, FALLBACK);
    assert.equal(r.attribution.fallbackUsed, true);
  });

  test("conflicting signals about who answered are rejected, not guessed", () => {
    const res = apiResponse({
      model: FALLBACK,
      content: [hop(REQUESTED, "claude-sonnet-5"), { type: "text", text: answer }],
      iterations: [fallbackUsage(FALLBACK)],
    });
    assert.throws(() => interpretAnthropicResponse(res, REQUESTED), AttributionError);
  });

  test("a different model with no fallback signal is rejected", () => {
    assert.throws(() => interpretAnthropicResponse(apiResponse({ model: FALLBACK }), REQUESTED), AttributionError);
  });

  test("a fallback answer is rejected when fallback was turned off", () => {
    const res = apiResponse({ model: FALLBACK, iterations: [fallbackUsage(FALLBACK)] });
    assert.throws(() => interpretAnthropicResponse(res, REQUESTED, false), AttributionError);
  });

  test("refusal and truncation are reported as declines", () => {
    assert.throws(() => interpretAnthropicResponse(apiResponse({ stop_reason: "refusal" }), REQUESTED), ProviderRefusalError);
    assert.throws(() => interpretAnthropicResponse(apiResponse({ stop_reason: "max_tokens" }), REQUESTED), ProviderRefusalError);
  });

  test("ignores thinking and other non-text blocks", () => {
    const r = interpretAnthropicResponse(apiResponse({ content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text: answer }] }), REQUESTED);
    assert.deepEqual(r.output, allPass());
  });
});

describe("parseJsonAnswer", () => {
  test("accepts whitespace and one code fence", () => {
    assert.deepEqual(parseJsonAnswer(`\n  ${answer}  \n`), allPass());
    assert.deepEqual(parseJsonAnswer("```json\n" + answer + "\n```"), allPass());
  });

  test("rejects prose around the JSON, two JSON values, and empty text", () => {
    assert.throws(() => parseJsonAnswer(`Here is my evaluation: ${answer}`), MalformedOutputError);
    assert.throws(() => parseJsonAnswer(answer + answer), MalformedOutputError);
    assert.throws(() => parseJsonAnswer("   "), MalformedOutputError);
  });
});

describe("engine model attribution", () => {
  test("a fallback answer is stored with the requested and actual model", async () => {
    const { deps, tenant, db } = setup(new StubEvaluationProvider(allPass(), FALLBACK, REQUESTED));
    const rec = await runEvaluation(deps, tenant.id, request());
    assert.deepEqual(rec.provenance.provider, {
      name: "stub",
      requestedModel: REQUESTED,
      actualModel: FALLBACK,
      fallbackUsed: true,
      declinedModels: [REQUESTED],
    });
    const valid = auditTrail(db, tenant.id, rec.id).find((e) => e.event === "evaluation.model_result_valid")!;
    assert.equal(valid.data["actualModel"], FALLBACK);
    assert.equal(valid.data["requestedModel"], REQUESTED);
  });

  test("an unattributable answer is escalated with no score and no model named", async () => {
    const provider: EvaluationProvider = {
      name: "anthropic",
      model: REQUESTED,
      evaluate: async () => interpretAnthropicResponse(apiResponse({ model: FALLBACK }), REQUESTED),
    };
    const { deps, tenant } = setup(provider);
    const rec = await runEvaluation(deps, tenant.id, request());
    assert.equal(rec.status, "escalated");
    assert.equal(rec.score, null);
    assert.equal(rec.error?.code, "attribution_failed");
    assert.equal(rec.provenance.attempts, 1);
    assert.equal(rec.provenance.provider?.actualModel, null);
    assert.equal(rec.provenance.provider?.requestedModel, REQUESTED);
  });

  test("malformed text gets one retry, then escalates", async () => {
    const provider: EvaluationProvider = {
      name: "anthropic",
      model: REQUESTED,
      evaluate: async () => interpretAnthropicResponse(apiResponse({ content: [{ type: "text", text: "Sorry, here: {" }] }), REQUESTED),
    };
    const { deps, tenant } = setup(provider);
    const rec = await runEvaluation(deps, tenant.id, request());
    assert.equal(rec.provenance.attempts, 2);
    assert.equal(rec.error?.code, "invalid_model_output");
    assert.equal(rec.status, "escalated");
  });
});

/* --- Storage guarantees ------------------------------------------------- */

describe("append-only storage", () => {
  async function stored(): Promise<{ db: Db; id: string }> {
    const { deps, tenant, db } = setup(new StubEvaluationProvider(allPass()));
    const rec = await runEvaluation(deps, tenant.id, request());
    return { db, id: rec.id };
  }

  test("evaluations cannot be updated or deleted", async () => {
    const { db, id } = await stored();
    assert.throws(() => db.prepare("UPDATE evaluations SET status = 'completed' WHERE id = ?").run(id), /immutable/);
    assert.throws(() => db.prepare("DELETE FROM evaluations WHERE id = ?").run(id), /immutable/);
  });

  test("audit rows cannot be updated or deleted", async () => {
    const { db } = await stored();
    assert.throws(() => db.exec("UPDATE evaluation_audit SET event = 'x'"), /append-only/);
    assert.throws(() => db.exec("DELETE FROM evaluation_audit"), /append-only/);
  });

  test("tampering that bypasses the triggers breaks the hash chain", async () => {
    const { db } = await stored();
    db.exec("DROP TRIGGER evaluation_audit_no_update");
    db.exec("UPDATE evaluation_audit SET data = '{}' WHERE seq = 1");
    assert.deepEqual(verifyAuditChain(db), { ok: false, brokenAt: 1 });
  });
});

/* --- HTTP API ----------------------------------------------------------- */

describe("evaluation API", () => {
  async function serve(provider: EvaluationProvider | null = new StubEvaluationProvider(allPass()), rateLimitPerMinute = 60) {
    const db = openDatabase(":memory:");
    const a = createTenant(db, "Tenant A");
    const b = createTenant(db, "Tenant B");
    const keyA = createApiKey(db, a.id, "test").apiKey;
    const keyB = createApiKey(db, b.id, "test").apiKey;
    const server = createApi({ db, registry, provider, timeoutMs: 200, rateLimitPerMinute, log: () => {} });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = (path: string, init: { method?: string; key?: string; body?: unknown } = {}) =>
      fetch(base + path, {
        method: init.method ?? "GET",
        headers: {
          ...(init.key ? { Authorization: `Bearer ${init.key}` } : {}),
          ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    return { db, keyA, keyB, call, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  test("health needs no key; everything else does", async () => {
    const api = await serve();
    try {
      assert.equal((await api.call("/health")).status, 200);
      assert.equal((await api.call("/v1/rubrics")).status, 401);
      assert.equal((await api.call("/v1/rubrics", { key: "hv_not_a_real_key_at_all" })).status, 401);
    } finally {
      await api.close();
    }
  });

  test("POST /v1/evaluations returns a structured, traceable result", async () => {
    const api = await serve();
    try {
      const res = await api.call("/v1/evaluations", { method: "POST", key: api.keyA, body: request() });
      assert.equal(res.status, 201);
      const body = (await res.json()) as Record<string, any>;
      assert.match(body.id, /^evl_/);
      assert.equal(body.status, "completed");
      assert.equal(body.score.overall, 100);
      assert.equal(body.tenantId, undefined);
      assert.equal(body.provenance.promptVersion.startsWith("clinical-output-eval/"), true);
      assert.deepEqual(body.provenance.provider, {
        name: "stub",
        requestedModel: "stub",
        actualModel: "stub",
        fallbackUsed: false,
        declinedModels: [],
      });

      const again = await api.call(`/v1/evaluations/${body.id}`, { key: api.keyA });
      assert.equal(again.status, 200);
      const audit = (await (await api.call(`/v1/evaluations/${body.id}/audit`, { key: api.keyA })).json()) as { data: unknown[] };
      assert.equal(audit.data.length, 3);
    } finally {
      await api.close();
    }
  });

  test("tenants cannot read each other's evaluations", async () => {
    const api = await serve();
    try {
      const created = (await (await api.call("/v1/evaluations", { method: "POST", key: api.keyA, body: request() })).json()) as { id: string };
      assert.equal((await api.call(`/v1/evaluations/${created.id}`, { key: api.keyB })).status, 404);
      assert.equal((await api.call(`/v1/evaluations/${created.id}/audit`, { key: api.keyB })).status, 404);
    } finally {
      await api.close();
    }
  });

  test("invalid input is a 400 with every problem listed", async () => {
    const api = await serve();
    try {
      const res = await api.call("/v1/evaluations", { method: "POST", key: api.keyA, body: { task: "x" } });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: { code: string; details: { problems: string[] } } };
      assert.equal(body.error.code, "validation_error");
      assert.ok(body.error.details.problems.length > 1);
    } finally {
      await api.close();
    }
  });

  test("rate limits per key", async () => {
    const api = await serve(undefined, 2);
    try {
      assert.equal((await api.call("/v1/rubrics", { key: api.keyA })).status, 200);
      assert.equal((await api.call("/v1/rubrics", { key: api.keyA })).status, 200);
      assert.equal((await api.call("/v1/rubrics", { key: api.keyA })).status, 429);
      assert.equal((await api.call("/v1/rubrics", { key: api.keyB })).status, 200);
    } finally {
      await api.close();
    }
  });
});
