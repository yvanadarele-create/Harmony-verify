/**
 * The certification spine: assessment, eligibility, credentials.
 *
 * The rule that shapes all of it, from the brief: a learner must demonstrate
 * competence rather than watch videos or buy access. So the tests that matter
 * most are the refusals — issuing without a pass, issuing twice, revoking and
 * expiring — because a certificate that can be obtained without earning it is
 * worth nothing to the person holding it and worse than nothing to the
 * organisation that issued it.
 *
 * Everything runs through the definer functions rather than against the
 * tables, because that is the only way the application can reach them, and
 * testing a path nobody uses proves nothing.
 */

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { announceSkip } from "./needs-database.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { silentLogger } from "../src/lib/log.ts";

const ADMIN = process.env["ADMIN_DATABASE_URL"];
const describeDb = ADMIN ? describe : describe.skip;
if (!ADMIN) announceSkip("certification");

describeDb("the certification spine", () => {
  let db: Db;
  let programmeKey: string;
  let learner: string;

  before(async () => {
    db = createDb(ADMIN as string, silentLogger, 4);
    programmeKey = `test-prog-${randomUUID().slice(0, 8)}`;
    learner = randomUUID();

    await db.withSystem(async (tx) => {
      await tx.query(
        `INSERT INTO users (id, email, password_hash, full_name) VALUES ($1, $2, 'x', 'Awa Diallo')`,
        [learner, `${learner}@example.test`]);
      const { rows } = await tx.query<{ id: string }>(
        // No attempt cap here: these tests spend several attempts proving how
      // grading behaves, and the cap has its own programme and test below.
      `INSERT INTO certification_programmes (key, name, level, passing_score, max_attempts, validity_months, published)
         VALUES ($1, 'Adam Verification Foundations', 'foundation', 70, NULL, 24, true) RETURNING id`,
        [programmeKey]);
      const programmeId = (rows[0] as { id: string }).id;

      await tx.query(
        `INSERT INTO assessment_questions (programme_id, module_id, position, prompt, kind, options, correct, points)
         VALUES
          ($1, NULL, 1, 'A detector reports no indicators. What does that establish?', 'single',
           '[{"key":"a","text":"It is authentic"},{"key":"b","text":"Nothing was found by the checks performed"},{"key":"c","text":"It is generated"}]'::jsonb,
           '["b"]'::jsonb, 2),
          ($1, NULL, 2, 'Which of these survive a screenshot?', 'multiple',
           '[{"key":"a","text":"C2PA manifest"},{"key":"b","text":"EXIF"},{"key":"c","text":"Pixel artefacts"}]'::jsonb,
           '["c"]'::jsonb, 2)`,
        [programmeId]);
    });
  });

  after(async () => { await db?.close(); });

  const grade = (responses: unknown) =>
    db.withSystem((tx) =>
      tx.query<{ attempt_number: number; score: string; passed: boolean }>(
        `SELECT * FROM grade_assessment($1, $2, NULL, $3::jsonb)`,
        [learner, programmeKey, JSON.stringify(responses)]));

  const answerKey = () =>
    db.withSystem((tx) =>
      tx.query<{ question_id: string; correct: string[] }>(
        `SELECT q.id AS question_id, ARRAY(SELECT jsonb_array_elements_text(q.correct)) AS correct
           FROM assessment_questions q JOIN certification_programmes p ON p.id = q.programme_id
          WHERE p.key = $1 ORDER BY q.position`, [programmeKey]));

  /* ------------------------------------------------------ the answer key */

  test("the questions a learner is given do not contain the answers", async () => {
    const { rows } = await db.withSystem((tx) =>
      tx.query<Record<string, unknown>>(
        `SELECT * FROM assessment_questions_for($1, NULL)`, [programmeKey]));
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.ok(!("correct" in row), "the answer key must not be in the learner's view, by construction");
      assert.ok("prompt" in row && "options" in row);
    }
  });

  /* ---------------------------------------------------------- grading --- */

  test("a wrong answer scores nothing and does not pass", async () => {
    const key = await answerKey();
    const wrong = key.rows.map((q) => ({ questionId: q.question_id, keys: ["a"] }));
    const { rows } = await grade(wrong);
    const r = rows[0] as { score: string; passed: boolean };
    assert.equal(Number(r.score), 0);
    assert.equal(r.passed, false);
  });

  test("a partly-correct multiple-answer question scores nothing", async () => {
    // "Most of the right answers" is not competence, and half credit would
    // let someone pass by selecting every option.
    const key = await answerKey();
    const q2 = key.rows[1];
    assert.ok(q2);
    const { rows } = await grade([{ questionId: q2.question_id, keys: ["a", "b", "c"] }]);
    assert.equal(Number((rows[0] as { score: string }).score), 0);
  });

  test("an unanswered question is wrong, not an error", async () => {
    const { rows } = await grade([]);
    assert.equal(Number((rows[0] as { score: string }).score), 0);
    assert.equal((rows[0] as { passed: boolean }).passed, false);
  });

  /* ------------------------------------------------------- eligibility -- */

  test("a credential cannot be issued without a passing attempt", async () => {
    await assert.rejects(
      () => db.withSystem((tx) =>
        tx.query(`SELECT * FROM issue_credential($1, $2, 'Awa Diallo')`, [learner, programmeKey])),
      /no passing final assessment/,
      "a certificate obtainable without earning it is worth nothing",
    );
  });

  test("a passing attempt earns a credential, and asking twice does not mint a second", async () => {
    const key = await answerKey();
    const right = key.rows.map((q) => ({ questionId: q.question_id, keys: q.correct }));
    const graded = await grade(right);
    assert.equal((graded.rows[0] as { passed: boolean }).passed, true);

    const first = await db.withSystem((tx) =>
      tx.query<{ issued: boolean; public_id: string }>(
        `SELECT * FROM issue_credential($1, $2, 'Awa Diallo')`, [learner, programmeKey]));
    assert.equal((first.rows[0] as { issued: boolean }).issued, true);

    const second = await db.withSystem((tx) =>
      tx.query<{ issued: boolean; public_id: string }>(
        `SELECT * FROM issue_credential($1, $2, 'Awa Diallo')`, [learner, programmeKey]));
    assert.equal((second.rows[0] as { issued: boolean }).issued, false, "issuance is idempotent");
    assert.equal((second.rows[0] as { public_id: string }).public_id,
                 (first.rows[0] as { public_id: string }).public_id,
                 "and returns the first credential rather than a new one");

    const { rows } = await db.withSystem((tx) =>
      tx.query<{ n: string }>(`SELECT count(*) AS n FROM credentials WHERE user_id = $1`, [learner]));
    assert.equal(Number((rows[0] as { n: string }).n), 1);
  });

  /* ------------------------------------------------ public verification - */

  test("the public page shows the credential and nothing private", async () => {
    const { rows } = await db.withSystem((tx) =>
      tx.query<Record<string, unknown>>(
        `SELECT * FROM verify_credential((SELECT public_id FROM credentials WHERE user_id = $1))`,
        [learner]));
    const v = rows[0] as Record<string, unknown>;
    assert.equal(v["recipient_name"], "Awa Diallo");
    assert.equal(v["status"], "valid");
    for (const leaked of ["email", "user_id", "attempt_id", "password_hash"]) {
      assert.ok(!(leaked in v), `${leaked} must not reach a public page`);
    }
  });

  test("an id that does not exist returns nothing rather than erroring", async () => {
    const { rows } = await db.withSystem((tx) =>
      tx.query(`SELECT * FROM verify_credential('0123456789abcdef0123456789')`));
    assert.equal(rows.length, 0);
  });

  test("a public id is not guessable or sequential", async () => {
    const { rows } = await db.withSystem((tx) =>
      tx.query<{ public_id: string }>(`SELECT public_id FROM credentials WHERE user_id = $1`, [learner]));
    const id = (rows[0] as { public_id: string }).public_id;
    assert.equal(id.length, 26);
    assert.match(id, /^[0-9a-hjkmnp-tv-z]{26}$/);
  });

  test("revoking takes effect on the public page immediately", async () => {
    const credential = await db.withSystem((tx) =>
      tx.query<{ id: string; public_id: string }>(
        `SELECT id, public_id FROM credentials WHERE user_id = $1`, [learner]));
    const c = credential.rows[0] as { id: string; public_id: string };

    await db.withSystem((tx) =>
      tx.query(`SELECT revoke_credential($1, $2, 'Issued in error.')`, [c.id, learner]));

    const { rows } = await db.withSystem((tx) =>
      tx.query<{ status: string }>(`SELECT status FROM verify_credential($1)`, [c.public_id]));
    assert.equal((rows[0] as { status: string }).status, "revoked");

    const reason = await db.withSystem((tx) =>
      tx.query<{ reason: string }>(`SELECT reason FROM credential_revocations WHERE credential_id = $1`, [c.id]));
    assert.equal((reason.rows[0] as { reason: string }).reason, "Issued in error.",
      "a revocation records why, or it cannot be audited");
  });

  test("expiry is computed at read time, so a lapsed credential reads as expired", async () => {
    // Nothing sweeps the table on a schedule, so a stored status would stay
    // 'valid' for as long as nobody ran a job.
    const c = await db.withSystem(async (tx) => {
      await tx.query(
        `UPDATE credentials SET status = 'valid', expires_at = now() - interval '1 day' WHERE user_id = $1`,
        [learner]);
      const { rows } = await tx.query<{ public_id: string }>(
        `SELECT public_id FROM credentials WHERE user_id = $1`, [learner]);
      return (rows[0] as { public_id: string }).public_id;
    });
    const { rows } = await db.withSystem((tx) =>
      tx.query<{ status: string }>(`SELECT status FROM verify_credential($1)`, [c]));
    assert.equal((rows[0] as { status: string }).status, "expired");
  });

  test("every lookup is recorded, so an issuer can see a credential being checked", async () => {
    const { rows } = await db.withSystem((tx) =>
      tx.query<{ n: string }>(
        `SELECT count(*) AS n FROM credential_verifications v
           JOIN credentials c ON c.id = v.credential_id WHERE c.user_id = $1`, [learner]));
    assert.ok(Number((rows[0] as { n: string }).n) >= 3);
  });

  /* ----------------------------------------------------- attempt limits - */

  test("attempts are capped and the cap is enforced in the database", async () => {
    const other = randomUUID();
    const cappedKey = `capped-${randomUUID().slice(0, 8)}`;
    await db.withSystem(async (tx) => {
      await tx.query(`INSERT INTO users (id, email, password_hash, full_name) VALUES ($1, $2, 'x', 'B')`,
        [other, `${other}@example.test`]);
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO certification_programmes (key, name, passing_score, max_attempts, published)
         VALUES ($1, 'Capped', 70, 1, true) RETURNING id`, [cappedKey]);
      await tx.query(
        `INSERT INTO assessment_questions (programme_id, position, prompt, kind, options, correct)
         VALUES ($1, 1, 'q', 'single', '[{"key":"a","text":"a"},{"key":"b","text":"b"}]'::jsonb, '["a"]'::jsonb)`,
        [(rows[0] as { id: string }).id]);
    });

    await db.withSystem((tx) =>
      tx.query(`SELECT * FROM grade_assessment($1, $2, NULL, '[]'::jsonb)`, [other, cappedKey]));
    await assert.rejects(
      () => db.withSystem((tx) =>
        tx.query(`SELECT * FROM grade_assessment($1, $2, NULL, '[]'::jsonb)`, [other, cappedKey])),
      /no attempts remaining/,
    );
  });

  test("a retake is numbered, not a replacement of the first try", async () => {
    const { rows } = await db.withSystem((tx) =>
      tx.query<{ attempt_number: number }>(
        `SELECT attempt_number FROM assessment_history_for($1, $2) ORDER BY attempt_number`,
        [learner, programmeKey]));
    assert.ok(rows.length >= 2, "the history keeps every attempt");
    assert.deepEqual(rows.map((r) => Number(r.attempt_number)), rows.map((_, i) => i + 1));
  });
});
