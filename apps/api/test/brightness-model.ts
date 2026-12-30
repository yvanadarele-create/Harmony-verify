import { fileURLToPath } from "node:url";
import { PIXEL_MODEL, type PixelModel } from "../src/adam/detectors/pixel-model.ts";

/**
 * A stand-in for the image models that scores by brightness: a bright picture
 * scores high, a dark one low. Its cut-offs are the real ones.
 */
const first = PIXEL_MODEL.files[0];
if (first === undefined) throw new Error("the image model names no files");

const model: PixelModel = {
  ...PIXEL_MODEL,
  bias: 0,
  files: [{ ...first, fileName: "brightness.onnx", prepare: "crop", resizeTo: 440, inputSize: 384, output: "single", weight: 1 }],
};

export const BRIGHTNESS = { directory: fileURLToPath(new URL("./fixtures", import.meta.url)), model };
