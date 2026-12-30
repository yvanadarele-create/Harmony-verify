/**
 * The check that looks at the picture itself.
 *
 * The model used here is a stand-in that scores by brightness: a bright
 * picture scores high, a dark one low. It exercises the real decode, resize,
 * inference and wording without the large files. How accurate the real model
 * is cannot be tested this way; that measurement is recorded in
 * src/adam/detectors/pixel-model.ts.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { BRIGHTNESS } from "./brightness-model.ts";

import { imageAnswer } from "../src/adam/answer.ts";
import { PIXEL_MODEL } from "../src/adam/detectors/pixel-model.ts";
import { createPixelDetector, signalFor } from "../src/adam/detectors/pixels.ts";
import { assessImage } from "../src/adam/framework/from-image.ts";
import { composeExplainPrompt } from "../src/adam/explain.ts";
import { verifyImage } from "../src/adam/verify.ts";

const detector = createPixelDetector(BRIGHTNESS);

const picture = (level: number, width = 900, height = 600) =>
  sharp({ create: { width, height, channels: 3, background: { r: level, g: level, b: level } } });

describe("the picture itself is examined", () => {
  test("a picture with no metadata at all still gets a definite answer, in every format", async () => {
    for (const format of ["png", "jpeg", "webp"] as const) {
      const ai = await picture(250).toFormat(format).toBuffer();
      const other = await picture(5).toFormat(format).toBuffer();
      const a = verifyImage(ai, await detector.read(ai));
      const b = verifyImage(other, await detector.read(other));

      assert.equal(a.outcome, "evidence-of-generation", format);
      assert.equal(imageAnswer(a.signals).headline, "Likely AI-generated", format);
      assert.equal(b.outcome, "no-indicators-found", format);
      assert.equal(imageAnswer(b.signals).headline, "Probably not AI-generated", format);
    }
  });

  test("portrait, transparent and greyscale pictures all decode", async () => {
    for (const image of [
      await picture(250, 400, 1400).png().toBuffer(),
      await picture(250).ensureAlpha(0.5).png().toBuffer(),
      await picture(250).greyscale().jpeg().toBuffer(),
    ]) {
      assert.equal((await detector.read(image)).ran, true);
    }
  });

  test("the same picture twice gives the same score", async () => {
    const image = await picture(120).jpeg().toBuffer();
    assert.deepEqual(await detector.read(image), await detector.read(Buffer.from(image)));
  });

  test("pictures sent at once are each answered for themselves", async () => {
    const [bright, dark] = await Promise.all([picture(250).png().toBuffer(), picture(5).png().toBuffer()]);
    const codes = (await Promise.all([bright, dark, bright].map((b) => detector.read(b as Buffer))))
      .map((r) => (r.ran ? r.signal.code : r.reason));
    assert.deepEqual(codes, ["pixels.synthetic", "pixels.no-synthetic-pattern", "pixels.synthetic"]);
  });

  test("the result names the model, and stops saying the picture was not examined", async () => {
    const image = await picture(250).png().toBuffer();
    const r = verifyImage(image, await detector.read(image));
    assert.ok(r.detectorVersion.endsWith(PIXEL_MODEL.id));
    assert.ok(!r.notChecked.some((n) => /Pixel-level/.test(n.check)));
    assert.equal(assessImage(r).syntheticOrigin, "evidence-consistent-with-synthetic-generation");
  });
});

describe("when the picture cannot be examined, Adam says so and does not guess", () => {
  test("no model installed", async () => {
    const image = await picture(250).png().toBuffer();
    const missing = createPixelDetector({ directory: "/nonexistent" });
    assert.equal(await missing.available(), false);
    const r = verifyImage(image, await missing.read(image));
    assert.equal(imageAnswer(r.signals).key, "cannot-tell");
    assert.match(r.notChecked.find((n) => /Pixel-level/.test(n.check))?.reason ?? "", /not installed/);
  });

  test("too small, or damaged", async () => {
    const tiny = await detector.read(await picture(250, 60, 60).png().toBuffer());
    assert.ok(!tiny.ran && /too small/.test(tiny.reason));
    const whole = await sharp({
      create: { width: 900, height: 600, channels: 3, background: "#777", noise: { type: "gaussian", mean: 120, sigma: 50 } },
    }).jpeg().toBuffer();
    const cut = await detector.read(whole.subarray(0, 4000));
    assert.ok(!cut.ran && /could not be decoded/.test(cut.reason));
  });
});

describe("what a score is allowed to become", () => {
  const { likelyAt, unlikelyBelow } = PIXEL_MODEL;

  test("the cut-offs fall where they are declared", () => {
    assert.equal(signalFor(likelyAt).code, "pixels.synthetic");
    assert.equal(signalFor(likelyAt - 0.001).code, "pixels.unclear");
    assert.equal(signalFor(unlikelyBelow).code, "pixels.unclear");
    assert.equal(signalFor(unlikelyBelow - 0.001).code, "pixels.no-synthetic-pattern");
  });

  test("GUARD: an estimate is never graded conclusive, whatever the score", () => {
    for (const score of [0, 0.5, likelyAt, 0.999, 1]) assert.notEqual(signalFor(score).strength, "conclusive");
  });

  test("a declaration in the file outranks the estimate", () => {
    const declared = { code: "iptc.trained-algorithmic-media", strength: "conclusive", direction: "toward" } as const;
    assert.equal(imageAnswer([signalFor(0), declared]).key, "ai-generated");
  });

  test("an editor's name does not turn a clear picture into a suspicious one", () => {
    const editor = { code: "software.editor", strength: "weak", direction: "toward" } as const;
    assert.equal(imageAnswer([signalFor(0), editor]).key, "probably-not-ai");
  });

  test("an error rate appears only where one was measured", () => {
    const measured = { on: "x", realImages: 200, aiImages: 100, falseAlarmRate: 0.05, missRate: 0.2 };
    const said = imageAnswer([signalFor(1)], { ...PIXEL_MODEL, measured }).reliability;
    assert.equal(said, "About 5 in 100 real pictures were wrongly flagged in our test of 200 real pictures and 100 AI pictures.");
    assert.equal(imageAnswer([signalFor(1)], { ...PIXEL_MODEL, measured: null }).reliability, null);
  });

  test("GUARD: no answer calls a picture real, genuine or authentic", () => {
    for (const score of [0, 0.5, 1]) {
      const { headline, because } = imageAnswer([signalFor(score)]);
      assert.doesNotMatch(`${headline} ${because}`, /\b(real|genuine|authentic)\b/i);
    }
  });

  test("the chat is given the answer the reader saw", () => {
    const signals = [{ ...signalFor(1), observed: null }];
    const { user } = composeExplainPrompt({
      kind: "image", outcome: "evidence-of-generation", statementVerdict: null,
      answer: imageAnswer(signals), signals, question: "is it AI?", history: [],
    });
    assert.match(user, /ANSWER SHOWN: Likely AI-generated\./);
  });
});
