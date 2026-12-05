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
}

export interface CompletionProvider {
  readonly name: ProviderName;
  readonly model: string;
  complete(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResponse>;
}

/** Distinguishes "try again" from "this will fail the same way next time". */
export class ProviderError extends Error {
  readonly provider: ProviderName;
  readonly retryable: boolean;
  readonly status: number | null;
  constructor(provider: ProviderName, message: string, opts: { retryable: boolean; status?: number | null }) {
    super(message);
    this.name = "ProviderError";
    this.provider = provider;
    this.retryable = opts.retryable;
    this.status = opts.status ?? null;
  }
}

/** 429 and 5xx are worth retrying. A 400 means our request is wrong and will
 *  stay wrong, so retrying it only burns time and money. */
export const retryableStatus = (status: number): boolean => status === 429 || status === 408 || status >= 500;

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
