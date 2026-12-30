import { extractJson, type CompletionProvider, type CompletionRequest, type CompletionResponse } from "./types.ts";
import { postForJson, truncated, unusable } from "./http.ts";

interface AnthropicBody {
  content?: { type: string; text?: string }[];
  usage?: { input_tokens?: number; output_tokens?: number };
  model?: string;
  stop_reason?: string | null;
}

/**
 * Anthropic Messages API.
 *
 * The response is asked for as JSON in the system prompt and then validated on
 * our side regardless of what the vendor promises. Both adapters are written
 * the same way so that a schema failure means the same thing whichever
 * provider produced it; vendor-side schema enforcement can be added to either
 * adapter later without the agent noticing.
 *
 * Everything to do with the connection lives in ./http.ts. What is left here
 * is the request shape and where this vendor puts the answer.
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
    // Sends a request to Anthropic over the network against an API key, and
    // the account is charged for it.
    billing: "billable",

    async complete(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResponse> {
      const body = (await postForJson({
        provider: "anthropic",
        url: `${opts.baseUrl.replace(/\/+$/, "")}/v1/messages`,
        headers: {
          "x-api-key": opts.apiKey,
          "anthropic-version": opts.version ?? "2023-06-01",
        },
        body: {
          model: opts.model,
          max_tokens: req.maxOutputTokens,
          system: `${req.system}\n\nReply with a single JSON object matching the ${req.schemaName} schema. No prose, no code fence.`,
          messages: [{ role: "user", content: req.user }],
        },
        signal,
      })) as AnthropicBody;

      // Read first, raise second: every failure below has already been billed,
      // and the token count only exists here.
      const usage = {
        inputTokens: body.usage?.input_tokens ?? null,
        outputTokens: body.usage?.output_tokens ?? null,
      };

      // The vendor saying it stopped at the token limit is better evidence of
      // truncation than anything we could infer from the text.
      if (body.stop_reason === "max_tokens") {
        throw truncated("anthropic", "max_tokens", usage);
      }

      const text = (body.content ?? [])
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("");
      if (text.trim() === "") {
        throw unusable("anthropic", "The completion contained no text.", usage);
      }

      let data: unknown;
      try {
        data = extractJson(text);
      } catch (err) {
        throw unusable("anthropic", `The completion was not usable JSON: ${(err as Error).message}`, usage, err);
      }

      return {
        data,
        usage,
        provider: "anthropic",
        model: opts.model,
        modelVersion: body.model ?? null,
        rawTextLength: text.length,
      };
    },
  };
}
