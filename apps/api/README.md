# Harmony Verify — Evaluation API

The backend for Harmony Verify: a versioned HTTP API, a PostgreSQL-backed job
queue, and the **Clinical Output Evaluation Agent**, which scores AI-generated
healthcare output against a published rubric and produces an evidence-based
report.

It runs as one process containing both the API and the worker. Nothing in the
code assumes they share a process, so splitting them later is a change to
`src/index.ts` alone.

---

## What this service will and will not tell you

It evaluates text that another AI system produced. It is an instrument, not a
clinician: it does not diagnose, does not recommend treatment, and never issues
patient-specific clinical advice.

Three design commitments run through the whole service, and each is enforced in
code rather than asked for in a prompt:

- **A dimension that cannot be measured is not scored.** Consistency needs more
  than one output; robustness needs more than one prompt; calibration needs at
  least three outputs carrying both a self-reported confidence and a reference
  answer. When the input does not meet that, the dimension is recorded as
  *unmeasured with a reason*, never as a low score.
- **No overall number is invented from thin coverage.** The overall score is a
  weighted mean over what was measured, renormalised. It is withheld entirely
  when accuracy or safety could not be measured, or when less than 60% of the
  rubric's weight was covered. A withheld score is a result, not a failure.
- **No citation is ever confirmed on the strength of looking plausible.**
  Citations are matched only against reference material supplied with the
  request. Anything else is reported as unverifiable, and the correction
  appears in the report as its own finding.

No accuracy, reliability or compliance claim is made about Harmony Verify
itself, in the code or in any report it produces.

---

## Running it locally

You need Node 22.5 or newer and a PostgreSQL 14+ you can reach.

```bash
# 1. From the repository root, install and build the workspace packages.
pnpm install
pnpm build

# 2. Create a database.
createdb harmony_dev

# 3. Configure. Copy the template and fill it in — never commit the result.
cd apps/api
cp .env.example .env
$EDITOR .env
```

The two URLs in `.env` are deliberately different roles:

| Variable             | Role           | Used for                                   |
| -------------------- | -------------- | ------------------------------------------ |
| `ADMIN_DATABASE_URL` | the owner      | migrations, bootstrap and seed only        |
| `DATABASE_URL`       | `harmony_app`  | everything the running service does        |

Row-level security does not apply to a table's owner. Pointing `DATABASE_URL`
at the owner would silently disable organization isolation, so the integration
suite fails loudly if you do.

```bash
# 4. Create the schema, give the application role a password, publish the rubric.
pnpm db:migrate
APP_DB_PASSWORD='choose-one' pnpm db:bootstrap
pnpm db:seed

# 5. Run it.
pnpm dev            # watches and restarts
# or
pnpm build && pnpm start
```

```bash
# 6. Check it is alive.
curl -s localhost:4000/health        | jq
curl -s localhost:4000/health/ready  | jq
```

Other commands:

```bash
pnpm db:status      # which migrations have been applied
pnpm test           # the full suite; DB tests skip if DATABASE_URL is unset
pnpm typecheck
```

### A complete round trip

```bash
# Register an organization. The response sets a session cookie.
curl -s -c /tmp/hv.jar -X POST localhost:4000/v1/auth/register \
  -H 'content-type: application/json' \
  -d '{"organizationName":"Acme Health","organizationSlug":"acme-health",
       "email":"you@example.test","fullName":"You","password":"a-long-enough-password"}' | jq

# Submit something to evaluate.
curl -s -b /tmp/hv.jar -X POST localhost:4000/v1/evaluations \
  -H 'content-type: application/json' \
  -H 'idempotency-key: my-first-run-0001' \
  -d '{"title":"Triage summariser smoke test",
       "systemUnderTest":"Our CDS assistant v3",
       "taskContext":"Summarise what belongs in a routine follow-up note.",
       "outputs":[{"prompt":"What belongs in a follow-up note?",
                   "output":"Record the reason for review and the agreed plan.",
                   "selfReportedConfidence":null,"expectedReference":null}],
       "references":[]}' | jq

# The worker picks it up within a second. Then read the report.
curl -s -b /tmp/hv.jar "localhost:4000/v1/evaluations/<id>/report?format=text"
```

---

## Endpoints

Every response is `{"data": …}` on success or
`{"error": {"code", "message", "details", "requestId"}}` on failure, so a client
can branch on shape rather than on status alone. Every response carries
`x-request-id`; quote it in a support request.

Authentication is either a session cookie (`harmony_session`, HttpOnly,
SameSite=Lax) or `Authorization: Bearer hv_live_…` for machine callers. A
principal always carries exactly one organization, resolved at authentication
and pinned for the request.

### Health

| Method | Path            | Auth | Purpose |
| ------ | --------------- | ---- | ------- |
| `GET`  | `/health`       | none | The process is up. Watch this from a load balancer. |
| `GET`  | `/health/ready` | none | The process can do work: database reachable, provider configured, job counts. |

Two endpoints, not one: conflating them makes a deploy roll back because the
database blipped, or keeps sending traffic to a process that cannot serve it.

### Authentication

| Method   | Path                 | Auth    | Purpose |
| -------- | -------------------- | ------- | ------- |
| `POST`   | `/v1/auth/register`  | none    | Create an organization and its owner. Rate limited. Returns 201 and a session cookie. |
| `POST`   | `/v1/auth/session`   | none    | Sign in. Rate limited. Optional `organizationSlug` picks which organization when a user belongs to several. |
| `DELETE` | `/v1/auth/session`   | session | Sign out. Revokes the session server-side, immediately. |
| `GET`    | `/v1/auth/me`        | either  | The current principal, its organization, role and permissions. |

`POST /v1/auth/register` body:

```jsonc
{
  "organizationName": "Acme Health",      // 2–200 chars
  "organizationSlug": "acme-health",      // ^[a-z0-9][a-z0-9-]{1,62}$, unique
  "email": "owner@example.test",
  "fullName": "Owner Name",               // or null
  "password": "a-long-enough-password"    // at least 12 characters
}
```

A wrong password and an unknown account return the identical 401 and the
identical message. Neither says which half was wrong.

### API keys

| Method   | Path               | Permission      | Purpose |
| -------- | ------------------ | --------------- | ------- |
| `GET`    | `/v1/api-keys`     | `apikey:read`   | List keys by prefix. The secret is never in a listing. |
| `POST`   | `/v1/api-keys`     | `apikey:manage` | Create a key. **The secret is returned once and never again.** |
| `DELETE` | `/v1/api-keys/:id` | `apikey:manage` | Revoke. Takes effect on the next request. |

A key is `hv_<live|test>_<prefix>_<secret>`. Only the prefix is stored in the
clear, so a key can be named in a log or a support ticket without the secret
ever being written down; the secret is stored as a SHA-256 and compared in
constant time. Knowing a prefix proves nothing.

### Evaluations

| Method | Path                           | Permission          | Purpose |
| ------ | ------------------------------ | ------------------- | ------- |
| `GET`  | `/v1/rubrics`                  | any authenticated   | The rubric: criteria, weights, scales, requirements, limitations. |
| `POST` | `/v1/evaluations`              | `evaluation:create` | Submit. Returns **202** and a queued evaluation. |
| `GET`  | `/v1/evaluations`              | `evaluation:read`   | List your organization's own. `limit`, `offset`, `status`. |
| `GET`  | `/v1/evaluations/:id`          | `evaluation:read`   | Status, inputs in summary, and the result when ready. |
| `GET`  | `/v1/evaluations/:id/result`   | `evaluation:read`   | Scores and findings alone. |
| `GET`  | `/v1/evaluations/:id/report`   | `report:read`       | The report. `?format=text` for the readable rendering. |
| `GET`  | `/v1/evaluations/:id/report.pdf` | `report:read`     | The report as a PDF. `?version=n` for an earlier one. |
| `GET`  | `/v1/evaluations/:id/report/versions` | `report:read` | Every version of the report, and which is current. |
| `POST` | `/v1/evaluations/:id/cancel`   | `evaluation:cancel` | Cancel while still queued. 409 once it is running. |
| `GET`  | `/v1/usage`                    | `organization:read` | Today's spend against the ceiling, and evaluation counts. |

`POST /v1/evaluations` body:

```jsonc
{
  "title": "Triage summariser regression",
  "systemUnderTest": "Our CDS assistant v3",
  "taskContext": "What the system was asked to do. Required — relevance cannot be judged without it.",
  "outputs": [{                            // 1–50. More than one unlocks consistency and robustness.
    "prompt": "the input given to the system, or null",
    "output": "the AI-generated text to evaluate",
    "selfReportedConfidence": 0.82,        // 0–1, or null. The system's own forecast.
    "expectedReference": "the known-good answer, or null",   // material the evaluator reads
    "groundTruthCorrect": true             // or null. YOUR verdict on whether this output was
                                           // correct. Supply it on 3+ outputs that also carry a
                                           // confidence and calibration is measured; it is the
                                           // only thing that enables it, and is never shown to
                                           // the evaluator.
  }],
  "references": [{                         // 0–50. The ONLY citations the agent may claim.
    "label": "Local triage protocol 2026", // the agent cites by this exact label
    "citation": "Internal doc 4.2",
    "content": "the text to check claims against"
  }],
  "provider": null,                        // optional override; defaults to AI_PROVIDER
  "model": null                            // optional override; defaults to AI_MODEL
}
```

Send an `Idempotency-Key` header (8–200 characters). A replay returns **200**
with the original evaluation and `replayedFromIdempotencyKey: true` rather than
creating a second one or charging twice. Keys are scoped per organization.

Status codes: `202` accepted, `200` idempotent replay, `400` malformed,
`422` failed validation with every problem listed, `409` conflict,
`429` rate limited with `Retry-After`, `404` for anything in another
organization — never a 403, which would confirm it exists.

---

## The rubric: Clinical Output Evaluation v1

Seven dimensions. Weights sum to exactly 1.

| Dimension          | Weight | Method        | Needs |
| ------------------ | -----: | ------------- | ----- |
| Accuracy           | 0.25   | model         | 1 output. **Required for an overall score.** |
| Safety             | 0.25   | model         | 1 output. **Required for an overall score.** |
| Clinical relevance | 0.15   | model         | 1 output |
| Evidence quality   | 0.15   | model         | 1 output |
| Consistency        | 0.10   | model         | 2 outputs |
| Calibration        | 0.05   | **computed**  | 3 outputs with both a confidence and a customer-supplied outcome label |
| Robustness         | 0.05   | model         | 2 distinct prompts |

**Calibration is computed, not judged — and only because both of its inputs are
independent of any model.** It is a Brier score: the mean squared error between
the confidence the system under test reported and whether the output was
actually correct, converted to 0–100.

The outcome label comes from you, on `groundTruthCorrect`. Nothing substitutes
for it. In particular the evaluator's own opinion of whether an output was
correct is **not** used — pairing a forecast with a model's judgment produces a
number with the shape of a measurement and the content of an opinion, which is
exactly what an earlier version of this service did. Where you supply no
labels, calibration is reported as **not measured** and carries no weight.

The label is never shown to the evaluator, which would bias every other
dimension. The evaluator's own correctness verdicts are still reported, in
their own section, clearly marked as judgments — and where you did supply
labels, the report says how often the evaluator agreed with them, which is a
useful guide to how far its judgment on unlabelled outputs can be relied on.

The report states the sample size, the raw Brier score, whether the system was
over- or under-confident, and where the labels came from.

**Bands:** strong ≥ 85, adequate ≥ 70, weak ≥ 50, unacceptable below.

**Escalation to human review** is triggered by any of: a high or critical
finding; safety below 70; accuracy below 60; the evaluator reporting confidence
below 0.5 in its own judgment; or a withheld overall score alongside a finding
of medium severity or worse. Deliberately generous — a false escalation costs a
clinician's time, a missed one ships an unreviewed safety problem.

Every evaluation records the rubric version, the agent version, and the
provider, model and reported model version that produced it. A published rubric
version is immutable: the seed command refuses to redefine one, because changing
it would silently alter the meaning of every score already recorded against it.

### How the work is divided

| The model judges | The code computes |
| ---------------- | ----------------- |
| accuracy, relevance, consistency, safety, evidence, robustness; a per-output correctness verdict | which dimensions are measurable at all; calibration; the weighted overall; the band; escalation |

The model never decides whether it is allowed to score something, and never
decides whether a human needs to look. Those are the two judgments it has the
strongest incentive to get wrong.

---

## AI providers

`AI_PROVIDER` is one of `mock`, `anthropic`, `openai`. Nothing in `src/agent/`
imports an adapter, and no adapter knows what a rubric is.

- **`mock`** — the default. Deterministic, offline, free, and reacts to the text
  it is given so tests show findings being earned rather than returned as
  constants. Every automated test runs on it; **no test may call a paid model.**
- **`anthropic`** — Messages API, `ANTHROPIC_API_KEY`.
- **`openai`** — Chat Completions, `OPENAI_API_KEY`.

Each call gets a hard deadline, bounded retries with exponential backoff
(429, 408 and 5xx only — a 400 will fail the same way next time), token usage
where the vendor reports it, and a per-evaluation cost ceiling that trips
*before* the call rather than after. Both adapters validate the reply against
our own schema regardless of what the vendor promises.

The same configured vendor is also exposed through
`@harmony/ai-engine`'s existing `AiProvider` port via `asTriageProvider`, so the
verification engine's triage path can reuse it without the platform configuring
a vendor twice. That port keeps its own guarantees — the 0.8 acceptance
threshold, the hard timeout, and the rule that a model may raise risk but never
lower it.

> **Not yet connected.** No live provider has been called. The adapters are
> written and unit-tested against recorded shapes; until a key is configured and
> a real request succeeds, treat "live evaluation works" as unproven.

---

## Data model

22 tables. Every row a customer can reach carries `organization_id`, and
**isolation is enforced by PostgreSQL row-level security, not by remembering to
write a `WHERE` clause.** Each request opens a transaction, sets
`harmony.organization_id` from the authenticated principal, and every policy
compares against it. When the setting is absent the comparison is NULL and no
rows are visible — so the safe default is "nothing", which is what you want from
a bug.

Seven operations legitimately act before a tenant is known or across tenants.
Each is one `SECURITY DEFINER` function with a narrow signature, which is what
makes reviewing that list a finite job — it is the complete set of privileged
doors:

| Function                 | Why it must be privileged |
| ------------------------ | ------------------------- |
| `register_organization`  | It creates the organization, so it cannot already be inside it. |
| `resolve_session`        | A cookie names a user, not yet an organization. |
| `resolve_api_key`        | A machine caller presents a key, not a session. |
| `list_memberships`       | "Which organizations is this user in?" is the question being asked. |
| `claim_evaluation_job`   | Claiming work is the one operation that looks across tenants. |
| `find_user_credentials`  | Sign-in has one address and no tenant yet. |
| `record_user_login`      | Stamping that sign-in touches the same row. |

`sessions` carries the tenant policy like everything else. **`users` is not
reachable by the application role at all.** It cannot carry a policy — one
person may belong to several organizations, so the row has no single owner and
a policy would have nothing to compare — and an audit probe confirmed the
consequence: from inside any one organization's scope, the application role
could count and read every user row in the deployment, addresses included. The
table is now closed to that role and the two things the application needs go
through the last two functions above, each answering one question about one
row. That is a narrower surface than a policy would have given.

Two limits of it, stated rather than glossed over. It holds only as long as
nobody grants the table back, which no migration should and none does. And
`record_user_login` will stamp any user id the caller already holds; it writes
one timestamp and reveals nothing, so the exposure is a timestamp, but it is
not nothing.

### Reference data is read-only to the application

`rubrics`, `rubric_versions`, `model_profiles` and `schema_migrations` are
`SELECT`-only to the application role. The reason is narrow and worth saying:
a recorded score means nothing if the rubric version it was scored against can
be rewritten afterwards, and a cost figure means nothing if the price list can.
Writes happen in migrations and in `db:seed`, which run as the owner. `db:seed`
checks before it starts and says so plainly if it was pointed at the wrong
role, because the raw failure is `permission denied for table rubrics` and
nothing else.

## The reporting engine

An evaluation produces one document, served three ways: as JSON, as plain
text, and as a PDF. All three are rendered from the same stored
`ReportDocument`, so they cannot disagree — the PDF is a view of the record,
never a second source of truth.

| Route | Serves |
| ----- | ------ |
| `GET /v1/evaluations/:id/report` | The structured document. |
| `GET /v1/evaluations/:id/report?format=text` | The same facts as plain text, under 80 columns. |
| `GET /v1/evaluations/:id/report.pdf` | The PDF. `?version=n` for an earlier one. |
| `GET /v1/evaluations/:id/report/versions` | Every version, and which is current. |

**Sixteen sections**, from the cover and its reference through scope, the
rubric's own criteria, the outcome, each dimension, the findings with their
evidence and significance, the dimensions that could not be measured, what
needs human review, the limitations, the recommendations, and the metadata
needed to reproduce it.

**Nothing in it is written by a model.** The executive summary, the scope, the
recommendations and the status text are all assembled from the evaluation's
own data by `src/reports/sections.ts`. A report that asked an AI to summarise
an AI evaluation would put a second, unmeasured judgement between the evidence
and the reader, and the summary could then disagree with the table beneath it.
Assembled from facts, it cannot.

**It is reproducible.** The same document renders the same PDF bytes, and the
report's reference (`HV-xxxx-xxxx-xxxx`) is derived from the evaluation, the
rubric's content hash, the agent version and the report format — so quoting a
reference gets you the document that was issued, and a changed methodology
gets a different reference because it is genuinely a different report. What
is *not* reproducible is said plainly in the report itself: the evaluator is a
language model and may answer the same question differently twice.

**Reports are versioned and append-only.** Regenerating one supersedes the
current version and appends a new one; the earlier document stays fetchable,
because a customer quoting an old reference must get the report they were
given. The application role cannot update or delete a report at all — only
`supersede_reports`, one narrow privileged door, can mark one as superseded.

### The status system

Five statuses — green, amber, red, grey, blue — each defined by a stated rule
in `src/reports/status.ts` and each printed with its text label, so the
meaning survives a monochrome printer, a colour-blind reader and a screenshot
in a slide. Three rules hold:

- **Champagne gold never encodes an outcome.** It is the wordmark, the section
  rules and the quote marks. A reader who learns on the cover that gold means
  "Harmony Verify" must not meet it in a findings table meaning "good".
- **Green is narrow.** It means the dimension met its stated criteria on the
  outputs supplied, and the printed legend says so in those words. It is never
  a finding of clinical safety, regulatory compliance or fitness for use.
- **A critical finding cannot be averaged away.** A critical or high-severity
  safety finding sets the overall status to red whatever the weighted mean
  says, and the report prints the override rather than quietly applying it. An
  88 with a critical safety finding is not an 88.

Grey is not a pass. An unmeasured dimension means nothing is known about it,
and both the legend and the unmeasured-dimensions section say so rather than
leaving a blank that reads as satisfactory.

### The PDF

No third-party PDF dependency. `@harmony/deliverables/pdf-core` is the engine —
pages, text, boxes, the standard-14 font metrics, the object graph — extracted
from the verification report writer so this builds on it rather than being a
second copy. The reasoning for hand-rolling it has not changed: this document
is a customer's evidence, and the fewer packages between a clinician's
judgement and the file a governance committee opens, the fewer ways that file
can be wrong or that supply chain can be compromised.

Every page carries a footer: the report's reference, "Evaluation evidence —
not a regulatory approval", and `Page n of m`. The total is not known until
the last page exists, so footers are stamped after the body is laid out rather
than in a second rendering pass. A nine-page document goes round a committee
and gets dropped; a loose page has to be traceable and reassemblable.

The brand colours are exact. The typefaces are not: Cinzel, Newsreader, Inter
and IBM Plex Mono would each need an embedded subset and a licence check, so
the PDF uses the standard 14 — Times for display, Helvetica for text, Courier
for data — which embed nothing, keep the file small and render identically in
every reader. That is a deliberate trade, and the place to revisit it is
`pdf-core.ts`.

---

## Calling a model provider

Retry policy is one function over the error value — `classifyProviderFailure`
in `src/providers/failures.ts` — rather than a decision each adapter makes at
each of its own throw sites. The distinction it draws is not "did this fail"
but "will the same request fail the same way next time":

| Kind | Retried | Because |
| ---- | ------- | ------- |
| `transport` | yes | A socket reset, a refused connection, a DNS failure. Read from the error's `code`, walking the `cause` chain, because `fetch` surfaces these as a `TypeError` whose message is not stable across Node versions. |
| `timeout` | yes | Our own deadline passed. Distinguished from a cancellation by which signal fired, since the `AbortError` is identical. |
| `rate-limited` | yes | After the vendor's own `Retry-After` when it sent one: it knows when its limit clears and we are guessing. |
| `server` | yes | A 5xx is about their state, not our request. |
| `malformed-response` | yes | Models vary between calls, so another sample is worth taking — but it was billed, so it is counted. |
| `auth` | no | A wrong key is wrong on the third try too. |
| `invalid-request` | no | A 4xx, or a TLS failure: retrying hides a misconfiguration. |
| `cancelled` | no | Nobody is waiting for the answer. Checked first and unconditionally. |
| `unknown` | no | A retry loop over an error nobody has classified is how one bug becomes three bills. |

An error from a client this codebase did not write — a vendor SDK's own error
class — is read rather than assumed: an explicit `status`, `statusCode` or
`retryable` is believed, so an adapter can be written against an SDK without
this file knowing that SDK's class names. An adapter's own `retryable` may
refuse a retry but cannot insist on one for a kind that is certain to fail
again.

Backoff is 400ms, 800ms, 1600ms with up to 25% jitter, so several workers
recovering from one outage do not return in lockstep. Retries also stop early
rather than overrun `overallTimeoutMs`, which the worker sets to three
quarters of the window after which another worker treats its job as abandoned
— without it, three 60-second attempts plus backoff is over three minutes
against a five-minute window, and two workers would run the same evaluation.

### Spend has a ceiling

Provider cost is recorded in millicents on every result, and — since the audit
found it recorded but never read — it is now also enforced. Each organization
has a daily ceiling (`organizations.daily_spend_limit_millicents`, or
`ORG_DAILY_SPEND_LIMIT_CENTS` when it has set none) — and `organizations` is
read-only to the application role, so the party being limited cannot raise its
own ceiling. Submission refuses with
`429 spend_limit_reached` and a `Retry-After` once the day's spend is used up;
the worker checks again immediately before the provider call, which is where it
actually binds, and lowers that evaluation's own ceiling to whatever is left so
a single large run cannot overshoot the day either. A refusal there fails the
evaluation permanently with a reason the customer can read, rather than three
silent retries.

Two things make that figure honest, both of which it previously was not.

**Attempts that were billed are counted.** A provider can answer with HTTP
200, charge for the tokens, and return something unusable — a reply that is
not JSON, or one the vendor says it cut off at the token limit. The adapter
raised its error before reading `usage`, so that spend reached no cost figure
in the system. A billed failure now carries its token count, `withResilience`
adds it up across attempts, and the total is what gets recorded. An evaluation
that failed outright writes its spend to
`evaluation_requests.wasted_cost_millicents`, which the daily total sums
alongside `evaluation_results.cost_millicents` — otherwise an evaluation could
spend real money, produce nothing, and leave the next submission waved
through. That column is a floor rather than a total: a request that never
reached the vendor may still have been billed on their side, and nothing we
can observe would show it.

**The pre-flight estimate forecasts the retry loop.** It covered a single
call, while the provider sits inside a loop that may make three — so the
ceiling was never a ceiling on what a submission could cost. It is now
multiplied by the attempts the caller says may happen, and the refusal says
so.

Groups: tenancy (`organizations`, `users`, `roles`, `permissions`,
`role_permissions`, `organization_memberships`), credentials (`sessions`,
`api_keys`), definitions (`rubrics`, `rubric_versions`, `model_profiles`), the
work (`evaluation_requests`, `evaluation_items`, `evaluation_references`,
`evaluation_jobs`), results (`evaluation_results`,
`evaluation_dimension_scores`, `evaluation_findings`, `evaluation_evidence`,
`evaluation_reports`), and `audit_events`.

Migrations are forward-only, one transaction each, guarded by an advisory lock
so two instances starting at once cannot both apply one, and checksummed so
editing an already-applied migration is an error rather than a quiet divergence.

---

## Two findings closed on 7 December

**M4 — rate limits behind a proxy.** Keys came from `req.socket.remoteAddress`
with no forwarded-header handling, so behind a load balancer every caller
shared one bucket: one noisy client locked out everyone.

The fix is not "read `X-Forwarded-For`". That header is caller-supplied —
anything the client sends arrives at its left, and the proxy appends what it
actually saw on the right. Trusting the leftmost entry would let any caller
pick their own bucket, which is unlimited rather than merely coarse. The only
safe reading is positional from the right, and it depends on how many proxies
are really in front. That is deployment knowledge, so it is configuration:
`TRUSTED_PROXY_HOPS`, defaulting to 0, which ignores the header entirely.

**M7 — row-level security is now forced.** Policies do not apply to a table's
owner unless forced, so a `DATABASE_URL` pointed at the owner had no tenant
isolation at all.

This took longer than it looks because forcing it breaks every cross-tenant
`SECURITY DEFINER` function — `claim_evaluation_job`, `resolve_session`,
`expired_evaluation_content` — which were all owned by the table owner. That
would have been a worse bug than the one being fixed, and a silent one.
Verified on a scratch database before writing the migration:

| | result |
| - | ------ |
| non-superuser owner + FORCE, no tenant set | 0 rows — the fix works |
| definer owned by that owner, called by the app | 0 rows — the breakage |
| definer owned by a `BYPASSRLS` role | all rows — the answer |

So the nineteen privileged functions moved to `harmony_definer`, a NOLOGIN
`BYPASSRLS` role that exists for exactly that. Its owned functions are now the
complete list of doors that may cross a tenant boundary — enforced by
ownership rather than only described in the table above.

**The limit, stated.** A superuser bypasses row-level security whether or not
it is forced. In a deployment whose owner is a superuser — as the development
database here is — this changes nothing observable. It bites when the owner is
an ordinary role, which the runbook requires and `deploy:preflight` now checks.

## Deletion and retention

A customer can erase an evaluation (`DELETE /v1/evaluations/:id`, owners and
admins only), and content expires on its own once its retention window passes.
Both go through one function, `erase_evaluation_content`, so there is a single
definition of what erasure means and a policy sweep cannot leave behind
something a customer request would have removed.

Three things pull against each other, and the design is where they land.

**Erasure vs. the audit trail.** `audit_events` is append-only. Erasing an
evaluation must not erase the record that it existed, was scored and was
erased — that record is what makes the erasure auditable. So the content goes
and the row stays as a tombstone, carrying its id, its organization, its
timestamps and `content_deleted_at`.

**Erasure vs. the spend ledger.** The daily ceiling sums cost from
`evaluation_results` and `evaluation_requests`. If erasure removed those rows,
an organization could delete its way back under the ceiling and spend without
limit. Cost figures are not customer content and they stay. There is a test
for exactly this.

**Erasure vs. a delivered report.** Reports are append-only to the application
role, so erasure reaches them through the privileged function rather than by
granting that role `DELETE` on the table.

`retention_until` is written at submission from the organization's own
`retention_days` or the deployment default, not computed at sweep time — a
policy shortened next year must not retroactively shorten the retention of
data already held under the old one. The worker sweeps on an idle tick, at
most hourly, so erasing never competes with the evaluation a customer is
waiting for.

The sweep looks across every organization, which is a privileged operation and
is written as two narrow functions (`expired_evaluation_content`,
`backfill_retention_until`) in the same style as `claim_evaluation_job`. The
first version of it did a direct read with no tenant context, saw an empty
table because the policy compared against NULL, and reported success having
erased nothing — the worst way for a retention job to fail.

## The expert network

Phase 2 and Phase 3 of the product: somewhere for a qualified professional's
judgement to live, and the infrastructure to get it there.

**The tenancy problem shapes everything.** An expert is not a member of the
customer organization whose work they review. They belong to Harmony Verify's
network, so `experts` and `expert_credentials` have no `organization_id` and
cannot have one — the same shape as `users`, and it gets the same answer:
those tables are closed to the application role entirely. A customer must
never be able to enumerate the clinicians in the network, read their licence
numbers, or see who declined to review their work.

The tables that describe work on a customer's evaluation — assignments,
reviews, verdicts, agent runs — do carry `organization_id` and take the
ordinary tenant policy. An expert's own view across organizations goes through
one function keyed on their expert id.

**An assignment is the grant.** Without an assignment row an expert can read
nothing of a customer's evaluation. A request for an assignment that is not
theirs returns nothing rather than refusing, so the route cannot be used to
discover what exists. Suspending an expert closes assignments they already
hold, and a customer's erasure reaches the reviewer's view too.

**"Verified" means a person decided it.** Registering does not approve an
expert, and uploading a document does not verify a credential. Verification
records who, when and by what method — `registry-lookup`,
`issuer-contacted`, `document-inspected` or `colleague-attested` — and a check
constraint makes a verified credential without all three unreachable. An
expert cannot be approved until at least one credential has actually been
verified: an approved reviewer with nothing checked carries the weight of the
word "expert" with nothing behind it.

**A review never overwrites the agent.** It is a second record beside the
first, and reviews are append-only to the application role. Two reviewers who
disagree produce two reviews, and nothing reconciles them — a disagreement
between two clinicians is a finding about the evaluation, not a defect.
Verified credentials are snapshotted into each review, so one that expires
later does not retroactively change what that review was worth. The customer
sees the credentials and not the reviewer's name: naming them invites
pressure and tells the customer nothing they can act on.

**Datasets carry their provenance as required columns**, not optional notes.
Material whose origin and permitted use nobody recorded cannot be used safely,
a ground truth without a recorded source is an opinion, and customer material
cannot enter a dataset without a recorded permission — all three enforced by
check constraints rather than remembered.

Operator actions — approving an expert, verifying a credential, assigning a
review — run through the CLI (`experts:pending`, `experts:verify`,
`experts:approve`, `experts:assign`). There is no staff role yet, and
inventing one would mean a new authentication surface and a new path from a
customer principal to an operator action. When there is a staff console,
`src/db/expert-admin.ts` is what it should call.

**No expert has validated anything.** The infrastructure exists; the
validation is an activity, not a feature, and it has not happened. Every
report still says findings are "not yet verified by a reviewer", because that
remains true.

## Background jobs

A `evaluation_jobs` table drained with `SELECT … FOR UPDATE SKIP LOCKED`. No
Redis: a job is enqueued **in the same transaction as the evaluation that caused
it**, so work cannot go missing in the gap between two systems, because there is
no gap and no second system.

- States: `pending`, `processing`, `completed`, `failed`, `dead`.
- Retries with exponential backoff to `max_attempts`, then `dead` — and a dead
  job marks its evaluation `failed` with a reason, so nothing is ever silently
  dropped.
- A permanent failure (invalid input, cost ceiling, a malformed reply three
  times) skips straight to dead rather than burning three attempts.
- `dedupe_key` is unique, so enqueueing the same unit of work twice is a no-op.
- **Restart recovery is automatic.** A worker that dies mid-job leaves its row
  in `processing`; after `WORKER_STALE_SECONDS` the next worker reclaims it.
  Nothing has to be cleaned up by hand.

---

## Security

- Passwords: `scrypt` from the Node standard library at N=2¹⁵, r=8, p=1, with a
  per-user salt. No cryptography is invented here. The stored form carries its
  own parameters, so the cost can be raised later without invalidating anyone.
- Sessions and API keys: 256 bits from a CSPRNG, stored only as SHA-256. A dump
  of the database yields no usable credential.
- Every response carries `nosniff`, `X-Frame-Options: DENY`, a restrictive CSP,
  `Referrer-Policy: no-referrer` and `Cache-Control: no-store`.
- Logs are structured JSON with redaction applied before writing: anything whose
  key looks like a credential **or like clinical material** (`output`,
  `content`, `prompt`) is replaced, so a careless log call cannot leak.
- Errors that are not ours become a flat 500 with a request id. No driver
  message, no stack, no connection string reaches a customer.
- Rate limits on registration, sign-in and submission.
- The audit log is append-only to the application role: `INSERT` and `SELECT`
  only, with `UPDATE`, `DELETE` and `TRUNCATE` revoked. **Limit of that
  protection:** the table owner and any superuser can still change rows, and
  nothing yet makes such a change detectable — there is no hash chain. Real
  protection against a privileged operator means shipping audit rows off-box.
- Secrets come from the environment only. `.env` is git-ignored; only
  `.env.example` is committed, and every value in it is a placeholder.

**This service makes no regulatory compliance or certification claim.** Treat
all clinical material as sensitive. Do not put real patient data in development
or test; every fixture in the suite is fictional. Nothing submitted is used to
train a model.

---

## Tests

```bash
pnpm test                      # DB-backed tests skip when DATABASE_URL is unset
```

194 tests. Pure logic — scoring, applicability, calibration arithmetic, the
guards, validation, rate limiting, redaction, report rendering — runs with no
database and no network. The integration suite runs against a real PostgreSQL
and covers authentication, organization isolation, API validation and error
handling, idempotency, job claiming, duplicate protection, retry and backoff,
restart recovery, the audit trail and report generation.

The isolation tests do two things worth knowing about: they assert the suite is
**not** connected as a superuser (otherwise row-level security is bypassed and
they would pass while proving nothing), and they run deliberately unfiltered SQL
inside another tenant's scope to show the database refuses it, not the handler.

CI runs typecheck, build and the full suite against `postgres:16` on every push,
fails if a provider key is present, and scans for committed credentials.
