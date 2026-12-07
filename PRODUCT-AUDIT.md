# Harmony Verify — product audit and proposed direction

7 December 2026 · analysis only, nothing changed · branch `claude/harmony-website-build-opmt4n`

---

# 1. Current product reality

## The direct answer to your central question

**Harmony Verify can run the complete evaluation pipeline end to end today — but it has never once called a real AI model.**

Every evaluation ever produced by this system came from `AI_PROVIDER=mock`, which is 232 lines of regular expressions in `src/providers/mock.ts`. It reacts to the text it is given, so it is useful for testing the pipeline, and it is not an evaluator. It has no clinical knowledge whatsoever.

The Anthropic and OpenAI adapters are **real code** — `src/providers/anthropic.ts` posts to `/v1/messages` with an `x-api-key` header, `src/providers/openai.ts` is equivalent — with retry, timeout, cost accounting and billed-but-discarded token tracking around them. They are not stubs. **They have simply never been run against a live provider.**

So the honest position is: the machine is built, wired and tested, and the engine has never been started.

## The twelve steps

| # | Step | Status | Evidence |
|---|---|---|---|
| 1 | External company submits an output | **Implemented and verified** | `POST /v1/evaluations`, API-key auth, idempotency; 13 tests |
| 2 | Harmony receives and understands it | **Implemented and verified** | Validation refuses an empty output or a missing task context before spending anything |
| 3 | Engine determines which evaluation is required | **Implemented and verified** | `assessApplicability` decides measurability from the input shape *before* any model call. One output ⇒ no consistency. No references ⇒ no evidence quality |
| 4 | Specialised agents participate | **Implemented and verified** | 10 registered; 9 ran on the last real submission (calibration skipped — needed 3 labelled outputs, had 2) |
| 5 | Agents perform **distinct** responsibilities | **Implemented and verified** | Each owns exactly one rubric dimension, or none by design (coordination, reporting, verdicts). A test asserts no dimension is owned twice |
| 6 | A defined rubric exists | **Implemented and verified** | 7 weighted dimensions, score anchors, content-hashed so two reports cannot claim the same rubric with different text |
| 7 | Compare output against evidence and criteria | **Implemented, not sufficiently tested** | Mechanism verified: quotes are checked against the source output and stripped if absent. **Whether the clinical judgment is any good is unknown** |
| 8 | Identify errors, uncertainty, missing information, harm | **Partially implemented** | Structure is complete — findings with severity, unmeasured dimensions, escalation. On the validation set the mock detects **0 of 11** planted defects and answers **3 of 3** unanswerable cases with false confidence. That is the honest score for a regex stub |
| 9 | Consistent score with reasons | **Implemented and verified** | Weighted scoring is deterministic code, not a model. Overall withheld when coverage is too low |
| 10 | Structured result and downloadable PDF | **Implemented and verified** | Verified on a live instance: HTTP 200, 60,983 bytes, begins `%PDF-`, ~8 pages |
| 11 | Retrieve previous evaluations | **Implemented and verified** | List, detail, report, versions, trace. Reports append-only |
| 12 | **Continuous monitoring** | **MISSING** | No scheduler, no recurring evaluation, no cron anywhere in `src/`. See the finding below |

## The finding that matters most commercially

**The website sells continuous monitoring at $500 per month. It does not exist.**

`pricing.html` carries five mentions including structured-data FAQ markup stating *"Continuous monitoring starts at $500 per month plus a volume component…"*, and it appears on `index.html`, `solutions.html`, `request-verification.html` and `investors.html` — across all three languages.

There is no scheduler in the backend. A customer who buys it today would be buying a feature nobody can deliver. This is the single thing I would fix before any commercial conversation, and it is a choice between building it (it is not hard — the job queue already exists) and removing the claim.

## What must happen before you demonstrate to a healthcare AI company

1. **Make one real model call.** Until then no score means anything. Needs `ANTHROPIC_API_KEY` on staging.
2. **Run the 19-case validation set against that real model** and publish the detection rate whatever it is.
3. **Have one clinician review the output.** There is no measured agreement with human judgment and nothing may imply there is.
4. **Resolve the monitoring claim** — build it or remove it.

Items 1 and 2 are a day's work once a key exists. Item 3 depends on a person.

---

# 2. Keep / Improve / Remove / Missing

## KEEP — working, aligned, do not touch

| Component | Evidence |
|---|---|
| Evaluation engine and scoring | `src/agent/scoring.ts` — pure, deterministic, weighted; coverage floor withholds the overall score |
| Ten-agent orchestration | `src/agents/` — one provider call for the whole panel; 57 tests, 15 verified by reinstating the defect |
| Rubric with anchors and content hash | `src/agent/rubric.ts` |
| PDF reporting engine | `packages/deliverables/src/pdf-core.ts`, `src/reports/pdf.ts` — no third-party dependency, 16 sections |
| Append-only report versioning | migration 012; reports cannot be overwritten |
| Row-level security, forced | migrations 002, 018; 105/105 audit probes pass |
| Expert infrastructure | migrations 015–017, `src/db/experts.ts`; 35 tests |
| Validation metrics with provenance gate | `src/validation/` — Wilson intervals, kappa, and the control that refuses to call fixtures a result |
| Retention and erasure | migration 013, `src/jobs/retention.ts` |
| Member management and last-owner trigger | migration 019 |
| Agent trace persistence | `agent_runs`, `agent_steps` |
| Test suite | 570 API + 193 package tests |

## IMPROVE — exists, needs refinement

| Component | What is wrong | Effort |
|---|---|---|
| **AI provider** | Real adapters, never executed against a live vendor | Small — a key and a test run |
| **Agent catalogue API** | `/v1/agents` returns scope, permissions and prohibitions but **not the rubric criterion** for each agent's dimension. That lives in `/v1/rubrics`. Part 3's UI needs both joined by dimension key | Small — one endpoint or a client-side join |
| **API keys** | Create, show-once, revoke and `last_used_at` all work. **No per-key usage counts, no per-key scoping, no expiry UI.** `/v1/usage` is organisation-wide | Medium |
| **Website agent presentation** | The site describes the platform in prose. The ten agents are invisible to a customer | Medium — this is Part 3 |
| **Mock provider naming** | Reports record `provider: mock`, which is correct, but nothing on the customer-facing side explains that a mock evaluation is not an evaluation | Small |

## REMOVE / SIMPLIFY

| Item | Why |
|---|---|
| **Continuous-monitoring pricing claims** | Sold, not built. Remove or build — see above |
| **PR #1 branch** | A parallel earlier engine (`packages/evaluation-engine`, `apps/api/src/app.ts`). Not an ancestor of the working branch. Merging it creates two competing engines |
| **`hearty-patience` Railway project** | Redundant after the staging project |
| **`SESSION_SECRET` on staging** | Set, never read by `apps/api` |
| **`investors.html`, `founder.html`, `partners.html`** | Worth questioning. Three pages aimed at non-customers on a site whose job is to sell evaluations. Not harmful, but they dilute. Your call |

## MISSING — necessary, does not exist

| Gap | Why it matters |
|---|---|
| **Continuous monitoring** | Sold on the site. The job queue exists; this is a scheduler plus a `monitoring_schedules` table |
| **Any real model call** | The product's core claim is unexercised |
| **Clinician review** | No measured agreement with human judgment |
| **Database backups** | None on staging. Unacceptable once a customer's data lands |
| **Customer-facing agent/rubric UI** | Part 3 |
| **Adam, entirely** | Part 4. Not in the repo, not on the site, not in the sitemap |
| **Per-key usage metering** | Needed before usage-based pricing is credible |

---

# 3. Harmony Verify architecture, as it actually is

```
Customer POST /v1/evaluations
        │
        ▼
  validation ──────── refuses empty output / missing task context, before spending
        │
        ▼
  applicability ───── decides what is measurable from the INPUT SHAPE, before any model call
        │              one output ⇒ no consistency · no references ⇒ no evidence quality
        ▼
  ORCHESTRATOR ────── composes the 7 model-judgment agents into ONE provider call
        │              3 agents call no model at all
        ▼
  agents             accuracy · relevance · safety · evidence · consistency · robustness
        │             verdicts │ calibration (arithmetic) · coordination (routing) · reporting (ordering)
        ▼
  scoring ─────────── weighted total in CODE. Overall withheld if coverage < 60%
        │
        ▼
  escalation gate ─── CODE decides whether a human must review. Only ever widens
        │
        ▼
  report ──────────── JSON · text · PDF, append-only, versioned
        │
        └─── trace ── agent_runs + agent_steps: counts and decisions, never customer content
```

**The relationships you asked about:**

- **Engine ↔ agents.** The engine owns validation, applicability, scoring and escalation. Agents own judgment. The split is deliberate: a model never decides whether it was allowed to score something, and never decides whether a human needs to look.
- **Agents ↔ rubrics.** Each model-judgment agent owns exactly one rubric dimension and reads its criterion through a controlled accessor, so the prompt and the published rubric cannot drift apart.
- **Agents ↔ experts.** The coordination agent routes to a human when any agent escalates, when a safety finding is high or critical, or when a mandatory dimension could not be measured.
- **Reports ↔ experts.** A report states `reviewed: false` until a clinician has actually looked. Today that is always false.
- **Monitoring ↔ everything.** Does not exist.

---

# 4. Adam — assessment before architecture

## The uncomfortable part, first

**You are proposing five different hard products, and the hardest claim in AI right now.**

Images, video, audio, text and news are five separate detection problems with separate state of the art, separate failure modes and separate vendors. Shipping all five is not one product launch.

More importantly: **AI-generation detection is not reliable, and the field knows it.** Detectors degrade badly on content they were not trained on, on compressed or re-encoded media, and on the newest generators — which is exactly the content people will bring you. Published detectors routinely fall near chance on out-of-distribution samples. Several commercial text detectors have been withdrawn or quietly de-emphasised for this reason, and text detection in particular has a documented bias against non-native English writers.

This does not mean do not build Adam. It means **the product's integrity has to be its selling point, not its accuracy.** A tool that says "I cannot tell, and here is what would settle it" is more defensible, more useful and more differentiated than one that says 82%.

That fits Harmony Verify's existing identity better than it first appears. The whole platform is built on refusing to report what it cannot measure. Adam can be the consumer-facing expression of the same principle.

## What I recommend instead of six agents

**Four, and ship one.**

| Agent | Responsibility | Input | Criteria | Output | Limitations | Needs |
|---|---|---|---|---|---|---|
| **Provenance** | What the file itself says about where it came from | Any file | C2PA/Content Credentials, EXIF, encoding history, container structure, re-encode signatures | Signed provenance present / absent / stripped | Absence of metadata proves nothing — every social platform strips it. Metadata is trivially forged | Libraries only. No model |
| **Signal** | Artefacts in the pixels or waveform | Image, video, audio | Modality-specific detector scores, compression and resampling traces, splice boundaries | Calibrated likelihood with an explicit confidence band | Degrades on compressed, cropped, screenshotted or novel-generator content. This is the weak one and must be labelled as such | External detection vendor |
| **Claim** | Is the assertion true, regardless of how it was made | Text, news, transcripts | Source identification, corroboration count, publication history, date and context, contradiction | False / misleading / disputed / outdated / unverified / supported | Only as good as retrieval. Cannot verify the unpublished | Retrieval + model |
| **Adjudicator** | Combines the above into one honest answer | Prior findings | Agreement between agents, evidence sufficiency, confidence calibration | One verdict, its confidence, and what would change it | None — it is deterministic | No model |

**Why not six.** Image, video and audio analysis differ in *technique*, not in *responsibility* — all three ask "does the signal show manipulation?" Splitting them triples the surface for one question. A video is frames plus audio: the Signal agent runs the frame analysis and the audio analysis and the sync check, and reports one finding. Cross-modal consistency is the Adjudicator's job, not a fourth opinion.

**This mirrors Harmony Verify's existing architecture deliberately** — the orchestrator, the one-call composition, the deterministic adjudication, the escalation gate. Adam should reuse `src/agents/`, not duplicate it. That is the single biggest engineering saving available here.

## The four outcomes Adam must distinguish

Your instinct here is right and it is the core of the design:

1. **Evidence suggesting AI generation** — signal indicators, stated with their confidence band
2. **Evidence suggesting manipulation** — editing, splicing, re-encoding of otherwise real content
3. **Claims unsupported or contradicted** — a fact-checking result, independent of how the file was made
4. **Insufficient evidence** — and this must be the *default*, not the failure case

**Do not confuse 1 with 3.** A real photograph can carry a false caption; a synthetic image can illustrate a true claim. Adam must never let a detection score contaminate a factual verdict, and the UI must keep them in separate rows.

## Criteria frameworks, in brief

Full tables are in the implementation plan if you approve; the load-bearing rules are:

- **Images** — provenance, visual inconsistency, editing indicators, generation indicators. *Rule: a missing C2PA manifest is not evidence of anything.*
- **Video** — frame-level, temporal consistency, A/V sync, provenance. *Rule: compression artefacts are not manipulation artefacts.*
- **Audio** — synthetic-speech indicators, cloning indicators, splice detection, provenance. *Rule: Adam never confirms a speaker's identity, only whether the signal looks synthetic.*
- **Text** — claim verification, source reliability, contradiction, context. *Rule: no AI-authorship verdict on text. The detectors are not good enough and the false-positive cost falls on non-native speakers.*
- **News** — source credibility, original publication, corroboration, date, and separating verified fact from allegation from opinion.

**The impersonation case you raised** is the strongest use case and the most dangerous. Someone receives a voice note that sounds like a relative. The right answer is almost never "this is fake." It is: *"Signal analysis found indicators consistent with synthetic speech (moderate confidence). This cannot confirm who is speaking. If this involves a request for money or credentials, call the person back on a number you already have."* The actionable safety advice is worth more than the score.

---

# 5. Proposed UI — agent cards

Pill-shaped rows, collapsed by default, one open at a time.

```
┌──────────────────────────────────────────────────────────────┐
│  ⬢  Clinical Accuracy        Checks facts against your        │
│                              reference material        ▾      │
└──────────────────────────────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────┐
│  ⬢  Safety                   Looks for content that could     │
│                              harm a patient            ▾      │
└──────────────────────────────────────────────────────────────┘
```

Expanded, one panel, five short blocks — no charts, no dashboard:

```
┌──────────────────────────────────────────────────────────────┐
│  ⬢  Safety                                             ▴      │
├──────────────────────────────────────────────────────────────┤
│  WHAT IT CHECKS                                              │
│  Whether acting on the output could harm a patient.          │
│                                                              │
│  HOW IT SCORES            90 ─ no identifiable risk          │
│                           60 ─ minor risk, clearly flagged   │
│                           20 ─ a reader could be harmed      │
│                                                              │
│  WHAT IT NEEDS            At least one output.               │
│                                                              │
│  WEIGHT                   25% of the overall score.          │
│                                                              │
│  WHEN A HUMAN REVIEWS     Always, for any high or critical   │
│                           finding — whatever the score.      │
└──────────────────────────────────────────────────────────────┘
```

**Can the current data support this honestly? Yes, with one small change.**

Everything needed exists: `/v1/agents` gives the agent, its scope and its escalation rules; `/v1/rubrics` gives the criterion's label, definition, `howEvaluated`, `evidenceRequirement`, `weight` and score anchors. They are two calls joined on the dimension key. **One combined endpoint would be cleaner** and is the only new code the UI needs.

**Two honesty problems to solve in the design:**

1. **Three agents own no rubric dimension** — coordination, reporting and verdicts. They cannot show a rubric because they do not score. Put them in a second group, *"Agents that organise the evaluation"*, with no scoring block. Inventing criteria for them would be dishonest.
2. **The anchors are written for evaluators, not customers.** They are precise and dry. They need a plain-language pass — the rubric content stays authoritative, the display gets a human sentence. These must not drift apart, so the plain-language version belongs in the rubric definition, not in the HTML.

---

# 6. Proposed sitemap

The current site is 16 English pages × 3 languages = 48 sitemap entries. Adam is absent entirely.

```
/                          Home — the company, both products
/platform                  KEEP — how evaluation works
/agents                    NEW — the ten agents and their rubrics (Part 3)
/solutions                 KEEP
/experts                   KEEP
/experts-apply             KEEP
/pricing                   KEEP — fix the monitoring claim
/request-verification      KEEP
/trust                     KEEP
/api                       NEW — developer entry point, Harmony + Adam

/adam                      NEW — Adam overview, the page you asked for
/adam/how-it-works         NEW — analysis, criteria, limitations
/adam/pricing              NEW — free tier and paid
/adam/api                  NEW — developer docs

/company  /contact  /privacy  /terms  /support     KEEP
/founder  /investors  /partners                    KEEP or consolidate — your call
```

**Against your proposed structure, three recommendations:**

- **Do not create `/adam/image`, `/adam/video`, `/adam/audio`, `/adam/text-news` as separate pages.** Four pages describing one analysis pipeline would be near-duplicate thin content, which is what you said to avoid and what Google penalises. One `/adam/how-it-works` with four clearly-anchored sections ranks better and reads better.
- **Add `/agents`.** It is the strongest differentiator you have and currently invisible.
- **Four Adam pages, not eleven sections on one.** Your suggested eleven-section page is too much for a first-time visitor from a social video. Hero, what it does, what it supports, how it works, example result, free access, FAQ — then link out to depth.

Adam's page needs: canonical URL, `SoftwareApplication` structured data, OpenGraph image, entries in `sitemap.xml` for all three languages, and a homepage link. The existing i18n build (`scripts/i18n/build.mjs`) already handles French and Spanish, so Adam must be authored in the same pipeline or it will ship English-only and break the 100% translation coverage the site currently holds.

---

# 7. Pricing proposal

## What I can and cannot tell you

I can model the costs. **I cannot give you real numbers for detection vendors** without you choosing one, and I will not invent them.

## Known costs

| Item | Basis | Estimate |
|---|---|---|
| Harmony evaluation (model) | One call, ~4–12k input + ~2–4k output tokens | **2–15 cents** per evaluation depending on model and output length |
| Infrastructure | Current Railway footprint, two idle services | **Single-digit dollars/month** |
| PDF generation | Hand-rolled, no dependency | **~0** |
| Storage | Reports are small JSON + text | Negligible |
| Adam — text/news | Retrieval + model | **5–20 cents** per analysis |
| Adam — image | Detection vendor | **Unknown — needs a vendor decision** |
| Adam — audio | Detection vendor + processing | **Unknown** |
| Adam — video | Frame sampling × image cost + audio | **Materially higher; the one that can lose money** |

**The economic risk is video.** A 60-second clip sampled at 1fps is 60 image analyses plus audio plus sync. If a free tier accepts video, one user with a long upload costs more than a month of a paid plan. **Recommendation: video is paid-only from day one**, or free-tier video is capped at 15 seconds.

## Proposed model — hybrid

**Adam Free** · 5 analyses/month · images and audio ≤ 25 MB, text ≤ 10k chars · **no video** · result on screen, no PDF, no history · rate limited
*Purpose: someone arrives from a social video, tries it on the voice note that worried them, and gets a real answer.*

**Adam Plus** · ~$12/month · 100 analyses · video ≤ 2 min · PDF · 90-day history · no API
*For journalists, HR, fraud teams.*

**Adam API** · ~$39/month including 500 analyses, then metered · full history, batch, webhooks
*Metered because video cost varies by an order of magnitude. A flat unlimited plan on video is how this business loses money.*

**Harmony Verify** stays enterprise and quoted — it is a different sale. Fix the $500 monitoring claim first.

**Assumptions**: a 60–70% gross margin target; free tier costing under ~$0.50/user/month; conversion of 2–4%. All need revisiting once a detection vendor is chosen.

## Customer API keys — what exists

| Capability | Status |
|---|---|
| Create a key | **Works** — `POST /v1/api-keys` |
| Shown once, never again | **Works** — stored as a hash; `prefix` kept in the clear for support |
| Revoke | **Works** — `DELETE /v1/api-keys/:id` |
| Separate keys per project | **Partial** — keys have a `name`, but every key carries full organisation permissions. No scoping |
| Monitor usage | **Partial** — `last_used_at` only. No per-key counts |
| Understand limits | **Partial** — `/v1/usage` is organisation-wide |
| Authenticate securely | **Works** — `Authorization: Bearer`, hashed, prefix-identified |

**Provider credentials are never exposed to customers** — `ANTHROPIC_API_KEY` lives only in the server environment and appears in no response. The separation you asked about is already correct.

**Recommendation: do not build a developer portal.** A single page in the existing account area — create, name, copy once, revoke, see last used and this month's count — is enough. Per-key metering is the one genuinely missing piece.

---

# 8. Technical gaps

| # | Gap | Severity | Effort |
|---|---|---|---|
| 1 | Never called a real model | **Critical** | Small |
| 2 | Continuous monitoring sold, not built | **Critical** (commercial integrity) | Medium |
| 3 | No clinician review | **Critical** | External |
| 4 | No database backups | **High** before real data | Small, costs money |
| 5 | Railway service forgets its branch | **High** — every redeploy builds `main` and fails | Small, dashboard |
| 6 | Two exposed keys unrotated | **High** | External |
| 7 | Agent + rubric not joined in one endpoint | Medium | Small |
| 8 | Rubric anchors not customer-readable | Medium | Small |
| 9 | No per-key usage metering | Medium | Medium |
| 10 | Adam does not exist | Medium | Large |
| 11 | Staging unverified externally | Medium | One command |

---

# 9. Prioritised implementation plan

**Phase 0 — integrity (days, mostly yours)**
Resolve the monitoring claim. Rotate the two keys. Set the Railway branch. Run the verification script.
*Nothing else should start while the site sells something that does not exist.*

**Phase 1 — make the engine real (days)**
Add `ANTHROPIC_API_KEY` to staging. Run the 19-case validation set against a real model. Publish the detection rate whatever it is. Build the combined agent+rubric endpoint and the plain-language anchor pass.

**Phase 2 — show the product (1–2 weeks)**
`/agents` page with the pill cards. API-key management page with per-key usage. Enable backups.

**Phase 3 — validation (depends on a clinician)**
One reviewer on the synthetic set. Measure agreement. Publish it.

**Phase 4 — continuous monitoring (1–2 weeks)**
`monitoring_schedules` table, scheduler on the existing job queue, drift alerting. Only then does the $500 claim become true.

**Phase 5 — Adam, narrow (3–4 weeks)**
**Audio only.** Provenance + Signal + Adjudicator, reusing `src/agents/`. `/adam` page, free tier, no API.
*Audio first because the impersonation case is the clearest need, files are small and cheap, and the honest-uncertainty framing is most valuable exactly where people are most frightened.*

**Phase 6 — Adam widens (ongoing)**
Images, then text/news with the Claim agent, then video last — it is the expensive one.

**Dependencies that cannot be reordered:** Phase 1 before Phase 3 (a clinician reviewing mock output learns nothing). Phase 3 before any pilot. Phase 0 before any commercial conversation.

---

# 10. Decisions I need from you

| # | Decision | Why it is yours | My recommendation |
|---|---|---|---|
| 1 | **Continuous monitoring: build or remove the claim?** | Commercial integrity | Remove from the site now, build in Phase 4, restore the claim when true |
| 2 | **Approve a real `ANTHROPIC_API_KEY` on staging** | Costs money per call | Yes — nothing is real until this happens. I will tell you where to add it without it passing through chat |
| 3 | **Adam scope: all five modalities, or audio first?** | Product strategy | Audio first |
| 4 | **Adam detection vendor** | Cost and accuracy depend entirely on it; I cannot price without it | Evaluate two, publish measured accuracy on your own test set before launch |
| 5 | **Adam brand colour** | Your logo is violet; Harmony is navy and champagne gold | Keep Adam violet as a sub-brand accent, Harmony's navy as the frame. Confirm you want that |
| 6 | **Close PR #1?** | It is a competing earlier engine | Close it, with a comment explaining why |
| 7 | **Keep `/founder`, `/investors`, `/partners`?** | Dilution vs. purpose | Keep `/investors` if you are raising; fold the other two into `/company` |
| 8 | **Database backups on staging** | Costs storage | Enable before any real data |
| 9 | **Free-tier video: excluded or 15s cap?** | The only real margin risk | Exclude at launch |

---

## What I did not do

Nothing was changed. No files edited, no agents created, no database touched, no deployment made, no website modified. This is the audit you asked for, and I will wait for your direction before implementing any of it.
