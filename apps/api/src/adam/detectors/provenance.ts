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

import { parseImage, readableText, type Chunk } from "../parse/containers.ts";
import type { NotChecked, Signal } from "../types.ts";

/** The IPTC vocabulary term, written by generators that label their output. */
const TRAINED_ALGORITHMIC = "trainedalgorithmicmedia";
const COMPOSITE_SYNTHETIC = "compositewithtrainedalgorithmicmedia";

/** Software markers seen in the wild. Matched case-insensitively. */
const GENERATOR_MARKERS: ReadonlyArray<readonly [string, string]> = [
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

function chunkText(chunks: readonly Chunk[]): { tag: string; offset: number; text: string }[] {
  return chunks
    // IDAT is compressed pixels and never carries readable metadata.
    .filter((c) => c.tag !== "IDAT" && c.tag !== "VP8" && c.tag !== "VP8L")
    .map((c) => ({ tag: c.tag, offset: c.offset, text: readableText(c.body) }));
}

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
  const texts = chunkText(parsed.chunks);
  const haystack = texts.map((t) => t.text).join(" ").toLowerCase();
  const where = (needle: string): string => {
    const hit = texts.find((t) => t.text.toLowerCase().includes(needle));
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
  notChecked.push({
    check: "Pixel-level generation analysis",
    reason:
      "Adam does not yet run a model over the image itself. Content that carries no provenance or " +
      "generator metadata — including anything re-encoded, screenshotted or deliberately stripped — " +
      "cannot be assessed by the checks above.",
  });

  return { readable: true, signals, notChecked };
}
