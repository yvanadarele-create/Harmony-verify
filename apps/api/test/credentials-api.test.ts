/**
 * The public face of a credential: verification and the certificate itself.
 *
 * This is the only part of the API a complete stranger uses, and the only
 * place an unauthenticated caller reaches real records. So the tests here are
 * mostly about what it refuses to say:
 *
 *   - a malformed identifier and an identifier that does not exist get the
 *     same answer, so the route cannot be used to learn which ids are
 *     well-formed;
 *   - a revoked credential reads revoked and is served no certificate, because
 *     a PDF in the world that contradicts the register is worse than no PDF;
 *   - an expired credential reads expired rather than invalid, because it was
 *     genuinely earned and saying otherwise would misrepresent the holder;
 *   - a learner's own list needs a session, while anyone's single credential
 *     does not.
 *
 * The status is computed by the database at read time, never stored and never
 * decided in the API, which is why expiry is tested by moving a date rather
 * than by calling anything.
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
if (!DATABASE_URL || !ADMIN) announceSkip("credential verification API");

/** A deliberately unusual site URL, so a hard-coded one would fail the test. */
const SITE = "https://certs.example.test";

describeDb("credential verification API", () => {
  let db: Db;
  let owner: Db;
  let server: Server;
  let base: string;
  let config: Config;

  let programmeKey: string;
  let learner: string;
  let publicId: string;
  let credentialId: string;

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

    programmeKey = `cred-api-${randomUUID().slice(0, 8)}`;
    learner = randomUUID();

    // Earned the only way the database allows: a passing final attempt.
    await owner.withSystem(async (tx) => {
      await tx.query(
        `INSERT INTO users (id, email, password_hash, full_name) VALUES ($1, $2, 'x', 'Awa Diallo')`,
        [learner, `${learner}@example.test`]);
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO certification_programmes (key, name, level, passing_score, max_attempts, validity_months, published)
           VALUES ($1, 'Adam Verification Foundations', 'foundation', 70, NULL, 24, true) RETURNING id`,
        [programmeKey]);
      const programmeId = (rows[0] as { id: string }).id;
      const q = await tx.query<{ id: string }>(
        `INSERT INTO assessment_questions (programme_id, module_id, position, prompt, kind, options, correct, points)
         VALUES ($1, NULL, 1, 'A detector reports no indicators. What does that establish?', 'single',
           '[{"key":"a","text":"It is authentic"},{"key":"b","text":"Nothing was found by the checks performed"}]'::jsonb,
           '["b"]'::jsonb, 2) RETURNING id`,
        [programmeId]);
      const questionId = (q.rows[0] as { id: string }).id;
      const graded = await tx.query<{ passed: boolean; score: string }>(
        `SELECT * FROM grade_assessment($1, $2, NULL, $3::jsonb)`,
        [learner, programmeKey, JSON.stringify([{ questionId, keys: ["b"] }])]);
      assert.equal((graded.rows[0] as { passed: boolean }).passed, true, "fixture learner must pass");
      const issued = await tx.query<{ credential_id: string; public_id: string }>(
        `SELECT * FROM issue_credential($1, $2, $3)`,
        [learner, programmeKey, "Awa Diallo"]);
      const row = issued.rows[0] as { credential_id: string; public_id: string };
      credentialId = row.credential_id;
      publicId = row.public_id;
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    await owner.close();
  });

  /* --- the public lookup ------------------------------------------------ */

  test("a stranger with no session can verify a credential", async () => {
    const res = await fetch(`${base}/v1/credentials/${publicId}`);
    const body = (await res.json()) as {
      data: {
        credential: { publicId: string; recipientName: string; programmeName: string; status: string };
        verificationUrl: string;
        issuer: string;
      };
    };
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.data.credential.publicId, publicId);
    assert.equal(body.data.credential.recipientName, "Awa Diallo");
    assert.equal(body.data.credential.programmeName, "Adam Verification Foundations");
    assert.equal(body.data.credential.status, "valid");
    assert.equal(body.data.issuer, "Harmony Verify");
  });

  test("the public lookup never reveals the holder's exam score", async () => {
    // An examination result is the holder's private record. A verifier
    // learns that the credential is valid, not how well its holder scored.
    const res = await fetch(`${base}/v1/credentials/${publicId}`);
    const body = (await res.json()) as { data: { credential: Record<string, unknown> } };
    assert.equal(res.status, 200);
    assert.equal("score" in body.data.credential, false, JSON.stringify(body.data.credential));
  });

  test("the verification URL it reports is the one a certificate would print", async () => {
    const res = await fetch(`${base}/v1/credentials/${publicId}`);
    const body = (await res.json()) as { data: { verificationUrl: string } };
    // Built from configuration, not from the request's own host: a certificate
    // printed by a worker behind a load balancer must still name the site.
    assert.equal(body.data.verificationUrl, `${SITE}/credential/${publicId}`);
  });

  test("a malformed identifier and an unknown one are indistinguishable", async () => {
    // An oracle here would let someone learn the id format by probing, which
    // is the only secret protecting a public lookup.
    const unknown = "7f3a9c2e1b4d6a8f0c5e3b7d91";
    const malformed = "not-an-identifier";

    const a = await fetch(`${base}/v1/credentials/${unknown}`);
    const b = await fetch(`${base}/v1/credentials/${malformed}`);
    const bodyA = (await a.json()) as { error: { code: string; message: string } };
    const bodyB = (await b.json()) as { error: { code: string; message: string } };

    assert.equal(a.status, 404);
    assert.equal(b.status, 404);
    assert.equal(bodyA.error.code, bodyB.error.code);
    assert.equal(bodyA.error.message, bodyB.error.message);
  });

  test("every lookup is recorded, without recording who looked", async () => {
    const before = await owner.withSystem((tx) =>
      tx.query<{ n: string }>(
        `SELECT count(*) AS n FROM credential_verifications WHERE credential_id = $1`, [credentialId]));
    await fetch(`${base}/v1/credentials/${publicId}`);
    const after = await owner.withSystem((tx) =>
      tx.query<{ n: string; source: string }>(
        `SELECT count(*) AS n FROM credential_verifications WHERE credential_id = $1`, [credentialId]));
    assert.equal(Number((after.rows[0] as { n: string }).n), Number((before.rows[0] as { n: string }).n) + 1);

    const cols = await owner.withSystem((tx) =>
      tx.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'credential_verifications'`));
    const names = cols.rows.map((r) => r.column_name);
    // An honesty guard: if someone adds an address or a user to this table,
    // the page's promise that it does not record who checked becomes a lie.
    for (const forbidden of ["ip", "ip_address", "address", "verified_by", "user_id"]) {
      assert.ok(!names.includes(forbidden), `credential_verifications must not store ${forbidden}`);
    }
  });

  /* --- the certificate -------------------------------------------------- */

  test("the certificate downloads as a PDF at the same public id", async () => {
    const res = await fetch(`${base}/v1/credentials/${publicId}/certificate.pdf`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    assert.match(res.headers.get("content-disposition") ?? "", new RegExp(`harmony-verify-${publicId}\\.pdf`));

    const bytes = new Uint8Array(await res.arrayBuffer());
    const head = Buffer.from(bytes.subarray(0, 5)).toString("latin1");
    const tail = Buffer.from(bytes.subarray(bytes.length - 8)).toString("latin1");
    assert.equal(head, "%PDF-");
    assert.match(tail, /%%EOF/);
    // A certificate is a page of text, a QR and rules; anything much smaller
    // than this is an empty document that happens to parse.
    assert.ok(bytes.length > 10_000, `certificate was only ${bytes.length} bytes`);
  });

  test("a certificate is recorded as verified the same way the page is", async () => {
    const rows = await owner.withSystem((tx) =>
      tx.query<{ source: string }>(
        `SELECT source FROM credential_verifications WHERE credential_id = $1`, [credentialId]));
    const sources = new Set(rows.rows.map((r) => r.source));
    assert.ok(sources.has("web"), "a page lookup should be recorded as web");
    assert.ok(sources.has("pdf"), "a certificate download should be recorded as pdf");
  });

  /* --- a learner's own list --------------------------------------------- */

  test("a learner's own credentials need a session", async () => {
    const res = await fetch(`${base}/v1/me/credentials`);
    assert.equal(res.status, 401);
  });

  /* --- the states that must not be flattered ---------------------------- */

  test("an expired credential reads expired, and still has a certificate", async () => {
    // Expiry is computed at read time, so moving the date is enough.
    await owner.withSystem((tx) =>
      tx.query(`UPDATE credentials SET expires_at = now() - interval '1 day' WHERE id = $1`, [credentialId]));

    const res = await fetch(`${base}/v1/credentials/${publicId}`);
    const body = (await res.json()) as { data: { credential: { status: string } } };
    assert.equal(body.data.credential.status, "expired");

    // It was genuinely earned. The document stays available; the page says
    // the validity period ended.
    const pdf = await fetch(`${base}/v1/credentials/${publicId}/certificate.pdf`);
    assert.equal(pdf.status, 200);

    await owner.withSystem((tx) =>
      tx.query(`UPDATE credentials SET expires_at = now() + interval '365 days' WHERE id = $1`, [credentialId]));
  });

  test("a revoked credential reads revoked and is served no certificate", async () => {
    await owner.withSystem((tx) =>
      tx.query(`SELECT revoke_credential($1, $2, $3)`, [credentialId, learner, "test revocation"]));

    const res = await fetch(`${base}/v1/credentials/${publicId}`);
    const body = (await res.json()) as { data: { credential: { status: string; recipientName: string } } };
    assert.equal(res.status, 200);
    assert.equal(body.data.credential.status, "revoked");
    // Still names the holder: an employer checking a revoked credential needs
    // to know whose it was.
    assert.equal(body.data.credential.recipientName, "Awa Diallo");

    const pdf = await fetch(`${base}/v1/credentials/${publicId}/certificate.pdf`);
    assert.equal(pdf.status, 404, "a revoked credential must not yield a certificate");
  });
});
