import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { parseImage, detectFormat } from "../src/adam/parse/containers.ts";
import { verifyImage, notYetSupported, MODALITY_STATUS } from "../src/adam/verify.ts";

import {
  IEND,
  IHDR,
  PNG_SIG,
  jpegSegment,
  jpegWith,
  pngChunk,
  pngWithText,
} from "./adam-fixtures.ts";

describe("Adam reads image containers without a dependency", () => {
  test("it identifies the three formats it supports, and refuses everything else", () => {
    assert.equal(detectFormat(Buffer.concat([PNG_SIG, IHDR])), "png");
    assert.equal(detectFormat(jpegWith()), "jpeg");
    assert.equal(
      detectFormat(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")])),
      "webp",
    );
    assert.equal(detectFormat(Buffer.from("%PDF-1.7")), null);
    assert.equal(detectFormat(Buffer.alloc(0)), null);
  });

  test("a truncated file returns what was readable rather than throwing", () => {
    const whole = pngWithText("Software", "anything");
    const cut = whole.subarray(0, whole.length - 9);
    const parsed = parseImage(cut);
    assert.ok(parsed, "a truncated PNG is still a PNG");
    assert.equal(parsed.truncated, true, "and it is reported as truncated");
    assert.ok(parsed.chunks.length >= 1, "the chunks before the cut are still returned");
  });

  test("a declared length longer than the file cannot walk us off the end", () => {
    const lying = Buffer.concat([
      PNG_SIG,
      (() => { const b = Buffer.alloc(4); b.writeUInt32BE(0x7ffffffe); return b; })(),
      Buffer.from("tEXt"),
      Buffer.from("short"),
    ]);
    const parsed = parseImage(lying);
    assert.ok(parsed);
    assert.equal(parsed.truncated, true);
  });

  test("a chunk that declares zero length cannot spin the loop forever", () => {
    // Every iteration advances by at least the 12-byte chunk frame.
    const many = Buffer.concat([PNG_SIG, ...Array.from({ length: 50 }, () => pngChunk("tEXt", Buffer.alloc(0))), IEND]);
    const parsed = parseImage(many);
    assert.ok(parsed);
    assert.equal(parsed.chunks.length, 51);
  });
});

describe("Adam reports what a file declares about its own origin", () => {
  test("a file labelled as generated is reported as generated", () => {
    // The IPTC term a generative tool writes to label its own output.
    const file = pngWithText("XML:com.adobe.xmp", "<xmp>digitalSourceType: trainedAlgorithmicMedia</xmp>");
    const r = verifyImage(file);

    assert.equal(r.outcome, "evidence-of-generation");
    const signal = r.signals.find((s) => s.code === "iptc.trained-algorithmic-media");
    assert.ok(signal, "the declaration is reported as its own signal");
    assert.equal(signal.strength, "conclusive");
    assert.match(signal.locator, /PNG tEXt segment at offset \d+/, "and says where it was read");
  });

  test("a named generator is strong evidence, and says why it is not proof", () => {
    const r = verifyImage(pngWithText("Software", "Midjourney v6"));
    const s = r.signals.find((x) => x.code === "software.generator");
    assert.ok(s);
    assert.equal(s.observed, "Midjourney");
    assert.equal(s.strength, "strong");
    assert.match(s.summary, /editable and can be removed/);
    assert.equal(r.outcome, "evidence-of-generation");
  });

  test("an editor is not a generator", () => {
    const r = verifyImage(pngWithText("Software", "Adobe Photoshop 25.0"));
    assert.equal(r.signals.some((s) => s.code === "software.generator"), false);
    const s = r.signals.find((x) => x.code === "software.editor");
    assert.ok(s, "it is reported");
    assert.equal(s.strength, "weak", "but weakly");
    assert.equal(r.outcome, "possible-indicators", "and it cannot alone mean 'generated'");
  });

  test("a C2PA manifest is reported as present, and explicitly not as verified", () => {
    const r = verifyImage(jpegWith(jpegSegment(0xeb, Buffer.from("jumbf c2pa manifest store"))));
    const s = r.signals.find((x) => x.code === "c2pa.manifest-present");
    assert.ok(s);
    assert.equal(s.direction, "neutral", "a manifest says how a file was made, not that it is genuine");
    assert.ok(
      r.notChecked.some((n) => /signature/i.test(n.check)),
      "and the unverified signature is declared, not left implied",
    );
  });
});

describe("Adam will not turn an absence into a clean verdict", () => {
  test("a file with no markers gets 'no indicators', never 'authentic'", () => {
    const r = verifyImage(Buffer.concat([PNG_SIG, IHDR, IEND]));
    assert.equal(r.outcome, "no-indicators-found");
    assert.match(r.summary, /not a clean bill of health/);
    assert.match(r.summary, /re-encoded or\s+screenshotted declares nothing/);
  });

  test("every result carries what it does not establish", () => {
    for (const file of [pngWithText("Software", "Midjourney"), Buffer.concat([PNG_SIG, IHDR, IEND])]) {
      const r = verifyImage(file);
      assert.ok(r.limits.some((l) => /who created/.test(l)), "never claims authorship");
      assert.ok(r.limits.some((l) => /whether what the content depicts is true/.test(l)));
      assert.ok(r.limits.some((l) => /Absence of a marker is not evidence/.test(l)));
    }
  });

  test("every result says that no model looked at the pixels", () => {
    const r = verifyImage(Buffer.concat([PNG_SIG, IHDR, IEND]));
    assert.ok(
      r.notChecked.some((n) => /Pixel-level/.test(n.check)),
      "the biggest gap in the product is stated on every single result",
    );
  });

  test("an unreadable file produces 'insufficient evidence' and no signals", () => {
    const r = verifyImage(Buffer.from("this is a text file, not an image"));
    assert.equal(r.outcome, "insufficient-evidence");
    assert.deepEqual([...r.signals], []);
    assert.match(r.summary, /could not open this file as an image/);
  });

  test("the result is a function of the bytes: the same file twice is the same answer", () => {
    const file = pngWithText("Software", "Stable Diffusion");
    const a = verifyImage(file);
    const b = verifyImage(Buffer.from(file));
    assert.equal(createHash("sha256").update(JSON.stringify(a)).digest("hex"),
                 createHash("sha256").update(JSON.stringify(b)).digest("hex"));
  });
});

describe("the modalities Adam cannot do yet say so", () => {
  test("every modality is supported, and every one still states its limits", () => {
    // All four now run. What must not change is that each says what it does
    // NOT do: a capability list without limits is a sales sheet.
    for (const kind of ["image", "video", "audio", "statement"] as const) {
      assert.equal(MODALITY_STATUS[kind].supported, true, `${kind} should be supported`);
      assert.ok(MODALITY_STATUS[kind].note.length > 40, `${kind} must describe what it does`);
      assert.match(
        MODALITY_STATUS[kind].note,
        /no pixel-level|no frame classifier|does not identify speakers|not connected/i,
        `${kind} must state a limit, not only a capability`,
      );
    }
  });

  test("an unsupported modality returns insufficient evidence, never a verdict", () => {
    const r = notYetSupported("audio", MODALITY_STATUS.audio.note);
    assert.equal(r.outcome, "insufficient-evidence");
    assert.deepEqual([...r.signals], []);
    assert.match(r.summary, /cannot verify audio yet/);
  });
});
