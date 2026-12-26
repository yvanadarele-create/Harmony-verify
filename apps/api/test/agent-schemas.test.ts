/**
 * The schemas the agents hand to a vendor must be valid strict JSON Schema.
 *
 * Written after a production failure with a very precise error message:
 *
 *   HTTP 400: invalid JSON schema for response_format 'HarmonyAgentPanel':
 *   /properties/evidence_quality/required: `required` is required to be
 *   supplied and to be an array including every key in properties. The
 *   following properties must be listed in `required`:
 *   missing_information, unverifiable_claims
 *
 * One agent's schema omitted two optional fields from `required`, and the
 * vendor rejected the entire document — so every evaluation failed, not the
 * two fields. The rule is a strict-mode rule, it applies to every nested
 * object, and nothing in the type system enforces it.
 *
 * This walks the schema of every agent that contributes one and checks the
 * three things strict mode requires, so the next agent to be written fails
 * here rather than in front of a customer.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { AGENTS } from "../src/agents/index.ts";
import { KnowledgeBase } from "../src/agents/knowledge.ts";
import { silentLogger } from "../src/lib/log.ts";

/** Every object node in a schema, with the path that reaches it. */
function objects(node: unknown, path: string): Array<{ path: string; node: Record<string, unknown> }> {
  if (node === null || typeof node !== "object") return [];
  const n = node as Record<string, unknown>;
  const found: Array<{ path: string; node: Record<string, unknown> }> = [];
  if (n["type"] === "object") found.push({ path, node: n });

  const properties = n["properties"];
  if (properties !== null && typeof properties === "object") {
    for (const [key, child] of Object.entries(properties as Record<string, unknown>)) {
      found.push(...objects(child, `${path}/properties/${key}`));
    }
  }
  const items = n["items"];
  if (items !== undefined) found.push(...objects(items, `${path}/items`));
  return found;
}

describe("the schemas the agents send to a vendor", () => {
  const agents = AGENTS.ids()
    .map((id) => AGENTS.latest(id))
    .filter((a) => typeof a.contribute === "function");

  test("there are agents contributing schemas at all", () => {
    assert.ok(agents.length > 0, "no agent contributes a schema; this file is guarding nothing");
  });

  for (const agent of agents) {
    test(`${agent.id}: every object requires every property it declares`, () => {
      // The contribution needs the rubric (it quotes the criterion in force)
      // but no evaluation material: asking an agent what shape it expects back
      // does not require anything to evaluate.
      const contribution = (agent.contribute as NonNullable<typeof agent.contribute>)({
        evaluationId: "schema-check",
        taskContext: "",
        systemUnderTest: "",
        items: [],
        references: [],
        priorFindings: [],
        priorResults: [],
        knowledge: new KnowledgeBase().viewFor(agent.id, agent.governance.knowledgeSources),
        log: silentLogger,
      } as never);

      const schema = contribution.schemaProperties as Record<string, unknown>;
      assert.ok(Object.keys(schema).length > 0, `${agent.id} contributes an empty schema`);

      for (const [key, root] of Object.entries(schema)) {
        for (const { path, node } of objects(root, `/${key}`)) {
          const properties = Object.keys((node["properties"] ?? {}) as Record<string, unknown>);
          const required = (node["required"] ?? []) as string[];

          assert.ok(
            Array.isArray(node["required"]),
            `${agent.id}${path}: no "required" array. Strict mode rejects the whole document, not this object.`,
          );
          assert.equal(
            node["additionalProperties"],
            false,
            `${agent.id}${path}: additionalProperties must be false in strict mode.`,
          );

          const missing = properties.filter((p) => !required.includes(p));
          assert.deepEqual(
            missing,
            [],
            `${agent.id}${path}: these properties are declared but not required: ${missing.join(", ")}. ` +
              "A vendor asked to enforce this schema rejects the request, and every evaluation fails.",
          );

          const phantom = required.filter((r) => !properties.includes(r));
          assert.deepEqual(
            phantom,
            [],
            `${agent.id}${path}: these are required but never declared: ${phantom.join(", ")}.`,
          );
        }
      }
    });
  }
});
