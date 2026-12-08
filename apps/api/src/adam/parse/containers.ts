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
