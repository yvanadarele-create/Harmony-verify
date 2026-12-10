/**
 * ffprobe and ffmpeg, wrapped so they can be pointed at a file a stranger
 * uploaded.
 *
 * Both tools are decoders with a very large attack surface, so every call
 * here obeys the same rules: no shell (execFile with an argument array, so a
 * filename can never become an argument), a hard timeout, a capped output
 * buffer, and a temporary path this module chose rather than anything derived
 * from what the user sent. The uploaded bytes never reach a shell, a glob or
 * a format string.
 *
 * ffmpeg is used rather than a hosted detection API for a reason that is
 * about honesty as much as cost: everything measured here is a property of
 * the file that a reader can re-measure with the same public tool and the
 * locator Adam prints. A score returned by a vendor's model cannot be checked
 * by anybody, including us.
 */

import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Long enough for a minute of video on a slow worker, short enough to bound a queue. */
const TIMEOUT_MS = 20_000;
/** ffprobe JSON for a pathological file can be large; 8 MB is far past anything useful. */
const MAX_BUFFER = 8 * 1024 * 1024;

export interface ProbeStream {
  readonly index: number;
  readonly codec_type?: string;
  readonly codec_name?: string;
  readonly codec_tag_string?: string;
  readonly width?: number;
  readonly height?: number;
  readonly r_frame_rate?: string;
  readonly avg_frame_rate?: string;
  readonly nb_frames?: string;
  readonly duration?: string;
  readonly sample_rate?: string;
  readonly channels?: number;
  readonly channel_layout?: string;
  readonly bits_per_raw_sample?: string;
  readonly bit_rate?: string;
  readonly tags?: Record<string, string>;
}

export interface ProbeResult {
  readonly ok: boolean;
  /** Why the probe failed, when it did. Reported, never swallowed. */
  readonly reason: string | null;
  readonly format: {
    readonly format_name?: string;
    readonly format_long_name?: string;
    readonly duration?: string;
    readonly size?: string;
    readonly bit_rate?: string;
    readonly nb_streams?: number;
    readonly tags?: Record<string, string>;
  };
  readonly streams: readonly ProbeStream[];
}

const EMPTY: ProbeResult = { ok: false, reason: null, format: {}, streams: [] };

/**
 * Holds uploaded bytes on disk for as long as the callback needs them.
 *
 * The directory is created with mkdtemp, so the path is unguessable and
 * unique per call, and it is removed on every exit path including a throw.
 * The filename is fixed by this module; nothing the user supplied is used to
 * build it.
 */
export async function withTempFile<T>(
  bytes: Uint8Array,
  extension: string,
  fn: (path: string) => Promise<T>,
): Promise<T> {
  const safeExt = /^[a-z0-9]{1,8}$/i.test(extension) ? extension : "bin";
  const dir = await mkdtemp(join(tmpdir(), "adam-"));
  const path = join(dir, `upload.${safeExt}`);
  try {
    await writeFile(path, bytes);
    return await fn(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Everything ffprobe will say about a file, as structured data. */
export async function probe(path: string): Promise<ProbeResult> {
  try {
    const { stdout } = await run(
      "ffprobe",
      [
        "-v", "error",
        "-hide_banner",
        // No network, no subtitles-as-URLs, no protocol other than the file
        // we wrote. A probe should never make a request.
        "-protocol_whitelist", "file",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        "-i", path,
      ],
      { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER },
    );
    const parsed = JSON.parse(stdout) as { format?: ProbeResult["format"]; streams?: ProbeStream[] };
    return {
      ok: true,
      reason: null,
      format: parsed.format ?? {},
      streams: parsed.streams ?? [],
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ...EMPTY,
      reason: /timed out|ETIMEDOUT/i.test(message)
        ? "The file took too long to read and the probe was stopped."
        : "ffprobe could not read this file as media.",
    };
  }
}

/**
 * Mean volume in dBFS of whatever survives a filter chain.
 *
 * Used to ask narrow questions of the audio that would otherwise need an FFT:
 * run a highpass at 16 kHz and compare the answer to the unfiltered mean, and
 * a hard spectral ceiling shows up as a difference of tens of decibels. The
 * measurement is ffmpeg's `volumedetect`, which is a documented filter anyone
 * can run against the same file.
 *
 * Returns null when the chain produced nothing measurable, which is a real
 * answer and not zero.
 */
export async function meanVolumeDb(
  path: string,
  filter: string | null,
  seconds = 30,
): Promise<{ mean: number | null; max: number | null }> {
  try {
    const args = [
      "-v", "info",
      "-hide_banner",
      "-nostdin",
      "-protocol_whitelist", "file",
      "-t", String(seconds),
      "-i", path,
    ];
    if (filter) args.push("-af", `${filter},volumedetect`);
    else args.push("-af", "volumedetect");
    args.push("-vn", "-sn", "-dn", "-f", "null", "-");

    // volumedetect reports on stderr, and ffmpeg exits 0.
    const { stderr } = await run("ffmpeg", args, { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER });
    const mean = /mean_volume:\s*(-?[\d.]+) dB/.exec(stderr);
    const max = /max_volume:\s*(-?[\d.]+) dB/.exec(stderr);
    return {
      mean: mean?.[1] !== undefined ? Number(mean[1]) : null,
      max: max?.[1] !== undefined ? Number(max[1]) : null,
    };
  } catch {
    return { mean: null, max: null };
  }
}

/**
 * Per-channel statistics from ffmpeg's `astats`.
 *
 * `Noise floor` is the figure that matters most: a microphone recording has
 * one, and a waveform assembled by a vocoder frequently does not. Digital
 * silence between words is a property of synthesis, not of a room.
 */
export async function audioStats(
  path: string,
  seconds = 30,
): Promise<{
  noiseFloorDb: number | null;
  flatness: number | null;
  dcOffset: number | null;
  peakDb: number | null;
  zeroCrossingsRate: number | null;
}> {
  try {
    const { stderr } = await run(
      "ffmpeg",
      [
        "-v", "info", "-hide_banner", "-nostdin",
        "-protocol_whitelist", "file",
        "-t", String(seconds),
        "-i", path,
        "-af", "astats=metadata=1:reset=0",
        "-vn", "-sn", "-dn", "-f", "null", "-",
      ],
      { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER },
    );
    const num = (label: string): number | null => {
      const m = new RegExp(`${label}:\\s*(-?(?:inf|[\\d.]+))`, "i").exec(stderr);
      const v = m?.[1];
      if (v === undefined) return null;
      if (/^-?inf$/i.test(v)) return v.startsWith("-") ? -Infinity : Infinity;
      const n = Number(v);
      return Number.isNaN(n) ? null : n;
    };
    return {
      noiseFloorDb: num("Noise floor dB"),
      flatness: num("Flat factor"),
      dcOffset: num("DC offset"),
      peakDb: num("Peak level dB"),
      zeroCrossingsRate: num("Zero crossings rate"),
    };
  } catch {
    return { noiseFloorDb: null, flatness: null, dcOffset: null, peakDb: null, zeroCrossingsRate: null };
  }
}

/** Whether ffmpeg and ffprobe are actually on this machine. Checked, not assumed. */
export async function mediaToolsAvailable(): Promise<boolean> {
  try {
    await run("ffprobe", ["-version"], { timeout: 5_000, maxBuffer: 1024 * 256 });
    await run("ffmpeg", ["-version"], { timeout: 5_000, maxBuffer: 1024 * 256 });
    return true;
  } catch {
    return false;
  }
}
