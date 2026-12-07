# Harmony Verify — completion report

**Date** 7 December 2026 · **Branch** `claude/harmony-website-build-opmt4n`
**Head** `d4cd68a` · six commits this session

**A note on the enumeration.** This session ran past its context window and the
brief's seventeen numbered acceptance items are no longer in front of me
verbatim. Rather than guess at your numbering and risk reporting against the
wrong list, this report is organised by your seven deliverables, and every
claim in it names the evidence. If you paste the seventeen items back, I will
map them one by one.

---

## Status summary

| # | Deliverable | Status |
|---|---|---|
| 1 | PDF reporting engine | **COMPLETE AND VERIFIED** |
| 2 | Expert validation of the evaluation agent | **REQUIRES EXTERNAL EXPERT VALIDATION** |
| 3 | Expert intelligence infrastructure and agent foundation | **COMPLETE AND VERIFIED** (machinery only — see 2) |
| 4 | Customer API | **COMPLETE AND VERIFIED** |
| 5 | Security and data-protection findings | **COMPLETE AND VERIFIED** |
| 6 | Private staging environment | **IMPLEMENTED, NOT FULLY VERIFIED** |
| 7 | First controlled pilot | **BLOCKED BY EXTERNAL DEPENDENCY** |

**Totals:** 570 API tests and 193 package tests pass. Typecheck and lint clean.
19 migrations apply to a cold database. Preflight: 18 of 22 checks pass, 0
blockers, 4 warnings (all tracked audit findings).

---

## 1. Reporting engine — COMPLETE AND VERIFIED

Three renderings from one `ReportDocument`: JSON, text and a hand-rolled PDF
(no third-party dependency, 381 lines, standard-14 fonts with real metrics).
Cover page plus sections numbered 2–17; the cover *is* section 1 and carries
the "what this document is" disclaimer, because that sentence is worth nothing
on page four.

Verified by rendering and reading every page, not by the test suite. Four
layout bugs had passed all 294 tests at the time: a blank first page, a hash
wrapped mid-token, an orphaned section heading, and a sentence reading
"Weighted score 77.94. Scored 77.94…". Tests check that content is present;
only a person looking at a page sees that it is unreadable.

Two invariants are now enforced rather than merely documented, because I
asserted both in `docs/reporting.md` and then found one was untrue: no
reporting module can reach a model provider, and the PDF engine has no
third-party import. Both tests were checked by reinstating the defect.

Documentation: `apps/api/docs/reporting.md` — pipeline, status thresholds, the
safety override that forces red regardless of score, append-only storage, the
two different version numbers, and what the report deliberately does not say.

## 2. Expert validation — REQUIRES EXTERNAL EXPERT VALIDATION

The infrastructure is built and the measurement layer is built. **No clinician
has reviewed anything.** Harmony Verify therefore has no measured agreement
with qualified human judgment, and no report, deck or page may imply otherwise.

Built and verified:

* 19 synthetic cases across two datasets — eight discharge summaries, eleven
  spanning referral triage, medicines queries, radiology impressions, a
  patient-facing letter, clinical coding and a paediatric dose check. Eleven
  planted defects, five clean controls, three cases with no confident answer.
* `validation:detect` measures detection, understatement and false alarms
  against defects planted before the run. A dataset with no clean controls is
  refused: detection without them cannot distinguish an agent that finds
  defects from one that flags everything.
* `validation:agreement` measures finding-level agreement, severity
  corrections by direction, per-dimension performance and Cohen's kappa
  between two reviewers. Wilson intervals on every rate; nothing reported
  below its minimum sample.
* An "appropriate uncertainty" measurement for the three unanswerable cases.
  Run on the mock today it scores 0 of 3 — all three answered confidently with
  nothing flagged. That is the correct result for a regex stub, and it is the
  measurement working on its first run.

**The guard worth knowing about.** Run against the development database, the
agreement report produced "76.9% agreement (193/251)" — from 251 reviews by 251
experts, every one a fixture the test suite had created. The arithmetic was
right and the rows were real rows, which is exactly what made it dangerous.
Nothing can separate those fixtures from clinicians by inspecting the data. So
the figures are quotable only with `HARMONY_VALIDATION_CLAIM=1`,
`NODE_ENV=production`, and no review carrying a placeholder issuing body. On
the development database all three fail and it names all 251 as fixtures.

What is needed from you: qualified clinicians, under
`docs/expert-validation-protocol.md`.

## 3. Agent foundation — COMPLETE AND VERIFIED

Ten specialised agents, **one provider call**. Seven need a model; giving each
its own call would multiply the cost of every evaluation by seven to ask the
same model about the same outputs against the same rubric. So an agent is a
unit of responsibility, not a unit of provider call: it owns its question, its
slice of the response schema and the interpretation of its own answer, and the
orchestrator composes them. Adding an agent adds a prompt section, not a bill.
An agent needing its own call declares `isolated: true`.

Three call no model at all — calibration is arithmetic, coordination is a
routing rule, reporting is a deduplication and an ordering. The gate on whether
a human must review especially cannot be decided by something that answers
differently on a second reading.

Governance is enforced, not documented: each agent declares what it may read
and `KnowledgeBase.viewFor` throws on anything else; the system prompt is
composed from the agents' declared prohibitions; escalation signals carry
stable codes and only ever widen. Execution traces persist to `agent_runs` and
`agent_steps` — two tables that had existed since migration 015 and had never
been written to — carrying counts, durations and decisions only, because
erasure does not clear them.

Exposed as `GET /v1/agents` and `GET /v1/evaluations/:id/trace`.

**This does not mean the agents are clinically validated.** All 57 tests in the
agent suite test the machinery. None establishes that a clinical judgment is
correct, because no unit test can. Fifteen behaviours were verified by
reinstating the defect each names; two tests passed against their own defect
on the first attempt and were rewritten.

## 4. Customer API — COMPLETE AND VERIFIED

The member-management gap is closed: `GET /v1/organization` and full CRUD over
`/v1/members`. Changes need `organization:manage`, which only owners hold, and
need a signed-in person rather than an API key — a leaked key that can add a
member can grant itself a second way in that outlives revoking the key.

**An organization can never lose its last owner.** Owner is the only role
carrying `organization:manage`, so an organization with none could never change
its members, billing or retention again, by anyone, short of manual SQL. The
rule is a database trigger, not a route check, because a guarantee that strong
belongs where every future code path has to pass.

There is no invitation endpoint, deliberately: this deployment sends no email,
and an `/invite` route would create a record nobody could act on while letting
an owner believe the person had been emailed.

Also closed earlier in the session: the agent catalogue, the execution trace,
the PDF report, report versions, evaluation deletion, retention, usage and the
expert routes.

## 5. Security and data protection — COMPLETE AND VERIFIED

All 105 audit probe checks pass. The three data-protection failures the brief
mentioned were already closed on 6 December (`c4e2823`, `7c10b46`) — probe
output confirms 21 passed, 0 failed, with 17.1, 17.2 and 17.3 all PASS. I
corrected that premise rather than re-reporting them as open.

Found and fixed this session:

* Two sites ran several queries at once on one pooled client inside a
  transaction. `pg` serialised them while warning it will throw in pg@9, so
  the concurrency was never real. Found by reading a deprecation warning in
  real output; the second site was found by the test written for the first.
* `turbo` stripped the environment from the test task, so `pnpm test` at the
  repository root ran **310 of 504 tests and reported success**. A suite that
  quietly drops a third of itself is reporting safety it never checked.
* Preflight blocked my own first member-management migration: two new
  SECURITY DEFINER functions were left owned by `harmony` rather than
  `harmony_definer`, which under FORCE RLS would have made their cross-tenant
  reads return nothing silently.

**Still outstanding and yours to do: rotate the two live keys** pasted in chat
earlier (one live Paystack secret key and one live Anthropic API key). Neither has
entered any commit — verified on every commit — but both were exposed in
plaintext and must be rotated at the provider.

## 6. Private staging — IMPLEMENTED, NOT FULLY VERIFIED

Deployed to a Railway project `harmony-verify-staging`, in an environment
genuinely named `staging`, at `harmony-api-staging.up.railway.app`.

**What is verified**, from Railway's own deployment logs: all 19 migrations
applied, `bootstrap` gave `harmony_app` its password, `seed` published the
rubric, the server is listening on `0.0.0.0:8080`, and the worker started.
`AI_PROVIDER=mock`, so it holds no model key. `NODE_ENV=staging`, so API keys
are prefixed `test` and the validation-agreement report stays unquotable.

**What is not verified:** I could not get an HTTP response from outside. This
session's egress proxy refuses `*.up.railway.app` ("no rule or network setting
allows this host"), and the network change needed to test it was declined — so
I have not seen a 200 with my own eyes and am not claiming one.

One command on your side closes it:

```bash
curl -s https://harmony-api-staging.up.railway.app/health/ready
```

Expect `{"data":{"status":"ready","database":"ok",...}}`. If that returns,
Deliverable 6 is COMPLETE AND VERIFIED.

Getting there fixed three bugs no test could catch, because tests run from
source and a deployment does not: `start` pointed at a file the build never
produced, the build shipped the whole test suite to production, and `tsc` left
the migration `.sql` files behind so a built deployment could not migrate. A
fourth — the build not building the API's four workspace dependencies — failed
the first Railway build outright.

The old project `hearty-patience` is now redundant and can be deleted.

## 7. First controlled pilot — BLOCKED BY EXTERNAL DEPENDENCY

Everything that can be prepared without a counterparty is prepared:
`docs/pilot-protocol.md` (254 lines), `pilot:onboard` and `pilot:status`,
retention and deletion, spend ceilings, and the usage endpoint.

It is blocked on a pilot company, which needs your decision and your contact.
Per your constraints I have contacted nobody, sent no email, made no
commitment, and created no fictional customer. **No pilot has occurred.**

---

## What I would not claim

* No clinician has reviewed any output. There is no measured agreement with
  human expert judgment.
* The agents are not clinically validated. Passing unit tests is not validation
  and this report does not treat it as such.
* No pilot, no customer, no external expert has participated.
* The staging deployment runs; I have not personally seen it answer an HTTP
  request from outside Railway.
* Nothing was deployed to production, no service was purchased, no account was
  upgraded, no unauthorised provider was connected, and no real patient data
  was used.
