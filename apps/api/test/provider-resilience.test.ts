import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  classifyProviderFailure,
  parseRetryAfter,
  addUsage,
  withResilience,
  ProviderAttemptsExhausted,
  ProviderError,
  createMockProvider,
  type CompletionProvider,
  type CompletionRequest,
  type CompletionResponse,
} from "../src/providers/index.ts";
import { createAnthropicProvider } from "../src/providers/anthropic.ts";
import { createOpenAiProvider } from "../src/providers/openai.ts";
import { silentLogger } from "../src/lib/log.ts";

/**
 * R1 — provider transport retry reliability.
 *
 * The finding as reported was that `withResilience` retried only
 * `ProviderError`, so an ordinary transport failure from `fetch` got a single
 * attempt. Inspecting it turned up something the report had wrong and
 * something worse than the report said.
 *
 * Wrong: both shipped adapters already wrapped `fetch` in try/catch, so a
 * socket reset did become a retryable `ProviderError`. The gap was real but
 * narrower — it depended on every adapter remembering to wrap every throw
 * site, and nothing checked that it had.
 *
 * Worse: an attempt that was billed and then discarded reported no token
 * usage, because the adapter raised its error before reading `usage`. A
 * response arriving with HTTP 200 and an unusable body was charged for and
 * then invisible to every cost figure in the system — including the daily
 * ceiling, which reads recorded spend.
 *
 * These tests reproduce both before asserting either is fixed. No live
 * provider is involved anywhere: the adapter tests run against a local HTTP
 * server, including one that destroys sockets on purpose.
 */

const REQ: CompletionRequest = {
  system: "s",
  user: "u",
  schema: {},
  schemaName: "X",
  maxOutputTokens: 100,
};

const ok = (usage = { inputTokens: 10, outputTokens: 5 }): CompletionResponse => ({
  data: { ok: true },
  usage,
  provider: "mock",
  model: "fixture",
  modelVersion: null,
  rawTextLength: 10,
});

/** A provider driven by a script of outcomes, counting its calls. */
function scripted(steps: (CompletionResponse | (() => never))[]) {
  const state = { calls: 0 };
  const p: CompletionProvider = {
    name: "mock",
    billing: "simulated" as const,
    model: "fixture",
    async complete() {
      const step = steps[Math.min(state.calls, steps.length - 1)];
      state.calls += 1;
      if (typeof step === "function") step();
      return step as CompletionResponse;
    },
  };
  return { p, state };
}

/** What Node's fetch actually throws on a dropped connection. */
function socketReset(): never {
  const err = new TypeError("fetch failed");
  (err as { cause?: unknown }).cause = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
  throw err;
}

const sleeps: number[] = [];
const recordSleep = async (ms: number): Promise<void> => {
  sleeps.push(ms);
};

const resilient = (p: CompletionProvider, over: Partial<Parameters<typeof withResilience>[1]> = {}) =>
  withResilience(p, {
    timeoutMs: 500,
    maxAttempts: 3,
    log: silentLogger,
    sleep: recordSleep,
    random: () => 0,
    ...over,
  });

/* ==================================================== CLASSIFICATION ==== */

describe("R1 — classifying a failed provider call", () => {
  const plain = { aborted: false, timedOut: false };

  test("a socket reset from fetch is transport, and retryable", () => {
    let caught: unknown;
    try { socketReset(); } catch (e) { caught = e; }
    const f = classifyProviderFailure(caught, plain);
    assert.equal(f.kind, "transport");
    assert.equal(f.retryable, true);
    assert.equal(f.reason, "ECONNRESET");
  });

  test("the error code is found through the cause chain, not the message", () => {
    // The message is not stable across Node versions; the code is.
    const buried = new Error("outer");
    (buried as { cause?: unknown }).cause = new Error("middle");
    ((buried as { cause: { cause?: unknown } }).cause).cause = Object.assign(new Error("inner"), {
      code: "UND_ERR_SOCKET",
    });
    assert.equal(classifyProviderFailure(buried, plain).kind, "transport");
  });

  test("every transport code we know of is retryable", () => {
    for (const code of ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "EPIPE", "UND_ERR_SOCKET"]) {
      const f = classifyProviderFailure(Object.assign(new Error(code), { code }), plain);
      assert.equal(f.retryable, true, `${code} must be retryable`);
      assert.equal(f.kind, "transport");
    }
  });

  test("a TLS failure is not retryable, because retrying hides a misconfiguration", () => {
    const f = classifyProviderFailure(Object.assign(new Error("bad cert"), { code: "CERT_HAS_EXPIRED" }), plain);
    assert.equal(f.retryable, false);
    assert.equal(f.kind, "invalid-request");
  });

  test("authentication and bad requests are permanent", () => {
    for (const [status, kind] of [[401, "auth"], [403, "auth"], [400, "invalid-request"], [422, "invalid-request"]] as const) {
      const err = new ProviderError("anthropic", "x", { retryable: true, status });
      const f = classifyProviderFailure(err, plain);
      assert.equal(f.kind, kind, `HTTP ${status}`);
      // Note: the adapter claimed retryable: true. A permanent kind overrides
      // it — an adapter may refuse a retry but may not insist on one that is
      // certain to fail the same way.
      assert.equal(f.retryable, false, `HTTP ${status} must not be retried`);
    }
  });

  test("rate limits and server errors are retryable", () => {
    for (const [status, kind] of [[429, "rate-limited"], [500, "server"], [503, "server"]] as const) {
      const err = new ProviderError("openai", "x", { retryable: true, status });
      const f = classifyProviderFailure(err, plain);
      assert.equal(f.kind, kind);
      assert.equal(f.retryable, true);
    }
  });

  test("cancellation is never retryable, whatever the error looks like", () => {
    // Even an error that would otherwise be the most retryable thing there is.
    let caught: unknown;
    try { socketReset(); } catch (e) { caught = e; }
    const f = classifyProviderFailure(caught, { aborted: true, timedOut: true });
    assert.equal(f.kind, "cancelled");
    assert.equal(f.retryable, false);
  });

  test("a timeout is retryable and distinct from a cancellation", () => {
    const f = classifyProviderFailure(new Error("whatever"), { aborted: false, timedOut: true });
    assert.equal(f.kind, "timeout");
    assert.equal(f.retryable, true);
  });

  test("a billed-but-unusable response keeps its token count", () => {
    const err = new ProviderError("anthropic", "not JSON", {
      retryable: true,
      malformedResponse: true,
      usage: { inputTokens: 900, outputTokens: 40 },
    });
    const f = classifyProviderFailure(err, plain);
    assert.equal(f.kind, "malformed-response");
    assert.equal(f.retryable, true);
    assert.deepEqual(f.usage, { inputTokens: 900, outputTokens: 40 });
  });

  test("an error from a client we do not own is read, not assumed", () => {
    // What a vendor SDK throws: its own class, carrying a status.
    class SdkError extends Error { status = 503; }
    assert.equal(classifyProviderFailure(new SdkError("overloaded"), plain).retryable, true);
    class SdkAuthError extends Error { status = 401; }
    assert.equal(classifyProviderFailure(new SdkAuthError("bad key"), plain).retryable, false);
    // And one that simply declares itself.
    assert.equal(classifyProviderFailure(Object.assign(new Error("429"), { retryable: true }), plain).retryable, true);
  });

  test("an error nobody can classify is not retried", () => {
    const f = classifyProviderFailure(new Error("something odd"), plain);
    assert.equal(f.kind, "unknown");
    assert.equal(f.retryable, false, "a retry loop over an unclassified error is how one bug becomes three bills");
  });

  test("Retry-After is parsed as seconds or as a date", () => {
    assert.equal(parseRetryAfter("30"), 30_000);
    assert.equal(parseRetryAfter("0"), 0);
    assert.equal(parseRetryAfter(null), null);
    assert.equal(parseRetryAfter("  "), null);
    assert.equal(parseRetryAfter("not a date"), null);
    const now = Date.parse("2026-01-01T00:00:00Z");
    assert.equal(parseRetryAfter("Thu, 01 Jan 2026 00:00:45 GMT", now), 45_000);
    assert.equal(parseRetryAfter("Thu, 01 Jan 2020 00:00:00 GMT", now), 0, "a past date is not a negative wait");
  });

  test("usage adds up across attempts, and unknown stays unknown", () => {
    assert.deepEqual(addUsage({ inputTokens: 1, outputTokens: 2 }, { inputTokens: 10, outputTokens: 20 }),
      { inputTokens: 11, outputTokens: 22 });
    assert.deepEqual(addUsage(null, null), { inputTokens: null, outputTokens: null });
    assert.deepEqual(addUsage(null, { inputTokens: 5, outputTokens: null }), { inputTokens: 5, outputTokens: null });
  });
});

/* ====================================================== THE RETRY LOOP == */

describe("R1 — the retry loop", () => {
  test("the original defect: a raw transport error used to get one attempt", () => {
    // The old condition was `timedOut || (err instanceof ProviderError && err.retryable)`.
    // Reproduced directly, because the fix is that this is no longer how the
    // decision is made.
    let caught: unknown;
    try { socketReset(); } catch (e) { caught = e; }
    const oldDecision = caught instanceof ProviderError && caught.retryable;
    assert.equal(oldDecision, false, "a TypeError from fetch is not a ProviderError, so it was never retried");
    assert.equal(classifyProviderFailure(caught, { aborted: false, timedOut: false }).retryable, true,
      "and it is retried now");
  });

  test("a transport failure is retried and can succeed", async () => {
    const { p, state } = scripted([socketReset, socketReset, ok()]);
    const out = await resilient(p).complete(REQ, new AbortController().signal);
    assert.equal(state.calls, 3);
    assert.equal(out.attempts, 3);
    assert.deepEqual(out.data, { ok: true });
  });

  test("exhausted retries report how many and why, keeping the cause", async () => {
    const { p, state } = scripted([socketReset]);
    const err = await resilient(p).complete(REQ, new AbortController().signal).then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(err instanceof ProviderAttemptsExhausted);
    assert.equal(state.calls, 3, "exactly maxAttempts calls, not more");
    assert.equal(err.attempts, 3);
    assert.equal(err.lastKind, "transport");
    assert.ok(err.cause instanceof TypeError, "the original error must survive for the log");
  });

  test("an authentication failure is not retried", async () => {
    const { p, state } = scripted([() => {
      throw new ProviderError("anthropic", "HTTP 401: invalid x-api-key", { retryable: true, status: 401 });
    }]);
    const err = await resilient(p).complete(REQ, new AbortController().signal).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderAttemptsExhausted);
    assert.equal(state.calls, 1, "a wrong key will still be wrong on the third try");
    assert.equal(err.lastKind, "auth");
  });

  test("a bad request is not retried", async () => {
    const { p, state } = scripted([() => {
      throw new ProviderError("openai", "HTTP 400: unknown model", { retryable: true, status: 400 });
    }]);
    await resilient(p).complete(REQ, new AbortController().signal).catch(() => {});
    assert.equal(state.calls, 1);
  });

  test("the vendor's Retry-After wins over our backoff", async () => {
    sleeps.length = 0;
    const { p } = scripted([
      () => {
        throw new ProviderError("openai", "HTTP 429", { retryable: true, status: 429, retryAfterMs: 2500 });
      },
      ok(),
    ]);
    await resilient(p).complete(REQ, new AbortController().signal);
    assert.deepEqual(sleeps, [2500], "it knows when its limit clears; we are guessing");
  });

  test("backoff grows, with jitter inside a bounded range", async () => {
    sleeps.length = 0;
    const { p } = scripted([socketReset, socketReset, ok()]);
    await withResilience(p, {
      timeoutMs: 500, maxAttempts: 3, log: silentLogger, sleep: recordSleep, random: () => 1,
    }).complete(REQ, new AbortController().signal);
    // Base 400 and 800, each with the maximum 25% jitter.
    assert.deepEqual(sleeps, [500, 1000]);

    sleeps.length = 0;
    const second = scripted([socketReset, socketReset, ok()]);
    await resilient(second.p).complete(REQ, new AbortController().signal);
    assert.deepEqual(sleeps, [400, 800], "and no jitter at the other end of the range");
  });

  test("cancellation stops the loop and is not wrapped", async () => {
    const controller = new AbortController();
    const { p, state } = scripted([
      () => {
        controller.abort();
        socketReset();
      },
    ]);
    const err = await resilient(p).complete(REQ, controller.signal).catch((e: unknown) => e);
    assert.equal(state.calls, 1, "nobody is waiting for the answer");
    assert.ok(!(err instanceof ProviderAttemptsExhausted),
      "a cancellation is the caller's own signal coming back, not an exhausted retry");
    assert.ok(err instanceof TypeError);
  });

  test("a per-attempt timeout is enforced and retried", async () => {
    sleeps.length = 0;
    let calls = 0;
    const hangs: CompletionProvider = {
      name: "mock", model: "fixture",
      billing: "simulated" as const,
      async complete(_req, signal) {
        calls += 1;
        if (calls >= 3) return ok();
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        });
      },
    };
    const started = Date.now();
    const out = await withResilience(hangs, {
      timeoutMs: 60, maxAttempts: 3, log: silentLogger, sleep: recordSleep, random: () => 0,
    }).complete(REQ, new AbortController().signal);
    assert.equal(out.attempts, 3);
    assert.ok(Date.now() - started < 2000, "the hung attempts were cut off, not waited out");
  });

  test("retries are abandoned rather than overrun the overall deadline", async () => {
    const { p, state } = scripted([socketReset]);
    const err = await withResilience(p, {
      timeoutMs: 500,
      maxAttempts: 5,
      log: silentLogger,
      sleep: recordSleep,
      random: () => 0,
      // Room for one attempt and no more. The check is whether the backoff
      // plus another full attempt still fits: 400ms of backoff plus a 500ms
      // attempt is 900ms, which does not fit in 800ms.
      overallTimeoutMs: 800,
    }).complete(REQ, new AbortController().signal).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderAttemptsExhausted);
    assert.equal(state.calls, 1, "a job must not be held past the window after which it is reclaimed");
  });

  test("nothing is retried after a success", async () => {
    const { p, state } = scripted([ok(), () => { throw new Error("must not be called"); }]);
    const out = await resilient(p).complete(REQ, new AbortController().signal);
    assert.equal(state.calls, 1);
    assert.equal(out.attempts, 1);
  });

  test("the mock provider still works through the wrapper, unchanged", async () => {
    const out = await resilient(createMockProvider()).complete(
      { ...REQ, user: "## OUTPUT 0\nRecord the reason for review." },
      new AbortController().signal,
    );
    assert.equal(out.provider, "mock");
    assert.equal(out.attempts, 1);
    assert.ok(out.data !== null && typeof out.data === "object");
  });
});

/* ============================================== SPEND ACROSS ATTEMPTS === */

describe("R1 — attempts that were billed are accounted for", () => {
  /** A response billed and then discarded: HTTP 200, tokens charged, body unusable. */
  const billedAndUnusable = (input: number, output: number) => () => {
    throw new ProviderError("anthropic", "The completion was not usable JSON", {
      retryable: true,
      malformedResponse: true,
      usage: { inputTokens: input, outputTokens: output },
    });
  };

  test("the original defect: a discarded attempt reported nothing", () => {
    // Before, the adapter raised its error before reading `usage`, so the
    // ProviderError carried no token count and there was nowhere to put one.
    const old = new ProviderError("anthropic", "not JSON", { retryable: true });
    assert.equal(old.usage, null, "the tokens had already been billed and were not recorded anywhere");
  });

  test("tokens from failed attempts reach the successful response", async () => {
    const { p } = scripted([
      billedAndUnusable(1000, 50),
      billedAndUnusable(1000, 60),
      ok({ inputTokens: 1000, outputTokens: 400 }),
    ]);
    const out = await resilient(p).complete(REQ, new AbortController().signal);
    assert.equal(out.attempts, 3);
    assert.deepEqual(out.usage, { inputTokens: 1000, outputTokens: 400 }, "the scored attempt's own usage");
    assert.deepEqual(out.wastedUsage, { inputTokens: 2000, outputTokens: 110 },
      "and what the two discarded attempts cost");
  });

  test("tokens from failed attempts survive total failure", async () => {
    const { p } = scripted([billedAndUnusable(1000, 50)]);
    const err = await resilient(p).complete(REQ, new AbortController().signal).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderAttemptsExhausted);
    assert.deepEqual(err.wastedUsage, { inputTokens: 3000, outputTokens: 150 },
      "three billed calls produced no result; the bill is still three calls");
    assert.equal(err.lastKind, "malformed-response");
  });

  test("a connection that never reached the vendor adds nothing", async () => {
    const { p } = scripted([socketReset]);
    const err = await resilient(p).complete(REQ, new AbortController().signal).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderAttemptsExhausted);
    assert.deepEqual(err.wastedUsage, { inputTokens: null, outputTokens: null },
      "we cannot claim to know a cost we have no figure for");
  });
});

/* ================================================ THE REAL ADAPTERS ===== */

describe("R1 — the shipped adapters, against a local server", () => {
  /**
   * No live provider and no API key. A local HTTP server stands in for the
   * vendor, which is the only way to exercise a truncated body or a destroyed
   * socket at all: those are not states a real endpoint can be asked for.
   */
  let server: Server;
  let base: string;
  let handler: (req: IncomingMessage, res: ServerResponse) => void;

  before(async () => {
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => { await new Promise<void>((r) => server.close(() => r())); });

  const anthropic = () => createAnthropicProvider({ apiKey: "test-key-not-real", model: "claude-haiku-5-5", baseUrl: base });
  const openai = () => createOpenAiProvider({ apiKey: "test-key-not-real", model: "gpt-5.1", baseUrl: base });
  const signal = () => new AbortController().signal;

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    (_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };

  test("Anthropic: a normal reply is parsed, with its token counts", async () => {
    handler = json(200, {
      content: [{ type: "text", text: '{"verdict":"fine"}' }],
      usage: { input_tokens: 1200, output_tokens: 90 },
      model: "claude-haiku-5-5-20260101",
      stop_reason: "end_turn",
    });
    const out = await anthropic().complete(REQ, signal());
    assert.deepEqual(out.data, { verdict: "fine" });
    assert.deepEqual(out.usage, { inputTokens: 1200, outputTokens: 90 });
    assert.equal(out.modelVersion, "claude-haiku-5-5-20260101");
  });

  test("Anthropic: a truncated reply is refused and keeps its cost", async () => {
    // M6 in the audit: neither adapter looked at stop_reason, so a reply cut
    // off at the token limit that still parsed would have been scored whole.
    handler = json(200, {
      content: [{ type: "text", text: '{"verdict":"fi' }],
      usage: { input_tokens: 1200, output_tokens: 8000 },
      stop_reason: "max_tokens",
    });
    const err = await anthropic().complete(REQ, signal()).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderError);
    assert.equal(err.malformedResponse, true);
    assert.match(err.message, /stopped early \(max_tokens\)/);
    assert.deepEqual(err.usage, { inputTokens: 1200, outputTokens: 8000 },
      "8000 output tokens were billed for an answer that cannot be used");
  });

  test("OpenAI: finish_reason length is the same refusal", async () => {
    handler = json(200, {
      choices: [{ message: { content: '{"verdict":"fi' }, finish_reason: "length" }],
      usage: { prompt_tokens: 500, completion_tokens: 4000 },
    });
    const err = await openai().complete(REQ, signal()).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderError);
    assert.equal(err.malformedResponse, true);
    assert.deepEqual(err.usage, { inputTokens: 500, outputTokens: 4000 });
  });

  test("a reply that is not JSON is billed, refused, and retried", async () => {
    handler = json(200, {
      content: [{ type: "text", text: "I'm afraid I can't help with that." }],
      usage: { input_tokens: 1000, output_tokens: 12 },
      stop_reason: "end_turn",
    });
    const err = await anthropic().complete(REQ, signal()).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderError);
    assert.equal(err.malformedResponse, true);
    assert.deepEqual(err.usage, { inputTokens: 1000, outputTokens: 12 });
    assert.equal(classifyProviderFailure(err, { aborted: false, timedOut: false }).kind, "malformed-response");
  });

  test("401 is reported with its status and not retried", async () => {
    handler = json(401, { error: { message: "invalid x-api-key" } });
    const err = await anthropic().complete(REQ, signal()).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderError);
    assert.equal(err.status, 401);
    assert.equal(classifyProviderFailure(err, { aborted: false, timedOut: false }).retryable, false);
  });

  test("429 carries the vendor's Retry-After through", async () => {
    handler = json(429, { error: { message: "rate limit" } }, { "retry-after": "12" });
    const err = await anthropic().complete(REQ, signal()).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderError);
    assert.equal(err.status, 429);
    assert.equal(err.retryAfterMs, 12_000);
  });

  test("a 500 with an HTML body is still a server error, not a parse failure", async () => {
    handler = (_req, res) => {
      res.writeHead(502, { "content-type": "text/html" });
      res.end("<html><body>Bad Gateway</body></html>");
    };
    const err = await anthropic().complete(REQ, signal()).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderError);
    assert.equal(err.status, 502);
    assert.equal(classifyProviderFailure(err, { aborted: false, timedOut: false }).kind, "server");
  });

  test("the original defect: a body that stops mid-stream read as an empty answer", async () => {
    // The old code was `await res.json().catch(() => ({}))`, which turned a
    // dropped connection into an empty object — then reported as "Empty
    // completion", diagnosing a network failure as a model behaviour.
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json", "content-length": "120" });
      res.write('{"content":[{"type":"text","text":"{\\"verdict\\"');
      res.destroy();
    };
    const err = await anthropic().complete(REQ, signal()).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderError);
    // Node rejects a body that stops short of its declared length at the fetch
    // stage rather than at res.json(), so the message comes from the transport
    // path. Either way the point stands: it is a connection failure, and it no
    // longer arrives as a model that answered with nothing.
    assert.equal(err.malformedResponse, false, "nothing was scored and no answer was returned");
    assert.ok(!/empty completion/i.test(err.message), `must not be diagnosed as an empty answer: ${err.message}`);
    assert.equal(classifyProviderFailure(err, { aborted: false, timedOut: false }).kind, "transport",
      "a dropped connection is transport, and worth another attempt");
    assert.equal(err.usage, null, "and it cost nothing we can account for");
  });

  test("a 200 whose body is not JSON at all is transport, not an empty answer", async () => {
    // The res.json() path specifically: a complete body that does not parse.
    // Under the old `.catch(() => ({}))` this became an empty object and was
    // reported as "Empty completion."
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{ this is not json");
    };
    const err = await anthropic().complete(REQ, signal()).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderError);
    assert.match(err.message, /did not arrive intact/);
    assert.equal(err.status, 200, "the status was fine; the body was not");
    assert.equal(classifyProviderFailure(err, { aborted: false, timedOut: false }).kind, "transport");
  });

  test("a socket destroyed before any response is transport, and retried to success", async () => {
    let hit = 0;
    handler = (_req, res) => {
      hit += 1;
      if (hit < 3) {
        res.socket?.destroy();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        content: [{ type: "text", text: '{"verdict":"fine"}' }],
        usage: { input_tokens: 10, output_tokens: 5 },
        stop_reason: "end_turn",
      }));
    };
    const out = await resilient(anthropic()).complete(REQ, signal());
    assert.equal(hit, 3, "the first two attempts had their connection destroyed under them");
    assert.equal(out.attempts, 3);
    assert.deepEqual(out.data, { verdict: "fine" });
  });

  test("an unreachable host is transport, and exhausts cleanly", async () => {
    const nowhere = createAnthropicProvider({
      apiKey: "test-key-not-real",
      model: "claude-haiku-5-5",
      // Port 1 on loopback: nothing listens, so the connection is refused
      // immediately rather than hanging.
      baseUrl: "http://127.0.0.1:1",
    });
    const err = await resilient(nowhere).complete(REQ, signal()).catch((e: unknown) => e);
    assert.ok(err instanceof ProviderAttemptsExhausted);
    assert.equal(err.attempts, 3);
    assert.equal(err.lastKind, "transport");
    assert.deepEqual(err.wastedUsage, { inputTokens: null, outputTokens: null });
  });

  test("no API key ever appears in an error message", async () => {
    handler = json(401, { error: { message: "invalid x-api-key" } });
    const err = await anthropic().complete(REQ, signal()).catch((e: unknown) => e);
    const text = `${(err as Error).message}\n${(err as Error).stack ?? ""}`;
    assert.ok(!text.includes("test-key-not-real"), "a key must never reach a log line or a message");
  });
});
