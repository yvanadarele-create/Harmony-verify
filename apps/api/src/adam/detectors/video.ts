/**
 * What a video file declares about itself, and what its structure implies.
 *
 * NOTHING HERE IS A PIXEL MODEL. No frame is shown to a classifier, and no
 * figure produced here is a probability that a video is synthetic. Every
 * signal is a measurable property of the container or the streams, read with
 * ffprobe, with a locator a reader can re-check using the same public tool.
 *
 * That is a deliberate choice rather than a limitation we are stuck with.
 * Published deepfake classifiers lose most of their accuracy on compressed,
 * re-encoded, social-media video — which is the only kind anybody actually
 * needs checked — and they return a number nobody can audit. A declaration in
 * a container is weaker evidence in principle and far more honest in
 * practice: it is either there or it is not, and you can look.
 *
 * The strongest signals are therefore declarations: a generator naming itself
 * in metadata, or a C2PA manifest. The structural signals below are weak by
 * construction and are labelled that way, because an ordinary video can
 * produce every one of them.
 */

import type { ProbeResult } from "../parse/media.ts";
import type { NotChecked, Signal } from "../types.ts";
import { PROCESSING_MARKERS, VIDEO_GENERATORS, matchMarker } from "./generators.ts";

export interface VideoReading {
  readonly readable: boolean;
  readonly signals: readonly Signal[];
  readonly notChecked: readonly NotChecked[];
  /** Present when the file carries an audio track, so the caller can analyse it. */
  readonly hasAudioStream: boolean;
  readonly durationSeconds: number | null;
}

/** Every metadata value in the container and its streams, with where it came from. */
function allTags(probe: ProbeResult): ReadonlyArray<{ key: string; value: string; where: string }> {
  const out: { key: string; value: string; where: string }[] = [];
  for (const [k, v] of Object.entries(probe.format.tags ?? {})) {
    if (typeof v === "string") out.push({ key: k, value: v, where: `container metadata, tag "${k}"` });
  }
  for (const s of probe.streams) {
    for (const [k, v] of Object.entries(s.tags ?? {})) {
      if (typeof v === "string") {
        out.push({ key: k, value: v, where: `stream ${s.index} metadata, tag "${k}"` });
      }
    }
  }
  return out;
}

/** Truncated for display; a metadata value can be arbitrarily long. */
const show = (v: string): string => (v.length > 120 ? `${v.slice(0, 117)}…` : v);

export function readVideo(probe: ProbeResult): VideoReading {
  const notChecked: NotChecked[] = [];

  if (!probe.ok) {
    return {
      readable: false,
      signals: [],
      hasAudioStream: false,
      durationSeconds: null,
      notChecked: [
        {
          check: "Container and stream analysis",
          reason: probe.reason ?? "The file could not be read as video.",
        },
      ],
    };
  }

  const signals: Signal[] = [];
  const tags = allTags(probe);
  const video = probe.streams.filter((s) => s.codec_type === "video");
  const audio = probe.streams.filter((s) => s.codec_type === "audio");

  /* --- declarations: the strongest thing a container carries ------------ */

  let namedGenerator = false;
  for (const tag of tags) {
    const hit = matchMarker(tag.value, VIDEO_GENERATORS);
    if (!hit) continue;
    namedGenerator = true;
    signals.push({
      code: "video.generator.declared",
      strength: "strong",
      summary: `The file's metadata names ${hit.name}, a video generation or face-replacement tool.`,
      locator: tag.where,
      observed: show(tag.value),
      direction: "toward",
    });
  }

  // C2PA travels in a uuid box in MP4; ffprobe surfaces it as a tag on some
  // builds and not others, so absence is reported rather than assumed.
  const c2pa = tags.find((t) => /c2pa|content ?credential|provenance/i.test(`${t.key} ${t.value}`));
  if (c2pa) {
    signals.push({
      code: "video.c2pa.present",
      strength: "strong",
      summary:
        "The file carries a Content Credentials (C2PA) marker. Adam reports its presence; it does " +
        "not validate the signature, so this says a provenance record was attached, not that it is genuine.",
      locator: c2pa.where,
      observed: show(c2pa.value),
      direction: "neutral",
    });
  } else {
    notChecked.push({
      check: "C2PA provenance manifest",
      reason:
        "No Content Credentials marker was visible in the container metadata. Adam does not parse " +
        "the MP4 uuid box directly, so a manifest stored only there would not be seen here.",
    });
  }

  for (const tag of tags) {
    const hit = matchMarker(tag.value, PROCESSING_MARKERS);
    if (!hit) continue;
    signals.push({
      code: "video.processed.declared",
      strength: "informational",
      summary: `The file was written by ${hit.name}. This means it was processed or re-encoded, which is ordinary and says nothing about how the content was created.`,
      locator: tag.where,
      observed: show(tag.value),
      direction: "neutral",
    });
    break;
  }

  /* --- structure: weak by construction, and labelled so ----------------- */

  if (video.length === 0) {
    return {
      readable: false,
      signals,
      hasAudioStream: audio.length > 0,
      durationSeconds: null,
      notChecked: [
        ...notChecked,
        { check: "Video analysis", reason: "The file contains no video stream." },
      ],
    };
  }

  const v = video[0] as NonNullable<(typeof video)[0]>;
  const duration = Number(probe.format.duration ?? v.duration ?? NaN);
  const durationSeconds = Number.isFinite(duration) ? duration : null;

  if (audio.length === 0) {
    signals.push({
      code: "video.no-audio-track",
      strength: "weak",
      summary:
        "The file has no audio track. Several video generators produce silent output, but so do " +
        "screen recordings, GIF conversions, muted exports and clips stripped by a social platform.",
      locator: `container: ${probe.streams.length} stream(s), none of type audio`,
      direction: "toward",
    });
  }

  // Generators emit a small set of canonical sizes and short durations. Each
  // of these alone is meaningless; both together is still only weak.
  const w = v.width ?? 0;
  const h = v.height ?? 0;
  const CANONICAL = new Set(["1024x576", "1280x720", "576x1024", "720x1280", "1920x1080", "1080x1920", "848x480", "854x480"]);
  if (durationSeconds !== null && durationSeconds > 0 && durationSeconds <= 12 && CANONICAL.has(`${w}x${h}`)) {
    signals.push({
      code: "video.short-canonical-size",
      strength: "weak",
      summary:
        `The clip is ${durationSeconds.toFixed(1)}s at ${w}×${h}, which matches the short fixed-size ` +
        "output common to video generators. An ordinary short clip looks the same, so this is only " +
        "meaningful next to another indicator.",
      locator: `video stream ${v.index}`,
      observed: `${w}×${h}, ${durationSeconds.toFixed(2)}s`,
      direction: "toward",
    });
  }

  // A frame count that disagrees with duration × rate points at a container
  // that was assembled or edited rather than written once by a camera.
  const rate = (() => {
    const r = v.avg_frame_rate ?? v.r_frame_rate ?? "";
    const [n, d] = r.split("/").map(Number);
    return n && d ? n / d : null;
  })();
  const frames = Number(v.nb_frames ?? NaN);
  if (rate && durationSeconds && Number.isFinite(frames) && frames > 0) {
    const expected = rate * durationSeconds;
    const drift = Math.abs(frames - expected) / expected;
    if (drift > 0.08) {
      signals.push({
        code: "video.frame-count-mismatch",
        strength: "weak",
        summary:
          `The stream declares ${frames} frames but ${expected.toFixed(0)} would be expected from its ` +
          "duration and frame rate. Trimming, concatenation and variable-frame-rate capture all do this.",
        locator: `video stream ${v.index}`,
        observed: `${frames} frames vs ${expected.toFixed(0)} expected (${(drift * 100).toFixed(0)}% apart)`,
        direction: "toward",
      });
    }
  } else {
    notChecked.push({
      check: "Frame count against duration",
      reason: "The container did not declare both a frame count and a usable frame rate.",
    });
  }

  if (video.length > 1) {
    signals.push({
      code: "video.multiple-video-streams",
      strength: "weak",
      summary: `The file carries ${video.length} video streams, which is unusual for camera output and normal for an edited or composited file.`,
      locator: "container stream list",
      observed: `${video.length} video streams`,
      direction: "toward",
    });
  }

  if (signals.length === 0 || !signals.some((s) => s.direction === "toward")) {
    signals.push({
      code: "video.container.read",
      strength: "informational",
      summary:
        `The container was read: ${probe.format.format_name ?? "unknown format"}, ` +
        `${video.length} video and ${audio.length} audio stream(s). Nothing in it names a generator.`,
      locator: "container header",
      observed: `${probe.format.format_name ?? "?"} · ${w}×${h}${rate ? ` · ${rate.toFixed(2)} fps` : ""}`,
      direction: namedGenerator ? "neutral" : "away",
    });
  }

  // Said once, plainly, on every video result.
  notChecked.push({
    check: "Pixel-level synthetic video detection",
    reason:
      "Adam does not run a frame classifier. Published detectors lose most of their accuracy on " +
      "re-encoded and compressed video, and return a number that cannot be audited. Adam reports " +
      "what the file declares and how it is structured instead.",
  });

  return {
    readable: true,
    signals,
    notChecked,
    hasAudioStream: audio.length > 0,
    durationSeconds,
  };
}
