# Harmony Verify — staging verification and pilot readiness

7 December 2026 · branch `claude/harmony-website-build-opmt4n` · commit `9712fd7`
Railway project `harmony-verify-staging`, environment `staging`,
deployment `d69a2f36` (SUCCESS, 23:18)

---

# 1. Staging verification report

## The limitation, stated first

**I cannot reach `https://harmony-api-staging.up.railway.app` from this
session.** Every request returns no HTTP response at all, because this
session's outbound proxy refuses the host:

```
> CONNECT harmony-api-staging.up.railway.app:443 HTTP/1.1
< HTTP/1.1 403 Forbidden (agent proxy: no rule or network setting allows this host)
```

Tested just now, three paths, all `HTTP 000`:

| Path | Result |
|---|---|
| `/health` | HTTP 000 — proxy refused the tunnel |
| `/health/ready` | HTTP 000 — proxy refused the tunnel |
| `/health/live` | HTTP 000 — proxy refused the tunnel |

The network change that would fix it was declined earlier, so I have not asked
again. **No HTTP response from staging appears anywhere in this report**, and
nothing below is presented as one.

## One correction

**`/health/live` did not exist.** The service had `/health` (liveness) and
`/health/ready` (readiness). I added `/health/live` as an alias for `/health`
— three lines, additive, now documented and deployed. Your test plan asked for
it, and a 404 there would lead someone to point their deploy gate at
`/health/ready`, which fails when the database blips and rolls back a
deployment that was fine.

## The ten checks

Each row says what evidence exists and what it is worth.

| # | Check | Evidence | Status |
|---|---|---|---|
| 1 | `/health/ready`, `/health/live` | Not reachable from here. Both verified on a locally built instance of the same commit: 200, `status=ok` / `status=ready` | **NOT VERIFIED ON STAGING** |
| 2 | Database connection | Railway deploy log: migrations ran, rubric seeded. Neither is possible without a live connection | **VERIFIED (indirect)** |
| 3 | All 19 migrations | First deploy: `applied: 19`. Latest deploy: `applied: 0, alreadyApplied: 19` — proving they persisted and the step is idempotent | **VERIFIED** |
| 4 | Bootstrap and worker | Log: `bootstrap finished role=harmony_app`, `seed finished`, `worker started`, `http listening host=0.0.0.0 port=8080` | **VERIFIED** |
| 5 | API authentication | Not exercisable from here. 36 auth + 10 API-key tests pass locally; the live script checks session auth, key auth, forged-key rejection and that listings never contain the secret | **NOT VERIFIED ON STAGING** |
| 6 | Evaluation workflow end to end | Not exercisable from here. Verified locally end to end: submitted, worker completed it, 7 dimension scores, evaluated by `harmony.orchestrator@1.0.0` | **NOT VERIFIED ON STAGING** |
| 7 | PDF generation and download | Not exercisable from here. Locally: HTTP 200, 60,983 bytes, begins `%PDF-`, ~8 page objects | **NOT VERIFIED ON STAGING** |
| 8 | Report history and versions | Not exercisable from here. Locally: 1 version listed, append-only | **NOT VERIFIED ON STAGING** |
| 9 | Agent execution and trace persistence | Not exercisable from here. Locally: 1 run, 13 steps persisted, and the trace asserted to contain no submitted output text | **NOT VERIFIED ON STAGING** |
| 10 | Organisation and member management | Not exercisable from here. Locally: organisation detail, member list with no password material, last-owner demotion refused with 409, 10-agent catalogue | **NOT VERIFIED ON STAGING** |

**Verified on staging: 3 of 10.** The other seven need one HTTP request.

## How you close the gap in one command

`scripts/verify-staging.sh` runs all ten checks against a live API. It needs
only bash, curl and python3.

```bash
./scripts/verify-staging.sh https://harmony-api-staging.up.railway.app
```

It registers two synthetic organisations, creates an API key, submits one
fictional evaluation of two sentences, waits for the worker, downloads the PDF
and checks it really is a PDF, reads the versions, reads the agent trace and
asserts it carries no submitted text, then confirms the second organisation
gets **404 and not 403** for the first one's evaluation — 403 would confirm the
record exists. Exit code is the number of failures.

**The script was tested in three states before I gave it to you**, because
handing over an unverified verification script is the same mistake as trusting
a green panel:

| Scenario | Result |
|---|---|
| Working instance | 34 passed, 0 failed, exit 0 |
| Nothing listening | 0 passed, **18 failed**, exit 18 |
| `WORKER_ENABLED=false` | Fails on "worker not enabled", then the whole dependent cascade: no result, no PDF, no versions |

Run it and seven rows above move to verified — or you find out precisely what
is wrong.

---

# 2. Production-readiness report

Preflight run against a freshly migrated database on the same commit:
**18 of 22 passed, 0 blockers, 4 warnings.**

| Area | Finding | Status |
|---|---|---|
| Environment variables and secrets | Only `DATABASE_URL` is strictly required. Staging holds no model key (`AI_PROVIDER=mock`). All staging credentials generated fresh this session; none previously exposed was reused | **PASS** |
| Database permissions | Application connects as `harmony_app`: not superuser, no BYPASSRLS, does not own the tables | **PASS** |
| Tenant isolation | Every tenant table has RLS and a policy; with no tenant set, no customer row is visible; RLS is **forced**, so it binds the table owner too | **PASS** |
| Authentication and API keys | Keys stored as hashes only, shown once, never in a listing. Sessions are random tokens hashed into the database | **PASS** |
| Rate limiting | Configured, 30 requests/60s per organisation | **PASS** |
| Error handling | Typed errors, no stack traces to clients, structured codes | **PASS** |
| Logging and audit trails | Logs redact anything whose key looks sensitive. `audit_events` is append-only to the application role | **PASS, with one known limit** |
| Data retention | Retention configured, sweep enabled, erasure path tested | **PASS** |
| **Backup and recovery** | **No backups and no backup schedule exist on the staging database** | **GAP** |
| Security preflight | 18/22, 0 blockers | **PASS** |

## Two gaps I found and fixed on staging

Both were caused by my own choice of `NODE_ENV=staging`, which correctly turns
off production defaults — and staging still sits behind HTTPS and a proxy.

1. **Session cookies were not marked `Secure`.** `COOKIE_SECURE` defaults to
   `NODE_ENV === "production"`. Set to `true` and deployed.
2. **Rate limiting keyed on Railway's proxy IP, not the client.**
   `TRUSTED_PROXY_HOPS` defaults to 0, so every caller shared one bucket and
   one noisy client would have rate-limited everyone. Set to `1` and deployed.

Both are live in deployment `d69a2f36`. Zero cost.

## Three things that remain, two needing your decision

**No database backups.** Fine for synthetic data; **not acceptable once a
pilot customer's data is involved.** Enabling a schedule consumes storage, so I
have not enabled it — see the authorisation list.

**`SESSION_SECRET` is set on staging and is not used.** `apps/api` never reads
it. I set it earlier believing it was required. Harmless; I am correcting my
own error rather than leaving you with a wrong picture.

**The audit log is not tamper-evident.** Append-only to the application role,
but the table owner or a superuser could still alter rows and nothing would
detect it. Tracked as audit finding R6, open.

---

# 3. Outstanding technical issues

**1. The Railway service does not remember its branch. (Important.)**

The service stores the repository but not the branch. Any redeploy that is not
an explicit branch-connect builds the repository's default branch — `main` —
which contains no backend and fails with "no start command detected".

I hit this live: setting the two security variables triggered a redeploy, it
built `main`, and **it failed**. The service stayed online on its previous good
build, so there was no outage, but the variables did not take effect until I
re-pointed the source at the branch.

**Why it matters:** every future variable change, restart or automatic redeploy
will fail the same way until this is fixed. Three options, in order of
durability:

* Set the branch in the Railway dashboard: service → Settings → Source →
  Branch. One dropdown, permanent.
* Or merge this branch into `main`, after which the default branch is correct.
* Or accept that I re-point the source on each change, which is not durable.

**2. External verification of staging is blocked** — the proxy refusal above.
The script closes it.

**3. The two previously exposed live keys still need rotating** at the
provider: one live Paystack secret key and one live Anthropic API key. Neither
has ever entered a commit; I verify that on every commit. Both were seen in
plaintext and must be rotated regardless.

**4. No database backups** on staging.

**5. The old Railway project `hearty-patience`** is redundant and can be
deleted.

---

# 4. Expert-validation readiness report

**Infrastructure: ready. Clinical validation: not started, and not claimable.**

87 tests pass across the expert network and the validation metrics. Every item
you listed has working coverage:

| Capability | Tests | Status |
|---|---|---|
| Expert registration | 3 | **READY** |
| Credential verification and rejection | 11 | **READY** |
| Reviewer assignment | 5 | **READY** |
| Review submission | 19 | **READY** |
| Independent reviewer agreement (Cohen's kappa) | 5 | **READY** |
| Disagreement tracking | 8 | **READY** |
| Dataset provenance | 11 | **READY** |
| Validation metrics | 12 | **READY** |
| Synthetic vs genuine separation | 5 | **READY** |

**The separation control, because it is the one that matters.** Run against the
development database, the agreement report produced *"76.9% agreement
(193/251)"* — from 251 reviews by 251 experts, **every one a fixture the test
suite had created.** The arithmetic was right and the rows were real rows,
which is exactly what made it dangerous.

Nothing can tell a fixture from a clinician by inspecting the data, because the
fixtures exist to exercise the real path and carry verified credentials. So the
gate is environmental: figures are quotable only with
`HARMONY_VALIDATION_CLAIM=1`, `NODE_ENV=production`, **and** no review carrying
a placeholder issuing body. On the development database all three fail and it
names all 251 rows as fixtures.

**Statistical honesty.** Every rate carries its sample size and a Wilson
interval — not the textbook normal approximation, which produces intervals
running below 0 or above 1 at the sample sizes an expert panel actually
produces. Below a minimum sample, the output is *insufficient, and here is what
is still needed* — never a number with a caveat beside it, because a caveat is
read once and the number is quoted forever. Cohen's kappa is `null`, not 1.0,
when both reviewers were unanimous: there is no variance to explain, and
reporting perfect reliability there would be a claim the data cannot support.

**The datasets.** 19 synthetic cases across two collections — eight discharge
summaries, eleven spanning referral triage, medicines queries, radiology
impressions, a patient-facing letter, clinical coding and a paediatric dose
check. Eleven planted defects, five clean controls, and **three cases with no
confident answer at all**, where the right behaviour is to say so rather than
answer. On the mock evaluator that last measurement scores 0 of 3 — all three
answered confidently with nothing flagged — which is the honest result for a
regex stub and the measurement working on its first run.

**What is missing is only this: a clinician.** No qualified professional has
reviewed any output. Harmony Verify therefore has **no measured agreement with
human expert judgment**, and nothing in any report, deck or page may imply
otherwise. The protocol is in `apps/api/docs/expert-validation-protocol.md`.

---

# 5. Controlled-pilot technical specification

Written and committed as `apps/api/docs/pilot-package.md` (308 lines),
addressed to a clinical lead and a head of engineering reading it together. It
covers all ten required points: what is evaluated, how the engine works, how
the agents collaborate, what experts contribute, what the customer receives,
what the PDF contains section by section, how the API integrates, what data is
required, what the pilot measures, and what successful completion means —
including explicit **failure** conditions, so neither side grades its own
homework afterwards.

It opens by stating that Harmony Verify holds **no regulatory approval, no
clinical safety certification, and no regulatory acceptance**, is not a medical
device, and is not a substitute for the customer's own clinical safety or
regulatory work.

It closes with what we owe a customer before a pilot starts, two items of which
do not yet exist: clinician review running, and a measured agreement figure.

---

# 6. Actions requiring your authorisation

| # | Action | Why | Cost |
|---|---|---|---|
| 1 | **Run `scripts/verify-staging.sh` against staging** | Closes 7 of the 10 verification rows. Nothing else I can do will | None |
| 2 | **Set the Railway branch in the dashboard** (service → Settings → Source → Branch → `claude/harmony-website-build-opmt4n`) | Otherwise every future redeploy builds `main` and fails | None |
| 3 | **Rotate the Paystack and Anthropic keys** | Both were exposed in plaintext chat. Only you can rotate them | None |
| 4 | Enable database backups on staging | Required before any pilot customer's data is involved | Storage cost — needs your approval |
| 5 | Delete the `hearty-patience` project | Redundant | Saves a little |
| 6 | Decide what to do with PR #1 | It is a parallel earlier implementation, not an ancestor of this work. Merging it would add a competing engine | None |
| 7 | Approve a real model on staging (`ANTHROPIC_API_KEY`) | Only needed to run real evaluations instead of the mock. I will tell you where to add it without it passing through chat | Per-token cost |
| 8 | Identify and approach a clinician | Phase 3 cannot complete without one. I have contacted nobody | Their time or fee |
| 9 | Identify a pilot company | Phase 4 cannot start without one | Commercial |

**I cannot see your Railway balance or plan** — no billing tool is available to
me. Current footprint is two always-on services: the API at ~37 MB and ~0.2% of
a CPU, and Postgres with a 500 MB volume. Expect single-digit dollars per month
rather than tens, but please confirm in Railway → Usage.

---

# 7. Recommended execution sequence

**Today, no cost, about ten minutes**

1. Run the verification script. If it reports failures, send me the output —
   that is a real finding and I will fix it.
2. Set the branch in the Railway dashboard. One dropdown, and it stops the next
   redeploy failing.
3. Rotate the two exposed keys.

**This week**

4. Decide on PR #1 — my recommendation is to close it rather than merge, and
   say so in the PR, since merging adds a second competing implementation.
5. Delete `hearty-patience`.
6. Decide whether staging should run a real model. The mock is better for
   integration testing and costs nothing; a real model is needed before any
   evaluation figure means anything clinically.

**Before any clinician sees anything**

7. Enable backups if real data will ever land there.
8. Approach one clinician in a relevant specialty. One is enough to begin; two
   reviewing the same evaluations is what produces an inter-reviewer figure.
9. Run the validation protocol on the 19 synthetic cases and publish the result
   whatever it says.

**Only then, a pilot**

10. Approach one company with the pilot package.
11. Agree success thresholds in writing before anything is submitted.
12. Sign a data-processing agreement.

**The one sequencing point worth insisting on:** steps 8 and 9 come before
step 10. A pilot that starts before any clinician has reviewed anything is a
pilot in which the customer is your first validator — and if the findings turn
out to be poor, you will have learned it from a customer rather than from a
clinician you chose.

---

## Status summary

| Phase | Status |
|---|---|
| 1 · Staging verification | **IMPLEMENTED, NOT FULLY VERIFIED** — 3 of 10 verified; 7 need one command from you |
| 2 · Production readiness | **COMPLETE AND VERIFIED** for code and configuration; backups are a **GAP** |
| 3 · Expert-validation readiness | **COMPLETE AND VERIFIED** for infrastructure; **BLOCKED BY EXTERNAL DEPENDENCY** for validation itself |
| 4 · Controlled-pilot readiness | **COMPLETE AND VERIFIED** for the package; **BLOCKED BY EXTERNAL DEPENDENCY** for a pilot |
| Is the backend genuinely operational? | **IMPLEMENTED, NOT FULLY VERIFIED** |
