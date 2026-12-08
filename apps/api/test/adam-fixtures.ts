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
