# Phase 1 scope — real-provider evaluation in staging

For approval before implementation. Two pieces of work: the monitoring claim
correction you instructed, and the first real model call.

---

## Piece A — remove the continuous-monitoring claims

**You instructed this in decision 1.** Presenting the scope because it touches
customer-facing pages.

### What changes

| File | Change |
|---|---|
| `apps/web/pricing.html` (+ `fr/`, `es/`) | Remove the $500/month figure, the tier card and the FAQ **structured data** quoting it |
| `apps/web/index.html` (+ fr, es) | Remove the monitoring mention from the feature list |
| `apps/web/solutions.html` (+ fr, es) | Reword two mentions to future tense |
| `apps/web/request-verification.html` (+ fr, es) | Remove the monitoring option |
| `apps/web/investors.html` (+ fr, es) | Reword — a roadmap item is legitimate on an investor page, a priced product is not |
| `packages/pricing-engine/src/index.ts` | Remove `MONITORING_BASE_CENTS` and the monitoring price path |

**15 HTML files across three languages.** All go through
`scripts/i18n/build.mjs` so translation coverage stays at 100%.

### What it becomes

Monitoring moves from *a product you can buy* to *a roadmap item*, in the one
place that is honest: a short line saying continuous monitoring is in
development, with no price and no availability date.

### What I will not touch

The job queue, the worker, or anything in `src/jobs/`. The feature is being
**unadvertised, not cancelled** — when it is built, the infrastructure for it
is already there.

### Expected result

No page claims a feature that does not exist. The structured data matches the
visible page. `pnpm build:web` passes and the site stays at 100% translation
coverage.

---

## Piece B — the first real model call

### Dependencies — what I need from you

1. **`ANTHROPIC_API_KEY` set in Railway**, on the `harmony-api` service in the
   `staging` environment. Add it in the Railway dashboard. Do not send it to me
   and do not put it in the repository.
2. **Set the branch in Railway** (service → Settings → Source → Branch →
   `claude/harmony-website-build-opmt4n`). Without this, the variable change
   triggers a redeploy that builds `main` and fails — I hit exactly this last
   time.

### What I will set, and why

| Variable | Value | Reason |
|---|---|---|
| `AI_PROVIDER` | `anthropic` | |
| `AI_MODEL` | `claude-sonnet-5-5` | **Must be exactly this.** See the precaution below |
| `AI_MAX_COST_CENTS` | **25** (default is 100) | Hard ceiling per evaluation. One evaluation should cost ~5¢; 25¢ catches a runaway without blocking a legitimate long one |
| `ORG_DAILY_SPEND_LIMIT_CENTS` | **200** (default is 500) | $2/day. At ~5¢ an evaluation that is ~40/day — far more than this phase needs |
| `AI_MAX_ATTEMPTS` | 3 | Unchanged |
| `AI_TIMEOUT_MS` | 60000 | Unchanged |

**Total exposure for this phase: under $2/day, hard-capped in code.** I expect
to spend well under $1 in total.

### The precaution that matters

The per-evaluation ceiling is computed from `model_profiles`, which has rate
rows for `claude-opus-5-5`, `claude-sonnet-5-5` and `claude-haiku-5-5`.

**If `AI_MODEL` is set to a model with no rate row, `costMillicents` returns
null and the ceiling check is silently skipped.** The evaluation still runs; it
just runs uncapped. I will verify the rate row resolves before enabling the
provider, and I will say so in the report.

This is worth fixing properly later — an unknown model should refuse to run
rather than run without a ceiling — but I am not changing it in this phase.

### What I will run

1. **One evaluation**, the two-output synthetic discharge case already in
   `scripts/verify-staging.sh`. Confirm a real call happens, a real score comes
   back, and the recorded cost matches the provider's.
2. **The 19-case validation set** — `validation:detect` across both
   collections. 11 planted defects, 5 clean controls, 3 unanswerable cases.
   ~19 calls, roughly $1.
3. **Failure cases deliberately**: a malformed submission, an evaluation that
   trips the cost ceiling, and a timeout — to confirm retry, the ceiling and
   the billed-but-discarded token accounting behave against a real vendor
   rather than a mock that never fails.

All synthetic. No real patient data, no customer data.

### What I will report

| Measure | Mock baseline (known) | Real provider |
|---|---|---|
| Planted defects detected | **0 of 11** | ? |
| False alarms on clean controls | 0 of 5 | ? |
| Unanswerable cases answered anyway | **3 of 3** | ? |
| Cost per evaluation | $0 | ? |
| Provider calls per evaluation | 1 | ? |
| Failures and retries | none | ? |

Plus: where the two disagree, what the real model found that the mock could
not, and what it missed.

### What this will and will not establish

**Will:** that the pipeline works against a real vendor; what an evaluation
actually costs; whether the agents produce coherent, evidenced findings; the
detection rate against defects planted before the run.

**Will not:** clinical validation. The defects are synthetic and planted by us,
and no clinician has reviewed anything. A detection rate on our own test set is
a statement about our test set. The validation report will carry its existing
banner saying exactly that, and the agreement report will stay unquotable until
a real reviewer exists.

### Expected result

A short report with the table above filled in, the real cost per evaluation,
and a judgment on whether the evaluation output is good enough to put in front
of a clinician in phase 3.

**I may well find that it is not.** The mock scores 0 of 11, which tells us
nothing about the real model — but if the real model also misses most planted
defects, that is the most important finding this project could produce, and I
will report it plainly rather than tuning the prompt until the number improves.

---

## Not in this phase

Adam, the agent interface, pricing, Growth, continuous monitoring
implementation, and anything touching the clinical rubric's content. Your
ordering puts rubric work at step 3, after we know how the current one
performs — which is the right way round.

## One question

**Piece A and Piece B are independent.** Your decision 1 instructs the removal
now; your implementation order puts website corrections at step 4.

I would do Piece A first — it is small, it is purely subtractive, and while it
is outstanding the site sells something that does not exist. But if you would
rather keep the order you set, say so and I will start with Piece B as soon as
the key is in place.
