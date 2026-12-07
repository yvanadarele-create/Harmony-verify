# Harmony Verify — commercial model audit

7 December 2026 · analysis only, nothing changed · extends `PRODUCT-AUDIT.md`

---

# 1. Existing pricing audit — what is actually there

Better than I expected in one respect, and unusable in another.

## What exists

| Component | Lines | What it does |
|---|---|---|
| `packages/pricing-engine/src/index.ts` | 315 | The single source of truth. Expert payouts, verification pricing, monitoring, SLA |
| `packages/pricing-engine/scripts/emit-web-prices.ts` | — | Generates the web price table at build time |
| `apps/web/assets/js/price-table.js` | 465 | Renders the table |
| `apps/web/assets/js/simulator.js` | 235 | The interactive price calculator |
| `apps/web/assets/js/wizard.js` | 148 | The request-verification flow. **Takes no payment** |

**The architecture is genuinely good and I would keep it.** Website prices are generated from the same engine that would produce an invoice, so the calculator and the charge cannot drift. The expert payout and revenue split are deliberately excluded from the generated table, so they are not in the browser. That is the right design and it should survive any repricing.

## The prices actually encoded

| Constant | Value |
|---|---|
| `PRICE_FLOOR_CENTS` | $10 — the minimum for a single verification |
| `MONITORING_BASE_CENTS` | **$500/month** |
| `PER_REQUEST_CENTS` | $0.01 per request |
| `PAYOUT_FLOOR_CENTS` / `PAYOUT_CEILING_CENTS` | $2 – $500 paid to an expert per review |

## Two findings that change the picture

**There is no customer billing system. At all.**

No subscriptions, no checkout, no plan metering, no inbound payment integration anywhere in `apps/api`. Paystack appears only in `packages/database/src/expert-lifecycle.ts` and the config — it is wired for **paying experts out**, not for taking money in.

So every price on the site today is a number a customer reads and then emails you about. **Everything in this brief — $5 plans, allowances, overages, upgrades — is a build, not a configuration change.** That is the largest piece of work implied here and it is not currently on any plan.

**The SLA calculator promises deadlines nothing can meet.**

`slaHours()` computes turnaround from complexity and risk: 24/48/72 hours base, compressed by risk factor, with a **two-hour floor**. `etaFrom()` turns that into a date shown to the customer.

A high-risk evaluation gets a 2-hour promise. High-risk evaluations are exactly the ones that escalate to human review — and **there are zero reviewers onboarded.** The system cannot meet a 2-hour deadline, a 24-hour deadline, or any deadline, because the human step has nobody in it.

This is the clearest answer to your question in section 4: **yes, remove the deadline calculator.** Not because the new model makes it unnecessary, but because it promises something undeliverable.

---

# 2. Unit economics — the real numbers

## Variable cost per unit of work

Model rates are in the database (`model_profiles`), so these are your configured rates, not estimates:

| Model | Input $/Mtok | Output $/Mtok |
|---|---:|---:|
| claude-haiku-5-5 | 0.10 | 0.50 |
| claude-sonnet-5-5 | 2.00 | 10.00 |
| claude-opus-5-5 | 4.00 | 20.00 |

**One Harmony evaluation** — one composed call, ~8k input, ~3k output:

| Model | Cost per evaluation |
|---|---:|
| Haiku | **$0.002** |
| Sonnet | **$0.046** |
| Opus | **$0.092** |

That is the whole point of the one-call panel design: ten agents cost what one does. Compute is **not** your constraint for Harmony Verify.

**Adam, per analysis** (the detection vendor is the unknown — placeholders marked ⚠):

| Analysis | Components | Estimate |
|---|---|---:|
| Text / claim | retrieval + model | **$0.04** |
| Image | provenance parse (free) + detector ⚠ | **$0.05** ⚠ |
| Audio, 1 min | detector ⚠ + summary | **$0.12** ⚠ |
| Video, 2 min | 30 sampled frames + audio + sync | **$1.60** ⚠ |

## Fixed costs

| Item | Monthly |
|---|---:|
| Infrastructure (current Railway footprint) | ~$5–15 |
| Database backups | ~$2–5 |
| Storage | negligible — reports are small JSON |
| PDF generation | $0 — hand-rolled, no dependency |

Fixed costs are trivial. **Your cost structure is almost entirely variable**, which is good news for low prices and bad news for unlimited allowances.

## The fee nobody models and everybody should

| Plan price | Stripe (2.9% + $0.30) | Net | Fee as % |
|---:|---:|---:|---:|
| $5 | $0.45 | $4.55 | **8.9%** |
| $10 | $0.59 | $9.41 | 5.9% |
| $15 | $0.74 | $14.27 | 4.9% |
| $19 | $0.85 | $18.15 | 4.5% |
| $49 | $1.72 | $47.28 | 3.5% |

**At $5, payment processing is your second-largest cost after the detector.** The fixed $0.30 is what does it. This is a strong argument for annual billing (one fee instead of twelve) and against going below $5.

---

# 3. Adam pricing — verdict on $5 / $10 / $15

## Are they feasible? Yes — with two conditions.

At a 70% gross-margin target:

| Plan | Net | COGS budget | What that actually buys |
|---|---:|---:|---|
| $5 | $4.55 | $1.37 | ~20 image/text analyses |
| $10 | $9.41 | $2.82 | ~45 image/text, or ~1 video |
| $15 | $14.27 | $4.28 | ~85 image/text, or ~2 videos |

**Condition one: the detection vendor must not have a high monthly minimum.** Several charge $500–$2,000/month before the first call. At $5/user that minimum needs 150+ paying users just to break even on the vendor. **This is the single unknown that determines whether a $5 tier can exist**, and I cannot resolve it without you choosing a vendor.

**Condition two: video must be metered, never included.** A 2-minute video costs ~$1.60. On a $10 plan netting $9.41, **six videos is the entire margin.** One user uploading ten videos loses money.

## But the structure is wrong, and this matters more than the prices

**Gating by modality puts your strongest use case behind your most expensive plan.**

You told me the impersonation case is the one that matters: someone gets a voice note that sounds like a relative. That person is frightened, they are not a subscriber, and under the proposed ladder **audio is locked in the $15 tier** — the top one. They will not pay $15 to check one voice note. They will leave.

Meanwhile someone who only needs image checks pays $5 and never touches video or audio.

**Recommendation: gate by volume and capability, not by modality.** Every paid plan gets every content type. Plans differ by how much, how big, and whether there is an API.

| Plan | Price | Analyses | Video | Audio | History | API |
|---|---:|---|---|---|---|---|
| **Free** | $0 | 5/month | — | ≤ 60s | session only | — |
| **Adam** | **$6/mo** or $60/yr | 60 credits | ≤ 60s (10 credits) | ✓ (2 credits) | 90 days | — |
| **Adam Pro** | **$18/mo** or $180/yr | 250 credits | ≤ 5 min (10/min) | ✓ | unlimited | ✓ |
| **Teams** | from $49/mo | metered | ✓ | ✓ | unlimited | ✓ + seats |

**Credits, not analysis counts**, because an image and a two-minute video differ by 30× in cost and no flat count can be honest about that. One credit = one image or one text analysis. The customer sees "60 credits" and a plain table of what each thing costs. That is simpler than three modality tiers, not more complicated.

**Free tier must include audio.** It is the use case that will bring people from a social video, and it is cheap (60 seconds ≈ $0.12). Five analyses/month at a blended ~$0.08 is **$0.40/user/month** — affordable as acquisition, and the one place I would spend money on people who are not paying.

**Why $6 and not $5.** The $0.30 fixed payment fee. At $5 you lose 8.9% to Stripe; at $6 it is 7.4%, and the extra dollar is nearly all margin. If $5 matters to you as a psychological number, take it — it costs roughly 20 credits of headroom.

**Why $18 and not $15.** $15 with video and API access is close to break-even on a heavy user. $18 is defensible and still cheap.

---

# 4. Harmony Verify pricing — verdict on $19 / $49 / $99

## Compute says yes, easily. Three other things say be careful.

At $19 net $18.15, a 70% margin leaves $5.45 — about **120 Sonnet evaluations/month.** Compute is not the constraint.

**Risk one: expert review destroys these economics instantly.** Your payout range is $2–$500 per review. **One $50 expert review consumes 2.7 months of a $19 subscription.** Expert review therefore cannot be included in any self-serve tier at any volume. It has to be priced per review, or reserved for Enterprise.

That is also the answer to your question about avoiding expensive recurring expert review: use experts for **rubric development, validation and the escalated minority** — which is exactly what the coordination agent already routes. The automated path handles the rest. But the report must keep saying `reviewed: false` when no human looked, and an expert-informed rubric must never be described as clinical validation.

**Risk two: positioning.** A healthcare AI company buying evaluation for a clinical system is making a compliance-adjacent purchase. **$19/month can read as "not serious"** to exactly that buyer. Cheap is a feature for Adam's consumers and can be a liability in enterprise health tech.

**Risk three: support.** At $19/month, one support email costs more than the subscription. Self-serve must be genuinely self-serve.

## Proposed structure

| Plan | Price | Evaluations | Monitoring | API | Expert review |
|---|---:|---|---|---|---|
| **Free trial** | $0 | 3, one-off | — | — | — |
| **Starter** | **$29/mo** | 50/mo | — | ✓ | — |
| **Growth** | **$99/mo** | 300/mo | weekly | ✓ | per review, at cost + margin |
| **Business** | **$299/mo** | 1,500/mo | daily | ✓ | 2 included/mo |
| **Enterprise** | custom | custom | custom | ✓ | included, SLA-backed |

I have moved your numbers up roughly 1.5–3×. **Not to charge more — because $19 invites the question "what is missing?" from a buyer evaluating clinical software.** $29 is still radically cheaper than any comparable assurance service and does not raise that question.

**Everything basic is included** at every paid tier: PDF reports, full history, API access, the agent trace. None of that costs you anything meaningful per call and charging separately for it is the kind of nickel-and-diming you said you do not want.

---

# 5. Continuous monitoring — payment model

## What it should be

Monitoring is **a scheduled re-run of an evaluation you already paid for.** It is not a separate product and should not have a separate $500 price.

So: **monitoring is a plan feature, and its cost is the evaluations it consumes.**

- **Starter** — none.
- **Growth** — weekly. Each run consumes from the 300 allowance.
- **Business** — daily. From the 1,500 allowance.
- **Over the allowance** — $0.15/evaluation, charged monthly, with an alert at 80% and a hard cap the customer sets.

The customer then understands six things without a calculator:

1. **What it does** — re-runs your evaluation on a schedule and tells you if the result moves.
2. **What is included** — a number of evaluations per month.
3. **How often** — weekly or daily, as a plan feature.
4. **When exceeded** — you get an alert at 80%, and a cap you set.
5. **What more costs** — $0.15 each. One number.
6. **How you hear** — email or webhook when a score moves beyond a threshold you choose.

**No price calculator, no deadline estimator, no quote.** That replaces three interactive components with one sentence and a number.

## Recommendation on the calculators

| Component | Verdict | Why |
|---|---|---|
| `slaHours()` / `etaFrom()` — **deadline calculator** | **REMOVE** | Promises 2–72 hour turnaround on work whose human step has nobody in it. This is the urgent one |
| `simulator.js` — price calculator | **REMOVE from the public site** | Flat plans need no calculator. A calculator signals "this will be complicated and expensive" |
| `price-table.js` | **SIMPLIFY** | Becomes a plain plan comparison |
| `packages/pricing-engine` | **KEEP** | Still the single source of truth — plan prices, overage rates, expert payouts. Keep generating the site from it so the page and the invoice cannot disagree |
| `wizard.js` | **KEEP** | It takes no payment; it is a contact flow and still useful for Enterprise |

Keeping the engine while removing the public calculator is the important distinction. **The engine prevents the website from lying about prices. The calculator just makes buying feel like work.**

---

# 6. Growth — marketing intelligence agent

## Can it be added safely? Yes, and the architecture already supports it cleanly.

`src/agents/` was built around an `Agent` interface with declared `knowledgeSources` that the orchestrator **enforces** — a read outside an agent's declared sources throws. That is exactly the isolation Growth needs.

**But it must not go in the same registry.** `AGENTS` in `src/agents/index.ts` is the clinical panel: `GET /v1/agents` publishes it to customers, and `defaultRegistry()` is what every evaluation runs. Adding a marketing agent there would put it in the customer-facing catalogue and in the evaluation plan.

**Proposed: `src/growth/`, a second registry, same interface, separate orchestrator, no shared data path.**

```
src/agents/      clinical panel      reads: evaluations, rubric, references
src/growth/      marketing           reads: aggregates only — never evaluation content
```

## Data separation, concretely

Growth needs: subscription counts by plan, conversion rates, churn, page analytics, spend and margin by plan, campaign history.

Growth must **never** read: `evaluation_items`, `evaluation_findings`, `evaluation_reports`, `expert_reviews`, `users`, or any customer content. A marketing agent reasoning over clinical evaluation text is both a privacy problem and a tenant-isolation problem.

**Enforce it in the database, not just in the agent.** A `growth_analytics` role with SELECT on a small set of aggregate views and nothing else — the same pattern as `harmony_app` versus the owner. Declaring it in the agent's governance block is good; a database grant means a future mistake cannot undo it.

**Most of the data does not exist yet.** There are no subscriptions, no conversion events, no campaign records — because there is no billing system. **Growth cannot do its job until section 1's billing gap is closed.** Building it first would produce an agent with nothing to analyse.

## Marketing integrity, as an enforced property

Your list of prohibitions should not live in a prompt. Make them structural:

- A `promotions` table with `status` (`proposed` / `approved` / `active` / `expired`), `reference_price_cents`, `approved_by`, `starts_at`, `ends_at`.
- **A discount cannot be displayed unless `status = 'active'` and `now()` is inside the window.** A constraint, not a convention.
- **A "was $X" price must reference a price genuinely charged** for a defined prior period — store the reference and the dates, so a claim can be audited.
- Growth writes rows with `status = 'proposed'`. It has no write path to `active`. Only you move it.
- **No countdown component in the codebase at all.** Not one that reads a real date either — the simplest way never to ship a fake timer is not to have the component.

Testimonials: a `testimonials` table requiring `customer_consent_ref`, with no row displayable without one. You already hold this line on the website; make it unbreakable.

---

# 7. Website and sitemap changes

| Location | Contains | Change |
|---|---|---|
| `pricing.html` (+ fr, es) | `$500/month` monitoring, FAQ structured data, tier cards, simulator | Rewrite to plan cards. Remove simulator. Fix structured data |
| `index.html` (+ fr, es) | "From $10" / "From $500", one monitoring mention | New plan summary |
| `solutions.html` (+ fr, es) | 2 monitoring mentions | Reword |
| `request-verification.html` (+ fr, es) | Monitoring mention, wizard, **SLA/ETA display** | Remove the deadline estimate |
| `investors.html` (+ fr, es) | Monitoring claim | Reword |
| `platform.html` (+ fr, es) | Calculator reference | Remove |
| `assets/js/simulator.js` | Price calculator | Remove |
| `assets/js/price-table.js` | Table renderer | Simplify to plan comparison |
| `packages/pricing-engine` | Source of truth | Reprice; **keep** |
| **New** `/adam/pricing` | — | Adam plans |
| **New** `/pricing` restructure | — | Harmony plans, Adam linked |

**Three constraints on this work:**

1. **Every price change is 3 pages, not 1** — the i18n build (`scripts/i18n/build.mjs`) covers French and Spanish, and the site is currently at 100% translation coverage. Prices must go through the pricing engine and the i18n pipeline or coverage breaks.
2. **FAQ structured data carries prices.** `pricing.html` has JSON-LD quoting the $500 figure. Stale structured data is what Google shows in results — this must be updated with the visible price.
3. **The site must not show a price the checkout does not charge.** Today there is no checkout, so there is nothing to disagree with. The moment billing exists, the plan price must come from the pricing engine on both sides. The existing architecture already does this for verification pricing; extend it rather than hand-writing plan prices into HTML.

---

# 8. Technical implementation requirements

| # | Requirement | Blocks | Effort |
|---|---|---|---|
| 1 | **Billing system** — subscriptions, plans, checkout, invoices | Every price in this document | **Large** |
| 2 | **Usage metering** — per-organisation, per-key, per-credit, with 80% alert and hard cap | Allowances, overage, Growth | Medium |
| 3 | **Continuous monitoring** — `monitoring_schedules` + scheduler on the existing job queue | The monitoring claim | Medium |
| 4 | Remove SLA/ETA from the customer path | Undeliverable promise | Small |
| 5 | Reprice the pricing engine, regenerate the site | Everything public | Small |
| 6 | Remove the simulator, simplify the price table | Clarity | Small |
| 7 | `promotions` table with the status constraint | Growth integrity | Small |
| 8 | `growth_analytics` DB role + aggregate views | Growth isolation | Medium |
| 9 | `src/growth/` registry and orchestrator | Growth | Medium |
| 10 | Adam credit accounting | Adam paid tiers | Medium |

**The dependency that reorders your plan:** items 2, 7, 8, 9 and 10 all depend on item 1. **There is no billing system, so there is no revenue data, so Growth has nothing to analyse and Adam has no way to charge.** Billing is the unlock for this entire brief, and it is the largest single piece of work in it.

---

# 9. Decisions requiring your approval

| # | Decision | My recommendation |
|---|---|---|
| 1 | **Remove the SLA/deadline calculator** | **Yes, first.** It promises turnaround on work with no humans in it |
| 2 | **Gate Adam by volume, not modality** | **Yes.** Modality gating puts the impersonation case — your strongest — in the top tier |
| 3 | **Adam at $6 / $18, not $5 / $10 / $15** | Recommended. $5 loses 8.9% to payment fees; three modality tiers become two volume tiers |
| 4 | **Free tier includes audio** | **Yes.** ~$0.40/user/month, and it is the use case that brings people in |
| 5 | **Video is credit-metered and capped, never unlimited** | **Yes.** A 2-min video costs ~$1.60; six of them is a $10 plan's entire margin |
| 6 | **Harmony at $29 / $99 / $299, not $19 / $49 / $99** | Recommended. $19 invites "what is missing?" from a compliance buyer |
| 7 | **Expert review excluded from all self-serve tiers** | **Yes.** One $50 review is 2.7 months of a $19 plan |
| 8 | **Monitoring becomes a plan feature, not a $500 product** | **Yes.** It is a scheduled re-run of something already paid for |
| 9 | **Build billing before Growth** | **Yes.** Growth has nothing to analyse until subscriptions exist |
| 10 | **Choose a detection vendor** | Blocks all Adam pricing. A high monthly minimum kills the $6 tier |
| 11 | Annual billing at ~2 months free | Recommended — one payment fee instead of twelve |

---

## What I did not do

Nothing was implemented. No prices changed, no calculators removed, no checkout touched, no Growth agent created, no website modified, no deployment made. The pricing engine, the simulator and the SLA calculator are all exactly as I found them.
