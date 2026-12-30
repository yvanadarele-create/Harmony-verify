# Harmony Verify — product reality audit

**14 December 2026.** Every figure below was measured on this machine or read
out of the code. Nothing is estimated, and nothing is taken from the website or
the documentation, both of which have been wrong about this product before.

How to reproduce the measurements:

```bash
bash apps/api/bench/fixtures.sh /tmp/corpus
node --experimental-strip-types apps/api/bench/accuracy.mjs /tmp/corpus
```

---

## The one-sentence finding

**Adam detects declarations, not generation.** Every file it correctly called
generated had told it so in its own metadata. Every file it missed was one
whose metadata had been stripped — which is what social platforms do to every
image and video they serve.

That is a real product with a real, narrow use. It is not what "AI content
detection" means to most people who would buy it, and the gap between those two
things is the thing to manage.

---

## 1. What each modality actually does

### Image — `detectors/provenance.ts`, `parse/containers.ts`

**Processing.** The bytes are parsed as a JPEG, PNG or WebP container. Segments
and chunks are walked, `IDAT`/`VP8`/`VP8L` (compressed pixels) are skipped, and
the readable text of the remainder is searched for markers.

**Libraries.** None. A hand-written container parser, ~263 lines. No image
decoding happens at all — the pixels are never read.

**Models.** None.

**Genuinely detected.**

| Signal | Strength | What it means |
|---|---|---|
| `iptc.trained-algorithmic-media` | **conclusive** | The file declares itself generated, using the IPTC term that OpenAI, Adobe and Google write |
| `iptc.composite-synthetic` | conclusive | Declares part of it was generated |
| `c2pa.manifest-present` | strong | A C2PA provenance manifest is attached |
| `software.generator` | strong | Metadata names Midjourney, Stable Diffusion, DALL·E, Firefly, Imagen, FLUX.1, InvokeAI, NovelAI, ComfyUI, AUTOMATIC1111 |
| `software.editor` | weak | Names Photoshop, GIMP, Affinity, Pixelmator |
| `exif.present` / `exif.absent` | weak / informational | Camera metadata present or not |

**Not available.** No pixel analysis of any kind: no error-level analysis, no
noise residual, no JPEG quantisation-table fingerprinting, no CFA
demosaicing-trace check, no trained classifier. C2PA signatures are **not
verified** — presence is reported, validity is not, because that needs the C2PA
trust list and it is not integrated.

**Honest advertising.** *"Reads what an image declares about its own origin:
generator metadata, C2PA manifests and camera EXIF. Does not analyse pixels, so
a screenshot or a re-saved image carries nothing for it to find."*

---

### Video — `detectors/video.ts`

**Processing.** The bytes are written to a `mkdtemp` directory, probed with
`ffprobe -print_format json -show_format -show_streams`, and the result is
read. If an audio track exists it is measured through the audio path.

**Libraries.** `ffprobe` and `ffmpeg` 6.1.1, via `execFile` with an argument
array — no shell, 20 s timeout, 8 MB output cap, `-protocol_whitelist file`.

**Models.** None.

**Genuinely detected.**

| Signal | Strength | What it means |
|---|---|---|
| `video.generator.declared` | strong | Metadata names Sora, Runway, Pika, Kling, Luma, Veo, Haiper, Hailuo, MiniMax, Dreamina, Stable Video, AnimateDiff, HeyGen, Synthesia, D-ID, Wav2Lip, DeepFaceLab, FaceSwap, Roop |
| `video.c2pa.present` | strong | A Content Credentials marker is visible |
| `video.no-audio-track` | weak | Silent — generators do this, so do screen recordings and platform strips |
| `video.short-canonical-size` | weak | ≤12 s at a size generators favour |
| `video.frame-count-mismatch` | weak | Declared frames differ from duration × rate by >8% |
| `video.multiple-video-streams` | weak | More than one video stream |

**Not available.** No frame is ever decoded. No temporal analysis, no optical
flow, no face tracking, no audio-video synchronisation check, no frame
classifier. This is a **deliberate choice**, documented in the file: published
deepfake classifiers lose most of their accuracy on re-encoded social video,
and return a number nobody can audit.

**One thing worth knowing.** Video analysis cost is **flat regardless of
duration** — a 5-minute clip took 779 ms against 683 ms for a 30-second one,
because ffprobe reads the container header and the audio analysis is capped at
30 seconds. There is no compute reason to charge more for longer video.

**Honest advertising.** *"Reads a video's container and streams: declared
generators, provenance markers, missing audio, structural inconsistencies. Does
not look at the picture."*

---

### Audio — `detectors/audio.ts`

**Processing.** Three ffmpeg passes: `volumedetect` across the full band,
`volumedetect` behind `highpass=f=10000`, and `astats`. The detector itself is
a pure function of those numbers.

**Libraries.** `ffmpeg` filters `volumedetect` and `astats`. No DSP code of our
own, no FFT library.

**Models.** None.

**Genuinely detected.**

| Signal | Strength | Threshold |
|---|---|---|
| `audio.generator.declared` | strong | ElevenLabs, Play.ht, Resemble, Murf, WellSaid, Respeecher, Coqui, Tortoise, Bark, XTTS, Piper, Azure, Polly, Suno, Udio, MusicGen |
| `audio.spectral-ceiling` | weak | Full-band minus above-10 kHz ≥ **25 dB** |
| `audio.digital-silence` | weak | Noise floor reads `-inf` |
| `audio.synthesis-shaped-container` | weak | Mono at 16000, 22050 or 24000 Hz |
| `audio.dc-offset` | weak | \|DC offset\| > 0.01 |

The 25 dB threshold is **measured, not chosen**: fixtures read 2.6 dB for
full-band noise and 37.1 dB for a hard 7.5 kHz limit, and the threshold sits
between them, nearer the quiet end.

**Not available.** No trained anti-spoofing model. No speaker identification —
refused by design, stated on every result. No splice detection, no room-acoustic
consistency, no transcription.

**The confounder is real and the benchmark proves it.** A genuine pink-noise
recording passed through a 32 kbps MP3 came back `possible-indicators` with
`audio.spectral-ceiling` — a lossy codec produces the same ceiling a vocoder
does. The code warns about this in a comment; the benchmark now demonstrates it.

**Honest advertising.** *"Measures the spectrum and container of an audio file
for the fingerprints of synthesis. Every measurement is reproducible with
ffmpeg. Does not identify speakers, and cannot distinguish a synthesised voice
from a genuine one that has been through a lossy codec."*

---

### Statement — `detectors/statement.ts`, `parse/source.ts`

**Processing.** The cited URL is fetched (12 s timeout, 2 MB cap, 3 redirects,
every hop re-checked against a private-address blocklist), visible text is
extracted, a publication date and author are looked for, and the claim's
distinctive terms are counted against the page.

**Libraries.** `fetch`. No HTML parser, no NLP library, no model.

**Genuinely detected.** Whether the source resolves; its HTTP status; its
publication date and age; whether an author or publication is named; what
fraction of the claim's distinctive terms appear on the page; how many
redirects were followed.

**Not available — and this is the important one.** Whether the source
**supports** the claim. That is semantic entailment, it needs a language model,
and no model is connected. There is also no search: Adam cannot look for
corroborating or contradicting sources.

**The verdict gate is the honest consequence.**

```ts
const verdict: StatementVerdict = coverage < 0.3 ? "misleading" : "unverified";
```

`supported` and `contradicted` are **structurally unreachable**. No input of any
kind can produce either, because nothing in the pipeline establishes anything
about a claim's truth. Two of the four advertised verdicts cannot occur.

**Honest advertising.** *"Checks the source a claim cites: whether it exists,
when it was published, whether anyone is accountable for it, and whether it
discusses the subject at all. It does not read the page for meaning, so it
cannot tell you whether the source supports the claim."*

---

## 2. Two contradictory self-descriptions in the same API

The capabilities endpoint serves **both** of these, and they disagree:

| | `MODALITY_STATUS` (verify.ts) | `FRAMEWORKS` (framework/) |
|---|---|---|
| image | supported: **true** | 2 of 7 implemented, 1 partial — **45%** of weight |
| video | supported: **true** | **0 of 8** implemented — 0% of weight |
| audio | supported: **true** | **0 of 9** implemented — 0% of weight |
| statement | supported: **true** | **0 of 10** implemented — 0% of weight |

Both are defensible readings — `supported: true` means "the endpoint accepts
this and returns a real answer", while the framework scores the implementation
against a full verification rubric. But the framework catalogue has also
**drifted**: it marks audio `technical-properties` (container parsing) and
statement `source-provenance` (source retrieval) as not-built, and both are
built and running.

A customer reading the capabilities endpoint cannot tell which number to
believe. This needs resolving before anyone integrates against it.

---

## 3. Accuracy benchmark — measured, not claimed

Twelve controlled fixtures, each isolating one property. **This corpus contains
no real generated media.** The numbers describe the detector against the
properties it was built to find; they are not real-world accuracy and must
never be published as such.

```
called generated when it was      : 4   true positives
called generated when it was not  : 0   FALSE POSITIVES
did not call it when it was       : 3   false negatives
did not call it when it was not   : 5   true negatives
reached no conclusion either way  : 6 of 12
```

**Zero false positives.** For a verification product this is the right failure
mode — Adam never accuses a genuine file.

**All four true positives were declarations.** All three false negatives were
files with the metadata stripped. That is the finding in one line.

**Half of everything is inconclusive.** 6 of 12 came back
`possible-indicators` or `insufficient-evidence`. A customer should expect "we
cannot tell you" about as often as an answer.

---

## 4. API integration — what an external developer would actually meet

**Works:**

| | Evidence |
|---|---|
| Key generation | `hv_live_<16 hex>_<43 char base64url>`, 32 bytes of `randomBytes` |
| Key storage | SHA-256 hash only; the secret is returned once and never stored |
| Validation | Prefix locates the row; authentication is `timingSafeEqual` on the full hash |
| Authorization | Permission checks per route; PostgreSQL row-level security per org |
| Error handling | Typed errors, stable codes, a `requestId` on every failure |
| Response shape | One `{data}` / `{error}` envelope throughout |
| Idempotency | `Idempotency-Key` header, unique per org, replays return 200 |
| Audit trail | Every submission writes an audit row with the digest, never the file |
| Content erasure | `erase_adam_verification_content` keeps outcome and price, drops content |

**Integration, end to end:**

```bash
# 1. Create a key (session-authenticated, once)
curl -X POST https://api/v1/api-keys -b "$COOKIE" \
     -H 'content-type: application/json' -d '{"name":"production"}'
# → {"data":{"secret":"hv_live_a1b2…","notice":"This is the only time the key is shown."}}

# 2. Verify a file — raw bytes, not multipart
curl -X POST https://api/v1/adam/verifications \
     -H "authorization: Bearer $KEY" \
     -H "content-type: video/mp4" \
     -H "idempotency-key: order-7781-attempt-1" \
     --data-binary @clip.mp4

# 3. Verify a statement
curl -X POST https://api/v1/adam/statements \
     -H "authorization: Bearer $KEY" -H 'content-type: application/json' \
     -d '{"statement":"...","sourceUrl":"https://..."}'
```

**Gaps a developer would hit:**

1. **No webhooks.** Nothing in `src/` mentions them. Everything is synchronous.
2. **No async jobs for Adam.** The detector runs inline in the request. A slow
   video holds the connection for ~0.7 s today, but the ffprobe timeout is 20 s,
   so a pathological file holds it for 20.
3. **25 MB upload cap** — roughly 60–90 seconds of 720p. A 5-minute 720p clip is
   98 MB and would be rejected with 413.
4. **Rate limit is in-memory and per-instance.** 30 requests / 60 s by default,
   keyed per organisation. On more than one instance it becomes per-instance.
   The code says this is deliberate; it is a brake on abuse, not an allowance.
5. **No published OpenAPI spec.** `docs/api.md` is prose.
6. **Usage tracking exists but is not enforcement.** `adamUsage()` aggregates
   counts and a `wouldHaveCostCents` figure. Nothing meters, caps or bills.

---

## 5. What a verification actually costs

Measured on this machine: 20 runs each, CPU including the ffmpeg children.

| Modality | Wall per call | CPU per call | Railway cost per call |
|---|---|---|---|
| Image (12 MP JPEG) | < 1 ms | < 1 ms | **< $0.0000001** |
| Statement (no source) | < 1 ms | < 1 ms | **< $0.0000001** |
| Statement (with fetch) | up to 12 s, network-bound | ~0 | **< $0.000003** |
| Audio (60 s WAV) | 418 ms | 621 ms | **$0.0000048** |
| Video (30 s 720p) | 709 ms | 1026 ms | **$0.0000079** |

At Railway's published rates — $20/vCPU-month, $10/GB-month, $0.05/GB egress.

- **Storage: zero.** Uploaded files are never persisted. Only a SHA-256, size,
  media type and dimensions are kept.
- **Egress: negligible.** Responses are a few KB. Ingress is not billed.
- **Baseline: ~$1/month.** The staging project has used **$0.24 in seven days**,
  containers and volumes, for an idle API plus Postgres.

**The conclusion is stark.** The most expensive verification costs less than one
hundredth of a US cent. Ten thousand video checks cost **8 cents** of compute. At
$10/month, compute is not a cost centre — the always-on baseline is, and the
first paying customer covers it several times over.

**A pricing bug.** `ADAM_MULTIMEDIA_PRICE_CENTS` ($20) is configured and
**never used**. `routes/adam.ts:249` hard-codes `priceTier = "basic"` for every
submission, so a video is priced identically to an image. Given the cost
measurements above, this is defensible on the merits — but it is an accident,
not a decision, and the config says something the code does not do.

---

## The four categories

### WORKING — implemented and tested

- Image provenance: IPTC, C2PA presence, generator and editor software, EXIF
- Video container analysis via ffprobe, including the audio track inside
- Audio spectral and container analysis via ffmpeg
- Statement source retrieval, with SSRF containment that refuses private
  addresses on every redirect hop
- API key lifecycle: generation, hashed storage, constant-time validation, revocation
- Row-level security, per-org isolation, audit trail, content erasure
- Idempotency, typed errors, consistent envelopes
- 778 tests pass; typecheck clean

### PARTIALLY WORKING — implemented with limitations

- **Image**: declarations only. A stripped or re-encoded image yields nothing.
- **Video**: container only. No frame is decoded.
- **Audio**: measurable but confounded. A lossy codec reproduces the main signal.
- **Statement**: source assessed, meaning never read.
- **Rate limiting**: real, but in-memory and per-instance.
- **Usage tracking**: counts, but does not meter or enforce.

### NOT IMPLEMENTED — appears in the product but does not exist technically

1. **`supported` and `contradicted` verdicts.** Advertised as two of four. Both
   are unreachable by construction.
2. **Subscription billing.** The pricing page lists $10/$15/$25 plans. The
   payments package prices Harmony Verify cases via Paystack and **is not wired
   to any route**.
3. **Monthly verification allowances.** Named on the pricing page as undecided.
   There is no metering to enforce one if it were decided.
4. **The multimedia price tier.** Configured, never applied.
5. **Webhooks.** Not present.
6. **C2PA signature verification.** Presence reported, validity never checked.
7. **The framework catalogue's accuracy.** Marks built things as not-built.

### RECOMMENDED NEXT STEPS

Ordered by value per unit of effort and cost.

**1 — Reconcile the two capability descriptions.** *Free. Half a day.* The API
contradicts itself about what it can do. Fix before anyone integrates.

**2 — Publish an OpenAPI spec.** *Free. One day.* Generated from the route
definitions so it cannot drift. This is the cheapest thing that makes the API
feel real to a developer evaluating it.

**3 — Connect semantic entailment for statements.** *Needs an API key and
funding.* This is the single highest-value change in the product. It unlocks two
of four verdicts and turns statement checking from "we looked at the source" into
"we read it". Rough cost: a claim plus 2 MB of page text is ~4k input tokens;
at Haiku-class pricing that is well under a cent per verification, which the
$10 plan absorbs comfortably.

**4 — Add C2PA signature verification.** *Free. c2pa-rs is Apache-2.0.* Turns
"a manifest is attached" into "a manifest is attached and valid", which is a
materially stronger claim and needs no model.

**5 — Decide the monthly allowances and build metering.** *Free, 2–3 days.*
Required before a plan can be sold. The usage query already exists.

**6 — Wire Paystack to a subscription route.** *Free to build.* Required before
a plan can be *paid for*.

**7 — Raise the upload cap or add async jobs.** *Low cost.* 25 MB is 60–90
seconds of 720p. If customers bring longer video, this is the wall they hit.

**8 — Pretrained detection models.** *Investigate, do not buy.* Research
published in 2026 benchmarked four open-source audio detectors — Wav2Vec2,
RawNet2, LCNN and AASIST — at **48–63%** on current material, because all four
were trained on ASVspoof 2019, which predates ElevenLabs and the tools people
actually use. On a binary question, 48% is worse than a coin. A commercial
system in the same benchmark reached 71%.

**That is a vendor-published benchmark and should be treated with caution — but
it points the same way the code already went.** Adding a classifier that is
wrong a third of the time, to a product whose current false-positive rate is
zero, would make it worse. If anything is added here it should be C2PA
verification and entailment first, and a classifier only once there is a test
set of real generated media to measure it against.

---

## What this product honestly is today

A **provenance and source-integrity tool**. It reads what files and web pages
declare about themselves, reports it with a locator anyone can re-check, and
says plainly what it did not examine. It has no false positives, no invented
confidence figures, and no dependency on a vendor's unauditable score.

It is not a deepfake detector, and the gap between those two descriptions is
the thing to be careful about in every sentence on the website.
