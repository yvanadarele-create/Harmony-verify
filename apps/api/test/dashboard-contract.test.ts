import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { loadConfig } from "../src/config.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { createRequestHandler } from "../src/http/server.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";
import { silentLogger } from "../src/lib/log.ts";

/**
 * The dashboard page reads fields off the dashboard response. Nothing checks
 * that those fields exist: the page is plain JavaScript, the API is
 * TypeScript, and the boundary between them is a JSON object that neither
 * side type-checks.
 *
 * That gap has now produced the same bug twice. A workspace table read
 * `label` where the API returns `dimension`, and rendered bare numbers. The
 * dashboard read `experts.completed` where the API returns `completedReviews`,
 * and rendered "not measured" over a real zero — the one thing this page
 * exists to avoid — and read `d.system` where the API returns `d.health`, so
 * the system panel silently did not render at all. Nothing failed. The page
 * looked finished.
 *
 * So this reads the page's own source and checks every field it names against
 * the shape the route actually returns. It is a blunt instrument — a regex
 * over JavaScript — and it is worth it, because the alternative is a renderer
 * that fails by displaying something plausible.
 */

const APP = fileURLToPath(new URL("../../web/assets/js/dashboard-app.js", import.meta.url));

/** The keys each top-level section of the response actually carries. */
const SHAPE: Record<string, readonly string[]> = {
  overview: [
    "total", "byStatus", "completed", "failed", "pending",
    "byExecutionMode", "averageDurationMs", "firstAt", "lastAt",
  ],
  quality: [
    "dimensionsMeasured", "dimensionsByExecutionMode", "dimensionsOnlySimulated",
    "dimensionsNeverMeasured", "severityDistribution", "findingsTotal",
    "evaluationsRequiringReview", "evaluationsScored", "escalationRate", "dataset",
  ],
  agents: ["registered", "perAgent", "note"],
  cost: [
    "evaluations", "agentExecutions", "totalCostMillicents", "costedEvaluations",
    "averageCostPerCostedEvaluationMillicents", "byMode", "byProvider", "byModel",
    "retriedExecutions", "failedExecutions", "note",
  ],
  experts: [
    "reviewers", "assignments", "completedReviews", "pendingReviews",
    "interReviewerAgreement", "note",
  ],
  health: ["database", "jobs", "providersSeenInResults", "modelsSeenInResults", "deadJobs"],
};

/** The parameter name each renderer binds its section to. */
const RENDERERS: Record<string, string> = {
  renderOverview: "overview",
  renderQuality: "quality",
  renderCost: "cost",
  renderAgents: "agents",
  renderExperts: "experts",
  renderHealth: "health",
};

function sourceOf(fn: string, src: string): string {
  const start = src.indexOf("function " + fn + "(");
  assert.notEqual(start, -1, `${fn} not found in dashboard-app.js`);
  // From the declaration to the next top-level `function` or the load
  // section. Sliced from `start`, not `start + 1`: cutting the leading "f"
  // made the parameter regex match nothing and every case fail identically,
  // which is the shape of a broken test rather than a found bug.
  const rest = src.slice(start);
  const nextFn = rest.indexOf("\n  function ", 1);
  const loadMark = rest.indexOf("/* ----------");
  const ends = [nextFn, loadMark].filter((n) => n > 0);
  return rest.slice(0, ends.length ? Math.min(...ends) : rest.length);
}

describe("the dashboard page reads only fields the API returns", () => {
  const src = readFileSync(APP, "utf8");

  for (const [fn, sectionKey] of Object.entries(RENDERERS)) {
    test(`${fn} names only ${sectionKey} fields that exist`, () => {
      const body = sourceOf(fn, src);
      // The parameter the renderer binds the section to, e.g. `function renderCost(c)`.
      const param = /function\s+\w+\(\s*(\w+)\s*\)/.exec(body)?.[1];
      assert.ok(param, `${fn} takes no parameter`);

      const known = SHAPE[sectionKey];
      assert.ok(known, `no shape recorded for ${sectionKey}`);

      const reads = new Set<string>();
      const re = new RegExp("\\b" + param + "\\.([A-Za-z_$][\\w$]*)", "g");
      let m: RegExpExecArray | null;
      while ((m = re.exec(body)) !== null) {
        const field = m[1];
        if (field) reads.add(field);
      }

      assert.ok(reads.size > 0, `${fn} reads nothing off ${param}; the regex is wrong`);
      const unknown = [...reads].filter((f) => !known.includes(f));
      assert.deepEqual(
        unknown,
        [],
        `${fn} reads ${unknown.join(", ")} which /v1/dashboard does not return`,
      );
    });
  }

  test("the loader reads only top-level fields that exist", () => {
    const top = [
      "generatedAt", "windowDays", "overview", "quality", "agents",
      "cost", "experts", "health", "notMeasured", "liveProviderEvaluation",
    ];
    const load = src.slice(src.indexOf("function load()"));
    const reads = new Set<string>();
    const re = /\bd\.([A-Za-z_$][\w$]*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(load)) !== null) {
      const field = m[1];
      if (field) reads.add(field);
    }
    const unknown = [...reads].filter((f) => !top.includes(f));
    assert.deepEqual(unknown, [], `the loader reads ${unknown.join(", ")}, which is not returned`);
  });
});

/* ======================= and that the shape above is the real one ====== */

/**
 * SHAPE is hand-written, so it can drift from the API and quietly start
 * approving fields that no longer exist. This pins it to an actual response:
 * if the route gains or loses a field, this fails and SHAPE has to be
 * corrected before the renderer checks above mean anything again.
 */
const DATABASE_URL = process.env["DATABASE_URL"];
const describeDb = DATABASE_URL ? describe : describe.skip;

describeDb("the recorded shape matches what /v1/dashboard really returns", () => {
  let db: Db;
  let server: Server;
  let base: string;

  before(async () => {
    process.env["AI_PROVIDER"] ??= "mock";
    process.env["AI_MODEL"] ??= "mock-deterministic-v1";
    const config = loadConfig();
    db = createDb(config.databaseUrl, silentLogger, 4);
    const handler = createRequestHandler({
      db,
      config,
      log: silentLogger,
      limiter: createRateLimiter({ max: 100_000, windowMs: 60_000 }),
    });
    server = createServer((q, s) => void handler(q, s));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await db.close();
  });

  test("every section carries exactly the fields recorded above", async () => {
    const id = Math.random().toString(36).slice(2, 10);
    const reg = await fetch(`${base}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationName: `Contract ${id}`,
        organizationSlug: `contract-${id}`,
        email: `c-${id}@example.test`,
        fullName: null,
        password: "a-sufficiently-long-password",
      }),
    });
    // Read once: `await reg.text()` inside the assert message consumes the
    // body whether or not the assert fires.
    const regBody = await reg.text();
    assert.equal(reg.status, 201, regBody);
    const cookie = (reg.headers.getSetCookie?.()[0] ?? "").split(";")[0] ?? "";

    const res = await fetch(`${base}/v1/dashboard`, { headers: { cookie } });
    const raw = await res.text();
    assert.equal(res.status, 200, raw);
    const body = JSON.parse(raw) as { data: Record<string, unknown> };
    const data = body.data;
    assert.ok(data, "the dashboard returned no data");

    for (const [sectionKey, recorded] of Object.entries(SHAPE)) {
      const section = data[sectionKey];
      assert.ok(section && typeof section === "object", `${sectionKey} is missing from the response`);
      const actual = Object.keys(section as Record<string, unknown>).sort();
      assert.deepEqual(
        actual,
        [...recorded].sort(),
        `${sectionKey} has changed shape; update SHAPE in this file`,
      );
    }

    // The two fields the page depends on most, checked by name rather than
    // by shape: a renamed notMeasured would drop every caveat silently.
    assert.ok(Array.isArray(data["notMeasured"]), "notMeasured must be an array");
    assert.equal(typeof data["liveProviderEvaluation"], "string");
  });
});
