import {
  ProviderError,
  extractJson,
  retryableStatus,
  type CompletionProvider,
  type CompletionRequest,
  type CompletionResponse,
} from "./types.ts";

interface OpenAiBody {
  choices?: { message?: { content?: string } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  model?: string;
  error?: { message?: string };
}

/** OpenAI Chat Completions. Mirrors the Anthropic adapter deliberately: the
 *  agent must not be able to tell which one answered. */
export function createOpenAiProvider(opts: {
  apiKey: string;
  model: string;
  baseUrl: string;
}): CompletionProvider {
  return {
    name: "openai",
    model: opts.model,

    async complete(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResponse> {
      let res: Response;
      try {
        res = await fetch(`${opts.baseUrl.replace(/\/+$/, "")}/v1/chat/completions`, {
          method: "POST",
          signal,
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${opts.apiKey}`,
          },
          body: JSON.stringify({
            model: opts.model,
            max_completion_tokens: req.maxOutputTokens,
            response_format: { type: "json_object" },
            messages: [
              {
                role: "system",
                content: `${req.system}\n\nReply with a single JSON object matching the ${req.schemaName} schema.`,
              },
              { role: "user", content: req.user },
            ],
          }),
        });
      } catch (err) {
        throw new ProviderError("openai", `Request failed: ${(err as Error).message}`, { retryable: true });
      }

      const body = (await res.json().catch(() => ({}))) as OpenAiBody;

      if (!res.ok) {
        throw new ProviderError("openai", `HTTP ${res.status}: ${body.error?.message ?? res.statusText}`, {
          retryable: retryableStatus(res.status),
          status: res.status,
        });
      }

      const text = body.choices?.[0]?.message?.content ?? "";
      if (text.trim() === "") {
        throw new ProviderError("openai", "Empty completion.", { retryable: true });
      }

      let data: unknown;
      try {
        data = extractJson(text);
      } catch (err) {
        throw new ProviderError("openai", (err as Error).message, { retryable: true });
      }

      return {
        data,
        usage: {
          inputTokens: body.usage?.prompt_tokens ?? null,
          outputTokens: body.usage?.completion_tokens ?? null,
        },
        provider: "openai",
        model: opts.model,
        modelVersion: body.model ?? null,
        rawTextLength: text.length,
      };
    },
  };
}
