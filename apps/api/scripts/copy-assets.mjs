/**
 * Copies the runtime assets `tsc` leaves behind.
 *
 * `tsc` emits .ts as .js and ignores everything else, so a built deployment
 * had a `migrate` command and no migrations to run: `ENOENT ... scandir
 * dist/src/db/migrations`. Nothing in the test suite caught it, because the
 * tests run from source where the .sql files are already beside the loader.
 *
 * Found by building the artefact and running it, which is the only way this
 * class of bug surfaces before a deployment does it for you.
 */
import { cp, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const api = dirname(dirname(fileURLToPath(import.meta.url)));

/** Each entry is read at runtime by path, relative to the module that reads it. */
const ASSETS = [{ from: "src/db/migrations", to: "dist/src/db/migrations", mustContain: ".sql" }];

for (const asset of ASSETS) {
  const source = join(api, asset.from);
  const target = join(api, asset.to);
  await cp(source, target, { recursive: true });

  // Verified rather than assumed: a silent no-op here means a deployment that
  // builds, starts, and cannot migrate.
  const copied = await readdir(target);
  const matching = copied.filter((f) => f.endsWith(asset.mustContain));
  if (matching.length === 0) {
    throw new Error(
      `Copied ${asset.from} to ${asset.to} and found no ${asset.mustContain} files there. ` +
        `The build would produce a deployment that cannot migrate.`,
    );
  }
  process.stdout.write(`copied ${matching.length} ${asset.mustContain} file(s) to ${asset.to}\n`);
}
