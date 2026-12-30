/**
 * What an audio file's spectrum and container say about how it was made.
 *
 * ADAM DOES NOT IDENTIFY SPEAKERS. Nothing here attempts to decide whose
 * voice this is, and no signal should ever be read that way. The question is
 * only whether the waveform carries the fingerprints of synthesis or editing.
 *
 * Two measurements do most of the work, both made with ffmpeg filters anyone
 * can run against the same file:
 *
 * SPECTRAL CEILING. A neural vocoder reconstructs speech inside a fixed band
 * and emits near-nothing above it. A microphone does not: real recordings
 * carry energy up to the Nyquist limit, even if it is quiet. Measured on
 * fixtures built for this file, a 7.5 kHz-limited signal read -14.8 dB full
 * band against -51.9 dB above 10 kHz — a 37 dB gap — while full-band noise
 * read -7.8 dB against -10.4 dB, a gap of 2.6 dB. The threshold below sits
 * between those, nearer the quiet end.
 *
 * The confounder is important and is reported every time: lossy codecs do
 * this too. MP3 and AAC at modest bitrates discard the top octave, so a
 * perfectly genuine recording that has been through a messaging app shows a
 * ceiling as well. This signal is therefore WEAK and never conclusive.
 *
 * NOISE FLOOR. A room has one; a synthesised waveform frequently does not.
 * ffmpeg reports a noise floor of -inf for passages of digital silence, which
 * a microphone cannot produce. Also confounded — noise gates and editors
 * create true silence deliberately — so again weak, and said so.
 */

import type { ProbeResult } from "../parse/media.ts";
import type { NotChecked, Signal } from "../types.ts";
import { AUDIO_GENERATORS, PROCESSING_MARKERS, matchMarker } from "./generators.ts";

/**
 * Measurements taken by the caller, which owns the file handle.
 *
 * Passed in rather than measured here so this module stays a pure function of
 * numbers and can be tested without ffmpeg or a filesystem.
 */
export interface AudioMeasurements {
  readonly fullBandMeanDb: number | null;
  readonly highBandMeanDb: number | null;
  /** The cutoff the high-band figure was measured above, in Hz. */
  readonly highBandCutoffHz: number;
  readonly noiseFloorDb: number | null;
  readonly dcOffset: number | null;
  readonly peakDb: number | null;
}

/**
 * Decibels of separation that count as a ceiling.
 *
 * Between the two measured fixtures (2.6 dB for full band, 37.1 dB for a
 * hard 7.5 kHz limit) and set nearer the quiet end so an ordinary lossy
 * encode does not trip it on its own.
 */
const CEILING_GAP_DB = 25;

/** Sample rates that are characteristic of synthesis pipelines rather than capture. */
const TTS_RATES = new Set([16000, 22050, 24000]);

export interface AudioReading {
  readonly readable: boolean;
  readonly signals: readonly Signal[];
  readonly notChecked: readonly NotChecked[];
}

const show = (v: string): string => (v.length > 120 ? `${v.slice(0, 117)}…` : v);

export function readAudio(probe: ProbeResult, m: AudioMeasurements): AudioReading {
  if (!probe.ok) {
    return {
      readable: false,
      signals: [],
      notChecked: [
        { check: "Audio analysis", reason: probe.reason ?? "The file could not be read as audio." },
      ],
    };
  }

  const streams = probe.streams.filter((s) => s.codec_type === "audio");
  if (streams.length === 0) {
    return {
      readable: false,
      signals: [],
      notChecked: [{ check: "Audio analysis", reason: "The file contains no audio stream." }],
    };
  }

  const a = streams[0] as NonNullable<(typeof streams)[0]>;
  const signals: Signal[] = [];
  const notChecked: NotChecked[] = [];

  /* --- declarations ------------------------------------------------------ */

  const tags: { key: string; value: string; where: string }[] = [];
  for (const [k, v] of Object.entries(probe.format.tags ?? {})) {
    if (typeof v === "string") tags.push({ key: k, value: v, where: `container metadata, tag "${k}"` });
  }
  for (const s of streams) {
    for (const [k, v] of Object.entries(s.tags ?? {})) {
      if (typeof v === "string") tags.push({ key: k, value: v, where: `stream ${s.index} metadata, tag "${k}"` });
    }
  }

  for (const tag of tags) {
    const hit = matchMarker(tag.value, AUDIO_GENERATORS);
    if (!hit) continue;
    signals.push({
      code: "audio.generator.declared",
      strength: "strong",
      summary: `The file's metadata names ${hit.name}, a speech or music synthesis tool.`,
      locator: tag.where,
      observed: show(tag.value),
      direction: "toward",
    });
  }
  for (const tag of tags) {
    const hit = matchMarker(tag.value, PROCESSING_MARKERS);
    if (!hit) continue;
    signals.push({
      code: "audio.processed.declared",
      strength: "informational",
      summary: `The file was written by ${hit.name}. That means it was processed, which is ordinary and says nothing about how the sound was produced.`,
      locator: tag.where,
      observed: show(tag.value),
      direction: "neutral",
    });
    break;
  }

  /* --- spectral ceiling -------------------------------------------------- */

  if (m.fullBandMeanDb !== null && m.highBandMeanDb !== null) {
    const gap = m.fullBandMeanDb - m.highBandMeanDb;
    const khz = (m.highBandCutoffHz / 1000).toFixed(0);
    if (gap >= CEILING_GAP_DB) {
      signals.push({
        code: "audio.spectral-ceiling",
        strength: "weak",
        summary:
          `Almost no energy above ${khz} kHz: the signal is ${gap.toFixed(1)} dB quieter there than ` +
          "across the whole band. Neural voice synthesis produces this, and so does any lossy codec " +
          "at a modest bitrate — a genuine recording sent through a messaging app looks the same.",
        locator: `ffmpeg volumedetect, full band vs highpass=f=${m.highBandCutoffHz}`,
        observed: `${m.fullBandMeanDb.toFixed(1)} dB full band, ${m.highBandMeanDb.toFixed(1)} dB above ${khz} kHz`,
        direction: "toward",
      });
    } else {
      signals.push({
        code: "audio.full-spectrum",
        strength: "informational",
        summary:
          `Energy continues above ${khz} kHz (${gap.toFixed(1)} dB below the full-band level), which ` +
          "is what capture hardware produces. It does not rule out synthesis: a high-rate vocoder or " +
          "added noise produces this too.",
        locator: `ffmpeg volumedetect, full band vs highpass=f=${m.highBandCutoffHz}`,
        observed: `${m.fullBandMeanDb.toFixed(1)} dB full band, ${m.highBandMeanDb.toFixed(1)} dB above ${khz} kHz`,
        direction: "away",
      });
    }
  } else {
    notChecked.push({
      check: "Spectral ceiling",
      reason: "The band energy could not be measured, so no comparison was possible.",
    });
  }

  /* --- noise floor -------------------------------------------------------- */

  if (m.noiseFloorDb === null) {
    notChecked.push({
      check: "Noise floor",
      reason: "ffmpeg did not report a noise floor for this file.",
    });
  } else if (!Number.isFinite(m.noiseFloorDb)) {
    signals.push({
      code: "audio.digital-silence",
      strength: "weak",
      summary:
        "Parts of the file are digitally silent — exactly zero, with no noise underneath. A " +
        "microphone in a room cannot record that. Synthesis produces it, and so does an editor's " +
        "noise gate or a deliberately trimmed pause.",
      locator: "ffmpeg astats, Noise floor dB",
      observed: "-inf dB",
      direction: "toward",
    });
  }

  /* --- container shape ---------------------------------------------------- */

  const rate = Number(a.sample_rate ?? NaN);
  if (Number.isFinite(rate) && TTS_RATES.has(rate) && (a.channels ?? 0) === 1) {
    signals.push({
      code: "audio.synthesis-shaped-container",
      strength: "weak",
      summary:
        `Mono at ${rate} Hz. Speech synthesis commonly outputs exactly this, where capture devices ` +
        "default to 44.1 or 48 kHz. Voice notes and podcast exports are also mono at these rates, so " +
        "on its own this means little.",
      locator: `audio stream ${a.index}`,
      observed: `${rate} Hz, ${a.channels} channel`,
      direction: "toward",
    });
  }

  if (m.dcOffset !== null && Math.abs(m.dcOffset) > 0.01) {
    signals.push({
      code: "audio.dc-offset",
      strength: "weak",
      summary:
        "The waveform is not centred on zero. That points at a processing or generation chain " +
        "rather than a clean capture, though faulty hardware does it too.",
      locator: "ffmpeg astats, DC offset",
      observed: m.dcOffset.toFixed(5),
      direction: "toward",
    });
  }

  if (signals.length === 0) {
    signals.push({
      code: "audio.container.read",
      strength: "informational",
      summary: `The audio stream was read: ${a.codec_name ?? "unknown codec"}, ${a.sample_rate ?? "?"} Hz, ${a.channels ?? "?"} channel(s). Nothing in it names a synthesis tool.`,
      locator: `audio stream ${a.index}`,
      observed: `${a.codec_name ?? "?"} · ${a.sample_rate ?? "?"} Hz · ${a.channels ?? "?"}ch`,
      direction: "away",
    });
  }

  notChecked.push({
    check: "Speaker identity",
    reason:
      "Adam does not attempt to identify whose voice this is, by design. Voice identification is a " +
      "different and far more dangerous claim than detecting synthesis, and this product does not make it.",
  });
  notChecked.push({
    check: "Neural synthetic-speech classifier",
    reason:
      "Adam does not run a trained anti-spoofing model. Published detectors degrade sharply on " +
      "codecs and voices outside their training set and return a score nobody can audit. The " +
      "measurements above are reproducible with ffmpeg against the same file.",
  });

  return { readable: true, signals, notChecked };
}
