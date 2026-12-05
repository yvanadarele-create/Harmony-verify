import type { Config } from "../config.ts";
import type { Logger } from "../lib/log.ts";
import { createAnthropicProvider } from "./anthropic.ts";
import { createMockProvider } from "./mock.ts";
import { createOpenAiProvider } from "./openai.ts";
import { ProviderError, type CompletionProvider, type CompletionRequest, type TokenUsage } from "./types.ts";

export * from "./types.ts";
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
 * Wraps any provider with the three things every call needs and no adapter
 * should have to re-implement: a hard deadline, bounded retries with backoff,
 * and a log line per attempt that never contains the prompt.
 */
export function withResilience(
  inner: CompletionProvider,
  opts: { timeoutMs: number; maxAttempts: number; log: Logger; sleep?: (ms: number) => Promise<void> },
): CompletionProvider {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return {
    name: inner.name,
    model: inner.model,
    async complete(req: CompletionRequest, outer: AbortSignal) {
      let lastError: unknown;

      for (let attempt = 1; attempt <= opts.maxAttempts; attempt += 1) {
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
          });
          return out;
        } catch (err) {
          lastError = err;
          const timedOut = controller.signal.aborted && !outer.aborted;
          const retryable = timedOut || (err instanceof ProviderError && err.retryable);
          opts.log.warn("provider call failed", {
            provider: inner.name,
            attempt,
            ms: Date.now() - started,
            timedOut,
            retryable,
            err,
          });
          if (outer.aborted) throw err;
          if (!retryable || attempt === opts.maxAttempts) throw err;
          // 400ms, 800ms, 1600ms … far enough apart to clear a rate limit.
          await sleep(400 * 2 ** (attempt - 1));
        } finally {
          clearTimeout(timer);
          outer.removeEventListener("abort", onAbort);
        }
      }
      throw lastError;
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
