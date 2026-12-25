/**
 * The shape the OpenAI-compatible adapter asks the vendor for.
 *
 * This file exists because of one production run. The first real evaluation
 * the deployment ever performed completed in six seconds and measured four of
 * nine dimensions; the other five came back "the evaluator returned a judgment
 * that did not validate", every one of them `findings[].summary: must be a
 * string`.
 *
 * The agents had declared a JSON Schema all along. The adapter asked for
 * `{"type":"json_object"}` — any object at all — and left the shape to a
 * sentence in the prompt. A model that is free to choose the shape will
 * eventually choose a different one, and an evaluation that measures nothing
 * is worth no more than no evaluation.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { createOpenAiProvider } from "../src/providers/openai.ts";

describe("the OpenAI-compatible adapter", () => {
  let server: Server;
  let base: string;
  let seen: Record<string, unknown>[] = [];

  before(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push(JSON.parse(body || "{}") as Record<string, unknown>);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            model: "openai/gpt-oss-120b",
            choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  const SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: ["accuracy"],
    properties: {
      accuracy: {
        type: "object",
        additionalProperties: false,
        required: ["score", "findings"],
        properties: {
          score: { type: "number" },
          findings: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["summary"],
              properties: { summary: { type: "string" } },
            },
          },
        },
      },
    },
  };

  const call = async () => {
    seen = [];
    const provider = createOpenAiProvider({ apiKey: "stand-in", model: "openai/gpt-oss-120b", baseUrl: base });
    const out = await provider.complete(
      { system: "judge", user: "material", schema: SCHEMA, schemaName: "HarmonyAgentPanel", maxOutputTokens: 900 },
      new AbortController().signal,
    );
    return { out, body: seen[0] as Record<string, unknown> };
  };

  test("the agents' schema is sent to the vendor, not just described to it", async () => {
    const { body } = await call();
    const rf = body["response_format"] as { type?: string; json_schema?: Record<string, unknown> } | undefined;
    assert.ok(rf, "no response_format was sent at all");
    assert.equal(rf.type, "json_schema", `the vendor was asked for "${rf.type}" — any object will do, which is how five of nine dimensions went unmeasured`);
    assert.equal(rf.json_schema?.["name"], "HarmonyAgentPanel");
    assert.equal(rf.json_schema?.["strict"], true, "a schema the vendor may ignore is a suggestion");
    assert.deepEqual(rf.json_schema?.["schema"], SCHEMA, "the schema sent is not the schema the agents declared");
  });

  test("the schema sent still names the field that failed in production", async () => {
    // Narrow on purpose. The general assertion above would pass against a
    // schema that had quietly lost its findings; this one would not.
    const { body } = await call();
    const sent = JSON.stringify((body["response_format"] as Record<string, unknown>)["json_schema"]);
    assert.ok(sent.includes('"summary"'), "the schema sent does not mention findings[].summary");
    assert.ok(sent.includes('"type":"string"'), "the schema sent does not say what a summary is");
  });

  test("the request still carries the model, the token ceiling and the material", async () => {
    const { body, out } = await call();
    assert.equal(body["model"], "openai/gpt-oss-120b");
    assert.equal(body["max_completion_tokens"], 900);
    const messages = body["messages"] as { role: string; content: string }[];
    assert.equal(messages[0]?.role, "system");
    assert.equal(messages[1]?.content, "material");
    assert.deepEqual(out.data, { ok: true });
    assert.deepEqual(out.usage, { inputTokens: 10, outputTokens: 5 });
  });
});
