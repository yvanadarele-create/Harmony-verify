/**
 * Signals in, one of four outcomes out.
 *
 * The rule that matters is the asymmetry. A declared generation marker is
 * conclusive, because the producer wrote it. The absence of every marker is
 * nearly worthless, because a screenshot removes all of them — so there is
 * deliberately no path from "found nothing" to "this is genuine". The best
 * available outcome is "no indicators in the checks performed", and the
 * summary says which checks those were.
 *
 * Nothing here calls a model. The verdict is a function of the signals, so
 * the same file always produces the same result and the reasoning can be
 * read off the signal list rather than taken on trust.
 */

import { PIXEL_CHECK, readProvenance } from "./detectors/provenance.ts";
import type { PixelReading } from "./detectors/pixels.ts";
import { readVideo } from "./detectors/video.ts";
import { readAudio } from "./detectors/audio.ts";
import { discoverSources } from "./detectors/discover.ts";
import { readStatement, type StatementVerdict } from "./detectors/statement.ts";
import { fetchSource } from "./parse/source.ts";
import { audioStats, mediaToolsAvailable, meanVolumeDb, probe, withTempFile } from "./parse/media.ts";

/**
 * The cutoff the spectral-ceiling comparison is made above.
 *
 * 10 kHz sits above the band a 16 kHz vocoder can reach and below the point
 * where a 44.1 kHz recording runs out, so the two cases separate cleanly.
 * Measured on fixtures: a 7.5 kHz-limited signal showed a 37 dB gap here,
 * full-band noise showed 2.6 dB.
 */
/**
 * Exported so the certification content can be checked against it.
 *
 * Module 2 teaches this cut-off by name. Move it without moving the lesson
 * and the lesson is wrong, so a test compares the two.
 */
export const HIGH_BAND_HZ = 10_000;
import {
  DETECTOR_VERSION,
  imageDetectorVersion,
  type Confidence,
  type ContentKind,
  type NotChecked,
  type Outcome,
  type Signal,
  type SignalStrength,
  type VerificationResult,
} from "./types.ts";

/**
 * Exported so the certification content can be checked against it.
 *
 * Module 1 teaches these three sentences as the boundary of what a result
 * establishes. If the product's limits change and the course keeps teaching
 * the old ones, the course is wrong — so a test compares them rather than
 * trusting that someone will remember.
 */
export const LIMITS: readonly string[] = [
  "This does not establish who created the content.",
  "This does not establish whether what the content depicts is true.",
  "Absence of a marker is not evidence of authenticity: re-encoding, screenshotting or saving from a messaging app removes all of it.",
];

/**
 * Which outcome a set of signals produces. Exported because it IS the claim.
 *
 * Module 2 teaches that weak indicators do not accumulate: ten of them
 * produce `possible-indicators`, exactly as one does, because each carries an
 * ordinary explanation and ten ordinary explanations are not suspicious. That
 * is a statement about this function, so the course is tested against the
 * function rather than against a description of it.
 */
export function decide(signals: readonly Signal[]): Outcome {
  const toward = signals.filter((s) => s.direction === "toward");
  if (toward.some((s) => s.strength === "conclusive")) return "evidence-of-generation";
  if (toward.some((s) => s.strength === "strong")) return "evidence-of-generation";
  if (toward.some((s) => s.strength === "weak")) return "possible-indicators";
  // Something was read, and none of it pointed anywhere.
  if (signals.length > 0) return "no-indicators-found";
  return "insufficient-evidence";
}

/**
 * How much weight the verdict can carry, and why.
 *
 * Deliberately a word and not a percentage. The image model's error rates are
 * known over a test set (see answer.ts), but that is not the chance that this
 * file is what we say, and "87% confident" would be read as exactly that.
 *
 * It is a function of the signals, so the same file always produces the same
 * confidence, and `basis` says in one sentence what produced it so a reader
 * can disagree with the reasoning rather than only with the word.
 *
 * Note the asymmetry, which is the point: a conclusive marker gives high
 * confidence that something WAS generated, but finding nothing never gives
 * high confidence that it was not. Absence of a marker is not evidence of
 * authenticity, and the confidence has to reflect that or it would quietly
 * turn a silence into a reassurance.
 */
export function confidenceFor(
  outcome: Outcome,
  signals: readonly {
    readonly direction: Signal["direction"];
    readonly strength: SignalStrength;
    readonly code?: string;
  }[],
): Confidence {
  const toward = signals.filter((s) => s.direction === "toward");

  if (outcome === "evidence-of-generation") {
    const conclusive = toward.filter((s) => s.strength === "conclusive").length;
    if (conclusive === 0 && toward.length === 1 && toward[0]?.code === "pixels.synthetic") {
      return {
        level: "moderate",
        basis:
          "The picture itself has patterns AI image generators leave. That is an estimate by a " +
          "trained model, which is sometimes wrong, and nothing in the file confirms it.",
      };
    }
    if (conclusive > 0) {
      return {
        level: "high",
        basis:
          `${conclusive} marker(s) in the file state outright that a machine produced it. ` +
          "That is a declaration read from the file, not an inference about the pixels.",
      };
    }
    return {
      level: "moderate",
      basis:
        `${toward.length} indicator(s) point toward generation without any of them being ` +
        "conclusive on its own.",
    };
  }

  if (outcome === "possible-indicators") {
    return {
      level: "low",
      basis:
        "Only weak indicators were found. They are consistent with generation and also with " +
        "ordinary editing, so they do not separate the two.",
    };
  }

  if (outcome === "no-indicators-found") {
    if (signals.some((s) => s.code === "pixels.no-synthetic-pattern")) {
      return {
        level: "moderate",
        basis:
          "The picture itself was examined and did not look AI-generated. Some AI images get past " +
          "this check, so it is never high.",
      };
    }
    return {
      // Never higher than low. The checks read what the file declares about
      // itself, and a re-encoded or screenshotted file declares nothing, so
      // finding nothing is weak evidence of anything at all.
      level: "low",
      basis:
        `${signals.length} check(s) ran and none pointed toward generation — which is weak ` +
        "evidence, for the reason given above.",
    };
  }

  return {
    level: "none",
    basis: "Nothing could be read from the file, so there is no basis for any confidence.",
  };
}

function describe(outcome: Outcome, signals: readonly Signal[]): string {
  const toward = signals.filter((s) => s.direction === "toward");
  switch (outcome) {
    case "evidence-of-generation": {
      const top = toward.find((s) => s.strength === "conclusive") ?? toward[0];
      return (
        `Evidence suggests this was generated or machine-edited. ${top?.summary ?? ""} ` +
        `Everything found is listed below with where it was read from, so you can check it.`
      );
    }
    case "possible-indicators":
      return (
        "Possible indicators were found, none of them conclusive. What was found is listed below. " +
        "Treat this as a reason to look further rather than as an answer."
      );
    case "no-indicators-found":
      return (
        "No indicators were found in the checks Adam performed. This is not a clean bill of health: " +
        "the checks read what the file declares about itself, and a file that has been re-encoded or " +
        "screenshotted declares nothing. It means these particular checks found nothing, no more."
      );
    case "insufficient-evidence":
      return (
        "There is not enough to work with. Adam could not read anything from this submission that " +
        "bears on the question, so it is not going to guess."
      );
  }
}

/** The same outcomes, for an image whose picture was examined as well. */
function describeExamined(outcome: Outcome, signals: readonly Signal[]): string {
  if (outcome === "no-indicators-found") {
    return (
      "Adam examined the picture and the file's own records, and neither pointed to AI generation. " +
      "That makes it less likely, not impossible: some AI images get past this check, and it says " +
      "nothing about whether the picture was edited or what it shows is true."
    );
  }
  if (outcome === "possible-indicators" && signals.some((s) => s.code === "pixels.no-synthetic-pattern")) {
    return (
      "The picture itself does not show the patterns AI image generators usually leave, but the file " +
      "carries a weaker sign, listed below. An image editor's name, for example, is ordinary and is not " +
      "evidence of AI."
    );
  }
  return describe(outcome, signals);
}

/**
 * Verify an uploaded image.
 *
 * `pixels` is what the image model said about the decoded picture (see
 * detectors/pixels.ts). It is passed in rather than run here so that this stays
 * a pure function of its inputs. Without it, only the file's own records count.
 */
export function verifyImage(bytes: Buffer, pixels: PixelReading | null = null): VerificationResult {
  const reading = readProvenance(bytes);

  if (!reading.readable) {
    return {
      kind: "image",
      outcome: "insufficient-evidence",
      confidence: confidenceFor("insufficient-evidence", []),
      summary:
        "Adam could not open this file as an image, so none of its checks ran. " +
        "JPEG, PNG and WebP are the formats it can currently read.",
      signals: [],
      notChecked: reading.notChecked,
      limits: LIMITS,
      detectorVersion: DETECTOR_VERSION,
    };
  }

  const examined = pixels !== null && pixels.ran;
  const signals = examined ? [pixels.signal, ...reading.signals] : reading.signals;
  const whyNot = pixels !== null && !pixels.ran ? pixels.reason : null;
  const notChecked = examined
    ? reading.notChecked.filter((n) => n.check !== PIXEL_CHECK)
    : reading.notChecked.map((n) => (n.check === PIXEL_CHECK && whyNot !== null ? { ...n, reason: whyNot } : n));

  const outcome = decide(signals);
  return {
    kind: "image",
    outcome,
    confidence: confidenceFor(outcome, signals),
    summary: examined ? describeExamined(outcome, signals) : describe(outcome, signals),
    signals,
    notChecked,
    limits: LIMITS,
    detectorVersion: examined ? imageDetectorVersion(pixels.modelId) : DETECTOR_VERSION,
  };
}

/**
 * A submission nothing could be read from.
 *
 * Returns insufficient-evidence with confidence "none" rather than a guess,
 * and carries the reason so a reader can tell an operational fault apart
 * from a finding about their file.
 */
function unreadable(
  kind: ContentKind,
  summary: string,
  notChecked: readonly NotChecked[],
): VerificationResult {
  return {
    kind,
    outcome: "insufficient-evidence",
    confidence: confidenceFor("insufficient-evidence", []),
    summary,
    signals: [],
    notChecked,
    limits: LIMITS,
    detectorVersion: DETECTOR_VERSION,
  };
}

/**
 * The modalities with no detector yet.
 *
 * These return a result rather than throwing, because "we cannot check this
 * yet" is a legitimate answer that the product should be able to give — and
 * because returning a shaped result keeps the one place that could be tempted
 * to invent an outcome honest by construction.
 */
export function notYetSupported(kind: ContentKind, reason: string): VerificationResult {
  return {
    kind,
    outcome: "insufficient-evidence",
    confidence: confidenceFor("insufficient-evidence", []),
    summary: `Adam cannot verify ${kind} yet. ${reason}`,
    signals: [],
    notChecked: [{ check: `${kind} analysis`, reason }],
    limits: LIMITS,
    detectorVersion: DETECTOR_VERSION,
  };
}

/** Why each unbuilt modality is unbuilt. Stated once, used everywhere. */
export const MODALITY_STATUS: Readonly<
  Record<ContentKind, { supported: boolean; note: string; acceptedMediaTypes: readonly string[] }>
> = {
  image: {
    supported: true,
    note: "Provenance and generator metadata are read from the file. No pixel-level model runs on this server.",
    acceptedMediaTypes: ["image/jpeg", "image/png", "image/webp"],
  },
  video: {
    supported: true,
    note:
      "The container and its streams are read with ffprobe: declared generators, provenance " +
      "markers, missing audio tracks and frame-count inconsistencies. Any audio track is analysed " +
      "too. No frame classifier runs — published ones fail on re-encoded video and return a score " +
      "nobody can audit.",
    acceptedMediaTypes: ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska"],
  },
  audio: {
    supported: true,
    note:
      "The spectrum and container are measured with ffmpeg: a spectral ceiling above 10 kHz, " +
      "digital silence with no noise floor, synthesis-shaped sample rates and declared generators. " +
      "Adam does not identify speakers and does not run a trained anti-spoofing model.",
    acceptedMediaTypes: ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/ogg", "audio/flac", "audio/webm"],
  },
  statement: {
    supported: true,
    note:
      "The cited source is fetched and assessed: whether it resolves, when it was published, " +
      "whether anyone is accountable for it, and whether it discusses the claim at all. Whether " +
      "the page supports the claim is a semantic judgement that needs a language model, which is " +
      "not connected, so that step is reported as not performed.",
    acceptedMediaTypes: [],
  },
};

/** What the image check does on a server where the image model is installed. */
export const IMAGE_NOTE_WITH_MODEL =
  "The picture itself is examined by a model trained to spot AI-generated images, and the file's own " +
  "records are read for provenance and generator traces. The model runs on our server and is sometimes " +
  "wrong, so the result says how often. It does not look for ordinary editing, and it was not tested on medical scans.";

/* ======================================================= video and audio == */

/**
 * Verify an uploaded video.
 *
 * Reads the container with ffprobe and, when the file carries an audio track,
 * analyses that too and folds its signals in — which is what "audio-video
 * consistency" amounts to in practice: a silent clip and a clip whose speech
 * is band-limited are different findings, and both belong in one verdict.
 *
 * The temp file is this module's; nothing derived from the upload reaches a
 * shell. See parse/media.ts for the containment rules.
 */
export async function verifyVideo(bytes: Uint8Array, extension: string): Promise<VerificationResult> {
  if (!(await mediaToolsAvailable())) {
    return unreadable(
      "video",
      "Adam could not run its media tools on this server, so no check was performed. " +
        "This is an operational fault, not a finding about the file.",
      [{ check: "All video checks", reason: "ffprobe and ffmpeg are not available on this machine." }],
    );
  }

  return withTempFile(bytes, extension, async (path) => {
    const probed = await probe(path);
    const reading = readVideo(probed);

    const signals: Signal[] = [...reading.signals];
    const notChecked: NotChecked[] = [...reading.notChecked];

    if (reading.hasAudioStream) {
      const [full, high, stats] = await Promise.all([
        meanVolumeDb(path, null),
        meanVolumeDb(path, `highpass=f=${HIGH_BAND_HZ}`),
        audioStats(path),
      ]);
      const track = readAudio(probed, {
        fullBandMeanDb: full.mean,
        highBandMeanDb: high.mean,
        highBandCutoffHz: HIGH_BAND_HZ,
        noiseFloorDb: stats.noiseFloorDb,
        dcOffset: stats.dcOffset,
        peakDb: stats.peakDb,
      });
      // Namespaced so a reader can tell a finding about the clip's soundtrack
      // from one about a standalone audio submission.
      for (const s of track.signals) signals.push({ ...s, code: `video.track.${s.code}` });
      for (const n of track.notChecked) notChecked.push(n);
    }

    if (!reading.readable) {
      return unreadable(
        "video",
        "Adam could not read this file as video, so none of its checks ran.",
        notChecked,
      );
    }

    const outcome = decide(signals);
    return {
      kind: "video",
      outcome,
      confidence: confidenceFor(outcome, signals),
      summary: describe(outcome, signals),
      signals,
      notChecked,
      limits: [...LIMITS, "This does not establish whether the events shown took place."],
      detectorVersion: DETECTOR_VERSION,
    };
  });
}

/** Verify an uploaded audio file. Never attempts to identify the speaker. */
export async function verifyAudio(bytes: Uint8Array, extension: string): Promise<VerificationResult> {
  if (!(await mediaToolsAvailable())) {
    return unreadable(
      "audio",
      "Adam could not run its media tools on this server, so no check was performed. " +
        "This is an operational fault, not a finding about the file.",
      [{ check: "All audio checks", reason: "ffprobe and ffmpeg are not available on this machine." }],
    );
  }

  return withTempFile(bytes, extension, async (path) => {
    const probed = await probe(path);
    const [full, high, stats] = await Promise.all([
      meanVolumeDb(path, null),
      meanVolumeDb(path, `highpass=f=${HIGH_BAND_HZ}`),
      audioStats(path),
    ]);

    const reading = readAudio(probed, {
      fullBandMeanDb: full.mean,
      highBandMeanDb: high.mean,
      highBandCutoffHz: HIGH_BAND_HZ,
      noiseFloorDb: stats.noiseFloorDb,
      dcOffset: stats.dcOffset,
      peakDb: stats.peakDb,
    });

    if (!reading.readable) {
      return unreadable(
        "audio",
        "Adam could not read this file as audio, so none of its checks ran.",
        reading.notChecked,
      );
    }

    const outcome = decide(reading.signals);
    return {
      kind: "audio",
      outcome,
      confidence: confidenceFor(outcome, reading.signals),
      summary: describe(outcome, reading.signals),
      signals: reading.signals,
      notChecked: reading.notChecked,
      limits: [...LIMITS, "This does not establish whose voice this is. Adam does not identify speakers."],
      detectorVersion: DETECTOR_VERSION,
    };
  });
}

/* ============================================================= statement == */

/** A statement result carries the statement vocabulary, not the media one. */
export interface StatementResult {
  readonly kind: "statement";
  readonly verdict: StatementVerdict;
  readonly confidence: Confidence;
  readonly summary: string;
  readonly signals: readonly Signal[];
  readonly notChecked: readonly NotChecked[];
  readonly limits: readonly string[];
  readonly source: {
    readonly url: string | null;
    readonly finalUrl: string | null;
    readonly status: number | null;
    readonly title: string | null;
    readonly publishedIso: string | null;
    readonly author: string | null;
    readonly authority: "identifiable" | "thin" | "none";
  } | null;
  readonly detectorVersion: string;
}

function describeStatement(
  verdict: StatementVerdict,
  reachable: boolean,
  hadSource: boolean,
): string {
  switch (verdict) {
    case "supported":
      return "The cited source supports this statement.";
    case "contradicted":
      return "The cited source contradicts this statement.";
    case "misleading":
      return (
        "The source cited does not discuss what the statement claims. Citing it implies support " +
        "that is not there, which is the thing worth knowing even though the claim itself may be " +
        "true for other reasons."
      );
    case "unverified":
      if (reachable) {
        return (
          "Adam could not establish whether this is true. The source was reached and assessed — what " +
          "that assessment found is below — but deciding whether the page supports the claim needs a " +
          "reading of its meaning that Adam does not yet perform."
        );
      }
      return hadSource
        ? "Adam could not establish whether this is true, because the source given could not be read. " +
          "That is not evidence the claim is false; it means nothing backed it up here."
        : "No source was given, so Adam looked for documents discussing the claim. Any it found are " +
          "listed as places to read, not as evidence the claim is true — deciding that needs a " +
          "reading of their meaning Adam does not yet perform.";
  }
}

/**
 * How much weight a statement verdict carries.
 *
 * Note what cannot happen: "unverified" never returns high confidence,
 * because being unable to check something is not a confident finding about
 * it. The only verdict that currently reaches "moderate" is misleading, and
 * only when it rests on a reachable page that measurably does not discuss
 * the claim.
 */
function statementConfidence(
  verdict: StatementVerdict,
  assessment: { reachable: boolean; authority: "identifiable" | "thin" | "none" },
): Confidence {
  if (verdict === "misleading") {
    return {
      level: "moderate",
      basis:
        "The source was fetched and its text measured against the claim's distinctive terms. Most " +
        "of them do not appear on the page.",
    };
  }
  if (!assessment.reachable) {
    return { level: "none", basis: "The source could not be read, so nothing was established either way." };
  }
  return {
    level: "low",
    basis:
      "The source was reached and assessed for date, attribution and topic, but was not read for " +
      "meaning, so whether it supports the claim is still open.",
  };
}

/**
 * Check a statement against the source cited for it.
 *
 * The source fetch is a server-side request to a URL a stranger supplied; see
 * parse/source.ts for the containment rules it goes through.
 */
export interface StatementOptions {
  /**
   * Whether to look for sources when the customer supplied none.
   *
   * On by default: asking someone to paste a source asks them to do the work
   * they came here to have done. Off in tests that must not touch a network.
   */
  readonly discover?: boolean;
  /** Injected so tests can drive discovery without a network. */
  readonly discoverImpl?: typeof discoverSources;
}

export async function verifyStatement(
  statement: string,
  sourceUrl: string | null,
  opts: StatementOptions = {},
): Promise<StatementResult> {
  const trimmed = statement.trim();
  if (trimmed.length === 0) {
    return {
      kind: "statement",
      verdict: "unverified",
      confidence: { level: "none", basis: "No statement was supplied." },
      summary: "There was no statement to check.",
      signals: [],
      notChecked: [{ check: "Everything", reason: "The submission contained no statement." }],
      limits: STATEMENT_LIMITS,
      source: null,
      detectorVersion: DETECTOR_VERSION,
    };
  }

  const fetched = sourceUrl ? await fetchSource(sourceUrl) : null;

  // Only when nothing was cited. A supplied source is the thing the customer
  // asked about, and going looking for others would answer a different
  // question than the one put.
  let discovered = null;
  if (!sourceUrl && opts.discover !== false) {
    const look = opts.discoverImpl ?? discoverSources;
    try {
      discovered = await look(trimmed, { limit: 3 });
    } catch {
      // Discovery is an addition, never a reason the check fails. A reader
      // still gets the assessment they would have had before it existed.
      discovered = { kind: "unavailable" as const, reason: "Source discovery failed." };
    }
  }

  const reading = readStatement(trimmed, sourceUrl, fetched, discovered);

  return {
    kind: "statement",
    verdict: reading.verdict,
    confidence: statementConfidence(reading.verdict, reading.assessment),
    summary: describeStatement(reading.verdict, reading.assessment.reachable, sourceUrl !== null),
    signals: reading.signals,
    notChecked: reading.notChecked,
    limits: STATEMENT_LIMITS,
    source: sourceUrl
      ? {
          url: sourceUrl,
          finalUrl: fetched?.finalUrl ?? null,
          status: fetched?.status ?? null,
          title: fetched?.title ?? null,
          publishedIso: fetched?.publishedIso ?? null,
          author: fetched?.author ?? null,
          authority: reading.assessment.authority,
        }
      : null,
    detectorVersion: DETECTOR_VERSION,
  };
}

const STATEMENT_LIMITS: readonly string[] = [
  "This does not establish whether the statement is true in the world — only what the sources Adam reached do and do not do for it.",
  "Where Adam found documents itself, it located them; it did not read them for whether they support the claim. A page discussing a claim is not evidence that the claim is true.",
  "Only one index is searched, and it covers a fraction of what is published. Finding nothing is not evidence against a claim.",
  "A source being reachable, dated and attributed does not make it correct.",
];
