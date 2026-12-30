/**
 * Downloads Adam's image models at build time and checks they are the right files.
 *
 * Run by the deployment build. It fails the build rather than warning: a
 * deployment without them would answer most images with "cannot tell", and the
 * previous deployment, which works, stays up instead.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PIXEL_MODEL, type ModelFile } from "./detectors/pixel-model.ts";
import { modelDirectory } from "./detectors/pixels.ts";

const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

async function download(url: string): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(180_000) });
      if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      process.stderr.write(`image model download, attempt ${String(attempt)}: ${String(err)}\n`);
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
}

async function ensure(file: ModelFile): Promise<void> {
  const target = join(modelDirectory(), file.fileName);
  const existing = await readFile(target).catch(() => null);
  if (existing !== null && sha256(existing) === file.sha256) {
    process.stdout.write(`image model already present: ${target}\n`);
    return;
  }
  const bytes = await download(file.url);
  const got = sha256(bytes);
  if (got !== file.sha256) {
    throw new Error(`${file.fileName} is not the expected file: got ${got}, expected ${file.sha256}.`);
  }
  await mkdir(modelDirectory(), { recursive: true });
  // Renamed into place so an interrupted write is never mistaken for a model.
  await writeFile(`${target}.part`, bytes);
  await rename(`${target}.part`, target);
  process.stdout.write(`image model ready: ${target}\n`);
}

for (const file of PIXEL_MODEL.files) await ensure(file);
