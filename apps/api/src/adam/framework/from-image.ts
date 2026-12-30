import type { CriterionResult } from "./types.ts";
import { assess, notAssessable, type Assessment } from "./score.ts";
import { IMAGE_FRAMEWORK } from "./image.ts";
import type { Signal, VerificationResult } from "../types.ts";
import { PIXEL_CHECK } from "../detectors/provenance.ts";

/**
 * The bridge between the working image detector and the image framework.
 *
 * Without this the framework would be a document that describes a product
 * rather than code the product runs. Everything the detector already
 * produces is mapped onto the criteria that are actually built; the
 * others return `not-assessable` carrying the real reason, which is
 * what makes the gap in coverage visible on every result instead of
 * discoverable only by reading the catalogue.
 *
 * Nothing is invented here. A criterion with no corresponding signal is not
 * assessed, and the reason given is the detector's own.
 */

/** Signals that bear on whether a machine made it. */
const SYNTHETIC_CODES = new Set([
  "iptc.trained-algorithmic-media",
  "iptc.composite-synthetic",
  "software.generator",
  "recipe.stable-diffusion-webui",
  "recipe.comfyui",
  "recipe.invokeai",
]);
/**
 * Signals that show provenance metadata was actually PRESENT.
 *
 * `exif.absent` is deliberately not in this set, though it is a provenance
 * signal. It records that there was nothing to read — the commonest case,
 * because platforms strip metadata — and counting it as a record that
 * "declares no generative origin" turns an absence into a reassurance. A
 * test caught exactly that: a plain PNG came back as "no significant
 * synthetic indicators" when the honest answer is "inconclusive".
 */
const PROVENANCE_CODES = new Set(["c2pa.manifest-present", "exif.present"]);
const EDITOR_CODES = new Set(["software.editor"]);

export function assessImage(result: VerificationResult): Assessment {
  const by = (codes: Set<string>): Signal[] => result.signals.filter((s) => codes.has(s.code));
  const criterion = (key: string) => {
    const c = IMAGE_FRAMEWORK.criteria.find((x) => x.key === key);
    if (!c) throw new Error(`image framework has no criterion "${key}"`);
    return c;
  };

  const results: CriterionResult[] = [];

  /* --- declared-origin: the one criterion with strong evidence behind it */
  const synthetic = by(SYNTHETIC_CODES);
  const editors = by(EDITOR_CODES);
  const provenance = by(PROVENANCE_CODES);

  if (synthetic.length > 0) {
    const strongest = synthetic.find((s) => s.strength === "conclusive") ?? (synthetic[0] as Signal);
    results.push({
      criterion: "declared-origin",
      verdict: "failed",
      summary: strongest.summary,
      evidenceIds: synthetic.map((s) => s.code),
      notAssessableReason: null,
    });
  } else if (editors.length > 0) {
    results.push({
      criterion: "declared-origin",
      verdict: "concern",
      summary: (editors[0] as Signal).summary,
      evidenceIds: editors.map((s) => s.code),
      notAssessableReason: null,
    });
  } else if (provenance.length > 0) {
    // Metadata was present and declared nothing about generation. That is a
    // real check that ran, not a clean bill of health, and the framework's
    // asymmetry turns it into "no significant indicators" rather than
    // anything stronger.
    results.push({
      criterion: "declared-origin",
      verdict: "supported",
      summary: "Metadata is present and declares no generative origin.",
      evidenceIds: provenance.map((s) => s.code),
      notAssessableReason: null,
    });
  } else {
    results.push(
      notAssessable(
        criterion("declared-origin"),
        "The file carries no metadata segments. Social platforms strip them from nearly every image, " +
          "so this says nothing about the image either way.",
      ),
    );
  }

  /* --- container-integrity: straight from the parser */
  if (result.outcome === "insufficient-evidence" && result.signals.length === 0) {
    results.push({
      criterion: "container-integrity",
      verdict: "failed",
      summary: "The bytes could not be read as a JPEG, PNG or WebP.",
      evidenceIds: ["container.unreadable"],
      notAssessableReason: null,
    });
  } else {
    const truncated = result.notChecked.some((n) => /truncat/i.test(n.reason) || /truncat/i.test(n.check));
    results.push({
      criterion: "container-integrity",
      verdict: truncated ? "concern" : "supported",
      summary: truncated
        ? "The container stops before its end marker."
        : "The container parses completely and terminates correctly.",
      evidenceIds: ["container.parsed"],
      notAssessableReason: null,
    });
  }

  /* --- metadata-consistency: partial. Dimensions are read; nothing else is
         compared yet, so unless there is a second record it cannot run. */
  results.push(
    notAssessable(
      criterion("metadata-consistency"),
      "Only image dimensions are currently extracted. Timestamp and camera-field comparison is not built, " +
        "so there is no second record to check against.",
    ),
  );

  /* --- synthetic-indicators: the image model, when it ran */
  const pixel = result.signals.find((s) => s.code.startsWith("pixels."));
  if (pixel) {
    results.push({
      criterion: "synthetic-indicators",
      verdict:
        pixel.code === "pixels.synthetic" ? "failed" : pixel.code === "pixels.unclear" ? "concern" : "supported",
      summary: pixel.summary,
      evidenceIds: [pixel.code],
      notAssessableReason: null,
    });
  } else {
    results.push(
      notAssessable(
        criterion("synthetic-indicators"),
        result.notChecked.find((n) => n.check === PIXEL_CHECK)?.reason ?? "The picture itself was not examined.",
      ),
    );
  }

  /* --- the three unbuilt criteria, each carrying its real reason */
  for (const [key, reason] of [
    ["manipulation-indicators", "Nothing looks for edits inside the picture. The image model only judges whether AI generated it."],
    ["earlier-appearances", "No reverse-image index is connected."],
    ["context-match", "No claim or caption was supplied, and no model describes the image."],
  ] as const) {
    results.push(notAssessable(criterion(key), reason));
  }

  return assess(IMAGE_FRAMEWORK, results);
}
