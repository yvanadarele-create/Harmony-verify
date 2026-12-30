import { extractJson, type CompletionProvider, type CompletionRequest, type CompletionResponse } from "./types.ts";
import { postForJson, truncated, unusable } from "./http.ts";

interface OpenAiBody {
  choices?: { message?: { content?: string }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  model?: string;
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
    billing: "billable",

    async complete(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResponse> {
      const body = (await postForJson({
        provider: "openai",
        url: `${opts.baseUrl.replace(/\/+$/, "")}/v1/chat/completions`,
        headers: { authorization: `Bearer ${opts.apiKey}` },
        body: {
          model: opts.model,
          max_completion_tokens: req.maxOutputTokens,
          /*
           * The schema the reply must satisfy, handed to the vendor rather
           * than only described in the prompt.
           *
           * Why: the first real evaluation this deployment ever ran came back
           * with five of nine agents unmeasured, every one of them because
           * `findings[].summary` was not a string. The agents had always
           * declared a JSON Schema; this adapter asked for "some JSON object"
           * and left the shape to the prompt. A model free to choose the
           * shape eventually chooses a different one, and the evaluation then
           * reports nothing — correctly, and uselessly.
           *
           * We still validate the reply ourselves afterwards. A vendor's
           * guarantee is a convenience; the check that decides whether a
           * dimension was measured stays ours.
           */
          response_format: {
            type: "json_schema",
            json_schema: { name: req.schemaName, schema: req.schema, strict: true },
          },
          messages: [
            {
              role: "system",
              content: `${req.system}\n\nReply with a single JSON object matching the ${req.schemaName} schema.`,
            },
            { role: "user", content: req.user },
          ],
        },
        signal,
      })) as OpenAiBody;

      const usage = {
        inputTokens: body.usage?.prompt_tokens ?? null,
        outputTokens: body.usage?.completion_tokens ?? null,
      };

      const choice = body.choices?.[0];
      // "length" is this vendor's way of saying it hit the token limit.
      if (choice?.finish_reason === "length") {
        throw truncated("openai", "length", usage);
      }

      const text = choice?.message?.content ?? "";
      if (text.trim() === "") {
        throw unusable("openai", "The completion contained no text.", usage);
      }

      let data: unknown;
      try {
        data = extractJson(text);
      } catch (err) {
        throw unusable("openai", `The completion was not usable JSON: ${(err as Error).message}`, usage, err);
      }

      return {
        data,
        usage,
        provider: "openai",
        model: opts.model,
        modelVersion: body.model ?? null,
        rawTextLength: text.length,
      };
    },
  };
}
