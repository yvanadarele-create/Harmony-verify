/**
 * Looking at the picture itself.
 *
 * Everything else Adam knows about an image is read from what the file says
 * about itself, and almost no file says anything: a download, a screenshot or
 * a messaging app strips it all. Without this step nearly every picture a
 * person submits comes back "nothing found", which is no answer.
 *
 * Two trained classifiers score the decoded picture. The result is an estimate
 * with a measured error rate, never a declaration, so it is graded `strong` at
 * most and can never be `conclusive`.
 *
 * It runs here, on this server. The picture is not sent to anyone.
 *
 * If the model file is missing or will not load, the check reports that it did
 * not run. It never substitutes a guess.
 */
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { InferenceSession } from "onnxruntime-node";
import type { Signal } from "../types.ts";
import { PIXEL_MODEL, type ModelFile, type PixelModel } from "./pixel-model.ts";

/** Decoding allocates width × height × 3, so the size is capped first. */
const MAX_PIXELS = 50_000_000;
/** Below this there is not enough picture for the model to judge. */
const MIN_EDGE = 128;

export type PixelReading =
  | {
      readonly ran: true;
      readonly score: number;
      /** Each model's own output, before weighting. For measurement only. */
      readonly parts: readonly number[];
      readonly modelId: string;
      readonly signal: Signal;
    }
  | { readonly ran: false; readonly reason: string };

export interface PixelDetector {
  available(): Promise<boolean>;
  read(bytes: Buffer): Promise<PixelReading>;
}

/** Turns a score into the one signal it supports. Pure, so it can be tested. */
export function signalFor(score: number, model: PixelModel = PIXEL_MODEL): Signal {
  const locator = `The decoded picture, scored by ${model.id}`;
  const observed =
    `score ${score.toFixed(3)} on a 0 to 1 scale; likely AI from ${String(model.likelyAt)}, ` +
    `no AI pattern below ${String(model.unlikelyBelow)}. The score is not a probability.`;
  if (score >= model.likelyAt) {
    return {
      code: "pixels.synthetic",
      strength: "strong",
      direction: "toward",
      summary: "The picture itself has the patterns AI image generators leave behind.",
      locator,
      observed,
    };
  }
  if (score < model.unlikelyBelow) {
    return {
      code: "pixels.no-synthetic-pattern",
      strength: "weak",
      direction: "away",
      summary: "The picture itself does not show the patterns AI image generators usually leave.",
      locator,
      observed,
    };
  }
  return {
    code: "pixels.unclear",
    strength: "weak",
    direction: "toward",
    summary: "The picture shows some patterns seen in AI images, but not enough to call it.",
    locator,
    observed,
  };
}

/** Same location from src/ and from dist/src/, both of which run in practice. */
export function modelDirectory(): string {
  const configured = process.env["ADAM_MODEL_DIR"];
  if (configured) return configured;
  const here = dirname(fileURLToPath(import.meta.url));
  const up = here.includes(join("dist", "src")) ? ["..", "..", "..", ".."] : ["..", "..", ".."];
  return join(here, ...up, "models");
}

const UNAVAILABLE = "The image model is not installed on this server, so the picture itself was not examined.";

/** Resizes the way the models were trained to see pictures, and normalises. */
async function prepare(bytes: Buffer, file: ModelFile): Promise<Float32Array> {
  const { default: sharp } = await import("sharp");
  const resized = await sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "error" })
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .resize(file.resizeTo, file.resizeTo, {
      fit: file.prepare === "crop" ? "outside" : "fill", kernel: "cubic", fastShrinkOnLoad: false,
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = resized.info;
  const size = file.inputSize;
  const left = Math.floor((width - size) / 2);
  const top = Math.floor((height - size) / 2);

  const plane = size * size;
  const input = new Float32Array(plane * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = ((top + y) * width + left + x) * 3;
      for (let c = 0; c < 3; c++) {
        input[c * plane + y * size + x] =
          ((resized.data[from + c] as number) / 255 - (file.mean[c] as number)) / (file.std[c] as number);
      }
    }
  }
  return input;
}

export function createPixelDetector(opts: { directory?: string; model?: PixelModel } = {}): PixelDetector {
  const model = opts.model ?? PIXEL_MODEL;
  const directory = opts.directory ?? modelDirectory();
  const pathOf = (file: ModelFile): string => join(directory, file.fileName);
  // One picture at a time: each run holds a decoded image and the models'
  // working memory, and this process also serves the API and the worker.
  let queue: Promise<unknown> = Promise.resolve();

  // The server has 1 GB. Left to its defaults the runtime unpacks the larger
  // model to 1.6 GB, so its rewriting is off, and each model is loaded for the
  // picture and released before the next. That costs about two seconds a check.
  // The MALLOC_ settings in railway.json are part of this: without them the
  // allocator keeps the released memory and the process grows with every check.
  const open = async (file: ModelFile): Promise<InferenceSession> => {
    const ort = await import("onnxruntime-node");
    return ort.InferenceSession.create(pathOf(file), {
      intraOpNumThreads: 2,
      graphOptimizationLevel: "disabled",
      enableCpuMemArena: false,
      enableMemPattern: false,
      extra: { session: { disable_prepacking: "1" } },
    });
  };

  async function outputOf(file: ModelFile, input: Float32Array): Promise<number> {
    const ort = await import("onnxruntime-node");
    const s = await open(file);
    try {
      const name = s.outputNames.find((n) => n === "logits") ?? (s.outputNames[0] as string);
      const out = await s.run(
        { [s.inputNames[0] as string]: new ort.Tensor("float32", input, [1, 3, file.inputSize, file.inputSize]) },
        [name],
      );
      const data = out[name]?.data as Float32Array | undefined;
      const value = file.output === "single" ? Number(data?.[0]) : Number(data?.[0]) - Number(data?.[1]);
      if (!Number.isFinite(value)) throw new Error(`the image model ${file.fileName} returned no usable score`);
      return value;
    } finally {
      await s.release();
    }
  }

  async function run(bytes: Buffer): Promise<PixelReading> {
    const inputs: Float32Array[] = [];
    try {
      const { default: sharp } = await import("sharp");
      const meta = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata();
      if (Math.min(meta.width ?? 0, meta.height ?? 0) < MIN_EDGE) {
        return {
          ran: false,
          reason: `The picture is smaller than ${String(MIN_EDGE)} pixels on one side, which is too small to judge.`,
        };
      }
      for (const file of model.files) inputs.push(await prepare(bytes, file));
    } catch {
      return {
        ran: false,
        reason: "The picture could not be decoded, or is too large, so it was not examined.",
      };
    }

    const parts: number[] = [];
    for (const [i, file] of model.files.entries()) parts.push(await outputOf(file, inputs[i] as Float32Array));
    const combined = model.files.reduce((sum, file, i) => sum + file.weight * (parts[i] as number), model.bias);
    const score = 1 / (1 + Math.exp(-combined));
    return { ran: true, score, parts, modelId: model.id, signal: signalFor(score, model) };
  }

  const available = async (): Promise<boolean> => {
    const found = await Promise.all(
      model.files.map((f) => stat(pathOf(f)).then((x) => x.isFile() && x.size > 0, () => false)),
    );
    return found.every(Boolean);
  };

  return {
    available,
    async read(bytes) {
      if (!(await available())) return { ran: false, reason: UNAVAILABLE };
      const mine = queue.then(() => run(bytes));
      queue = mine.catch(() => undefined);
      return mine;
    },
  };
}
