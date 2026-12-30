/**
 * Scores labelled pictures with the exact code production runs.
 *
 *   node --experimental-strip-types scripts/measure-pixels.ts <dir> [shard] [of]
 *
 * <dir> holds pictures named `<ai|real>__<source>__<id>.<ext>`. Each is scored
 * twice: as it is, and as a re-shared copy (1080 px, JPEG quality 75), which is
 * what a messaging app leaves. One JSON line per score, on stdout. The pictures
 * are not kept in this repository.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { createPixelDetector } from "../src/adam/detectors/pixels.ts";

const [dir, shard = "0", of = "1"] = process.argv.slice(2);
if (!dir) throw new Error("usage: measure-pixels.ts <dir> [shard] [of]");
const detector = createPixelDetector();
const names = (await readdir(dir)).sort().filter((_, i) => i % Number(of) === Number(shard));
for (const name of names) {
  const [label, source] = name.split("__");
  const original = await readFile(join(dir, name));
  const shared = await sharp(original)
    .resize(1080, 1080, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }).jpeg({ quality: 75 }).toBuffer();
  for (const [copy, bytes] of [["original", original], ["shared", shared]] as const) {
    const r = await detector.read(bytes);
    const row = r.ran ? { score: r.score, parts: r.parts } : { reason: r.reason };
    process.stdout.write(`${JSON.stringify({ name, label, source, copy, ...row })}\n`);
  }
}
