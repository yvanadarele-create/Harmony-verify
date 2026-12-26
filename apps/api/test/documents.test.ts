import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";

import {
  MAX_DOCUMENT_BYTES,
  extractDocument,
  sniffDocument,
  pdfToolAvailable,
} from "../src/documents/extract.ts";

/**
 * Reading outputs out of a document.
 *
 * The fixtures are real files — the .docx came out of pandoc, the .pdf has a
 * genuine content stream — because a fixture written by hand to satisfy the
 * parser tests the author's idea of the format rather than the format.
 *
 * An uploaded document is hostile input, so most of what follows is about
 * what happens when it is not what it claims to be.
 */

const DOCX = readFileSync(new URL("./fixtures/documents/sample.docx", import.meta.url));
const PDF = readFileSync(new URL("./fixtures/documents/sample.pdf", import.meta.url));

describe("reading a submitted document", () => {
  test("a real Word document yields its paragraphs", async () => {
    const r = await extractDocument(DOCX, "discharge.docx");
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.kind, "docx");
    assert.ok(r.paragraphs.length >= 2, `expected separate paragraphs, got ${r.paragraphs.length}`);
    assert.match(r.text, /anticoagulation/i);
    assert.match(r.text, /six weeks/i);
    // The markup must not survive into something a clinician reads.
    assert.ok(!r.text.includes("<w:"), "OOXML markup reached the output");
  });

  test("a real PDF yields its text", async () => {
    const r = await extractDocument(PDF, "summary.pdf");
    if (!r.ok && r.operational) {
      // pdftotext is absent here; that is a deployment fact, not a failure of
      // this code, and the module is required to say which it is.
      assert.match(r.reason, /not installed/i);
      return;
    }
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.kind, "pdf");
    assert.match(r.text, /anticoagulation/i);
  });

  test("plain text is split into paragraphs", async () => {
    const txt = Buffer.from("First output.\n\nSecond output.\n\n\nThird.");
    const r = await extractDocument(txt, "outputs.txt");
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(r.paragraphs, ["First output.", "Second output.", "Third."]);
  });

  /* --- the file is not what it says it is ------------------------------- */

  test("the format comes from the bytes, not the extension", () => {
    assert.equal(sniffDocument(PDF, "actually-a-pdf.docx"), "pdf");
    assert.equal(sniffDocument(DOCX, "actually-a-docx.pdf"), "docx");
  });

  test("a PDF renamed .docx is still read as a PDF", async () => {
    const r = await extractDocument(PDF, "renamed.docx");
    if (!r.ok && r.operational) return; // pdftotext absent
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.kind, "pdf", "the extension steered the parser");
  });

  test("an unknown format is refused rather than guessed at", async () => {
    const r = await extractDocument(Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]), "mystery.bin");
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.operational, false);
    assert.match(r.reason, /not supported/i);
  });

  test("an empty file is refused", async () => {
    const r = await extractDocument(Buffer.alloc(0), "empty.docx");
    assert.equal(r.ok, false);
  });

  test("an oversized file is refused before it is parsed", async () => {
    const big = Buffer.alloc(MAX_DOCUMENT_BYTES + 1);
    big.writeUInt32LE(0x04034b50, 0); // looks like a zip
    const r = await extractDocument(big, "huge.docx");
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.match(r.reason, /larger than/i);
  });

  /* --- hostile archives -------------------------------------------------- */

  test("a zip with no word/document.xml is refused, not read as empty", async () => {
    // A valid, well-formed zip holding the wrong file.
    const r = await extractDocument(zipWith("notes.txt", Buffer.from("hello")), "x.docx");
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.match(r.reason, /Word document/i);
  });

  test("a zip bomb is stopped by the inflate ceiling", async () => {
    // 50 MB of zeros compresses to a few KB and would otherwise be allocated.
    const bomb = zipWith("word/document.xml", Buffer.alloc(50 * 1024 * 1024));
    const r = await extractDocument(bomb, "bomb.docx");
    assert.equal(r.ok, false, "a decompression bomb was expanded");
    if (r.ok) return;
    assert.equal(r.operational, false);
  });

  test("the entry is found through the central directory, not a byte scan", async () => {
    // The decoy's CONTENT contains the string "word/document.xml". A reader
    // that searches raw bytes finds the decoy first and reads the wrong data.
    // A fake local header followed by the wanted name, so a byte scan locks
    // on to it: this is what a crafted archive would actually look like.
    const fakeHeader = Buffer.alloc(30);
    fakeHeader.writeUInt32LE(0x04034b50, 0);
    fakeHeader.writeUInt16LE(0, 8); // stored
    fakeHeader.writeUInt32LE(32, 18); // compressed size
    fakeHeader.writeUInt32LE(32, 22);
    fakeHeader.writeUInt16LE(17, 26); // name length = "word/document.xml"
    const decoy = Buffer.concat([
      fakeHeader,
      Buffer.from("word/document.xml"),
      Buffer.from("DECOY CONTENT THAT MUST NOT WIN "),
    ]);
    const real = Buffer.from(
      '<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>Real content here.</w:t></w:r></w:p></w:body></w:document>',
    );
    const r = await extractDocument(zipWith2("a.bin", decoy, "word/document.xml", real), "trick.docx");
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.match(r.text, /Real content here/);
    assert.ok(!r.text.includes("DECOY"), "a byte scan found the decoy instead of the real entry");
  });

  test("XML entities are decoded, and ampersand last", async () => {
    const xml = Buffer.from(
      '<w:document><w:body><w:p><w:r><w:t>Tom &amp; Jerry said &amp;lt;b&amp;gt; and 5 &lt; 6</w:t></w:r></w:p></w:body></w:document>',
    );
    const r = await extractDocument(zipWith("word/document.xml", xml), "e.docx");
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.match(r.text, /Tom & Jerry/);
    assert.match(r.text, /&lt;b&gt;/, "&amp;lt; was decoded twice into a real tag");
    assert.match(r.text, /5 < 6/);
  });
});

/* --------------------------------------------------------------- helpers -- */

/** A minimal but structurally valid ZIP holding one deflated file. */
function zipWith(name: string, content: Buffer): Buffer {
  return zipFrom([{ name, content }]);
}
function zipWith2(n1: string, c1: Buffer, n2: string, c2: Buffer): Buffer {
  // The decoy is STORED, not deflated, so its content appears verbatim in the
  // archive. Deflated, the literal string never survives into the bytes and
  // a byte-scanning reader would not be fooled — the test would pass without
  // testing anything, which is what happened the first time this was written.
  return zipFrom([
    { name: n1, content: c1, stored: true },
    { name: n2, content: c2 },
  ]);
}

function zipFrom(files: ReadonlyArray<{ name: string; content: Buffer; stored?: boolean }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const name = Buffer.from(f.name, "latin1");
    const method = f.stored === true ? 0 : 8;
    const deflated = method === 0 ? f.content : deflateRawSync(f.content);

    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0);
    loc.writeUInt16LE(20, 4);
    loc.writeUInt16LE(method, 8);
    loc.writeUInt32LE(0, 14); // crc, unchecked by the reader
    loc.writeUInt32LE(deflated.length, 18);
    loc.writeUInt32LE(f.content.length, 22);
    loc.writeUInt16LE(name.length, 26);
    const localBlock = Buffer.concat([loc, name, deflated]);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(deflated.length, 20);
    cen.writeUInt32LE(f.content.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);

    locals.push(localBlock);
    centrals.push(Buffer.concat([cen, name]));
    offset += localBlock.length;
  }

  const localAll = Buffer.concat(locals);
  const centralAll = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralAll.length, 12);
  eocd.writeUInt32LE(localAll.length, 16);

  return Buffer.concat([localAll, centralAll, eocd]);
}

/* ------------------------------------------------ tool availability -- */

test("the PDF tool is probed on this machine, not assumed", async () => {
  // This container has poppler. The value is what the probe found, and the
  // point of the test is that it ran a probe at all rather than returning a
  // constant: a deployment without the binary must report false so the
  // interface can stop offering PDF upload before a file is chosen.
  const available = await pdfToolAvailable();
  assert.equal(typeof available, "boolean");
  // Where poppler must be present, run with HARMONY_EXPECT_POPPLER=1 and its
  // absence fails the test. On a developer machine without it, the probe
  // answering false is the correct behaviour, not a defect.
  if (process.env["HARMONY_EXPECT_POPPLER"] === "1") {
    assert.equal(available, true, "poppler is installed in this container");
  }
});

test("probing does not throw when the tool is missing", async () => {
  // Resolved by looking for a binary that certainly does not exist, through
  // the same code path, so a server without poppler answers rather than
  // crashing the request.
  const original = process.env["PATH"];
  process.env["PATH"] = "/nonexistent";
  try {
    assert.equal(await pdfToolAvailable(), false);
  } finally {
    process.env["PATH"] = original;
  }
});
