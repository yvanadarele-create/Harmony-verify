import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { verifyAudio, verifyStatement, verifyVideo } from "../src/adam/verify.ts";
import { readAudio } from "../src/adam/detectors/audio.ts";
import { assessSource, keyTerms, readStatement } from "../src/adam/detectors/statement.ts";
import { fetchSource, isFetchable, publishedDate, visibleText } from "../src/adam/parse/source.ts";
import { mediaToolsAvailable } from "../src/adam/parse/media.ts";

const run = promisify(execFile);

/**
 * Video and audio are checked against files this suite generates with
 * ffmpeg, so the assertions are about real decoded media rather than a
 * fixture somebody once described. The generated files are deterministic:
 * the same command produces the same measurements every run.
 */
let dir = "";
let hasTools = false;

before(async () => {
  hasTools = await mediaToolsAvailable();
  if (!hasTools) return;
  dir = await mkdtemp(join(tmpdir(), "adam-test-"));
  const make = (args: string[]) => run("ffmpeg", ["-v", "error", "-y", ...args], { timeout: 30_000 });
  await make(["-f", "lavfi", "-i", "testsrc=size=320x240:rate=24", "-t", "2", "-c:v", "libx264",
              "-pix_fmt", "yuv420p", join(dir, "silent.mp4")]);
  await make(["-f", "lavfi", "-i", "testsrc=size=320x240:rate=24", "-t", "2", "-c:v", "libx264",
              "-pix_fmt", "yuv420p", "-metadata", "comment=Generated with OpenAI Sora",
              join(dir, "tagged.mp4")]);
  // A hard 7.5 kHz ceiling, which is what a vocoder leaves behind.
  await make(["-f", "lavfi", "-i", "anoisesrc=d=3:c=pink:r=22050", "-af", "lowpass=f=7500",
              "-ac", "1", "-c:a", "pcm_s16le", join(dir, "bandlimited.wav")]);
  // Full-band noise, which capture hardware produces.
  await make(["-f", "lavfi", "-i", "anoisesrc=d=3:c=white:r=44100", "-ac", "2",
              "-c:a", "pcm_s16le", join(dir, "fullband.wav")]);
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("video verification", () => {
  test("ffmpeg is available, or these tests are meaningless", () => {
    assert.ok(hasTools, "ffprobe/ffmpeg missing: video and audio verification cannot run on this machine");
  });

  test("a container naming a generator is evidence of generation", async () => {
    const r = await verifyVideo(await readFile(join(dir, "tagged.mp4")), "mp4");
    assert.equal(r.outcome, "evidence-of-generation");
    const named = r.signals.find((s) => s.code === "video.generator.declared");
    assert.ok(named, "the declared generator was not reported");
    assert.match(named.summary, /Sora/);
    assert.equal(named.direction, "toward");
    // Metadata is editable, so this must never be conclusive.
    assert.notEqual(named.strength, "conclusive");
  });

  test("a silent clip is an indicator, never a verdict on its own", async () => {
    const r = await verifyVideo(await readFile(join(dir, "silent.mp4")), "mp4");
    const noAudio = r.signals.find((s) => s.code === "video.no-audio-track");
    assert.ok(noAudio);
    assert.equal(noAudio.strength, "weak");
    assert.notEqual(r.outcome, "evidence-of-generation");
    // The confounders have to be stated, or the signal reads as proof.
    assert.match(noAudio.summary, /screen recording|muted|stripped/i);
  });

  test("every video result says a frame classifier did not run", async () => {
    const r = await verifyVideo(await readFile(join(dir, "silent.mp4")), "mp4");
    assert.ok(
      r.notChecked.some((n) => /frame classifier|pixel-level/i.test(`${n.check} ${n.reason}`)),
      "a reader could think a pixel model ran",
    );
  });

  test("a file that is not video returns insufficient evidence, not a guess", async () => {
    const r = await verifyVideo(new TextEncoder().encode("this is not a video"), "mp4");
    assert.equal(r.outcome, "insufficient-evidence");
    assert.equal(r.confidence.level, "none");
    assert.deepEqual(r.signals, []);
  });
});

describe("audio verification", () => {
  test("a hard spectral ceiling is found and reported with its confounder", async () => {
    const r = await verifyAudio(await readFile(join(dir, "bandlimited.wav")), "wav");
    const ceiling = r.signals.find((s) => s.code === "audio.spectral-ceiling");
    assert.ok(ceiling, "the spectral ceiling was not detected on a band-limited file");
    assert.equal(ceiling.strength, "weak");
    // A lossy codec produces the same shape. Saying so is the difference
    // between a signal and an accusation.
    assert.match(ceiling.summary, /lossy codec|messaging app/i);
  });

  test("full-band audio does not trip the ceiling", async () => {
    const r = await verifyAudio(await readFile(join(dir, "fullband.wav")), "wav");
    assert.equal(
      r.signals.find((s) => s.code === "audio.spectral-ceiling"),
      undefined,
      "full-band noise was reported as band-limited; the threshold is wrong",
    );
    assert.ok(r.signals.some((s) => s.code === "audio.full-spectrum"));
    assert.equal(r.outcome, "no-indicators-found");
  });

  test("finding nothing never yields high confidence", async () => {
    const r = await verifyAudio(await readFile(join(dir, "fullband.wav")), "wav");
    assert.ok(["low", "none"].includes(r.confidence.level), `confidence was ${r.confidence.level}`);
  });

  test("Adam refuses to identify a speaker, and says so every time", async () => {
    const r = await verifyAudio(await readFile(join(dir, "fullband.wav")), "wav");
    assert.ok(
      r.notChecked.some((n) => /speaker identity/i.test(n.check)),
      "no result said that speaker identification was not attempted",
    );
    assert.ok(r.limits.some((l) => /whose voice/i.test(l)));
    const text = JSON.stringify(r).toLowerCase();
    assert.ok(!/this voice belongs to|identified as|the speaker is /.test(text));
  });

  test("digital silence is reported, and -inf parses", () => {
    // The first version matched only digits, so ffmpeg's "-inf" fell through
    // as "not reported" and the signal never fired on a file full of silence.
    const probe = { ok: true, reason: null, format: {}, streams: [
      { index: 0, codec_type: "audio", codec_name: "pcm_s16le", sample_rate: "44100", channels: 1 },
    ] } as never;
    const r = readAudio(probe, {
      fullBandMeanDb: -20, highBandMeanDb: -22, highBandCutoffHz: 10_000,
      noiseFloorDb: -Infinity, dcOffset: 0, peakDb: -3,
    });
    assert.ok(r.signals.some((s) => s.code === "audio.digital-silence"));
  });
});

describe("statement verification", () => {
  let server: Server;
  let base = "";

  before(async () => {
    server = createServer((req, res) => {
      if (req.url === "/good") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(`<html><head><title>Rainfall</title>
          <meta name="author" content="A Meteorologist">
          <meta property="og:site_name" content="The Weather Review">
          <meta property="article:published_time" content="2024-06-01T10:00:00Z">
          </head><body><p>Annual rainfall reached 1240 millimetres during 2024, the highest recorded since 1891.</p></body></html>`);
      }
      if (req.url === "/unrelated") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(`<html><head><title>Bicycles</title>
          <meta name="author" content="A Mechanic">
          <meta property="og:site_name" content="Cycling Monthly">
          <meta property="article:published_time" content="2025-02-11T09:00:00Z">
          </head><body><p>Derailleur cable tension is adjusted with the chain on the smallest sprocket.</p></body></html>`);
      }
      if (req.url === "/anonymous") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end("<html><head><title>Notes</title></head><body><p>Annual rainfall reached 1240 millimetres during 2024.</p></body></html>");
      }
      res.writeHead(404, { "content-type": "text/html" });
      res.end("<h1>Not found</h1>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => { await new Promise<void>((r) => server.close(() => r())); });

  const CLAIM = "Annual rainfall reached 1240 millimetres during 2024, the highest since 1891.";
  // allowPrivateHosts exists for exactly this: the fixture server is on
  // loopback and the fetcher refuses loopback in production.
  const get = (path: string) => fetchSource(`${base}${path}`, { allowPrivateHosts: true });

  test("a source that does not discuss the claim makes it misleading", async () => {
    const r = readStatement(CLAIM, `${base}/unrelated`, await get("/unrelated"));
    assert.equal(r.verdict, "misleading");
    assert.ok(r.signals.some((s) => s.code === "statement.source.off-topic"));
  });

  test("a well-attributed on-topic source is still only unverified", async () => {
    // The page supporting the claim is a semantic judgement nothing here
    // makes. Reaching "supported" without an entailment step would be the
    // product's central lie.
    const r = readStatement(CLAIM, `${base}/good`, await get("/good"));
    assert.equal(r.verdict, "unverified");
    assert.equal(r.assessment.authority, "identifiable");
    assert.ok(r.notChecked.some((n) => /entails/i.test(n.check)));
  });

  test("a weak source cannot lift a claim, which is the rule this file exists for", async () => {
    const r = readStatement(CLAIM, `${base}/anonymous`, await get("/anonymous"));
    assert.equal(r.assessment.authority, "none");
    assert.notEqual(r.verdict, "supported");
    assert.ok(r.signals.some((s) => /no author/i.test(s.summary)));
  });

  test("a 404 source is unverified, never contradicted", async () => {
    const fetched = await get("/missing");
    const r = readStatement(CLAIM, `${base}/missing`, fetched);
    // The absence of a page is not evidence the claim is false.
    assert.equal(r.verdict, "unverified");
    const dead = r.signals.find((s) => s.code === "statement.source.unreachable");
    assert.ok(dead);
    assert.equal(dead.strength, "strong");
  });

  test("no source given is reported as such, not as an unreadable source", async () => {
    const r = await verifyStatement(CLAIM, null);
    assert.equal(r.verdict, "unverified");
    assert.equal(r.confidence.level, "none");
    assert.match(r.summary, /No source was given/i);
  });

  test("the verdict vocabulary is exactly the four promised", async () => {
    const r = await verifyStatement(CLAIM, null);
    assert.ok(["supported", "contradicted", "misleading", "unverified"].includes(r.verdict));
  });
});

describe("source fetching refuses what it must", () => {
  test("private and loopback addresses are refused", async () => {
    for (const url of [
      "http://127.0.0.1/", "http://10.0.0.5/", "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data/", "http://[::1]/",
    ]) {
      const r = await isFetchable(url);
      assert.equal(r.ok, false, `${url} was allowed; this is a request-forgery hole`);
    }
  });

  test("non-http schemes are refused", async () => {
    for (const url of ["file:///etc/passwd", "ftp://example.com/x", "gopher://example.com/"]) {
      assert.equal((await isFetchable(url)).ok, false, `${url} was allowed`);
    }
  });

  test("nothing in src/ passes allowPrivateHosts", async () => {
    // The seam is a parameter precisely so this check can exist.
    const { readdir, readFile: rf } = await import("node:fs/promises");
    const root = new URL("../src/", import.meta.url);
    const walk = async (d: URL): Promise<string[]> => {
      const out: string[] = [];
      for (const e of await readdir(d, { withFileTypes: true })) {
        const next = new URL(`${e.name}${e.isDirectory() ? "/" : ""}`, d);
        if (e.isDirectory()) out.push(...(await walk(next)));
        else if (e.name.endsWith(".ts")) out.push(await rf(next, "utf8"));
      }
      return out;
    };
    const files = await walk(root);
    const offenders = files.filter(
      (f) => f.includes("allowPrivateHosts") && !f.includes("export interface FetchOptions"),
    );
    assert.equal(offenders.length, 0, "production code passes allowPrivateHosts");
  });
});

describe("html reading", () => {
  test("script and style content is not treated as visible text", () => {
    const text = visibleText("<p>real</p><script>var hidden = 1;</script><style>.x{color:red}</style>");
    assert.match(text, /real/);
    assert.ok(!text.includes("hidden"));
    assert.ok(!text.includes("color:red"));
  });

  test("publication dates are read from the places pages put them", () => {
    assert.equal(
      publishedDate('<meta property="article:published_time" content="2024-06-01T10:00:00Z">'),
      new Date("2024-06-01T10:00:00Z").toISOString(),
    );
    assert.equal(publishedDate('{"datePublished":"2023-01-15"}')?.slice(0, 10), "2023-01-15");
    assert.equal(publishedDate("<p>no date here</p>"), null);
  });

  test("key terms drop the words every claim shares", () => {
    const terms = keyTerms("The rainfall in the region was the highest that it has been since 1891.");
    assert.ok(terms.includes("rainfall"));
    assert.ok(terms.includes("1891"));
    assert.ok(!terms.includes("the"));
    assert.ok(!terms.includes("has"));
  });

  test("an unreachable source assesses as unreachable with no authority", () => {
    const a = assessSource({
      ok: false, reason: "nope", finalUrl: null, status: null, redirects: 0,
      title: null, publishedIso: null, author: null, siteName: null, text: "",
    });
    assert.equal(a.reachable, false);
    assert.equal(a.authority, "none");
  });
});
