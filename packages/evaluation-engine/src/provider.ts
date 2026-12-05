import Anthropic from "@anthropic-ai/sdk";
import type { EvaluationPrompt } from "./prompt.js";

/**
 * The one seam between the engine and any model vendor.
 *
 * A provider turns a prompt into raw, untrusted JSON. It does not score, validate
 * or decide anything: that all happens in plain code in the engine, identically for
 * every provider. Adding OpenAI, a self-hosted model or a second Claude model is one
 * new class implementing this interface.
 */
export interface EvaluationProvider {
  readonly name: string;
  readonly model: string;
  evaluate(prompt: EvaluationPrompt, signal: AbortSignal): Promise<unknown>;
}

/** Thrown for failures worth one more attempt: timeouts, rate limits, 5xx. */
export class RetryableProviderError extends Error {
  override readonly name = "RetryableProviderError";
}

/** Thrown when the provider answered but declined or truncated: retrying will not help. */
export class ProviderRefusalError extends Error {
  override readonly name = "ProviderRefusalError";
}

export interface AnthropicProviderOptions {
  apiKey: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  maxTokens?: number;
}

/**
 * Claude via the official SDK, with the output constrained to the rubric's JSON
 * schema. Runs with an API key in the deployed service; nothing here depends on
 * Claude Code.
 */
export class AnthropicEvaluationProvider implements EvaluationProvider {
  readonly name = "anthropic";
  readonly model: string;
  private readonly client: Anthropic;
  private readonly effort: NonNullable<AnthropicProviderOptions["effort"]>;
  private readonly maxTokens: number;

  constructor(opts: AnthropicProviderOptions) {
    // Retries are the engine's job, so they are counted in provenance.
    this.client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 0 });
    this.model = opts.model ?? "claude-opus-5-5";
    this.effort = opts.effort ?? "high";
    this.maxTokens = opts.maxTokens ?? 16_000;
  }

  async evaluate(prompt: EvaluationPrompt, signal: AbortSignal): Promise<unknown> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create(
        {
          model: this.model,
          max_tokens: this.maxTokens,
          // If the model declines, the API re-runs the request on a fallback model
          // chosen by refusal category; the record still names the configured model.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: this.effort, format: { type: "json_schema", schema: prompt.schema } },
          system: prompt.system,
          messages: [{ role: "user", content: prompt.user }],
        },
        { signal },
      );
    } catch (err) {
      if (
        err instanceof Anthropic.RateLimitError ||
        err instanceof Anthropic.InternalServerError ||
        err instanceof Anthropic.APIConnectionError
      ) {
        throw new RetryableProviderError(err.message);
      }
      if (err instanceof Anthropic.APIError) throw new Error(`Anthropic API error ${err.status}: ${err.message}`);
      throw err;
    }

    if (response.stop_reason === "refusal") throw new ProviderRefusalError("The model declined to evaluate this output.");
    if (response.stop_reason === "max_tokens") throw new ProviderRefusalError("The model's answer was cut off at max_tokens.");

    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error("Model returned text that is not JSON.");
    }
  }
}

/** Deterministic provider for tests and local development without an API key. */
export class StubEvaluationProvider implements EvaluationProvider {
  readonly name = "stub";
  readonly model = "stub";
  calls = 0;
  constructor(private readonly reply: unknown | ((prompt: EvaluationPrompt) => unknown | Promise<unknown>)) {}

  async evaluate(prompt: EvaluationPrompt): Promise<unknown> {
    this.calls++;
    return typeof this.reply === "function" ? (this.reply as (p: EvaluationPrompt) => unknown)(prompt) : this.reply;
  }
}
