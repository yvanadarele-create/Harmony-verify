/**
 * Minimal readers for the three image containers Adam needs to open.
 *
 * Hand-rolled, like the PDF engine, and for the same reason: the job is to
 * walk a segment list and pull out a handful of well-specified records. A
 * dependency here would be a large attack surface pointed directly at
 * untrusted customer uploads, in exchange for code that fits on two screens.
 *
 * Everything below treats its input as hostile. Lengths are checked against
 * the buffer before use, every loop advances, and a malformed file produces a
 * short read rather than an exception or a hang.
 */

import zlib from "node:zlib";

export type ImageFormat = "jpeg" | "png" | "webp";

export interface Chunk {
  /** JPEG: "APP1". PNG: "tEXt". WebP: "EXIF". */
  readonly tag: string;
  readonly offset: number;
  readonly length: number;
  readonly body: Buffer;
}

export interface Parsed {
  readonly format: ImageFormat;
  readonly chunks: readonly Chunk[];
  /** Set when parsing stopped early; the chunks found so far are still returned. */
  readonly truncated: boolean;
}

/** Hard ceiling so a crafted file cannot make us walk forever. */
const MAX_CHUNKS = 512;

export function detectFormat(buf: Buffer): ImageFormat | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") {
    return "webp";
  }
  return null;
}

/**
 * JPEG is a sequence of marker segments. Each starts 0xFF, then a marker
 * byte, then a two-byte big-endian length that includes itself.
 */
function parseJpeg(buf: Buffer): Parsed {
  const chunks: Chunk[] = [];
  let i = 2; // past SOI
  let truncated = false;

  while (i + 4 <= buf.length && chunks.length < MAX_CHUNKS) {
    if (buf[i] !== 0xff) {
      // Padding between segments is legal; a non-marker byte is not.
      i += 1;
      continue;
    }
    const marker = buf[i + 1] as number;
    // Standalone markers carry no length.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    // Start of scan: entropy-coded data follows and there is no more metadata.
    if (marker === 0xda || marker === 0xd9) break;

    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) {
      truncated = true;
      break;
    }
    const body = buf.subarray(i + 4, i + 2 + len);
    const tag = marker >= 0xe0 && marker <= 0xef ? `APP${marker - 0xe0}` : `M${marker.toString(16).toUpperCase()}`;
    chunks.push({ tag, offset: i, length: len, body });
    i += 2 + len;
  }

  return { format: "jpeg", chunks, truncated };
}

/** PNG is length(4) + type(4) + data + crc(4), repeating. */
function parsePng(buf: Buffer): Parsed {
  const chunks: Chunk[] = [];
  let i = 8; // past signature
  let truncated = false;

  while (i + 8 <= buf.length && chunks.length < MAX_CHUNKS) {
    const len = buf.readUInt32BE(i);
    const tag = buf.subarray(i + 4, i + 8).toString("latin1");
    // 2^31 guards against a length that overflows when added to the offset.
    if (len > 0x7fffffff || i + 12 + len > buf.length) {
      truncated = true;
      break;
    }
    chunks.push({ tag, offset: i, length: len, body: buf.subarray(i + 8, i + 8 + len) });
    if (tag === "IEND") return { format: "png", chunks, truncated };
    // IDAT holds the pixels; skipping its body keeps us out of megabytes of
    // compressed data we have no reason to read.
    i += 12 + len;
  }

  // Falling out of the loop without IEND means the file stops early — either
  // mid-chunk, or on a tail too short to be a chunk header at all. That was
  // silently ignored, so a file cut off after its metadata read as complete.
  if (i < buf.length || !chunks.some((c) => c.tag === "IEND")) truncated = true;

  return { format: "png", chunks, truncated };
}

/** WebP is RIFF: a 12-byte header then FourCC + size(4) + payload, padded even. */
function parseWebp(buf: Buffer): Parsed {
  const chunks: Chunk[] = [];
  let i = 12;
  let truncated = false;

  while (i + 8 <= buf.length && chunks.length < MAX_CHUNKS) {
    const tag = buf.subarray(i, i + 4).toString("latin1").trim();
    const len = buf.readUInt32LE(i + 4);
    if (len > 0x7fffffff || i + 8 + len > buf.length) {
      truncated = true;
      break;
    }
    chunks.push({ tag, offset: i, length: len, body: buf.subarray(i + 8, i + 8 + len) });
    i += 8 + len + (len % 2); // odd payloads carry a pad byte
  }

  if (i < buf.length) truncated = true;

  return { format: "webp", chunks, truncated };
}

/**
 * Read a file's metadata records. Returns null when the bytes are not one of
 * the three formats, which the caller reports rather than guessing at.
 */
export function parseImage(buf: Buffer): Parsed | null {
  const format = detectFormat(buf);
  if (format === "jpeg") return parseJpeg(buf);
  if (format === "png") return parsePng(buf);
  if (format === "webp") return parseWebp(buf);
  return null;
}

/**
 * Printable text inside a chunk, for substring matching against known
 * generator markers. Control bytes become spaces so a binary blob cannot
 * smuggle terminal escapes into a log or a report.
 */
export function readableText(body: Buffer, limit = 4096): string {
  const slice = body.subarray(0, limit).toString("latin1");
  let out = "";
  for (let i = 0; i < slice.length; i += 1) {
    const c = slice.charCodeAt(i);
    out += c >= 32 && c !== 127 ? slice[i] : " ";
  }
  return out;
}

/* ========================================================== dimensions == */

export interface Dimensions {
  readonly width: number;
  readonly height: number;
}

/**
 * How large the image claims to be.
 *
 * Read from the header rather than by decoding, so a 40-megapixel file costs
 * the same as a thumbnail and no pixel buffer is ever allocated. Every offset
 * below is bounds-checked against a possibly-hostile file.
 *
 * This is not a detection signal and is deliberately not treated as one. It
 * is a fact about the submission, kept so a customer recognises their own
 * verification in a list. It would be easy and wrong to read something into a
 * square 1024x1024 — that is a common generator default and also what every
 * social platform crops to.
 */
export function readDimensions(buf: Buffer): Dimensions | null {
  const format = detectFormat(buf);
  if (format === "png") return pngDimensions(buf);
  if (format === "jpeg") return jpegDimensions(buf);
  if (format === "webp") return webpDimensions(buf);
  return null;
}

/** IHDR is mandatory and must be the first chunk: width and height at 16, 20. */
function pngDimensions(buf: Buffer): Dimensions | null {
  if (buf.length < 24) return null;
  if (buf.subarray(12, 16).toString("latin1") !== "IHDR") return null;
  return sane(buf.readUInt32BE(16), buf.readUInt32BE(20));
}

/**
 * A JPEG's size lives in its start-of-frame marker, which can appear after any
 * number of metadata segments. SOF0 through SOF15, skipping the four markers
 * in that range that mean something else (DHT, JPG, DAC, and the restart
 * interval markers are outside it).
 */
function jpegDimensions(buf: Buffer): Dimensions | null {
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1] as number;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end, or pixel data: no SOF found
    const length = buf.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > buf.length) return null; // truncated
    const isSof = marker >= 0xc0 && marker <= 0xcf
      && marker !== 0xc4 /* DHT */ && marker !== 0xc8 /* JPG */ && marker !== 0xcc /* DAC */;
    if (isSof) {
      // precision(1), height(2), width(2) follow the length.
      if (i + 9 > buf.length) return null;
      return sane(buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5));
    }
    i += 2 + length;
  }
  return null;
}

/**
 * WebP has three shapes. Lossy (VP8) carries a 14-bit width and height in its
 * frame header; lossless (VP8L) packs 14-bit values minus one into a bit
 * stream; extended (VP8X) states the canvas size as 24-bit values minus one.
 */
function webpDimensions(buf: Buffer): Dimensions | null {
  let i = 12; // past "RIFF" + size + "WEBP"
  while (i + 8 <= buf.length) {
    const tag = buf.subarray(i, i + 4).toString("latin1");
    const size = buf.readUInt32LE(i + 4);
    const body = i + 8;
    if (size > buf.length - body) return null; // truncated

    if (tag === "VP8X" && size >= 10) {
      const w = buf.readUIntLE(body + 4, 3) + 1;
      const h = buf.readUIntLE(body + 7, 3) + 1;
      return sane(w, h);
    }
    if (tag === "VP8 " && size >= 10) {
      // 3-byte frame tag, then the 3-byte start code 0x9d012a.
      if (buf[body + 3] !== 0x9d || buf[body + 4] !== 0x01 || buf[body + 5] !== 0x2a) return null;
      return sane(buf.readUInt16LE(body + 6) & 0x3fff, buf.readUInt16LE(body + 8) & 0x3fff);
    }
    if (tag === "VP8L" && size >= 5) {
      if (buf[body] !== 0x2f) return null; // signature byte
      const bits = buf.readUInt32LE(body + 1);
      return sane((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    // Chunks are padded to an even length.
    i = body + size + (size % 2);
  }
  return null;
}

/** A zero or absurd dimension is a malformed header, not a fact to record. */
const sane = (width: number, height: number): Dimensions | null =>
  width > 0 && height > 0 && width <= 1_000_000 && height <= 1_000_000 ? { width, height } : null;

/* ====================================================== text records == */

/**
 * A named text record pulled out of a container's metadata.
 *
 * `keyword` is PNG's text-chunk keyword — "parameters", "prompt", "Software"
 * — and is empty for JPEG and WebP, whose segments are not keyed. The keyword
 * carries real information: which generator wrote a record is often decided
 * by the name of the slot it was written into, not by anything in the value.
 */
export interface TextRecord {
  readonly tag: string;
  readonly offset: number;
  readonly keyword: string;
  readonly value: string;
}

/**
 * PNG text chunks come in three flavours and TWO OF THEM ARE COMPRESSED.
 *
 * `tEXt` is plain, `zTXt` is always deflated, and `iTXt` is deflated whenever
 * its compression flag is set. Reading the raw bytes of a deflated chunk
 * yields noise, so a scanner that only does that is blind to every record an
 * exporter chose to compress — which includes most long ones, because that is
 * exactly when an encoder compresses. Decoding them is therefore not a
 * refinement; without it the metadata simply is not being read.
 *
 * Inflation is bounded. A text chunk is attacker-controlled and deflate
 * reaches roughly 1000:1 on repetitive input, so an unbounded inflate here is
 * a memory bomb reachable from an upload. Output is capped per record and a
 * record that exceeds the cap, or that fails to inflate at all, is skipped
 * rather than throwing: a corrupt chunk in a file is a short read, never a
 * failed verification.
 */
const MAX_RECORD_BYTES = 128 * 1024;
const MAX_RECORDS = 64;

function inflateBounded(body: Buffer): Buffer | null {
  try {
    return zlib.inflateSync(body, { maxOutputLength: MAX_RECORD_BYTES });
  } catch {
    return null;
  }
}

function pngTextRecord(tag: string, offset: number, body: Buffer): TextRecord | null {
  const nul = body.indexOf(0);
  if (nul < 0) return null;
  const keyword = body.subarray(0, Math.min(nul, 79)).toString("latin1");

  if (tag === "tEXt") {
    return { tag, offset, keyword, value: readableText(body.subarray(nul + 1), MAX_RECORD_BYTES) };
  }

  if (tag === "zTXt") {
    // keyword \0 compressionMethod(1) compressedData
    if (body.length < nul + 2) return null;
    const out = inflateBounded(body.subarray(nul + 2));
    return out ? { tag, offset, keyword, value: readableText(out, MAX_RECORD_BYTES) } : null;
  }

  if (tag === "iTXt") {
    // keyword \0 compressionFlag(1) compressionMethod(1) language \0 translated \0 text
    if (body.length < nul + 3) return null;
    const compressed = body[nul + 1] === 1;
    const langEnd = body.indexOf(0, nul + 3);
    if (langEnd < 0) return null;
    const transEnd = body.indexOf(0, langEnd + 1);
    if (transEnd < 0) return null;
    const text = body.subarray(transEnd + 1);
    const out = compressed ? inflateBounded(text) : text;
    return out ? { tag, offset, keyword, value: readableText(out, MAX_RECORD_BYTES) } : null;
  }

  return null;
}

/**
 * Every readable text record in a parsed container.
 *
 * PNG text chunks are decoded properly, including the compressed kinds. Other
 * chunks — and every JPEG and WebP segment — are read as raw printable text,
 * which is what XMP packets, EXIF blocks and JUMBF boxes need, since their
 * payloads are not PNG-style keyed records.
 *
 * IDAT and the WebP pixel chunks are skipped: they are compressed pixels and
 * never carry metadata, so scanning them would cost megabytes to find nothing.
 */
export function textRecords(parsed: Parsed): readonly TextRecord[] {
  const out: TextRecord[] = [];
  for (const c of parsed.chunks) {
    if (out.length >= MAX_RECORDS) break;
    if (c.tag === "IDAT" || c.tag === "VP8" || c.tag === "VP8L") continue;

    if (c.tag === "tEXt" || c.tag === "zTXt" || c.tag === "iTXt") {
      const rec = pngTextRecord(c.tag, c.offset, c.body);
      if (rec) out.push(rec);
      continue;
    }

    out.push({ tag: c.tag, offset: c.offset, keyword: "", value: readableText(c.body) });
  }
  return out;
}
