/**
 * Which models look at the picture, and what their combined score means.
 *
 * Kept apart from the code that runs them so that replacing one is a change to
 * this record: where it comes from, how a picture is prepared for it, and the
 * cut-offs the score is read against.
 *
 * Two models rather than one because they fail differently. Measured on the
 * same pictures, the pair separated AI from real better than either alone.
 *
 * The weights and cut-offs are not taste. They come from running the exact
 * pipeline in ./pixels.ts over labelled pictures (scripts/measure-pixels.ts),
 * and `measured` records the held-out half of that run. If a file, the
 * preparation, a weight or a cut-off changes, measure again: an error rate
 * quoted for a different configuration is made up.
 */
export interface ModelFile {
  readonly fileName: string;
  readonly source: string;
  readonly license: string;
  /** Pinned to a revision, and checked against sha256 after download. */
  readonly url: string;
  readonly sha256: string;
  /** `crop`: shortest edge to `resizeTo`, then a centred square. `squash`: straight to a square. */
  readonly prepare: "crop" | "squash";
  readonly resizeTo: number;
  readonly inputSize: number;
  readonly mean: readonly [number, number, number];
  readonly std: readonly [number, number, number];
  /** One number for "AI", or two scores of which the first is "AI". */
  readonly output: "single" | "ai-then-real";
  readonly weight: number;
}

export interface PixelModel {
  /** Goes into detectorVersion, so a stored result names what produced it. */
  readonly id: string;
  readonly files: readonly ModelFile[];
  readonly bias: number;
  /** At or above: the picture looks AI-generated. */
  readonly likelyAt: number;
  /** Below: it does not. Between the two, Adam says it cannot tell. */
  readonly unlikelyBelow: number;
  readonly measured: {
    readonly on: string;
    readonly realImages: number;
    readonly aiImages: number;
    /** Share of real pictures wrongly called likely AI. */
    readonly falseAlarmRate: number;
    /** Share of AI pictures wrongly called probably not AI. */
    readonly missRate: number;
  } | null;
}

export const PIXEL_MODEL: PixelModel = {
  id: "commfor384+swinv2",
  files: [
    {
      fileName: "commfor384_web_fp32.onnx",
      source: "https://huggingface.co/OwensLab/commfor-model-384",
      license: "MIT",
      url: "https://huggingface.co/angelhd25/ull-ai-image-detector/resolve/88ae192e4001bcbbf6f02de75e033171e227b5b2/commfor384_web_fp32.onnx",
      sha256: "36d4078a68c869a6f9c5a24cef8bd70065613ff23dd0d7b15b4d5834b25bacb0",
      prepare: "crop",
      resizeTo: 440,
      inputSize: 384,
      mean: [0.48145466, 0.4578275, 0.40821073],
      std: [0.26862954, 0.26130258, 0.27577711],
      output: "single",
      weight: 0.25,
    },
    {
      fileName: "clearsnap_detector_v2_int8.onnx",
      source: "https://huggingface.co/haywoodsloan/ai-image-detector-deploy",
      license: "Apache-2.0",
      url: "https://huggingface.co/PatrickKillinni/clearsnap-detector/resolve/6e385e5526292e431cbbb03dd7865f1a9f448835/clearsnap_detector_v2_int8.onnx",
      sha256: "44e503f6185137612b49c630f06cd914e8934c5c40dcb5d3fb77bd969ae4769f",
      prepare: "squash",
      resizeTo: 256,
      inputSize: 256,
      mean: [0.485, 0.456, 0.406],
      std: [0.229, 0.224, 0.225],
      output: "ai-then-real",
      weight: 0.25,
    },
  ],
  // Chosen on half of the test pictures; `measured` is the other half. See
  // docs/adam-image-model.md for the breakdown and how to repeat it.
  bias: 0.25,
  likelyAt: 0.7,
  unlikelyBelow: 0.3,
  measured: {
    on: "2026-12-30",
    realImages: 335,
    aiImages: 251,
    falseAlarmRate: 0.052,
    missRate: 0.058,
  },
};
