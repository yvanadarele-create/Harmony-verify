/**
 * Taking an assessment over HTTP and claiming the credential it earns.
 *
 * What these tests hold the routes to:
 *
 *   - the answer key never leaves the database, before or after an attempt;
 *   - a credential needs a passing FINAL attempt: failing, or passing only a
 *     module quiz, earns nothing;
 *   - the attempt limit is the database's, and the route cannot exceed it;
 *   - the name on a certificate comes from the account, not the request;
 *   - claiming twice returns the same credential;
 *   - a person sits an exam: no session, no exam.
 */

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { announceSkip } from "./needs-database.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { createRequestHandler } from "../src/http/server.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";
import { silentLogger } from "../src/lib/log.ts";

const DATABASE_URL = process.env["DATABASE_URL"];
const ADMIN = process.env["ADMIN_DATABASE_URL"];
const describeDb = DATABASE_URL && ADMIN ? describe : describe.skip;
if (!DATABASE_URL || !ADMIN) announceSkip("certification API");

const SITE = "https://certs.example.test";

interface Learner { cookie: string; userId: string }

describeDb("certification API: sitting an assessment and claiming a credential", () => {
  let db: Db;
  let owner: Db;
  let server: Server;
  let base: string;
  let config: Config;

  let programme: string;
  let unpublished: string;
  let finalQ1: string;
  let finalQ2: string;
  let moduleQ: string;
  const MODULE = "module-one";

  before(async () => {
    process.env["AI_PROVIDER"] ??= "mock";
    process.env["AI_MODEL"] ??= "mock-deterministic-v1";
    process.env["PUBLIC_SITE_URL"] = SITE;
    config = loadConfig();
    db = createDb(config.databaseUrl, silentLogger, 6);
    owner = createDb(ADMIN as string, silentLogger, 2);

    const handler = createRequestHandler({
      db,
      config,
      log: silentLogger,
      limiter: createRateLimiter({ max: 10_000, windowMs: 60_000 }),
    });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    programme = `cert-api-${randomUUID().slice(0, 8)}`;
    unpublished = `cert-draft-${randomUUID().slice(0, 8)}`;

    await owner.withSystem(async (tx) => {
      const p = await tx.query<{ id: string }>(
        `INSERT INTO certification_programmes (key, name, level, passing_score, max_attempts, validity_months, published)
         VALUES ($1, 'Adam Verification Foundations', 'foundation', 70, 2, 24, true) RETURNING id`,
        [programme]);
      const programmeId = (p.rows[0] as { id: string }).id;
      const m = await tx.query<{ id: string }>(
        `INSERT INTO certification_modules (programme_id, key, position, title) VALUES ($1, $2, 1, 'Module one') RETURNING id`,
        [programmeId, MODULE]);
      const moduleId = (m.rows[0] as { id: string }).id;

      const insert = async (module: string | null, position: number, kind: string, correct: string[]) => {
        const r = await tx.query<{ id: string }>(
          `INSERT INTO assessment_questions (programme_id, module_id, position, prompt, kind, options, correct, points)
           VALUES ($1, $2, $3, 'Question', $4,
             '[{"key":"a","text":"A"},{"key":"b","text":"B"},{"key":"c","text":"C"}]'::jsonb, $5::jsonb, 1) RETURNING id`,
          [programmeId, module, position, kind, JSON.stringify(correct)]);
        return (r.rows[0] as { id: string }).id;
      };
      finalQ1 = await insert(null, 1, "single", ["b"]);
      finalQ2 = await insert(null, 2, "multiple", ["a", "c"]);
      moduleQ = await insert(moduleId, 1, "single", ["a"]);

      await tx.query(
        `INSERT INTO certification_programmes (key, name, level, published) VALUES ($1, 'Draft', 'foundation', false)`,
        [unpublished]);
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    await owner.close();
  });

  async function register(fullName = "Awa Diallo"): Promise<Learner> {
    const id = randomUUID().slice(0, 8);
    const res = await fetch(`${base}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationName: `Learner ${id}`,
        organizationSlug: `learner-${id}`,
        email: `learner-${id}@example.test`,
        fullName,
        password: "a-sufficiently-long-password",
      }),
    });
    const body = (await res.json()) as { data: { userId: string } };
    assert.equal(res.status, 201, JSON.stringify(body));
    const cookie = (res.headers.getSetCookie?.()[0] ?? res.headers.get("set-cookie") ?? "").split(";")[0] as string;
    return { cookie, userId: body.data.userId };
  }

  const get = (l: Learner, path: string) => fetch(`${base}${path}`, { headers: { cookie: l.cookie } });
  const post = (l: Learner, path: string, body: unknown = {}) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { cookie: l.cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const submit = (l: Learner, responses: Array<{ questionId: string; keys: string[] }>, module: string | null = null) =>
    post(l, `/v1/certification/programmes/${programme}/attempts`, { module, responses });
  const allRight = () => [
    { questionId: finalQ1, keys: ["b"] },
    { questionId: finalQ2, keys: ["c", "a"] },
  ];

  test("no session, no exam", async () => {
    const res = await fetch(`${base}/v1/certification/programmes/${programme}/assessment`);
    assert.equal(res.status, 401);
  });

  test("the questions carry no answer key", async () => {
    const l = await register();
    const res = await get(l, `/v1/certification/programmes/${programme}/assessment`);
    const text = await res.text();
    assert.equal(res.status, 200, text);
    const body = JSON.parse(text) as { data: { questions: Array<Record<string, unknown>> } };
    assert.equal(body.data.questions.length, 2);
    for (const q of body.data.questions) {
      assert.equal("correct" in q, false);
      assert.equal("explanation" in q, false);
    }
    assert.equal(text.includes('"correct"'), false);
  });

  test("an unpublished programme does not exist to a learner", async () => {
    const l = await register();
    const res = await get(l, `/v1/certification/programmes/${unpublished}/assessment`);
    assert.equal(res.status, 404);
  });

  test("a failed attempt reports the score and earns nothing", async () => {
    const l = await register();
    const res = await submit(l, [{ questionId: finalQ1, keys: ["a"] }, { questionId: finalQ2, keys: ["a"] }]);
    const body = (await res.json()) as { data: { attempt: Record<string, unknown> } };
    assert.equal(res.status, 201, JSON.stringify(body));
    assert.equal(body.data.attempt["passed"], false);
    assert.equal(body.data.attempt["score"], 0);

    const claim = await post(l, `/v1/certification/programmes/${programme}/credential`);
    assert.equal(claim.status, 403);
  });

  test("a partly right multiple-answer question scores nothing", async () => {
    const l = await register();
    const res = await submit(l, [{ questionId: finalQ1, keys: ["b"] }, { questionId: finalQ2, keys: ["a"] }]);
    const body = (await res.json()) as { data: { attempt: { score: number; passed: boolean } } };
    assert.equal(body.data.attempt.score, 50);
    assert.equal(body.data.attempt.passed, false);
  });

  test("the result never says which questions were right", async () => {
    const l = await register();
    const res = await submit(l, allRight());
    const text = await res.text();
    assert.equal(res.status, 201, text);
    assert.equal(text.includes(finalQ1), false, "no per-question marking in the response");
    assert.equal(text.includes('"correct"'), false);
  });

  test("passing a module quiz alone earns no credential", async () => {
    const l = await register();
    const res = await submit(l, [{ questionId: moduleQ, keys: ["a"] }], MODULE);
    const body = (await res.json()) as { data: { attempt: { passed: boolean; module: string } } };
    assert.equal(res.status, 201, JSON.stringify(body));
    assert.equal(body.data.attempt.passed, true);
    assert.equal(body.data.attempt.module, MODULE);

    const claim = await post(l, `/v1/certification/programmes/${programme}/credential`);
    assert.equal(claim.status, 403);
  });

  test("passing the final earns a credential anyone can verify, once", async () => {
    const l = await register("Kofi Mensah");
    const passed = await submit(l, allRight());
    const pBody = (await passed.json()) as { data: { attempt: { passed: boolean; score: number } } };
    assert.equal(pBody.data.attempt.passed, true);
    assert.equal(pBody.data.attempt.score, 100);

    const first = await post(l, `/v1/certification/programmes/${programme}/credential`);
    const fBody = (await first.json()) as { data: { credential: { publicId: string; newlyIssued: boolean; verificationUrl: string } } };
    assert.equal(first.status, 201, JSON.stringify(fBody));
    assert.equal(fBody.data.credential.newlyIssued, true);
    assert.equal(fBody.data.credential.verificationUrl, `${SITE}/credential/${fBody.data.credential.publicId}`);

    const again = await post(l, `/v1/certification/programmes/${programme}/credential`);
    const aBody = (await again.json()) as { data: { credential: { publicId: string; newlyIssued: boolean } } };
    assert.equal(again.status, 200);
    assert.equal(aBody.data.credential.publicId, fBody.data.credential.publicId);
    assert.equal(aBody.data.credential.newlyIssued, false);

    const verify = await fetch(`${base}/v1/credentials/${fBody.data.credential.publicId}`);
    const vBody = (await verify.json()) as { data: { credential: Record<string, unknown> } };
    assert.equal(verify.status, 200);
    assert.equal(vBody.data.credential["recipientName"], "Kofi Mensah", "the name comes from the account");
    assert.equal(vBody.data.credential["status"], "valid");
    assert.equal("score" in vBody.data.credential, false);
  });

  test("the name on a certificate cannot be supplied in the request", async () => {
    const l = await register("Ama Owusu");
    await submit(l, allRight());
    const res = await post(l, `/v1/certification/programmes/${programme}/credential`, { recipientName: "Someone Else" });
    const body = (await res.json()) as { data: { credential: { publicId: string } } };
    const verify = await fetch(`${base}/v1/credentials/${body.data.credential.publicId}`);
    const vBody = (await verify.json()) as { data: { credential: { recipientName: string } } };
    assert.equal(vBody.data.credential.recipientName, "Ama Owusu");
  });

  test("an account with no name is asked for one before a certificate is issued", async () => {
    const l = await register();
    await owner.withSystem((tx) => tx.query(`UPDATE users SET full_name = NULL WHERE id = $1`, [l.userId]));
    await submit(l, allRight());
    const res = await post(l, `/v1/certification/programmes/${programme}/credential`);
    assert.equal(res.status, 400);
  });

  test("the attempt limit is enforced, and the programme reports what is left", async () => {
    const l = await register();
    const wrong = [{ questionId: finalQ1, keys: ["a"] }];
    assert.equal((await submit(l, wrong)).status, 201);

    const status = await get(l, `/v1/certification/programmes/${programme}`);
    const sBody = (await status.json()) as { data: { finalAttemptsUsed: number; finalAttemptsRemaining: number; finalPassed: boolean } };
    assert.equal(sBody.data.finalAttemptsUsed, 1);
    assert.equal(sBody.data.finalAttemptsRemaining, 1);
    assert.equal(sBody.data.finalPassed, false);

    assert.equal((await submit(l, wrong)).status, 201);
    const third = await submit(l, allRight());
    assert.equal(third.status, 403, "a third attempt is refused even with every answer right");

    const history = await get(l, `/v1/certification/programmes/${programme}/attempts`);
    const hBody = (await history.json()) as { data: { attempts: unknown[] } };
    assert.equal(hBody.data.attempts.length, 2);
  });

  test("a malformed body is refused before grading", async () => {
    const l = await register();
    const res = await post(l, `/v1/certification/programmes/${programme}/attempts`, { responses: "all of them" });
    assert.equal(res.status, 422);
  });
});
