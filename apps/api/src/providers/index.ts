import type { Config } from "../config.ts";
import type { Logger } from "../lib/log.ts";
import { createAnthropicProvider } from "./anthropic.ts";
import { createMockProvider } from "./mock.ts";
import { createOpenAiProvider } from "./openai.ts";
import { type CompletionProvider, type CompletionRequest, type TokenUsage } from "./types.ts";
import { addUsage, classifyProviderFailure, type ProviderFailureKind } from "./failures.ts";

export * from "./types.ts";
export * from "./failures.ts";
export { postForJson, retryableStatus, truncated, unusable } from "./http.ts";
export { createMockProvider } from "./mock.ts";
export { asTriageProvider } from "./triage.ts";

export class ProviderNotConfigured extends Error {
  constructor(provider: string, variable: string) {
    super(
      `AI_PROVIDER is "${provider}" but ${variable} is not set. ` +
        `Set it, or set AI_PROVIDER=mock to run without a vendor.`,
    );
    this.name = "ProviderNotConfigured";
  }
}

export function createProvider(config: Config): CompletionProvider {
  const { provider, model } = config.ai;
  switch (provider) {
    case "mock":
      return createMockProvider(model || "mock-deterministic-v1");
    case "anthropic":
      if (!config.ai.anthropicApiKey) throw new ProviderNotConfigured(provider, "ANTHROPIC_API_KEY");
      if (!model) throw new ProviderNotConfigured(provider, "AI_MODEL");
      return createAnthropicProvider({
        apiKey: config.ai.anthropicApiKey,
        model,
        baseUrl: config.ai.anthropicBaseUrl,
      });
    case "openai":
      if (!config.ai.openaiApiKey) throw new ProviderNotConfigured(provider, "OPENAI_API_KEY");
      if (!model) throw new ProviderNotConfigured(provider, "AI_MODEL");
      return createOpenAiProvider({
        apiKey: config.ai.openaiApiKey,
        model,
        baseUrl: config.ai.openaiBaseUrl,
      });
    default: {
      const exhaustive: never = provider;
      throw new Error(`Unhandled provider ${String(exhaustive)}`);
    }
  }
}

/**
 * Thrown when every attempt failed. Carries what the attempts cost.
 *
 * The underlying failure is the `cause`, so the worker's existing handling —
 * which classifies by error type — keeps working unchanged. What is new is
 * `wastedUsage`: three failed attempts against a real provider are three
 * billed calls, and before this they were invisible to every cost figure in
 * the system.
 */
export class ProviderAttemptsExhausted extends Error {
  readonly attempts: number;
  readonly wastedUsage: TokenUsage;
  readonly lastKind: ProviderFailureKind;
  constructor(opts: { attempts: number; wastedUsage: TokenUsage; lastKind: ProviderFailureKind; cause: unknown }) {
    const inner = opts.cause instanceof Error ? opts.cause.message : String(opts.cause);
    super(`The provider failed ${opts.attempts} time(s) (${opts.lastKind}): ${inner}`, { cause: opts.cause });
    this.name = "ProviderAttemptsExhausted";
    this.attempts = opts.attempts;
    this.wastedUsage = opts.wastedUsage;
    this.lastKind = opts.lastKind;
  }
}

/**
 * A provider built from a customer's own credential.
 *
 * The key arrives as an argument and is never read from configuration here,
 * which is the whole point: this function cannot accidentally fall back to
 * the platform's key if a customer's is missing. A caller with no credential
 * gets no provider and has to decide what that means.
 *
 * The plaintext key goes into the adapter and is not retained by anything
 * this function returns.
 */
export function createProviderForCredential(
  credential: { provider: "anthropic" | "openai"; model: string; apiKey: string },
  config: Config,
): CompletionProvider {
  switch (credential.provider) {
    case "anthropic":
      return createAnthropicProvider({
        apiKey: credential.apiKey,
        model: credential.model,
        baseUrl: config.ai.anthropicBaseUrl,
      });
    case "openai":
      return createOpenAiProvider({
        apiKey: credential.apiKey,
        model: credential.model,
        baseUrl: config.ai.openaiBaseUrl,
      });
    default: {
      const exhaustive: never = credential.provider;
      throw new Error(`Unhandled provider ${String(exhaustive)}`);
    }
  }
}

/**
 * Thrown when an organization has no usable credential and the platform has
 * no key of its own to fall back to.
 *
 * A distinct error rather than a generic one because the remedy is a
 * customer action — add a key — not an operator action, and the interface
 * needs to be able to tell those apart.
 */
export class NoCredentialForOrganization extends Error {
  constructor() {
    super(
      "This organization has no model-provider credential configured, and this deployment has no " +
        "key of its own. Add one under provider credentials to run evaluations.",
    );
    this.name = "NoCredentialForOrganization";
  }
}

export interface ResilienceOptions {
  /** Deadline for one attempt. */
  timeoutMs: number;
  maxAttempts: number;
  log: Logger;
  sleep?: (ms: number) => Promise<void>;
  /**
   * Deadline across all attempts, including backoff. Without it, three
   * 60-second attempts plus backoff is over three minutes holding a job whose
   * stale window is five — too close to leave to arithmetic.
   */
  overallTimeoutMs?: number;
  /** Injectable so the jitter test is not a coin toss. */
  random?: () => number;
}

/**
 * Wraps any provider with the things every call needs and no adapter should
 * re-implement: a hard deadline, bounded retries with jittered backoff, a log
 * line per attempt that never contains the prompt, and an honest account of
 * what the failed attempts cost.
 *
 * Retry policy is decided by `classifyProviderFailure`, not by trusting each
 * adapter to have wrapped every throw site. A provider that throws a raw
 * `TypeError` from `fetch` — a socket reset, a DNS failure — is now retried on
 * the strength of what the error is, rather than getting a single attempt
 * because it was not a `ProviderError`.
 *
 * Two properties this holds that are easy to lose:
 *
 *   **Cancellation is never retried.** If the caller's own signal aborted, no
 *   further attempt is made whatever the error looks like. The check is on the
 *   caller's signal, not on the error, because an `AbortError` from our
 *   per-attempt timeout and one from a customer cancelling are the same value.
 *
 *   **Nothing is retried after a success.** The loop returns inside the try,
 *   so a provider is called at most once per attempt and exactly once on the
 *   attempt that works. Retries here cannot duplicate an evaluation or a
 *   result, because the result is written by the worker in one transaction
 *   after this returns, and this returns one response.
 */
export function withResilience(inner: CompletionProvider, opts: ResilienceOptions): CompletionProvider {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = opts.random ?? Math.random;

  return {
    name: inner.name,
    model: inner.model,
    // Retrying a simulated call does not make it billable, and wrapping a real
    // one does not make it free. The wrapper has no opinion of its own.
    billing: inner.billing,
    async complete(req: CompletionRequest, outer: AbortSignal) {
      const startedAll = Date.now();
      let wasted: TokenUsage = { inputTokens: null, outputTokens: null };
      let lastError: unknown;
      let lastKind: ProviderFailureKind = "unknown";
      let attempt = 0;

      while (attempt < opts.maxAttempts) {
        attempt += 1;
        const controller = new AbortController();
        const onAbort = () => controller.abort();
        outer.addEventListener("abort", onAbort, { once: true });
        const timer = setTimeout(() => controller.abort(), opts.timeoutMs);

        const started = Date.now();
        try {
          const out = await inner.complete(req, controller.signal);
          opts.log.info("provider call succeeded", {
            provider: inner.name,
            model: inner.model,
            attempt,
            ms: Date.now() - started,
            inputTokens: out.usage.inputTokens,
            outputTokens: out.usage.outputTokens,
            wastedInputTokens: wasted.inputTokens,
            wastedOutputTokens: wasted.outputTokens,
          });
          return { ...out, attempts: attempt, wastedUsage: wasted };
        } catch (err) {
          lastError = err;
          const failure = classifyProviderFailure(err, {
            aborted: outer.aborted,
            timedOut: controller.signal.aborted && !outer.aborted,
          });
          lastKind = failure.kind;
          // Only a billed attempt adds to the ledger. A connection that never
          // reached the vendor cost nothing we can know about.
          if (failure.usage !== null) wasted = addUsage(wasted, failure.usage);

          opts.log.warn("provider call failed", {
            provider: inner.name,
            attempt,
            ms: Date.now() - started,
            kind: failure.kind,
            retryable: failure.retryable,
            reason: failure.reason,
            err,
          });

          if (failure.kind === "cancelled") throw err;
          if (!failure.retryable || attempt >= opts.maxAttempts) break;

          // 400ms, 800ms, 1600ms, with up to 25% jitter so that several
          // workers recovering from one outage do not return in lockstep. A
          // vendor's own Retry-After wins when it sent one: it knows when its
          // limit clears and we are guessing.
          const backoff = 400 * 2 ** (attempt - 1);
          const jittered = Math.round(backoff * (1 + random() * 0.25));
          const wait = failure.retryAfterMs ?? jittered;

          if (opts.overallTimeoutMs !== undefined) {
            const elapsed = Date.now() - startedAll;
            if (elapsed + wait + opts.timeoutMs > opts.overallTimeoutMs) {
              opts.log.warn("provider retries abandoned: no time for another attempt", {
                provider: inner.name,
                attempt,
                elapsedMs: elapsed,
                overallTimeoutMs: opts.overallTimeoutMs,
              });
              break;
            }
          }
          await sleep(wait);
        } finally {
          clearTimeout(timer);
          outer.removeEventListener("abort", onAbort);
        }
      }

      throw new ProviderAttemptsExhausted({
        attempts: attempt,
        wastedUsage: wasted,
        lastKind,
        cause: lastError,
      });
    },
  };
}

export interface ModelRates {
  inputMillicentsPerMTok: number | null;
  outputMillicentsPerMTok: number | null;
}

/** Null when the model has no recorded price — an unknown cost is reported as
 *  unknown rather than as zero, which would quietly understate the bill. */
export function costMillicents(usage: TokenUsage, rates: ModelRates): number | null {
  if (rates.inputMillicentsPerMTok === null || rates.outputMillicentsPerMTok === null) return null;
  if (usage.inputTokens === null && usage.outputTokens === null) return null;
  const inp = ((usage.inputTokens ?? 0) / 1_000_000) * rates.inputMillicentsPerMTok;
  const out = ((usage.outputTokens ?? 0) / 1_000_000) * rates.outputMillicentsPerMTok;
  return Math.round(inp + out);
}
