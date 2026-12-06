import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { buildRouter } from "../src/http/server.ts";
import { loadConfig } from "../src/config.ts";
import { silentLogger } from "../src/lib/log.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";

/**
 * The API documentation, checked against the API.
 *
 * `docs/api.md` is the whole integration for a customer, and the brief it was
 * written for says they must be able to integrate without contacting the
 * engineering team. A document that quietly falls behind the router is worse
 * than no document: it sends someone to an endpoint that no longer exists and
 * they conclude the service is broken.
 *
 * So the drift is checked mechanically rather than by remembering. Adding a
 * route and not documenting it fails here.
 */

const here = dirname(fileURLToPath(import.meta.url));
const docPath = join(here, "..", "docs", "api.md");

/** Every `METHOD /path` the document presents as an endpoint. */
function documentedRoutes(markdown: string): Set<string> {
  const found = new Set<string>();
  for (const m of markdown.matchAll(/^(GET|POST|PUT|PATCH|DELETE)\s+(\/[^\s?]*)/gm)) {
    found.add(`${m[1]} ${m[2]}`);
  }
  // Also catch them inside prose tables, written as `GET /v1/usage`.
  for (const m of markdown.matchAll(/`(GET|POST|PUT|PATCH|DELETE)\s+(\/[^\s`?]*)`/g)) {
    found.add(`${m[1]} ${m[2]}`);
  }
  return found;
}

function liveRoutes(): Set<string> {
  process.env["AI_PROVIDER"] ??= "mock";
  process.env["AI_MODEL"] ??= "mock-deterministic-v1";
  process.env["DATABASE_URL"] ??= "postgres://unused:unused@127.0.0.1:1/unused";
  const router = buildRouter({
    // The router is built from the route modules alone; nothing here connects.
    db: null as never,
    config: loadConfig(),
    log: silentLogger,
    limiter: createRateLimiter({ max: 1, windowMs: 1 }),
  });
  return new Set(router.table.map((r) => `${r.method} ${r.pattern}`));
}

describe("the API documentation matches the API", () => {
  test("every documented endpoint exists", async () => {
    const documented = documentedRoutes(await readFile(docPath, "utf8"));
    const live = liveRoutes();
    const missing = [...documented].filter((r) => !live.has(r));
    assert.deepEqual(missing, [], `documented but not implemented:\n  ${missing.join("\n  ")}`);
  });

  test("every endpoint is documented", async () => {
    const documented = documentedRoutes(await readFile(docPath, "utf8"));
    const undocumented = [...liveRoutes()].filter((r) => !documented.has(r));
    assert.deepEqual(
      undocumented,
      [],
      `implemented but not documented — a customer cannot use what they cannot find:\n  ${undocumented.join("\n  ")}`,
    );
  });

  test("the documented error codes are the ones the API actually returns", async () => {
    const markdown = await readFile(docPath, "utf8");
    const errors = await readFile(join(here, "..", "src", "lib", "errors.ts"), "utf8");
    const codes = [...errors.matchAll(/super\(\d{3},\s*"([a-z_]+)"/g)].map((m) => m[1]);
    assert.ok(codes.length >= 8, `expected the error vocabulary; found ${codes.length}`);
    for (const code of codes) {
      assert.ok(
        markdown.includes(`\`${code}\``),
        `error code "${code}" is not in the error table, so a client cannot branch on it`,
      );
    }
  });

  test("it does not promise anything the product must never claim", async () => {
    const markdown = (await readFile(docPath, "utf8")).toLowerCase();
    // The phrasings this product must never use about itself. Each is allowed
    // only in a sentence that denies it, which is how the document does use
    // them, so the check is for the claim standing alone.
    for (const claim of [
      "we are certified",
      "fda approved",
      "ce marked",
      "hipaa compliant",
      "guarantees safety",
      "proves clinical safety",
      "regulatory approval for",
    ]) {
      assert.ok(!markdown.includes(claim), `the documentation must not claim: "${claim}"`);
    }
    // And it must state the limit plainly somewhere.
    assert.ok(
      markdown.includes("not a regulatory approval") || markdown.includes("not a certification"),
      "the documentation must say what a report is not",
    );
  });

  test("no real credential appears in the examples", async () => {
    const markdown = await readFile(docPath, "utf8");
    assert.ok(!/sk-ant-api03|sk_live_[A-Za-z0-9]{10}|AKIA[0-9A-Z]{16}/.test(markdown));
    // The shell example must read its key from the environment, not inline it.
    assert.match(markdown, /HARMONY_API_KEY/);
    assert.match(markdown, /never hard-code this/i);
  });
});
