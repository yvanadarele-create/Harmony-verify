/**
 * Image fixtures, built byte by byte.
 *
 * Checked-in binary files would hide what each test actually asserts about a
 * container: a reader would have to hexdump a .png to see why a case is
 * supposed to produce a signal. Building them here means the structure under
 * test is visible in the test.
 *
 * Nothing below is a real photograph or a real generated image.
 */

import zlib from "node:zlib";

export const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** The real CRC-32, so a fixture is a file a real tool would accept. */
export function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

export function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const be32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

/** IHDR is mandatory and first, and is where the dimensions live. */
export function ihdr(width = 1, height = 1): Buffer {
  return pngChunk("IHDR", Buffer.concat([be32(width), be32(height), Buffer.from([8, 0, 0, 0, 0])]));
}

export const IHDR = ihdr();
export const IEND = pngChunk("IEND", Buffer.alloc(0));

/** A PNG carrying a tEXt record, which is where generators write their traces. */
export function pngWithText(keyword: string, value: string, width = 1, height = 1): Buffer {
  return Buffer.concat([
    PNG_SIG,
    ihdr(width, height),
    pngChunk("tEXt", Buffer.concat([
      Buffer.from(keyword, "latin1"), Buffer.from([0]), Buffer.from(value, "latin1"),
    ])),
    IEND,
  ]);
}

/** A structurally valid PNG that declares nothing about where it came from. */
export function plainPng(width = 1, height = 1): Buffer {
  return Buffer.concat([PNG_SIG, ihdr(width, height), IEND]);
}

export function jpegSegment(marker: number, payload: Buffer): Buffer {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), len, payload]);
}

export function jpegWith(...segments: Buffer[]): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...segments, Buffer.from([0xff, 0xda])]);
}

/**
 * PNG text chunks in their compressed forms.
 *
 * Built here rather than hand-written as bytes because the compressed kinds
 * are exactly what a scanner gets wrong, so the tests need to produce real
 * deflate streams with real headers, not an approximation of them.
 */
export function pngWithZtxt(keyword: string, value: string): Buffer {
  const body = Buffer.concat([
    Buffer.from(`${keyword}\0`, "latin1"),
    Buffer.from([0]), // compression method 0 = deflate
    zlib.deflateSync(Buffer.from(value, "latin1")),
  ]);
  return Buffer.concat([PNG_SIG, IHDR, pngChunk("zTXt", body), IEND]);
}

export function pngWithItxt(keyword: string, value: string, compressed = true): Buffer {
  const text = Buffer.from(value, "utf8");
  const body = Buffer.concat([
    Buffer.from(`${keyword}\0`, "latin1"),
    Buffer.from([compressed ? 1 : 0, 0]), // compression flag, method
    Buffer.from("\0", "latin1"), // language tag (empty)
    Buffer.from("\0", "latin1"), // translated keyword (empty)
    compressed ? zlib.deflateSync(text) : text,
  ]);
  return Buffer.concat([PNG_SIG, IHDR, pngChunk("iTXt", body), IEND]);
}

/** A zTXt chunk whose payload is not a valid deflate stream. */
export function pngWithBrokenZtxt(keyword: string): Buffer {
  const body = Buffer.concat([
    Buffer.from(`${keyword}\0`, "latin1"),
    Buffer.from([0]),
    Buffer.from([0x78, 0x9c, 0xff, 0xff, 0xff, 0xff, 0xff]),
  ]);
  return Buffer.concat([PNG_SIG, IHDR, pngChunk("zTXt", body), IEND]);
}

/** A zTXt chunk that inflates to far more than the per-record cap. */
export function pngWithZtxtBomb(keyword: string, megabytes = 8): Buffer {
  const body = Buffer.concat([
    Buffer.from(`${keyword}\0`, "latin1"),
    Buffer.from([0]),
    zlib.deflateSync(Buffer.alloc(megabytes * 1024 * 1024, 0x41)),
  ]);
  return Buffer.concat([PNG_SIG, IHDR, pngChunk("zTXt", body), IEND]);
}

/** The parameters block a Stable Diffusion web UI writes. */
export const A1111_PARAMETERS =
  "portrait of a woman, soft light\n" +
  "Negative prompt: blurry, lowres\n" +
  "Steps: 28, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: 2847193756, " +
  "Size: 1024x1024, Model hash: 6ce0161689, Model: v1-5-pruned-emaonly";

/** The node graph ComfyUI writes, which never names ComfyUI. */
export const COMFYUI_PROMPT = JSON.stringify({
  "3": { class_type: "KSampler", inputs: { seed: 42, steps: 20, cfg: 8 } },
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sd_xl_base_1.0.safetensors" } },
});
