import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { BRIGHTNESS } from "./brightness-model.ts";
import { createPixelDetector, type PixelDetector } from "../src/adam/detectors/pixels.ts";
import { createServer, type Server } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { announceSkip } from "./needs-database.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { createDb, type Db } from "../src/db/pool.ts";
import { createRequestHandler } from "../src/http/server.ts";
import { createRateLimiter } from "../src/http/rate-limit.ts";
import { silentLogger } from "../src/lib/log.ts";
import { jpegSegment, jpegWith, plainPng, pngWithText } from "./adam-fixtures.ts";

/**
 * Adam's API against a real PostgreSQL.
 *
 * The unit suite (adam.test.ts) proves the detector reaches the right verdict
 * from bytes. This proves the rest of the promise: that the verdict is stored
 * with its evidence, that one customer cannot see another's, that an
 * unsupported modality is refused instead of guessed at, that the uploaded
 * file is not kept, and that nothing claims to have been paid for.
 *
 * Several tests here are honesty guards rather than behaviour tests — they
 * exist to fail if a later change makes the product overclaim. Each says so.
 */

const DATABASE_URL = process.env["DATABASE_URL"];
announceSkip("Adam API against PostgreSQL");
const describeDb = DATABASE_URL ? describe : describe.skip;

const noModel = createPixelDetector({ directory: "/nonexistent" });
let pixels: PixelDetector = noModel;

describeDb("Adam API against PostgreSQL", () => {
  let db: Db;
  let owner: Db;
  let server: Server;
  let base: string;
  let config: Config;

  before(async () => {
    process.env["AI_PROVIDER"] ??= "mock";
    process.env["AI_MODEL"] ??= "mock-deterministic-v1";
    config = loadConfig();
    db = createDb(config.databaseUrl, silentLogger, 6);
    owner = createDb(process.env["ADMIN_DATABASE_URL"] ?? config.databaseUrl, silentLogger, 2);

    const handler = createRequestHandler({
      db,
      config,
      log: silentLogger,
      limiter: createRateLimiter({ max: 10_000, windowMs: 60_000 }),
      // Stated, not left to whether the real model happens to be downloaded.
      pixels: { available: () => pixels.available(), read: (b) => pixels.read(b) },
    });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    await owner.close();
  });

  /* --- helpers --------------------------------------------------------- */

  async function register(): Promise<{ cookie: string; organizationId: string }> {
    const id = randomUUID().slice(0, 8);
    const res = await fetch(`${base}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationName: `Adam Co ${id}`,
        organizationSlug: `adam-co-${id}`,
        email: `owner-${id}@example.test`,
        fullName: "Test Owner",
        password: "a-sufficiently-long-password",
      }),
    });
    const body = (await res.json()) as { data: { organizationId: string } };
    assert.equal(res.status, 201, JSON.stringify(body));
    const cookie = (res.headers.getSetCookie?.()[0] ?? res.headers.get("set-cookie") ?? "").split(";")[0] as string;
    return { cookie, organizationId: body.data.organizationId };
  }

  async function upload(
    cookie: string,
    bytes: Buffer,
    opts: { type?: string; filename?: string; idempotencyKey?: string } = {},
  ): Promise<{ status: number; body: any }> {
    const headers: Record<string, string> = {
      "content-type": opts.type ?? "image/png",
      cookie,
    };
    if (opts.filename) headers["x-adam-filename"] = opts.filename;
    if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;
    const res = await fetch(`${base}/v1/adam/verifications`, { method: "POST", headers, body: bytes });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: res.status, body };
  }

  const get = async (path: string, cookie: string): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${base}${path}`, { headers: { cookie } });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  /** A PNG a generator labelled as its own output, which is conclusive. */
  const GENERATED = pngWithText(
    "XML:com.adobe.xmp",
    `<x:xmpmeta><rdf:Description Iptc4xmpExt:digitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></x:xmpmeta>`,
    1024,
    1024,
  );

  /* --- what Adam says it can do ---------------------------------------- */

  describe("capabilities", () => {
    test("every modality is named, with what it does and does not do", async () => {
      const { cookie } = await register();
      const res = await get("/v1/adam/capabilities", cookie);
      assert.equal(res.status, 200);

      const byKind = new Map<string, { supported: boolean; note: string; acceptedMediaTypes: string[] }>(
        res.body.data.modalities.map(
          (m: { kind: string; supported: boolean; note: string; acceptedMediaTypes: string[] }) => [m.kind, m],
        ),
      );

      for (const kind of ["image", "video", "audio", "statement"]) {
        assert.equal(byKind.get(kind)?.supported, true, `${kind} should now be supported`);
      }

      // Supported does not mean unqualified. Each note has to say what is
      // NOT done, or the capability list becomes marketing.
      assert.match(byKind.get("image")?.note ?? "", /no pixel-level model/i);
      assert.match(byKind.get("video")?.note ?? "", /no frame classifier/i);
      assert.match(byKind.get("audio")?.note ?? "", /does not identify speakers/i);
      assert.match(byKind.get("statement")?.note ?? "", /not connected|semantic judgement/i);

      // A file modality that accepts nothing could not be uploaded to.
      for (const kind of ["image", "video", "audio"]) {
        assert.ok(
          (byKind.get(kind)?.acceptedMediaTypes ?? []).length > 0,
          `${kind} claims support but accepts no media type`,
        );
      }
      // A statement is not a file.
      assert.deepEqual(byKind.get("statement")?.acceptedMediaTypes, []);
    });

    test("it states that payment collection is not active", async () => {
      const { cookie } = await register();
      const res = await get("/v1/adam/capabilities", cookie);
      assert.equal(res.body.data.pricing.collection, "not-active");
      assert.match(res.body.data.pricing.note, /no payment is collected/i);
    });

    test("the published limits disclaim what Adam cannot establish", async () => {
      const { cookie } = await register();
      const res = await get("/v1/adam/capabilities", cookie);
      const limits = (res.body.data.limits as string[]).join(" ");
      assert.match(limits, /does not identify who created/i);
      assert.match(limits, /does not judge whether what content depicts is true/i);
      assert.match(limits, /No pixel-level model runs/i);
    });
  });

  /* --- the working path ------------------------------------------------ */

  describe("when the image model is installed", () => {
    before(() => {
      pixels = createPixelDetector(BRIGHTNESS);
    });
    after(() => { pixels = noModel; });

    const bright = () =>
      sharp({ create: { width: 800, height: 600, channels: 3, background: "#fafafa" } }).jpeg().toBuffer();

    test("a picture with no metadata gets a plain answer, and the same one when reopened", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, await bright(), { type: "image/jpeg" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const v = res.body.data.verification;
      assert.equal(v.answer.headline, "Likely AI-generated");
      assert.match(v.detectorVersion, /^adam\.image@/);
      const again = await get(`/v1/adam/verifications/${v.id}`, cookie);
      assert.deepEqual(again.body.data.verification.answer, v.answer);
    });

    test("capabilities say the picture itself is examined", async () => {
      const { cookie } = await register();
      const { data } = (await get("/v1/adam/capabilities", cookie)).body;
      assert.equal(data.imageModelAvailable, true);
      assert.doesNotMatch(data.limits.join(" "), /No pixel-level model runs/);
    });

    test("a model that fails leaves the file's own evidence standing", async () => {
      const working = pixels;
      pixels = { available: async () => true, read: async () => { throw new Error("out of memory"); } };
      try {
        const { cookie } = await register();
        const res = await upload(cookie, GENERATED, { filename: "poster.png" });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        assert.equal(res.body.data.verification.answer.key, "ai-generated");
      } finally {
        pixels = working;
      }
    });
  });

  describe("verifying an image", () => {
    test("a declared generation marker is stored as conclusive evidence", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, GENERATED, { filename: "poster.png" });
      assert.equal(res.status, 201, JSON.stringify(res.body));

      const v = res.body.data.verification;
      assert.equal(v.status, "completed");
      assert.equal(v.outcome, "evidence-of-generation");
      assert.equal(v.kind, "image");
      assert.ok(v.signals.length >= 1);
      const top = v.signals[0];
      assert.equal(top.strength, "conclusive");
      assert.equal(top.direction, "toward");
      // The locator is the product: a customer has to be able to go and look.
      assert.ok(top.locator.length > 0);
      assert.equal(v.detectorVersion, "adam.provenance@1.0.0");
    });

    test("the submission is described, and the file itself is not kept", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, GENERATED, { filename: "poster.png" });
      const s = res.body.data.verification.submission;
      assert.equal(s.sha256, createHash("sha256").update(GENERATED).digest("hex"));
      assert.equal(s.byteSize, GENERATED.length);
      assert.equal(s.mediaType, "image/png");
      assert.equal(s.filename, "poster.png");
      assert.equal(s.pixelWidth, 1024);
      assert.equal(s.pixelHeight, 1024);
      assert.equal(s.stored, false);
    });

    /**
     * An honesty guard. The product's answer to "could my image leak" is that
     * there is nothing to leak, which is only true while the schema has
     * nowhere to put bytes. A bytea column added later would make the claim
     * false silently, so the schema itself is asserted on.
     */
    test("GUARD: the schema has nowhere to store an uploaded file", async () => {
      const { rows } = await owner.withSystem((tx) =>
        tx.query<{ table_name: string; column_name: string; data_type: string }>(
          `SELECT table_name, column_name, data_type
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name LIKE 'adam%'
              AND data_type IN ('bytea', 'oid')`,
        ),
      );
      assert.deepEqual(
        rows,
        [],
        "A binary column on an adam table means uploaded files can now be stored. " +
          "If that is intended, the retention policy, the deletion path and the product's " +
          "stated promise all have to change with it.",
      );
    });

    test("a file with nothing in it gets the honest non-answer, not a clean bill of health", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, plainPng(640, 480));
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const v = res.body.data.verification;
      assert.equal(v.outcome, "no-indicators-found");
      // The wording is load-bearing: this is the outcome most likely to be
      // misread as "verified authentic".
      assert.match(v.summary, /not a clean bill of health/i);
      assert.ok(
        v.limits.some((l: string) => /Absence of a marker is not evidence of authenticity/i.test(l)),
      );
      // And it must never silently drop the fact that no model looked at the pixels.
      assert.ok(
        v.notChecked.some((n: { check: string }) => /pixel/i.test(n.check)),
        "the pixel-level disclosure must survive into the stored result",
      );
    });

    test("a JPEG naming a generator is strong but not conclusive", async () => {
      const { cookie } = await register();
      const jpeg = jpegWith(jpegSegment(0xe1, Buffer.from("Software: Midjourney v6", "latin1")));
      const res = await upload(cookie, jpeg, { type: "image/jpeg" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const v = res.body.data.verification;
      const generator = v.signals.find((s: { code: string }) => s.code === "software.generator");
      assert.ok(generator, "the generator trace should be reported");
      assert.equal(generator.strength, "strong");
      assert.notEqual(generator.strength, "conclusive");
    });

    test("bytes that are not an image are recorded, answered honestly, and priced at nothing", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, Buffer.from("%PDF-1.7 this is not an image"), { type: "image/png" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const v = res.body.data.verification;
      assert.equal(v.outcome, "insufficient-evidence");
      assert.equal(v.signals.length, 0);
      // No check ran, so there is nothing to charge for.
      assert.equal(v.price.cents, 0);
    });
  });

  /**
   * A real two-second H.264 clip, so the video path is exercised against
   * something ffprobe can actually decode rather than a buffer of bytes.
   */
  async function tinyVideo(): Promise<Buffer> {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "adam-api-"));
    const out = join(dir, "clip.mp4");
    try {
      await promisify(execFile)("ffmpeg", [
        "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=12",
        "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", out,
      ], { timeout: 30_000 });
      return await readFile(out);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /* --- what Adam refuses ----------------------------------------------- */

  describe("every modality now runs, and refuses what it cannot read", () => {
    /**
     * These tests previously asserted that video, audio and statements were
     * refused with 501. They are now implemented — ffprobe and ffmpeg for the
     * two media kinds, source retrieval for statements — so the assertions
     * were inverted rather than deleted: the behaviour they guarded (never
     * accepting work that cannot be done) still has to hold, it just applies
     * to different inputs now.
     */
    test("a video is accepted and analysed", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, await tinyVideo(), { type: "video/mp4" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const v = res.body.data.verification;
      assert.equal(v.kind, "video");
      assert.ok(v.outcome, "a completed video verification has an outcome");
      assert.ok(v.signals.length > 0, "the container was read but produced no signals");
    });

    test("bytes that are not video are recorded as insufficient evidence, not refused", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, Buffer.from("x".repeat(1000)), { type: "video/mp4" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.data.verification.outcome, "insufficient-evidence");
      assert.equal(res.body.data.verification.signals.length, 0);
    });

    test("audio that cannot be decoded gives insufficient evidence", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, Buffer.from("x".repeat(1000)), { type: "audio/mpeg" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.data.verification.outcome, "insufficient-evidence");
    });

    /**
     * The statement verdict was written to the database and never read back
     * out, for two weeks. `POST /v1/adam/statements` returned a paragraph of
     * English and no machine-readable answer, so a customer integrating the
     * endpoint had to parse prose to learn what Adam concluded — and the
     * statement endpoint is the one in the cheapest plan, so it is the one
     * most people will call first.
     *
     * The three assertions are the whole contract: a statement carries a
     * verdict from the fixed set, it carries no media outcome, and it comes
     * back with a confidence rather than a silent null.
     */
    test("a completed statement returns a machine-readable verdict", async () => {
      const { cookie } = await register();
      const res = await fetch(`${base}/v1/adam/statements`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ statement: "The Eiffel Tower was completed in 1889." }),
      });
      const body = (await res.json()) as any;
      assert.equal(res.status, 201, JSON.stringify(body));
      const v = body.data.verification;
      assert.equal(v.kind, "statement");
      assert.ok(
        ["supported", "contradicted", "misleading", "unverified"].includes(v.statementVerdict),
        `statementVerdict was ${JSON.stringify(v.statementVerdict)}, not one of the four verdicts`,
      );
      assert.equal(v.outcome, null, "a statement must not carry a media outcome");
      assert.ok(v.confidence, "a completed statement reports a confidence");
      assert.ok(v.confidence.basis.length > 0, "a confidence level without a basis is a number nobody can check");
      // No source was supplied, so nothing was established and the basis must
      // not describe a fetch that never happened.
      assert.equal(v.confidence.level, "none");
      assert.doesNotMatch(
        v.confidence.basis,
        /source was reached/i,
        "a statement with no source claimed its source had been reached",
      );
    });

    test("a statement keeps its verdict when fetched again", async () => {
      const { cookie } = await register();
      const created = await fetch(`${base}/v1/adam/statements`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ statement: "Paris is the capital of France." }),
      });
      const body = (await created.json()) as any;
      const id = body.data.verification.id as string;
      const again = await get(`/v1/adam/verifications/${id}`, cookie);
      assert.equal(again.status, 200);
      assert.equal(again.body.data.verification.statementVerdict, body.data.verification.statementVerdict);
      assert.equal(again.body.data.verification.outcome, null);
    });

    test("an unknown media type is a bad request, not a guess", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, Buffer.from("x"), { type: "application/octet-stream" });
      assert.equal(res.status, 400);
      assert.match(res.body.error.message, /image, video or audio|statement as application\/json/i);
    });

    test("an oversized upload is refused with 413", async () => {
      const { cookie } = await register();
      const tooBig = Buffer.alloc(config.adam.maxUploadBytes + 1024);
      const res = await upload(cookie, tooBig, { type: "image/png" });
      assert.equal(res.status, 413, JSON.stringify(res.body));
      assert.equal(res.body.error.code, "payload_too_large");
    });

    test("an empty body is refused", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, Buffer.alloc(0));
      assert.equal(res.status, 400);
      assert.match(res.body.error.message, /empty/i);
    });

    test("JSON is refused: this endpoint takes the file itself", async () => {
      const { cookie } = await register();
      const res = await fetch(`${base}/v1/adam/verifications`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ image: "..." }),
      });
      assert.equal(res.status, 400);
    });
  });

  /* --- history and isolation ------------------------------------------- */

  describe("history", () => {
    test("a verification can be listed, fetched and filtered", async () => {
      const { cookie } = await register();
      await upload(cookie, GENERATED, { filename: "one.png" });
      await upload(cookie, plainPng());

      const list = await get("/v1/adam/verifications", cookie);
      assert.equal(list.status, 200);
      assert.equal(list.body.data.pagination.total, 2);
      // Signals are not loaded in a list, and the field says so rather than
      // reading as "no signals found".
      assert.equal(list.body.data.verifications[0].signals, null);
      assert.equal(list.body.data.verifications[0].signalCount, null);

      const filtered = await get("/v1/adam/verifications?outcome=evidence-of-generation", cookie);
      assert.equal(filtered.body.data.pagination.total, 1);

      const id = filtered.body.data.verifications[0].id;
      const one = await get(`/v1/adam/verifications/${id}`, cookie);
      assert.equal(one.status, 200);
      assert.ok(one.body.data.verification.signals.length >= 1);
      assert.equal(one.body.data.verification.signalCount, one.body.data.verification.signals.length);
    });

    test("usage counts what was asked, and refuses to call it revenue", async () => {
      const { cookie } = await register();
      await upload(cookie, GENERATED);
      await upload(cookie, plainPng());

      const res = await get("/v1/adam/usage", cookie);
      assert.equal(res.status, 200);
      assert.equal(res.body.data.verifications, 2);
      assert.equal(res.body.data.byKind.image, 2);
      assert.equal(res.body.data.byOutcome["evidence-of-generation"], 1);
      assert.equal(res.body.data.byOutcome["no-indicators-found"], 1);
      // The field is named for what it is, and the note says it plainly.
      assert.equal(typeof res.body.data.wouldHaveCostCents, "number");
      assert.match(res.body.data.note, /No payment has been collected/i);
    });

    test("one organization cannot see another's verifications", async () => {
      const a = await register();
      const b = await register();
      const created = await upload(a.cookie, GENERATED);
      const id = created.body.data.verification.id;

      const asB = await get(`/v1/adam/verifications/${id}`, b.cookie);
      assert.equal(asB.status, 404, "row-level security must hide it, and a 404 must not confirm it exists");

      const listB = await get("/v1/adam/verifications", b.cookie);
      assert.equal(listB.body.data.pagination.total, 0);
    });

    test("a repeated submission with an Idempotency-Key returns the original", async () => {
      const { cookie } = await register();
      const key = `adam-test-${randomUUID()}`;
      const first = await upload(cookie, GENERATED, { idempotencyKey: key });
      assert.equal(first.status, 201);
      const second = await upload(cookie, GENERATED, { idempotencyKey: key });
      assert.equal(second.status, 200);
      assert.equal(second.body.data.replayedFromIdempotencyKey, true);
      assert.equal(second.body.data.verification.id, first.body.data.verification.id);

      const list = await get("/v1/adam/verifications", cookie);
      assert.equal(list.body.data.pagination.total, 1, "a replay must not verify twice");
    });
  });

  /* --- money ----------------------------------------------------------- */

  describe("pricing", () => {
    /**
     * The price on the row is the CATALOGUE's price, not configuration's.
     *
     * This test used to compare it against `config.adam.basicPriceCents`, and
     * passed only because the two numbers happened to agree. They stopped
     * agreeing the moment the catalogue was repriced in francs, which is
     * exactly the drift worth catching: the figure recorded on a verification
     * has to be the figure a checkout for that product would charge.
     * Configuration is only the fallback for a missing catalogue row.
     */
    test("the recorded price is the catalogue's price, and nothing is marked paid", async () => {
      const { cookie } = await register();
      const res = await upload(cookie, GENERATED);
      const price = res.body.data.verification.price;

      const listed = await owner.withSystem((tx) =>
        tx.query<{ amount_cents: number }>(
          `SELECT amount_cents FROM billing_products WHERE product_key = 'adam.image'`,
        ));
      assert.equal(listed.rows.length, 1, "the catalogue must price what Adam charges for");
      assert.equal(price.cents, listed.rows[0]?.amount_cents);
      assert.equal(price.tier, "basic");
      assert.equal(price.paymentState, "not-collected");
    });

    /**
     * An honesty guard, enforced by the database rather than by this test
     * alone: migration 020 pins payment_state with a CHECK constraint, so no
     * code path can mark an Adam verification paid until a migration widens
     * it deliberately. This proves the constraint is still there.
     */
    test("GUARD: the database refuses to record a payment", async () => {
      const { cookie, organizationId } = await register();
      await upload(cookie, GENERATED);
      await assert.rejects(
        () =>
          owner.withSystem((tx) =>
            tx.query(`UPDATE adam_verifications SET payment_state = 'paid' WHERE organization_id = $1`, [
              organizationId,
            ])),
        /payment_state/,
        "payment_state must stay pinned until customer payment collection actually exists",
      );
    });
  });

  /* --- erasure --------------------------------------------------------- */

  describe("erasure", () => {
    test("erasing removes the evidence and says that the conclusion now stands without it", async () => {
      const { cookie } = await register();
      const created = await upload(cookie, GENERATED, { filename: "private.png" });
      const id = created.body.data.verification.id;
      assert.ok(created.body.data.verification.signals.length >= 1);

      const res = await fetch(`${base}/v1/adam/verifications/${id}`, {
        method: "DELETE",
        headers: { cookie },
      });
      const body = (await res.json()) as any;
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.equal(body.data.erased, true);
      assert.ok(body.data.signalsErased >= 1);
      assert.match(body.data.note, /stands without the evidence/i);

      const after = await get(`/v1/adam/verifications/${id}`, cookie);
      const v = after.body.data.verification;
      assert.equal(v.signals.length, 0);
      assert.equal(v.submission.filename, null);
      assert.equal(v.submission.sha256, null);
      // Not null: a verdict with no explanation is worse than one that says
      // its evidence is gone. The replacement quotes nothing from the file.
      assert.match(v.summary, /evidence for this result has been erased/i);
      assert.doesNotMatch(v.summary, /midjourney|trainedAlgorithmicMedia/i);
      // Kept deliberately: not content, and the usage history reads them.
      assert.equal(v.outcome, "evidence-of-generation");
      assert.equal(v.submission.byteSize, GENERATED.length);
      assert.ok(v.contentErasedAt);
      assert.equal(v.contentErasedReason, "customer-request");
    });

    test("erasing twice is refused rather than silently succeeding", async () => {
      const { cookie } = await register();
      const created = await upload(cookie, GENERATED);
      const id = created.body.data.verification.id;
      const del = () => fetch(`${base}/v1/adam/verifications/${id}`, { method: "DELETE", headers: { cookie } });
      assert.equal((await del()).status, 200);
      assert.equal((await del()).status, 409);
    });

    test("one organization cannot erase another's verification", async () => {
      const a = await register();
      const b = await register();
      const created = await upload(a.cookie, GENERATED);
      const id = created.body.data.verification.id;

      const res = await fetch(`${base}/v1/adam/verifications/${id}`, {
        method: "DELETE",
        headers: { cookie: b.cookie },
      });
      assert.equal(res.status, 404);

      // And A's evidence is untouched.
      const still = await get(`/v1/adam/verifications/${id}`, a.cookie);
      assert.ok(still.body.data.verification.signals.length >= 1);
    });
  });

  /* --- access ---------------------------------------------------------- */

  describe("access", () => {
    test("an unauthenticated upload is refused", async () => {
      const res = await fetch(`${base}/v1/adam/verifications`, {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: GENERATED,
      });
      assert.equal(res.status, 401);
    });

    test("an unauthenticated read is refused", async () => {
      const res = await fetch(`${base}/v1/adam/usage`);
      assert.equal(res.status, 401);
    });

    /**
     * Capabilities is the one open route, and it is open on purpose: the
     * website's Adam page renders its categories from it, and a visitor who
     * has not signed in should see what Adam can do rather than an
     * authentication error. It carries no tenant data.
     */
    test("capabilities is readable without a credential", async () => {
      const res = await fetch(`${base}/v1/adam/capabilities`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { data: { modalities: unknown[]; pricing: { collection: string } } };
      assert.ok(Array.isArray(body.data.modalities));
      assert.equal(body.data.pricing.collection, "not-active");
    });

    /**
     * A guard on the exemption above. Opening one route must not open the
     * others, and the ones that would expose a customer's own verifications
     * are the ones that matter.
     */
    test("GUARD: opening capabilities did not open anything else", async () => {
      for (const path of ["/v1/adam/verifications", "/v1/adam/usage"]) {
        const res = await fetch(`${base}${path}`);
        assert.equal(res.status, 401, `${path} must still require a credential`);
      }
      const post = await fetch(`${base}/v1/adam/verifications`, {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: GENERATED,
      });
      assert.equal(post.status, 401, "submitting must still require a credential");
    });
  });
});
