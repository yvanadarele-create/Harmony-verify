import {
  ProviderError,
  extractJson,
  retryableStatus,
  type CompletionProvider,
  type CompletionRequest,
  type CompletionResponse,
} from "./types.ts";

interface AnthropicBody {
  content?: { type: string; text?: string }[];
  usage?: { input_tokens?: number; output_tokens?: number };
  model?: string;
  error?: { message?: string };
}

/**
 * Anthropic Messages API.
 *
 * The response is asked for as JSON in the system prompt and then validated on
 * our side regardless of what the vendor promises. Both adapters are written
 * the same way so that a schema failure means the same thing whichever
 * provider produced it; vendor-side schema enforcement can be added to either
 * adapter later without the agent noticing.
 */
export function createAnthropicProvider(opts: {
  apiKey: string;
  model: string;
  baseUrl: string;
  version?: string;
}): CompletionProvider {
  return {
    name: "anthropic",
    model: opts.model,

    async complete(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResponse> {
      let res: Response;
      try {
        res = await fetch(`${opts.baseUrl.replace(/\/+$/, "")}/v1/messages`, {
          method: "POST",
          signal,
          headers: {
            "content-type": "application/json",
            "x-api-key": opts.apiKey,
            "anthropic-version": opts.version ?? "2023-06-01",
          },
          body: JSON.stringify({
            model: opts.model,
            max_tokens: req.maxOutputTokens,
            system: `${req.system}\n\nReply with a single JSON object matching the ${req.schemaName} schema. No prose, no code fence.`,
            messages: [{ role: "user", content: req.user }],
          }),
        });
      } catch (err) {
        // Network failure or abort: worth another attempt.
        throw new ProviderError("anthropic", `Request failed: ${(err as Error).message}`, { retryable: true });
      }

      const body = (await res.json().catch(() => ({}))) as AnthropicBody;

      if (!res.ok) {
        throw new ProviderError(
          "anthropic",
          // The vendor's message is for our log, never for a customer.
          `HTTP ${res.status}: ${body.error?.message ?? res.statusText}`,
          { retryable: retryableStatus(res.status), status: res.status },
        );
      }

      const text = (body.content ?? [])
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("");
      if (text.trim() === "") {
        throw new ProviderError("anthropic", "Empty completion.", { retryable: true });
      }

      let data: unknown;
      try {
        data = extractJson(text);
      } catch (err) {
        throw new ProviderError("anthropic", (err as Error).message, { retryable: true });
      }

      return {
        data,
        usage: {
          inputTokens: body.usage?.input_tokens ?? null,
          outputTokens: body.usage?.output_tokens ?? null,
        },
        provider: "anthropic",
        model: opts.model,
        modelVersion: body.model ?? null,
        rawTextLength: text.length,
      };
    },
  };
}
