/**
 * What a file declares about its own origin.
 *
 * This is the one class of image signal that is worth anything today, and it
 * is worth a great deal: the major generators now write a standard marker
 * saying the content was machine-made, and the C2PA specification gives a
 * signed manifest describing how a file was produced and edited.
 *
 *   * IPTC `digitalSourceType` of `trainedAlgorithmicMedia` is the industry
 *     term for "a generative model made this". OpenAI, Adobe, Google and
 *     others write it. Finding it is not an inference — it is the producer
 *     saying so, and it is treated as conclusive.
 *   * A C2PA manifest records provenance. Adam reports its presence, its
 *     claimed generator, and nothing about its cryptographic validity,
 *     because verifying the signature chain needs the trust list and that is
 *     not built.
 *   * Generator software fields (XMP, EXIF Software, PNG tEXt) are strong but
 *     not conclusive: they are trivially editable and trivially stripped.
 *
 * The asymmetry matters and is enforced below. Finding a marker tells you a
 * great deal. Not finding one tells you almost nothing, because a screenshot
 * or any re-encode removes all of it. Absence therefore never produces a
 * clean bill of health — it produces "no indicators in the checks performed".
 */

import { parseImage, readableText, textRecords, type TextRecord } from "../parse/containers.ts";
import type { NotChecked, Signal } from "../types.ts";

/** The IPTC vocabulary term, written by generators that label their output. */
export const TRAINED_ALGORITHMIC = "trainedalgorithmicmedia";
export const COMPOSITE_SYNTHETIC = "compositewithtrainedalgorithmicmedia";

/** Software markers seen in the wild. Matched case-insensitively. */
export const GENERATOR_MARKERS: ReadonlyArray<readonly [string, string]> = [
  ["midjourney", "Midjourney"],
  ["stable diffusion", "Stable Diffusion"],
  ["stablediffusion", "Stable Diffusion"],
  ["automatic1111", "AUTOMATIC1111 (Stable Diffusion)"],
  ["comfyui", "ComfyUI (Stable Diffusion)"],
  ["dall-e", "DALL·E"],
  ["dalle", "DALL·E"],
  ["firefly", "Adobe Firefly"],
  ["imagen", "Google Imagen"],
  ["flux.1", "FLUX.1"],
  ["invokeai", "InvokeAI"],
  ["novelai", "NovelAI"],
];

/** Editors. Presence means edited, which is not the same as generated. */
const EDITOR_MARKERS: ReadonlyArray<readonly [string, string]> = [
  ["adobe photoshop", "Adobe Photoshop"],
  ["gimp", "GIMP"],
  ["affinity photo", "Affinity Photo"],
  ["pixelmator", "Pixelmator"],
];

/**
 * Generation recipes: the operational record a generator leaves behind.
 *
 * A vendor NAME in a metadata field is a label, and the list above matches
 * labels. These match something different and harder to produce by accident:
 * the parameters of the sampling run that made the image. "Steps", "Sampler"
 * and "CFG scale" together describe a diffusion schedule. A camera does not
 * write them, an editor does not write them, and there is no ordinary route
 * by which a photograph acquires them.
 *
 * They are graded strong rather than conclusive because metadata stays
 * editable. But the asymmetry is worth stating: forging these onto a real
 * photograph would be an effort to make your own genuine picture look
 * machine-made, which is a rare thing to want. The common attack runs the
 * other way — stripping metadata, which no metadata check can survive.
 *
 * `keyword` matches PNG's text-chunk keyword, which is frequently the only
 * thing identifying the writer: ComfyUI's graph is written to a slot called
 * "prompt" and says nothing about ComfyUI anywhere inside it.
 */
interface Recipe {
  readonly code: string;
  readonly name: string;
  readonly keyword?: RegExp;
  readonly requires: readonly RegExp[];
}

const RECIPES: readonly Recipe[] = [
  {
    code: "recipe.stable-diffusion-webui",
    name: "a Stable Diffusion web UI (AUTOMATIC1111, Forge or compatible)",
    keyword: /^parameters$/i,
    requires: [/\bSteps:\s*\d+/i, /\bSampler:/i, /\bCFG scale:/i],
  },
  {
    code: "recipe.comfyui",
    name: "ComfyUI",
    keyword: /^(prompt|workflow)$/i,
    requires: [/"class_type"\s*:|"widgets_values"\s*:/],
  },
  {
    code: "recipe.invokeai",
    name: "InvokeAI",
    keyword: /^(sd-metadata|invokeai_metadata|dream)$/i,
    requires: [/"\w+"\s*:|\bsteps\b/i],
  },
];

function matchRecipe(records: readonly TextRecord[]): { recipe: Recipe; record: TextRecord } | null {
  for (const recipe of RECIPES) {
    for (const record of records) {
      if (recipe.keyword && !recipe.keyword.test(record.keyword)) continue;
      if (recipe.requires.every((re) => re.test(record.value))) return { recipe, record };
    }
  }
  return null;
}

export const PIXEL_CHECK = "Pixel-level generation analysis";

export interface ProvenanceReading {
  readonly signals: readonly Signal[];
  readonly notChecked: readonly NotChecked[];
  /** False when the bytes are not an image container we can open. */
  readonly readable: boolean;
}

export function readProvenance(buf: Buffer): ProvenanceReading {
  const parsed = parseImage(buf);
  if (!parsed) {
    return {
      readable: false,
      signals: [],
      notChecked: [{ check: "Container metadata", reason: "The file is not a JPEG, PNG or WebP image." }],
    };
  }

  const signals: Signal[] = [];
  const notChecked: NotChecked[] = [];
  const records = textRecords(parsed);
  const haystack = records.map((r) => `${r.keyword} ${r.value}`).join(" ").toLowerCase();
  const where = (needle: string): string => {
    const hit = records.find((r) => `${r.keyword} ${r.value}`.toLowerCase().includes(needle));
    return hit ? `${parsed.format.toUpperCase()} ${hit.tag} segment at offset ${hit.offset}` : "metadata";
  };

  /* --- Declared generation: the strongest thing a file can tell us ------- */
  if (haystack.includes(TRAINED_ALGORITHMIC)) {
    signals.push({
      code: "iptc.trained-algorithmic-media",
      strength: "conclusive",
      direction: "toward",
      summary:
        "The file declares itself as generated. It carries the IPTC digital source type " +
        "'trainedAlgorithmicMedia', which is what a generative tool writes to label its own output.",
      locator: where(TRAINED_ALGORITHMIC),
      observed: "digitalSourceType: trainedAlgorithmicMedia",
    });
  } else if (haystack.includes(COMPOSITE_SYNTHETIC)) {
    signals.push({
      code: "iptc.composite-synthetic",
      strength: "conclusive",
      direction: "toward",
      summary:
        "The file declares that part of it was generated: the IPTC digital source type is " +
        "'compositeWithTrainedAlgorithmicMedia', meaning real and generated material were combined.",
      locator: where(COMPOSITE_SYNTHETIC),
      observed: "digitalSourceType: compositeWithTrainedAlgorithmicMedia",
    });
  }

  /* --- C2PA provenance manifest ------------------------------------------ */
  const hasC2pa = haystack.includes("c2pa") || haystack.includes("jumbf") || haystack.includes("urn:uuid:c2pa");
  if (hasC2pa) {
    signals.push({
      code: "c2pa.manifest-present",
      strength: "strong",
      direction: "neutral",
      summary:
        "The file carries a C2PA provenance manifest, which records how it was produced and edited. " +
        "Adam reports that it is present and what it claims; it does not verify the signature.",
      locator: where("c2pa"),
    });
    notChecked.push({
      check: "C2PA signature validity",
      reason:
        "Verifying the manifest's signature chain requires the C2PA trust list, which is not integrated. " +
        "The manifest's contents are reported as claims, not as verified facts.",
    });
  }

  /* --- Generator and editor software ------------------------------------- */
  for (const [needle, name] of GENERATOR_MARKERS) {
    if (!haystack.includes(needle)) continue;
    signals.push({
      code: "software.generator",
      strength: "strong",
      direction: "toward",
      summary: `Metadata names a generative tool: ${name}. This field is editable and can be removed, so it is strong evidence rather than proof.`,
      locator: where(needle),
      observed: name,
    });
    break;
  }

  /* --- Generation recipes ------------------------------------------------ */
  const recipe = matchRecipe(records);
  if (recipe) {
    signals.push({
      code: recipe.recipe.code,
      strength: "strong",
      direction: "toward",
      summary:
        `The file carries the generation parameters written by ${recipe.recipe.name}. ` +
        "This is the recipe for a sampling run — not a name in a field — and nothing in " +
        "photography or ordinary editing produces it. Metadata remains editable, so it is " +
        "strong evidence rather than proof.",
      locator: `${parsed.format.toUpperCase()} ${recipe.record.tag} record "${recipe.record.keyword}" at offset ${recipe.record.offset}`,
      observed: recipe.record.value.slice(0, 220).trim(),
    });
  }

  for (const [needle, name] of EDITOR_MARKERS) {
    if (!haystack.includes(needle)) continue;
    signals.push({
      code: "software.editor",
      strength: "weak",
      direction: "toward",
      summary: `Metadata names an image editor: ${name}. This means the file was opened in an editor, which is ordinary and is not by itself evidence of anything.`,
      locator: where(needle),
      observed: name,
    });
    break;
  }

  /* --- Capture metadata --------------------------------------------------- */
  const hasExif = parsed.chunks.some((c) => readableText(c.body, 16).startsWith("Exif")) || haystack.includes("exif");
  if (hasExif) {
    signals.push({
      code: "exif.present",
      strength: "weak",
      direction: "away",
      summary:
        "The file carries EXIF metadata of the kind a camera writes. This is consistent with a photograph, " +
        "but EXIF can be copied onto any file, so it does not establish one.",
      locator: where("exif"),
    });
  } else {
    signals.push({
      code: "exif.absent",
      strength: "informational",
      direction: "neutral",
      summary:
        "No EXIF metadata. Expected for a screenshot, an export or anything sent through a messaging app, " +
        "all of which strip it — so this is not a finding either way.",
      locator: `${parsed.format.toUpperCase()} container`,
    });
  }

  if (parsed.truncated) {
    notChecked.push({
      check: "Complete metadata scan",
      reason: "The file's structure ends unexpectedly, so some records could not be read.",
    });
  }

  /* --- What this detector cannot see ------------------------------------- */
  // Removed by verifyImage when the picture was examined as well.
  notChecked.push({
    check: PIXEL_CHECK,
    reason:
      "The picture itself was not examined. Content that carries no provenance or " +
      "generator metadata — including anything re-encoded, screenshotted or deliberately stripped — " +
      "cannot be assessed by the checks above.",
  });

  return { readable: true, signals, notChecked };
}
