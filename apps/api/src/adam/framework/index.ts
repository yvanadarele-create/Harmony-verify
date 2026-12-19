/**
 * The framework registry.
 *
 * Every framework is validated at module load. A framework whose weights do
 * not sum to 1, or which declares no limitations, or which claims an
 * implementation it does not have, stops the process from starting — rather
 * than serving a catalogue that is wrong about itself.
 */

import { STATEMENT_FRAMEWORK } from "./statement.ts";
import { IMAGE_FRAMEWORK } from "./image.ts";
import { AUDIO_FRAMEWORK } from "./audio.ts";
import { VIDEO_FRAMEWORK } from "./video.ts";
import { validateFramework, type Framework, type Modality } from "./types.ts";

export const FRAMEWORKS: Readonly<Record<Modality, Framework>> = {
  statement: STATEMENT_FRAMEWORK,
  image: IMAGE_FRAMEWORK,
  audio: AUDIO_FRAMEWORK,
  video: VIDEO_FRAMEWORK,
};

for (const f of Object.values(FRAMEWORKS)) validateFramework(f);

export function frameworkFor(modality: Modality): Framework {
  return FRAMEWORKS[modality];
}

/** How much of a framework is actually built, for the capabilities endpoint. */
export function coverageOf(f: Framework): {
  implemented: number;
  partial: number;
  notBuilt: number;
  implementedWeight: number;
} {
  let implemented = 0;
  let partial = 0;
  let notBuilt = 0;
  let implementedWeight = 0;
  for (const c of f.criteria) {
    if (c.status === "implemented") {
      implemented += 1;
      implementedWeight += c.weight;
    } else if (c.status === "partial") {
      partial += 1;
      // Half credit for a partial method is a guess dressed as arithmetic,
      // so a partial criterion contributes no implemented weight at all.
    } else notBuilt += 1;
  }
  return { implemented, partial, notBuilt, implementedWeight: Math.round(implementedWeight * 1000) / 1000 };
}

export * from "./types.ts";
export * from "./score.ts";
