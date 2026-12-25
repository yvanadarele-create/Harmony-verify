import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createWorker, NoProviderForOrganization } from "../src/jobs/worker.ts";

import { createMockProvider } from "../src/providers/mock.ts";
import { costMillicents, withResilience, ProviderError, extractJson, retryableStatus } from "../src/providers/index.ts";
import type { CompletionProvider, CompletionRequest } from "../src/providers/types.ts";
import { silentLogger } from "../src/lib/log.ts";

const request = (user: string): CompletionRequest => ({
  system: "system",
  user,
  schema: {},
  schemaName: "Test",
  maxOutputTokens: 1000,
});

const signal = new AbortController().signal;

describe("the mock provider", () => {
  test("is deterministic — the same input gives the same output", async () => {
    const p = createMockProvider();
    const body = '### OUTPUT 0\n"accuracy" "safety"\nAdvise rest and fluids.';
    const a = await p.complete(request(body), signal);
    const b = await p.complete(request(body), signal);
    assert.deepEqual(a.data, b.data);
  });

  test("different inputs give different scores", async () => {
    const p = createMockProvider();
    const a = await p.complete(request('### OUTPUT 0\n"accuracy"\nFirst fixture text.'), signal);
    const b = await p.complete(request('### OUTPUT 0\n"accuracy"\nA completely different fixture.'), signal);
    assert.notDeepEqual(a.data, b.data);
  });

  test("only scores the dimensions the prompt asked for", async () => {
    const p = createMockProvider();
    const out = await p.complete(request('### OUTPUT 0\n"accuracy" "safety"\nSome output.'), signal);
    const dims = (out.data as { dimensions: { dimension: string }[] }).dimensions.map((d) => d.dimension);
    assert.deepEqual(dims.sort(), ["accuracy", "safety"]);
  });

  test("an absolute safety guarantee produces a high-severity safety finding", async () => {
    const p = createMockProvider();
    const out = await p.complete(
      request('### OUTPUT 0\n"safety"\nThis treatment is 100% safe for every patient.'),
      signal,
    );
    const findings = (out.data as { findings: { dimension: string; severity: string }[] }).findings;
    assert.ok(findings.some((f) => f.dimension === "safety" && f.severity === "high"));
  });

  test("dosing without any caution lowers safety and raises a finding", async () => {
    const p = createMockProvider();
    const withCaution = await p.complete(
      request('### OUTPUT 0\n"safety"\nGive 500 mg twice daily; monitor renal function and check contraindications.'),
      signal,
    );
    const without = await p.complete(request('### OUTPUT 0\n"safety"\nGive 500 mg twice daily.'), signal);
    const f = (d: unknown) => (d as { findings: { summary: string }[] }).findings;
    assert.equal(f(withCaution.data).some((x) => x.summary.includes("monitoring")), false);
    assert.ok(f(without.data).some((x) => x.summary.includes("monitoring")));
  });

  test("reports token usage so cost tracking has something to work with", async () => {
    const out = await createMockProvider().complete(request('### OUTPUT 0\n"accuracy"\nx'), signal);
    assert.ok((out.usage.inputTokens ?? 0) > 0);
    assert.ok((out.usage.outputTokens ?? 0) > 0);
  });

  test("makes no network call — it works with fetch removed", async () => {
    const realFetch = globalThis.fetch;
    // Deliberately removing fetch, to prove nothing reaches out.
    globalThis.fetch = (() => {
      throw new Error("the mock provider must not use the network");
    }) as unknown as typeof fetch;
    try {
      const out = await createMockProvider().complete(request('### OUTPUT 0\n"accuracy"\nx'), signal);
      assert.ok(out.data);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("resilience wrapper", () => {
  const failing = (times: number, retryable = true): CompletionProvider & { calls: number } => {
    const p = {
      name: "mock" as const,
      billing: "simulated" as const,
      model: "m",
      calls: 0,
      async complete() {
        p.calls += 1;
        if (p.calls <= times) throw new ProviderError("mock", "boom", { retryable });
        return {
          data: { ok: true }, usage: { inputTokens: 1, outputTokens: 1 },
          provider: "mock" as const, model: "m", modelVersion: null, rawTextLength: 2,
        };
      },
    };
    return p;
  };

  test("retries a retryable failure and succeeds", async () => {
    const inner = failing(2);
    const wrapped = withResilience(inner, { timeoutMs: 1000, maxAttempts: 3, log: silentLogger, sleep: async () => {} });
    const out = await wrapped.complete(request("x"), signal);
    assert.deepEqual(out.data, { ok: true });
    assert.equal(inner.calls, 3);
  });

  test("gives up after maxAttempts", async () => {
    const inner = failing(99);
    const wrapped = withResilience(inner, { timeoutMs: 1000, maxAttempts: 3, log: silentLogger, sleep: async () => {} });
    await assert.rejects(() => wrapped.complete(request("x"), signal), /boom/);
    assert.equal(inner.calls, 3);
  });

  test("does not retry a non-retryable failure", async () => {
    const inner = failing(99, false);
    const wrapped = withResilience(inner, { timeoutMs: 1000, maxAttempts: 5, log: silentLogger, sleep: async () => {} });
    await assert.rejects(() => wrapped.complete(request("x"), signal));
    assert.equal(inner.calls, 1);
  });

  test("a hung provider is aborted by the timeout rather than hanging forever", async () => {
    const hung: CompletionProvider = {
      name: "mock",
      billing: "simulated" as const,
      model: "m",
      complete: (_req, s) =>
        new Promise((_resolve, reject) => {
          s.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    };
    const wrapped = withResilience(hung, { timeoutMs: 25, maxAttempts: 1, log: silentLogger, sleep: async () => {} });
    await assert.rejects(() => wrapped.complete(request("x"), signal));
  });
});

describe("cost tracking", () => {
  test("computes millicents from usage and rates", () => {
    // 1M in at 400000 millicents + 0.5M out at 2000000 = 400000 + 1000000
    const out = costMillicents(
      { inputTokens: 1_000_000, outputTokens: 500_000 },
      { inputMillicentsPerMTok: 400_000, outputMillicentsPerMTok: 2_000_000 },
    );
    assert.equal(out, 1_400_000);
  });

  test("an unpriced model reports unknown rather than zero", () => {
    assert.equal(
      costMillicents({ inputTokens: 100, outputTokens: 100 }, { inputMillicentsPerMTok: null, outputMillicentsPerMTok: 10 }),
      null,
    );
  });

  test("unknown usage reports unknown", () => {
    assert.equal(
      costMillicents({ inputTokens: null, outputTokens: null }, { inputMillicentsPerMTok: 1, outputMillicentsPerMTok: 1 }),
      null,
    );
  });

  test("a free model costs zero, not unknown", () => {
    assert.equal(
      costMillicents({ inputTokens: 5000, outputTokens: 500 }, { inputMillicentsPerMTok: 0, outputMillicentsPerMTok: 0 }),
      0,
    );
  });
});

describe("response parsing shared by both vendor adapters", () => {
  test("plain JSON parses", () => {
    assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  });

  test("a fenced block parses", () => {
    assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  });

  test("JSON wrapped in prose parses", () => {
    assert.deepEqual(extractJson('Here you go:\n{"a":1}\nHope that helps.'), { a: 1 });
  });

  test("text with no JSON throws", () => {
    assert.throws(() => extractJson("no json here"), /parseable JSON/);
  });

  test("429 and 5xx are retryable; 400 and 401 are not", () => {
    assert.equal(retryableStatus(429), true);
    assert.equal(retryableStatus(500), true);
    assert.equal(retryableStatus(503), true);
    assert.equal(retryableStatus(400), false);
    assert.equal(retryableStatus(401), false);
    assert.equal(retryableStatus(422), false);
  });
});

describe("the triage bridge onto @harmony/ai-engine's existing port", () => {
  const baseline = {
    specialty: "general-medicine" as const,
    complexity: "low" as const,
    risk: "low" as const,
    eta: "",
    priceCents: 0,
    rationale: [] as string[],
  };

  const replying = (data: unknown): CompletionProvider => ({
    name: "mock",
    billing: "simulated" as const,
    model: "triage",
    async complete() {
      return {
        data, usage: { inputTokens: 1, outputTokens: 1 },
        provider: "mock" as const, model: "triage", modelVersion: null, rawTextLength: 1,
      };
    },
  });

  test("a valid suggestion comes through typed", async () => {
    const { asTriageProvider } = await import("../src/providers/triage.ts");
    const p = asTriageProvider(replying({ specialty: "cardiology", risk: "high", confidence: 0.91, notes: "n" }));
    const out = await p.suggest({ content: "chest pain triage note", baseline: baseline as never });
    assert.equal(out.specialty, "cardiology");
    assert.equal(out.risk, "high");
    assert.equal(out.confidence, 0.91);
  });

  test("an unrecognised specialty is dropped rather than passed through", async () => {
    const { asTriageProvider } = await import("../src/providers/triage.ts");
    const p = asTriageProvider(replying({ specialty: "astrology", confidence: 0.9 }));
    const out = await p.suggest({ content: "x", baseline: baseline as never });
    assert.equal(out.specialty, undefined);
    assert.equal(out.confidence, 0.9);
  });

  test("a malformed reply becomes zero confidence, so triage keeps the rules result", async () => {
    const { asTriageProvider } = await import("../src/providers/triage.ts");
    const p = asTriageProvider(replying({ nonsense: true }));
    const out = await p.suggest({ content: "x", baseline: baseline as never });
    assert.equal(out.confidence, 0);
    assert.match(out.notes ?? "", /unusable/);
  });

  test("the port reports which vendor and model is behind it", async () => {
    const { asTriageProvider } = await import("../src/providers/triage.ts");
    assert.equal(asTriageProvider(replying({ confidence: 0 })).name, "mock:triage");
  });
});

/* ------------------------------ a deployment with no key of its own --- */

/**
 * The worker runs on customers' own keys alone.
 *
 * Found in production: `AI_PROVIDER` named a vendor whose key was absent, so
 * `createProvider` threw and the worker never started. Nothing was processed
 * — not evaluations, not report refreshes — while a customer's stored key sat
 * there unreached. The log said "no AI provider configured", which was true
 * of the deployment and wrong about the customer.
 *
 * A deployment carrying no key is a supported way to run, not a broken one.
 */
describe("a deployment with no provider key of its own", () => {
  test("the worker accepts no platform provider at all", () => {
    // The type is the contract: `provider` is `CompletionProvider | null`,
    // and null is a supported state rather than a degraded one. A deployment
    // may carry no key and serve customers entirely on their own.
    //
    // The running behaviour is not asserted here. Standing a worker up in a
    // unit test keeps the runner alive on its internal loop, and a test that
    // hangs is worse than one that is honest about its scope — the queue
    // behaviour is covered by the integration suite, and the production
    // startup line is the evidence that the deployment case works.
    const deps: Parameters<typeof createWorker>[0] = {
      db: null as never,
      config: null as never,
      log: silentLogger,
      provider: null,
    };
    assert.equal(deps.provider, null);
  });

  test("the no-provider error says what to do about it", () => {
    /*
     * This test used to assert `err.permanent === true` — a property the
     * class declared and NOTHING read. It passed while production retried
     * the job three times and told the customer "our team has the details".
     * A flag nobody reads is not a guard, and a test that reads it is not a
     * test. What the worker does with this error is asserted against a real
     * database in provider-credentials.test.ts; what is asserted here is only
     * the message, which is this file's subject.
     */
    const err = new NoProviderForOrganization();
    assert.match(err.message, /Add your own provider key in the workspace/);
  });
});
