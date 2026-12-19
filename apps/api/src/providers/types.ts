/**
 * The model-provider port for evaluation.
 *
 * `@harmony/ai-engine` already defines an `AiProvider` port for verification
 * triage, and this follows the same three rules it established: a provider is
 * named, it must resolve or reject quickly rather than hang, and no caller
 * ever depends on which vendor is behind it. The interface is separate because
 * the shapes genuinely differ — triage asks for a suggestion about a baseline,
 * evaluation asks for a validated JSON document against a schema. Sharing one
 * signature would mean a union type that neither side uses properly.
 *
 * Nothing below this line knows about Anthropic or OpenAI, and nothing in
 * src/agent/ imports an adapter.
 */

export type ProviderName = "anthropic" | "openai" | "mock";

export interface CompletionRequest {
  system: string;
  user: string;
  /** JSON Schema the response must satisfy. Enforced by us after the call,
   *  whether or not the vendor also enforces it. */
  schema: Record<string, unknown>;
  schemaName: string;
  maxOutputTokens: number;
}

export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface CompletionResponse {
  /** Already parsed and schema-checked. */
  data: unknown;
  usage: TokenUsage;
  provider: ProviderName;
  model: string;
  /** Whatever version string the vendor reported, when it reports one. */
  modelVersion: string | null;
  rawTextLength: number;
  /** How many attempts it took, set by `withResilience`. 1 when unwrapped. */
  attempts?: number;
  /**
   * Tokens burned by attempts that failed before this one succeeded.
   *
   * A provider can return HTTP 200, bill for the tokens, and still send
   * something unusable. Discarding that usage made recorded spend lower than
   * real spend, which is the one direction a cost figure must never be wrong
   * in — and the daily ceiling reads recorded spend.
   */
  wastedUsage?: TokenUsage;
}

export interface CompletionProvider {
  readonly name: ProviderName;
  readonly model: string;
  /**
   * Whether a billable call to a vendor actually happens.
   *
   * This is declared by the implementation, never inferred from `name`. A name
   * is configuration: a stub, a fixture or a test double can carry any vendor's
   * name, and several deliberately do — the spend-limit tests need a provider
   * called "anthropic" so that cost accrues without anyone paying for it.
   *
   * Reading the mode off the name made every one of those a `real_provider`
   * row, and a dashboard that saw one stopped reporting live-provider
   * evaluation as pending. The claim "a real model was consulted" is too
   * consequential to rest on a string; it has to be asserted by the code that
   * would send the request.
   *
   * `"simulated"` is the safe answer. Anything that does not reach a vendor
   * must say so, whatever it calls itself.
   */
  readonly billing: "billable" | "simulated";
  complete(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResponse>;
}

/**
 * Distinguishes "try again" from "this will fail the same way next time".
 *
 * `classifyProviderFailure` in ./failures.ts is what decides retry policy now;
 * this carries the facts that only the adapter can see. `usage` is the
 * important one: an attempt that was billed and then discarded has to be
 * accounted for somewhere, and this is the only point at which the token
 * count still exists.
 */
export class ProviderError extends Error {
  readonly provider: ProviderName;
  readonly retryable: boolean;
  readonly status: number | null;
  /** What this failed attempt cost, when the vendor said. */
  readonly usage: TokenUsage | null;
  /** From a Retry-After header, when the vendor sent one. */
  readonly retryAfterMs: number | null;
  /** The call succeeded and was paid for; the body was unusable. */
  readonly malformedResponse: boolean;
  constructor(
    provider: ProviderName,
    message: string,
    opts: {
      retryable: boolean;
      status?: number | null;
      usage?: TokenUsage | null;
      retryAfterMs?: number | null;
      malformedResponse?: boolean;
      cause?: unknown;
    },
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = "ProviderError";
    this.provider = provider;
    this.retryable = opts.retryable;
    this.status = opts.status ?? null;
    this.usage = opts.usage ?? null;
    this.retryAfterMs = opts.retryAfterMs ?? null;
    this.malformedResponse = opts.malformedResponse ?? false;
  }
}

/** Extracts the first JSON object from a response that may be wrapped in prose
 *  or a code fence. Vendors differ and change; this tolerates all of it. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error("The provider did not return parseable JSON.");
  }
}
