import Anthropic from "@anthropic-ai/sdk";
import type { EvaluationPrompt } from "./prompt.js";

/**
 * The one seam between the engine and any model vendor.
 *
 * A provider turns a prompt into raw, untrusted JSON plus an account of which model
 * actually produced it. It does not score, validate or decide anything: that all
 * happens in plain code in the engine, identically for every provider. Adding
 * another vendor or model is one new class implementing this interface.
 */
export interface EvaluationProvider {
  readonly name: string;
  /** The model this provider is configured to request. */
  readonly model: string;
  evaluate(prompt: EvaluationPrompt, signal: AbortSignal): Promise<ProviderResponse>;
}

export interface ModelAttribution {
  /** What was asked for. */
  requestedModel: string;
  /** What actually generated the output that was parsed. */
  actualModel: string;
  /** True when a different model than the requested one produced the output. */
  fallbackUsed: boolean;
  /** Each model that declined before the one that answered, in order. */
  declinedModels: string[];
}

export interface ProviderResponse {
  output: unknown;
  attribution: ModelAttribution;
}

/** Thrown for failures worth one more attempt: timeouts, rate limits, 5xx. */
export class RetryableProviderError extends Error {
  override readonly name = "RetryableProviderError";
}

/** Thrown when the provider answered but declined or truncated: retrying will not help. */
export class ProviderRefusalError extends Error {
  override readonly name = "ProviderRefusalError";
}

/**
 * Thrown when the response does not let us say with certainty which model wrote
 * the output. The engine treats that as no result: a record that names the wrong
 * model is worse than no record.
 */
export class AttributionError extends Error {
  override readonly name = "AttributionError";
}

/** Thrown when the answering model's text is not a single JSON value. */
export class MalformedOutputError extends Error {
  override readonly name = "MalformedOutputError";
}

export interface AnthropicProviderOptions {
  apiKey: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  maxTokens?: number;
  /**
   * Let the API re-run a declined request on a fallback model. On by default; the
   * actual model is always recorded, and an answer whose author cannot be
   * established is rejected.
   */
  allowFallback?: boolean;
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
  private readonly allowFallback: boolean;

  constructor(opts: AnthropicProviderOptions) {
    // Retries are the engine's job, so they are counted in provenance.
    this.client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 0 });
    this.model = opts.model ?? "claude-opus-5-5";
    this.effort = opts.effort ?? "high";
    this.maxTokens = opts.maxTokens ?? 16_000;
    this.allowFallback = opts.allowFallback ?? true;
  }

  async evaluate(prompt: EvaluationPrompt, signal: AbortSignal): Promise<ProviderResponse> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create(
        {
          model: this.model,
          max_tokens: this.maxTokens,
          ...(this.allowFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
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
    return interpretAnthropicResponse(response, this.model, this.allowFallback);
  }
}

/**
 * Turns a Messages API response into the answering model's JSON and an exact
 * attribution. Exported so the fallback cases can be tested without the network.
 *
 * When a fallback runs, `content` can hold output from more than one model: the
 * declining model's partial text, a `fallback` block marking the hand-over, then
 * the answering model's text. Only the text after the last `fallback` block is the
 * answer, and only that is parsed. Which model answered is read from three places
 * (the last `fallback` block, the `fallback_message` usage entry, and
 * `response.model`); if they disagree, or if a different model answered with no
 * fallback signal at all, the response is rejected rather than mis-attributed.
 */
export function interpretAnthropicResponse(
  response: Anthropic.Beta.BetaMessage,
  requestedModel: string,
  fallbackAllowed = true,
): ProviderResponse {
  if (response.stop_reason === "refusal") throw new ProviderRefusalError("The model declined to evaluate this output.");
  if (response.stop_reason === "max_tokens") throw new ProviderRefusalError("The model's answer was cut off at max_tokens.");

  const content = response.content;
  let lastHop = -1;
  const declinedModels: string[] = [];
  let handedTo: string | undefined;
  content.forEach((block, i) => {
    if (block.type === "fallback") {
      lastHop = i;
      declinedModels.push(block.from.model);
      handedTo = block.to.model;
    }
  });

  const fallbackIterations = (response.usage.iterations ?? []).filter(
    (it): it is Anthropic.Beta.BetaFallbackMessageIterationUsage => it.type === "fallback_message",
  );
  const servedByFallback = fallbackIterations.length > 0 || lastHop >= 0;

  let actualModel: string;
  if (servedByFallback) {
    if (!fallbackAllowed) throw new AttributionError("A fallback model answered although fallback was not requested.");
    // The usage entry for the attempt that served the response names the model.
    const fromUsage = fallbackIterations.at(-1)?.model;
    const candidates = [fromUsage, handedTo, response.model].filter((m): m is string => typeof m === "string" && m !== "");
    const distinct = new Set(candidates);
    if (distinct.size !== 1) {
      throw new AttributionError(`Cannot establish which model answered (signals: ${candidates.join(", ") || "none"}).`);
    }
    actualModel = candidates[0]!;
    if (actualModel === requestedModel) {
      throw new AttributionError(`Fallback reported, but the answering model is the requested model ${requestedModel}.`);
    }
  } else {
    if (response.model !== requestedModel) {
      throw new AttributionError(`Response came from ${response.model} but ${requestedModel} was requested, with no fallback recorded.`);
    }
    actualModel = requestedModel;
  }

  const answerText = content
    .slice(lastHop + 1)
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");

  return {
    output: parseJsonAnswer(answerText),
    attribution: { requestedModel, actualModel, fallbackUsed: servedByFallback, declinedModels },
  };
}

/**
 * Parses the answer as exactly one JSON value. Tolerates surrounding whitespace and
 * a single Markdown code fence, which some models add; anything else around the
 * JSON (prose, a second object) is rejected rather than guessed at.
 */
export function parseJsonAnswer(text: string): unknown {
  let body = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/.exec(body);
  if (fenced) body = fenced[1]!.trim();
  if (body === "") throw new MalformedOutputError("Model returned no text.");
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new MalformedOutputError("Model returned text that is not a single JSON value.");
  }
}

/** Deterministic provider for tests and local development without an API key. */
export class StubEvaluationProvider implements EvaluationProvider {
  readonly name = "stub";
  readonly model: string;
  calls = 0;
  constructor(
    private readonly reply: unknown | ((prompt: EvaluationPrompt) => unknown | Promise<unknown>),
    /** Simulate a fallback: the model that "answered" instead of the requested one. */
    private readonly answeredBy?: string,
    model = "stub",
  ) {
    this.model = model;
  }

  async evaluate(prompt: EvaluationPrompt): Promise<ProviderResponse> {
    this.calls++;
    const output = typeof this.reply === "function" ? await (this.reply as (p: EvaluationPrompt) => unknown)(prompt) : this.reply;
    const actualModel = this.answeredBy ?? this.model;
    return {
      output,
      attribution: {
        requestedModel: this.model,
        actualModel,
        fallbackUsed: actualModel !== this.model,
        declinedModels: actualModel !== this.model ? [this.model] : [],
      },
    };
  }
}
