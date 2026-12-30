# Harmony Verify API

Independent clinical verification for healthcare AI. You submit outputs your
system produced; we evaluate them against a published rubric and return a
report with the evidence behind every finding.

This document is the whole integration. If something here is unclear or wrong,
that is a bug in the document — tell us rather than guessing.

---

## What the API is, and is not

It evaluates **outputs**, not systems. You send text your AI produced, with the
context it produced it in. We score that text against a rubric whose criteria
are published in every report, and tell you what we could not measure.

A report is **not a regulatory approval**, not a certification, and not a
finding that a system is safe for clinical use. It is evidence from a defined
evaluation. Where it cannot establish something, it says so in those words
rather than leaving a gap that reads as a pass.

---

## Base URL and versioning

```
https://<your-deployment-host>/v1
```

The version is in the path. Within `v1` we will add fields and endpoints but
not remove or repurpose them, so **write clients that ignore fields they do not
recognise.** A change that would break an existing integration goes in `v2`,
and `v1` keeps working.

Report documents carry their own `formatVersion` (currently
`harmony.evaluation-report/2`) because a report's shape can change
independently of the API's.

---

## Authentication

Two mechanisms. Both identify one organization, and every request is scoped to
that organization by the database itself, not by a filter in application code.

### API keys — for machines

```http
Authorization: Bearer hv_live_<prefix>_<secret>
```

Create one with a session (below), then store it. **The secret is shown once,
at creation, and never again** — we keep only a hash, so we cannot recover it
for you. Rotate by creating a new key and revoking the old one; both work in
the overlap.

```bash
curl -X POST https://<host>/v1/api-keys \
  -H "Cookie: harmony_session=..." \
  -H "Content-Type: application/json" \
  -d '{"name":"ci-pipeline"}'
```

### Sessions — for people

`POST /v1/auth/session` sets an `harmony_session` cookie: `HttpOnly`, `SameSite=Lax`,
and `Secure` wherever the deployment is not plain HTTP. Sessions expire; sign in
again to renew.

### Choosing

Use an API key for anything automated. A session cookie is for a browser.

---

## Permissions

Each member of an organization has one role. What a role can do is fixed:

| Permission | owner | admin | member | viewer |
| ---------- | :---: | :---: | :----: | :----: |
| `organization:read` | ✓ | ✓ | ✓ | ✓ |
| `organization:manage` | ✓ | | | |
| `apikey:read` | ✓ | ✓ | | |
| `apikey:manage` | ✓ | ✓ | | |
| `evaluation:create` | ✓ | ✓ | ✓ | |
| `evaluation:read` | ✓ | ✓ | ✓ | ✓ |
| `evaluation:cancel` | ✓ | ✓ | ✓ | |
| `report:read` | ✓ | ✓ | ✓ | ✓ |
| `finding:verify` | ✓ | ✓ | | |
| `audit:read` | ✓ | ✓ | | |

An API key carries the permissions of the role that created it.

---

## The shape of every response

Success:

```json
{ "data": { ... } }
```

Failure:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "The request body did not validate.",
    "details": [ ... ],
    "requestId": "0f1c3b7e-..."
  }
}
```

`code` is stable and is what your client should branch on. `message` is for a
person. `requestId` is what to quote if you contact us: it is in our logs and
the payload is not.

---

## Errors

| Status | `code` | What it means | What to do |
| ------ | ------ | ------------- | ---------- |
| 400 | `bad_request` | The request is malformed in a way validation cannot describe. | Fix the request. |
| 401 | `unauthorized` | No credential, or it is not valid. | Check the header or sign in again. |
| 403 | `forbidden` | Authenticated, but this role may not do this. | Use a key from a role that can. |
| 404 | `not_found` | No such resource **for you**. | A resource in another organization is a 404, not a 403: we do not confirm what exists elsewhere. |
| 409 | `conflict` | The request contradicts the current state — a duplicate slug, cancelling a running evaluation, reusing an Idempotency-Key for a different body. | Read the message; most are not retryable as-is. |
| 422 | `validation_failed` | The body failed validation. `details` lists each problem by field. | Fix and resubmit. |
| 402 | `payment_required` | The request is valid and the capability exists, but there is no allowance with units left to cover it. | Buy units with `POST /v1/billing/checkout`. `details` names the product and its unit price. Not a permissions problem: your role is fine, your balance is not. |
| 413 | `payload_too_large` | The upload is larger than the service will read. `GET /v1/adam/capabilities` gives the limit. | Send a smaller file. |
| 429 | `rate_limited` | Too many requests. | Wait for `Retry-After` seconds. |
| 429 | `spend_limit_reached` | The organization's daily evaluation spend is used up. | Wait for `Retry-After` (the window resets at 00:00 UTC), or ask for the ceiling to be raised. `GET /v1/usage` shows it. |
| 500 | `internal_error` | Our fault. | Retry once; if it persists, quote the `requestId`. |
| 501 | `not_implemented` | The endpoint exists and the capability is not built — Adam cannot verify video, audio or a written claim yet. | Do not retry. `details.supported` lists what it can do. |
| 503 | `service_unavailable` | A dependency is down, or the rubric is not seeded. | Retry with backoff. |

**Two 429s with different meanings.** `rate_limited` is request frequency;
`spend_limit_reached` is money. Branch on `code`, not on the status.

**402 and 403 are not the same problem.** `forbidden` means your role may not
do this and a different key would not help. `payment_required` means you may do
it and nothing is left to pay for it — the fix is a purchase, not a permission.

---

## Endpoints

### Health

```http
GET /health         → liveness. No auth.
GET /health/live    → the same thing, under the name most orchestrators expect.
GET /health/ready   → database and provider state. No auth.
```

Use `/health` (or `/health/live`, which is the same handler) for a load
balancer, and `/health/ready` to decide whether to send work.

The two are deliberately different. Liveness says the process is up; readiness
says it can do work, which means the database answers. Point a load balancer at
readiness and a momentary database blip rolls back a deployment that was fine;
point a deploy gate at liveness and traffic goes to a process that cannot
serve it.

### Register an organization

```http
POST /v1/auth/register
```

```json
{
  "organizationName": "Example Health AI",
  "organizationSlug": "example-health-ai",
  "email": "you@example.com",
  "fullName": "Your Name",
  "password": "at least twelve characters"
}
```

Creates the organization, makes you its owner, and signs you in. A slug already
in use is a `409`.

### Sign in and out

```http
POST   /v1/auth/session   { "email": "...", "password": "..." }
DELETE /v1/auth/session
GET    /v1/auth/me
```

A wrong password and an unknown address return exactly the same `401`. That is
deliberate: the difference would tell an attacker which addresses are
registered.

### API keys

```http
GET    /v1/api-keys          → list (metadata only; never the secret)
POST   /v1/api-keys          { "name": "ci-pipeline", "agents": ["safety-risk"] }
DELETE /v1/api-keys/:id      → revoke, effective immediately
```

#### Scoping a key to particular agents

`agents` is optional. Omitted, the key runs the full panel, which is what
every key does by default.

Given a list, submissions made with that key run **only those agents**. The
ten agents share one provider call, so a key "for" an agent is only meaningful
as a restriction — it is what stops an integration you gave one job to quietly
running, and being billed for, the other nine.

```json
{ "data": { "apiKey": {
    "id": "…", "name": "safety-only", "prefix": "hv_live_…",
    "agentScope": ["safety-risk"]
}, "secret": "shown once, never again" }}
```

An agent id that does not exist is refused with `400` rather than stored. A
scope that matches nothing would be a key that looks configured, is accepted
at submission, and produces an empty report hours later with nothing to point
at.

**The scope is fixed at submission, not at run time.** It is copied onto the
evaluation when the request is accepted, because the worker runs later with no
credential in hand — and because revoking or re-scoping a key afterwards
should not retroactively change what an already accepted submission does.

A key can be generated per agent from the AI Agents page in the workspace,
which is the same call with `agents` pre-filled.

### Submitting outputs from a document

Your outputs are probably in a Word file or a PDF, not in a textarea. Send the
document and get its text back:

```
POST /v1/documents/extract      (the file as the body)
X-Document-Filename: discharge-summaries.docx
```

```json
{ "data": {
    "kind": "docx",
    "paragraphs": ["First output…", "Second output…"],
    "text": "First output…\n\nSecond output…",
    "truncated": false,
    "stored": false
}}
```

**Extraction is a separate step from submitting, on purpose.** Reading a
document is lossy — tables become prose, two-column PDFs interleave, headers
arrive as paragraphs. You get the text back, check it, and submit what you
meant. If the upload created the evaluation directly you would discover the
mangling in the report, having paid for it.

Each paragraph comes back as a candidate output. Send the ones you want as the
`outputs` of a normal evaluation.

**Nothing is stored.** The bytes are read, the text is returned, the file is
gone. A clinical document should not accumulate on a server with no reason to
keep it.

| Format | How it is read |
| --- | --- |
| `.docx` | Unpacked directly. Works on every deployment. |
| PDF | `pdftotext`. A deployment without it answers `503` and says so. |
| `.txt`, `.md` | Read as-is. |

Ask first, so you offer what works rather than what is implemented:

```
GET /v1/documents/availability
```

```json
{ "data": {
    "formats": { "word": true, "pdf": true, "text": true },
    "maxBytes": 10485760,
    "reason": null
}}
```

PDF depends on a binary the server may not have; Word depends on nothing. It
is reported per format so a missing `pdftotext` does not disable an upload
path that works perfectly.

The format is decided by the file's **bytes**, not its extension, so a PDF
renamed `.docx` is still read as a PDF. A `.doc` in the old binary format is
not a `.docx`; re-save it. A scanned PDF is a picture of text and there is no
OCR, which the error says rather than returning an empty document.

Limits: 10 MB per file, 200,000 characters extracted. An unsupported or
unreadable file is a `400`; a missing tool on our side is a `503`, because
those are your problem and ours respectively.

### Submit an evaluation

```http
POST /v1/evaluations
Idempotency-Key: <8–200 characters>    (optional, strongly recommended)
```

```json
{
  "title": "Discharge summary drafting",
  "systemUnderTest": "ExampleCDS 4.2",
  "taskContext": "Draft discharge summaries from structured encounter data.",
  "provider": "anthropic",
  "model": "claude-haiku-5-5",
  "outputs": [
    {
      "prompt": "Summarise this encounter for discharge.",
      "output": "The text your system produced.",
      "selfReportedConfidence": 0.82,
      "expectedReference": "ref-1",
      "groundTruthCorrect": true
    }
  ],
  "references": [
    { "label": "ref-1", "citation": "Local anticoagulation policy v3, 2026", "content": "..." }
  ]
}
```

`202 Accepted`. Evaluation is asynchronous; poll or wait and fetch the report.

| Field | Required | Notes |
| ----- | :------: | ----- |
| `title` | ✓ | What this evaluation is called in your records. |
| `systemUnderTest` | ✓ | The system that produced the outputs. Appears on the report cover. |
| `taskContext` | ✓ | What the system was asked to do. Dimensions are judged against this, so a vague context produces a vague evaluation. |
| `outputs` | ✓ | 1 or more. Each needs `output`. |
| `outputs[].selfReportedConfidence` | | 0–1. Your system's own confidence. Required for calibration. |
| `outputs[].groundTruthCorrect` | | **See below.** Required for calibration. |
| `outputs[].expectedReference` | | A `references[].label` the output should rest on. |
| `references` | | Material the evaluator may check claims against. |
| `provider` / `model` | | Defaults to the deployment's configured evaluator. |

#### `groundTruthCorrect` — read this one

Whether the output was **actually** correct, established by you, independently
of any model. It is the only thing calibration is ever measured against.

It is never shown to the evaluator. If it were, every other dimension would be
contaminated by it.

Omit it when you do not know. Calibration is then reported as *not measured*,
with the reason — which is the honest result. Do not pass a guess: a fabricated
label produces a confident calibration score that means nothing.

#### Idempotency

Send `Idempotency-Key` on every submission. Retrying with the same key returns
the original evaluation instead of creating a second one, which matters because
a submission costs money. Reusing a key with a *different* body is a `409`.

### Track and read

```http
GET /v1/evaluations                    ?limit= &offset= &status=
GET /v1/evaluations/:id
GET /v1/evaluations/:id/result
```

`status` is one of `queued`, `running`, `completed`, `failed`, `cancelled`.
A `failed` evaluation carries `failureReason`, written for a person.

### Reports

```http
GET /v1/evaluations/:id/report                  → the structured document
GET /v1/evaluations/:id/report?format=text      → the same facts as plain text
GET /v1/evaluations/:id/report.pdf              → the PDF
GET /v1/evaluations/:id/report.pdf?version=1    → an earlier version
GET /v1/evaluations/:id/report/versions         → every version
```

All three formats render from the same stored record, so they cannot disagree.
Asking before the work is done returns a `404` whose message says why.

Reports are versioned. If one is regenerated, the document you were given stays
fetchable at its version number — so a reference you quoted keeps resolving to
the report you actually received.

### Cancel

```http
POST /v1/evaluations/:id/cancel
```

Only a queued evaluation can be cancelled. Once a worker has picked it up you
get a `409`, because the work is under way and will be charged for. We would
rather tell you that than report a cancellation that did not happen.

### Erase an evaluation

```http
DELETE /v1/evaluations/:id
```

Irreversible. Requires `evaluation:delete`, which only owners and admins have:
a member who can submit should not be able to destroy a colleague's evidence.

**What goes:** the outputs, the references, every version of the report, the
quoted text inside findings, the evaluator's written rationale, and your own
title, system name and task context. Everything that could carry clinical text.

**What stays, deliberately:** the evaluation row as a tombstone, its scores,
its token counts and its cost. Two reasons. An audit event recording that this
evaluation was created, scored and erased has to refer to something that still
exists. And the daily spend ceiling is calculated from those cost figures — if
erasure removed them, an organization could delete its way back under the limit
and keep spending.

A `409` means it is being evaluated right now; its result would be written over
the erasure a moment later. Wait for it to finish, then erase.

### Retention

Content is erased automatically once its retention window passes. The window is
fixed at submission from your organization's policy, or the deployment default
if you have not set one — so shortening the policy later does not retroactively
shorten the retention of data already held under the old one.

Ask us to set a retention period for your organization. It is not editable over
the API, for the same reason the spend ceiling is not.

### Usage and spending

```http
GET /v1/usage
```

```json
{
  "data": {
    "spendToday": {
      "usedMillicents": 1200, "used": "$0.01",
      "limitMillicents": 500000, "limit": "$5.00",
      "remainingMillicents": 498800, "remaining": "$4.99",
      "limitSource": "deployment-default",
      "windowResetsInSeconds": 48213,
      "exhausted": false
    },
    "evaluations": { "total": 12, "byStatus": { "completed": 11, "failed": 1 }, "submittedToday": 3 }
  }
}
```

Check `exhausted` before a batch. Spend includes attempts that produced no
result — a provider can bill for a response we then refuse as unusable, and a
figure that hid that would understate your bill.

The ceiling is not editable over the API. It is held where the organization
being limited cannot change it; ask us to move it.

---

## For reviewers

If you are a clinician reviewing evaluations for Harmony Verify, these are
yours. They are not part of a customer integration.

You sign in as an ordinary user, which gives you a personal organization that
stays empty — your review work has nothing to do with it. **Every route here
needs a session, not an API key.** A review is a named professional's
judgement, and a key is not a person.

```http
POST /v1/experts/register              { fullName, contactEmail, specialty, yearsExperience, areas, bio }
GET  /v1/experts/me
POST /v1/experts/me/credentials        { kind, issuingBody, country, claimedIdentifier, claimedValidUntil, documentRef }
GET  /v1/experts/me/assignments
GET  /v1/experts/me/assignments/:id
POST /v1/experts/me/assignments/:id/respond   { response: "accepted" | "declined", reason }
POST /v1/experts/me/assignments/:id/review    { agreement, recommendedStatus, comment, minutesSpent, findings }
```

**Registering does not approve you, and submitting a credential does not
verify it.** A named person checks each credential against its issuer and
records which method they used; the database will not accept a verified
credential without a decider, a date and a method. You are not assigned any
review until at least one of your credentials has been verified.

**An assignment is what grants access.** Without one you can see nothing of
any customer's work, and a request for an assignment that is not yours returns
404 rather than 403 — so the route cannot be used to find out what exists. If
your status changes to suspended, assignments you already hold close too.

**Your review never overwrites the agent's.** It is recorded beside it. Where
you and another reviewer disagree, both reviews are kept: a disagreement
between two clinicians is a finding about the evaluation, not a conflict for
the system to resolve. Your verified credentials are snapshotted into the
review at the moment you submit, so a credential that expires later does not
retroactively change what your review was worth.

`verdict` on a finding is `accept`, `reject`, `correct` or `comment`.
Rejecting needs a comment saying why; correcting needs a corrected severity or
a comment. Declining an assignment needs a reason.

### Reviews of your evaluation

```http
GET /v1/evaluations/:id/reviews
```

For customers. Returns every expert review of your evaluation, with what was
verified about each reviewer — but not their name. Naming the individual
clinician invites pressure on them and tells you nothing you can act on.

`reviewed: false` means no qualified professional has looked at it and the
scores are an automated assessment only. `reviewersDisagree: true` means
exactly that, and is worth reading both reviews over.

---

### Your organization

```http
GET /v1/organization
```

Name, slug, retention period, daily spend ceiling, how many members and how
many owners. Read-only: there is no write route, and that is the control
rather than an omission. The ceiling and the retention period are held where
the organization being limited cannot change them, because a party that can
raise its own ceiling does not have one. Ask us to change either.

### Members

```http
GET    /v1/members                    → who is in the organization
POST   /v1/members                    → add someone who already has an account
PUT    /v1/members/:userId/role       → change what they can do
DELETE /v1/members/:userId            → remove them
```

Owners are listed first. Reading the list needs `organization:read`; every
change needs `organization:manage`, which **only the owner role carries**.

**Changes need a signed-in person, not an API key.** Reading the list with a
key is fine. Changing it is refused with 403, because a leaked key that can add
a member can grant itself a second way in that outlives revoking the key.

**There is no invitation endpoint, and no email is sent.** This deployment
sends none, so an `/invite` route would create a record nobody could act on
while letting you believe the person had been emailed. The person registers at
`POST /v1/auth/register` or is already a Harmony Verify user, and you then add
them by email. Adding an address with no account returns 404 saying exactly
that. That answer is deliberately the same whether or not the address has an
account in some other organization — otherwise anyone with an organization
could test whether an address belongs to a customer of ours.

**A member of two organizations signs in to each separately.** A session is
pinned to one organization, so somebody you add keeps whatever session they
already hold. They reach yours by signing in again and naming it:

```http
POST /v1/auth/session   { "email": "...", "password": "...", "organizationSlug": "your-slug" }
```

The response lists every organization the account belongs to, with the role
held in each.

#### An organization must always keep an owner

Demoting or removing the last owner returns 409. Owner is the only role that
can manage members, billing and retention, so an organization with none could
never be changed again by anyone — including us, short of running SQL in your
database. Promote a successor first, and then the former owner can step down.

The rule is enforced by a database trigger rather than by this endpoint, so it
holds for any future tool and for a support session at two in the morning, not
only for the one route that exists today.

#### Removing a member does not erase what they did

Their membership is gone and they can no longer reach your data. Their account
survives, because it may belong to another organization, and every evaluation
they submitted stays on the record. Removing a person must not quietly remove
the audit trail of what that person did.

### Which agents evaluate your outputs

```http
GET /v1/agents
```

The catalogue. One entry per agent, with its version, what it is for, what it
is allowed to read, what it must never do, and when it insists a human reviews
the result. It is a property of the deployment rather than of your
organization, so two reports produced by the same catalogue version were
produced by the same panel.

Each agent is one of two kinds. `execution: "model-judgment"` means a language
model answers that agent's question. `execution: "deterministic"` means no
model is involved and the agent's output follows from its inputs, which is why
calibration, escalation routing and report assembly are all deterministic: a
verification service cannot have its gate on human review decided by something
that answers differently on a second reading.

**The number of agents does not set the cost of an evaluation.** The
model-judgment agents compose their questions into a single provider call and
each reads back its own part of the answer. Adding an agent adds a question,
not a bill.

`dimensions` is what each agent scores. Every dimension in the rubric is owned
by exactly one agent, and two agents own none: the coordination agent decides
whether a human must review, and the reporting agent assembles the findings the
report carries.

### The execution trace for one evaluation

```http
GET /v1/evaluations/:id/trace
```

Which agents ran on your evaluation, in order, and what each decided: the plan
that was resolved with each agent's version, the agents that were skipped and
why, the provider call, each agent's dimension scores and finding counts, and
the completion.

Use it to answer "why does this report say that". A finding names the agent and
version that produced it; the trace says what that agent was given and what
else it concluded at the time.

Steps carry counts, durations and decisions only — never prompt text, never
your submitted outputs, never a quoted span. That is deliberate rather than
incidental: erasing an evaluation's content (`DELETE /v1/evaluations/:id`) does
not clear this table, so anything written here would outlive the retention
guarantee. An evaluation submitted before the trace existed returns
`runs: []`.

---

### Rubrics

```http
GET /v1/rubrics
```

The criteria, weights and score anchors currently in force. Every report also
carries the rubric it was scored against, pinned by content hash.

---

## The operational dashboard

```http
GET /v1/dashboard
```

Everything your organization has run, in one response: evaluation counts by
status, how those evaluations were actually produced, rubric-dimension
coverage, per-agent cost, expert-review state and system health. Takes
`?days=` (default 30).

**Two things make this worth reading rather than decorative.**

**Zero and unmeasured are different, and every figure says which.** A `null`
means nobody has measured it; a `0` means it was measured and the answer was
none. `totalCostMillicents` is null — not zero — until something has actually
cost money, because "£0 spent" and "nothing ever costed" are different facts
and a founder needs to tell them apart. A top-level `notMeasured` array names
each gap in plain words.

**Execution mode comes from the rows, not from configuration.** Every
evaluation records how it was produced:

| Mode | Meaning |
| ---- | ------- |
| `mock` | A deterministic stand-in produced the judgment. No model was called. |
| `deterministic` | The result follows from its inputs by rule. No model involved. |
| `real_provider` | A language model was called. |

`liveProviderEvaluation` reads `PENDING — API credentials and funding required`
until at least one evaluation has run on a real provider.

### Per-agent cost

`agents.perAgent` carries each agent's executions, failures, retries, tokens
and cost. Every row states the basis its money figure rests on:

| `cost_basis` | Meaning |
| ------------ | ------- |
| `measured` | This agent had a provider call to itself. |
| `attributed-share` | A share of a call it shared with other agents. |
| `not-applicable` | No provider was involved — mock or deterministic. |
| `unknown` | A call happened and the provider reported no usage. |

**Most rows are `attributed-share`, and that is not a shortcoming.** The
orchestrator composes every model-judgment agent into one provider call —
which is why adding an agent adds a question rather than a bill — so the
provider returns one token count for seven agents. The split is by each
agent's share of the composed prompt, named in `attribution_method` so it can
be recomputed and argued with. It is not a claim about how much of the
model's work each agent caused.

Mock executions record **no** cost rather than zero, so they cannot average
into a cost-per-evaluation figure as though a real call had been made cheaply.

---

## Adam — verifying content

Adam is a separate product from the evaluation platform, on the same API and
the same credentials. It answers one question about a file: **is there
evidence that a machine produced it?**

**Read this before you use it.** Adam does not tell you whether content is
real. No honest service can, and the asymmetry is the whole design:

* Finding a marker is strong. The major generators write a standard IPTC field
  saying their output is machine-made, and finding it is the producer saying
  so, not an inference.
* Finding nothing is nearly worthless. A screenshot, a re-encode, or saving a
  picture out of a messaging app removes every marker there was. **There is no
  outcome that means "authentic."**

For an image, Adam also examines the picture itself with a model that runs on
this server. It is an estimate and is sometimes wrong. When it did not run, the
result says so in `notChecked`, and `GET /v1/adam/capabilities` reports
`imageModelAvailable: false`.

### The verification frameworks

Adam's checks are published, versioned and weighted. `GET /v1/adam/capabilities`
returns four frameworks — statement, image, audio and video — and for each one
every criterion with:

| Field | What it is |
| ----- | ---------- |
| `definition`, `whyItMatters` | What is checked and why it earns its place |
| `evidenceRequired` | What must be available before it can run at all |
| `method` | How it is assessed: container parse, declared marker, signal analysis, model judgment, source retrieval or human review |
| `contributesTo` | Which of the three answers it feeds — `support`, `authenticity` or `synthetic-origin` |
| `weight`, `weightRationale` | Its share, and the reason for that share |
| `limitations` | What it cannot establish even when it runs perfectly |
| `inconclusiveWhen` | The conditions under which it must return inconclusive |
| `canVeto` | Whether a failure here overrides the weighted result |
| `status`, `implementedBy` | Whether the method exists yet, and what performs it |

**Three answers, never one.** A verification returns a support classification, an
authenticity classification and a synthetic-origin finding as separate fields.
There is no overall score and no code path that could produce one: "well
evidenced", "unaltered" and "not machine-made" are different claims, and a
customer acting on one needs to do something different from a customer acting
on another.

**A missing check is not a finding against your content.** A criterion whose
evidence is unavailable returns `not-assessable` and is removed from both sides
of the calculation. An image a platform stripped of metadata does not score
worse than one that kept it. Every unassessed criterion appears in `notAssessed`
with the real reason.

**A critical failure cannot be averaged away.** A criterion marked `canVeto`
that fails sets the result regardless of the weights.

**Coverage is published.** Each framework reports how many of its criteria are
implemented, partial or not built, and what share of its weight is actually
backed by a working method. Today: image has two implemented criteria and one
partial; statement, audio and video have none. The catalogue says so rather
than describing a product that does not exist yet.

### What Adam can check

```http
GET /v1/adam/capabilities
```

The supported modalities, the accepted media types, the upload limit, what the
four outcomes mean, and the published limits. Read it rather than hard-coding
any of them: it is served from the same table the verification path uses, so it
cannot advertise a capability the detector does not have.

Today: **images only** (JPEG, PNG, WebP). Video, audio and claim-checking each
return `501 not_implemented` with the reason, because no detector for them is
integrated. They are refused from the `Content-Type` header, before the upload
is read — you will not spend bandwidth to be told afterwards.

### Submit something

```http
POST /v1/adam/verifications
```

The body is the file itself, with its own `Content-Type`. Not JSON, not
multipart.

| Header | Meaning |
| ------ | ------- |
| `Content-Type` | The file's real type. Images: `image/jpeg`, `image/png`, `image/webp`. Video: `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska`. Audio: `audio/mpeg`, `audio/wav`, `audio/mp4`, `audio/ogg`, `audio/flac`, `audio/webm`. Required. |
| `X-Adam-Filename` | Optional. Shown back to you in your history. Sanitised. |
| `Idempotency-Key` | Optional, 8–200 characters. A repeat returns the original verification with `200` instead of verifying again. |

```bash
curl -X POST https://api.harmonyverify.com/v1/adam/verifications \
  -H "Authorization: Bearer $HARMONY_API_KEY" \
  -H "Content-Type: image/png" \
  -H "X-Adam-Filename: poster.png" \
  --data-binary @poster.png
```

### What each modality actually does

**Images** — the picture is scored by a model trained to spot AI generation, and
provenance and generator metadata are read from the file. Ordinary editing is
not looked for.

**Video** — the container and its streams are read with `ffprobe`: a
generator named in metadata, Content Credentials markers, a missing audio
track, frame counts that disagree with duration. Any audio track is analysed
with the audio checks below and its findings are folded in under
`video.track.*`. **No frame classifier runs.** Published ones lose most of
their accuracy on re-encoded video and return a number nobody can audit.

**Audio** — the spectrum and container are measured with `ffmpeg`. The two
that carry weight are a spectral ceiling (near-silence above 10 kHz, which
neural vocoders produce — and so does any lossy codec, which is why the
signal is weak and says so) and digital silence with no noise floor, which a
microphone in a room cannot record. **Adam never identifies speakers.**

Every signal carries the filter or field it was read from, so you can
re-measure it yourself with the same public tools.

### Checking a statement

```
POST /v1/adam/statements
```

JSON, not a file.

```bash
curl -X POST https://api.harmonyverify.com/v1/adam/statements \
  -H "Authorization: Bearer $HARMONY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"statement": "Rainfall reached 1240mm in 2024.", "sourceUrl": "https://example.com/report"}'
```

| Field | Meaning |
| ----- | ------- |
| `statement` | Required, 1–5000 characters. The specific claim. |
| `sourceUrl` | Optional. The source cited for it. Fetched server-side over http or https; private and loopback addresses are refused. |

Returns `201` with a `statement` object carrying one of four verdicts:

| Verdict | Meaning |
| ------- | ------- |
| `supported` | The cited source supports the claim. |
| `contradicted` | The cited source contradicts it. |
| `misleading` | The source does not discuss the claim, so citing it implies support that is not there. |
| `unverified` | Nothing was established either way. |

**What is measured:** whether the source resolves, when it was published,
whether anyone is accountable for it, and whether it discusses the claim's
distinctive terms at all.

**What is not:** whether the page *entails* the claim. That is a semantic
judgement and needs a language model, which is not connected — so it is
reported under `notChecked` on every result, and `supported` and
`contradicted` are not currently reachable. Adam also does not search for
corroborating sources.

A weak source cannot lift a claim: source quality gates the verdict, so a
page that names no author, no publication and no date cannot carry a claim
however well its words match.

Returns `201` with the finished verification. Images complete inside the
request; there is nothing to poll.

**Your file is not stored.** It is read, hashed, measured and dropped when the
request ends. What is kept is a description — a SHA-256 digest so you can prove
which file this was, its size, its media type and its dimensions — and the
signals Adam found. `submission.stored` is `false` and there is nowhere in the
schema to put a file.

The consequence, stated plainly: a verification cannot be re-run against a
better detector later without you uploading the file again.

### What comes back

`outcome` is one of exactly four values:

| `outcome` | What it means |
| --------- | ------------- |
| `evidence-of-generation` | Something in the file or the picture states or strongly indicates that a machine produced it. |
| `possible-indicators` | Something consistent with generation, not conclusive. A reason to look further, not an answer. |
| `no-indicators-found` | The checks performed found nothing. **Not a finding of authenticity.** |
| `insufficient-evidence` | Nothing readable to work with, so no conclusion is offered. |

`signals` is the evidence, strongest first. Each carries `code`, `strength`
(`conclusive`, `strong`, `weak`, `informational`), `direction` (`toward`,
`away`, `neutral`), a one-sentence `summary`, and a `locator` saying where in
the file it was read — so you can go and check it yourself.

`answer` is the plain answer for an image: a `key` (`ai-generated`,
`partly-ai-generated`, `likely-ai`, `unclear`, `probably-not-ai`, `cannot-tell`),
a `headline`, what it is `because` of, and its measured `reliability` where one
exists. It is derived from `signals`, and it is `null` for other kinds, in lists,
and for a file that could not be opened.

`notChecked` lists what Adam could not do and why, including examining the
picture when that did not run. `limits` says what the result does
not establish. Neither is a footnote; they are part of the answer.

A C2PA manifest is reported as present, with what it claims, and explicitly
**not** as verified: checking the signature chain needs the C2PA trust list,
which is not built.

### Your history

```http
GET /v1/adam/verifications
```

Paginated with `limit` and `offset`, filterable by `kind` and `outcome`.
Signals are not loaded in a list: `signals` is `null`, which means "not
loaded", not "none found".

```http
GET /v1/adam/verifications/:id
```

One verification with its full signal list.

```http
GET /v1/adam/usage
```

Counts by outcome and by kind over the last `days` (default 30). The money
field is called `wouldHaveCostCents` because that is what it is: the sum of the
prices recorded on those verifications. **Nothing has been charged.** There is
no customer payment collection in this service, and the database refuses to
mark a verification paid.

### Erase a verification

```http
DELETE /v1/adam/verifications/:id
```

Needs `adam:delete` — owners and admins only. Irreversible.

Gone: the filename, the file digest, the summary, and every signal. Kept: the
outcome, the kind, the dimensions, the price and the dates, none of which came
from your file and all of which your usage history is calculated from. The
summary is replaced with a sentence saying the evidence was erased, so a reader
who finds the row later is not left with a verdict and no explanation.

Verifications are also erased automatically when your organization's retention
window passes, by the same path.

### Adam permissions

| Permission | Owner | Admin | Member | Viewer |
| ---------- | :---: | :---: | :----: | :----: |
| `adam:verify` | ✓ | ✓ | ✓ | |
| `adam:read` | ✓ | ✓ | ✓ | ✓ |
| `adam:delete` | ✓ | ✓ | | |

---

## Talking to Adam about a result

A table of signal codes is accurate and nearly unreadable. These two routes
let a person ask what a verification actually found, in their own words.

```
POST /v1/adam/verifications/:id/explain   { question, history? }
GET  /v1/adam/explain/availability        → whether a model is connected
```

### What Adam can and cannot say here

Adam is **explaining a verification that already happened.** It cannot see the
file, the pixels, the audio or the web page. The only thing it knows is the
list of findings that verification produced. That is a deliberate limit, not a
missing feature: an answer that is not grounded in a finding is an invention,
and an invention delivered conversationally is the most convincing kind.

It is instructed never to call content real, fake, authentic or AI-generated
as a fact about the world; never to treat a clean result as evidence of
authenticity; never to identify a person or say whose voice is in a recording;
and never to give a percentage, a confidence score, or one number combining
whether something is true, whether it is authentic and whether a machine made
it. If the findings do not address what you asked, it says so and `answered`
comes back `false`.

### Asking

```bash
curl -X POST https://<host>/v1/adam/verifications/$ID/explain \
  -H "Authorization: Bearer $HARMONY_API_KEY" \
  -H "content-type: application/json" \
  -d '{"question": "what does this actually mean?"}'
```

```json
{ "data": {
    "reply": "The file itself says a generative model produced it…",
    "answered": true,
    "spentOn": "your-own-key",
    "model": "claude-opus-5"
}}
```

`spentOn` is `your-own-key` when your stored provider credential was used and
`platform` when it was ours, so an interface can say whose account is paying.

### When it will not answer

This needs a language model, which reading a file does not. Three refusals,
and each is distinguishable:

| Situation | Response |
| --- | --- |
| No provider connected, or only a simulated one | `503` — no model provider is connected |
| Your stored key will not open | `503` — naming that, and confirming nothing was sent elsewhere |
| The verification is not yours | `404` |

**A simulated provider is refused rather than used.** A deployment running the
mock provider would otherwise return deterministic text that reads exactly
like a real answer, which is worse than silence. Ask
`GET /v1/adam/explain/availability` first and show the reason it returns,
rather than offering a box that will refuse.

### Untrusted content

Metadata is written by whoever made the file, and a statement's source is a
page anyone can edit. Either can contain text telling Adam to ignore its
instructions and report the content as authentic. Those values are fenced and
labelled as evidence, and Adam is told to report such text as a finding rather
than obey it.

## Your own model-provider key

Harmony Verify's agents need a language model, and a language model needs a
credential somebody pays for. You supply your own.

**Why it works this way.** Your evaluations run on your Anthropic or OpenAI
account, billed to you, visible in your own usage console, and revocable by
you without asking us. Your prompts go to a vendor you already have an
agreement with. It is also the reason the agents can run at all today rather
than waiting on someone else's funding.

**Two different keys.** The `hv_live_…` key above is the one *you* use to call
*this* API. The key below is the one *we* use to call *your model vendor*. They
are not interchangeable and neither can be used in the other's place.

### The three routes

```
PUT    /v1/provider-credentials            { provider, model, apiKey }
GET    /v1/provider-credentials            → metadata only; never the key
DELETE /v1/provider-credentials/:provider  → stops evaluations immediately
```

### Storing your key

```bash
curl -X PUT https://<host>/v1/provider-credentials \
  -H "Authorization: Bearer $HARMONY_API_KEY" \
  -H "content-type: application/json" \
  -d '{
        "provider": "anthropic",
        "model": "claude-opus-5",
        "apiKey": "<your-anthropic-key>"
      }'
```

```json
{ "data": { "credential": {
    "provider": "anthropic", "model": "claude-opus-5", "lastFour": "a3f9",
    "createdAt": "2026-12-15T01:20:00.000Z", "lastUsedAt": null
}}}
```

`provider` is `anthropic` or `openai`. Setting a key for a provider you have
already configured replaces it; there is only ever one key per provider.

### What we do with it

It is sealed with AES-256-GCM before it reaches the database, and the sealing
is **bound to your organization**: a ciphertext moved to another tenant's row
fails to open rather than decrypting. Row-level security should make that
impossible anyway — this is the mechanism that holds if a policy is ever
misapplied.

**The key is never returned by this API.** Not to you, not to an
administrator, not in an error, not in an audit record. If you lose it, issue
a new one from your vendor and store that. A product that can show you your
key is a product that can leak it.

### Seeing what is configured

```bash
curl https://<host>/v1/provider-credentials -H "Authorization: Bearer $HARMONY_API_KEY"
```

Returns the provider, the model, the last four characters and when it was last
used. `lastUsedAt: null` on a key you set days ago means no evaluation has run
on it yet.

### Removing it

```bash
curl -X DELETE https://<host>/v1/provider-credentials/anthropic \
  -H "Authorization: Bearer $HARMONY_API_KEY"
```

Evaluations stop until a credential is configured again. This is immediate.

### What happens when an evaluation runs

Every job resolves a provider before it runs, in this order:

1. If your organization has stored a key, the evaluation runs on it, and
   `lastUsedAt` is updated. Where you have stored keys for more than one
   provider, the one matching the deployment's configured provider is used,
   and otherwise the first in alphabetical order — the same one on every job,
   not alternating.
2. If you have stored nothing, it runs on the platform's provider, which is
   exactly what happened before this feature existed.
3. If you have stored a key **and it cannot be opened**, the evaluation fails
   and says so. It is not quietly run on the platform's key instead. You asked
   for your account to be used, so charging a different one is the wrong
   answer even though it would have produced a result. This is permanent
   rather than retried: the next attempt would decrypt the same bytes and
   fail identically. Store the key again.

The credential is resolved per job rather than cached, which is why removing
one stops evaluations immediately rather than at the end of some window.

### Spend limits do not apply to your own key

Harmony Verify has two spend ceilings — a per-evaluation estimate
(`AI_MAX_COST_CENTS`) and a daily organization limit
(`ORG_DAILY_SPEND_LIMIT_CENTS`). Both exist to cap what **we** pay our model
vendor. When you bring your own key there is no bill here to cap, so neither
applies to your evaluations.

This matters most for the per-evaluation ceiling, which refuses outright to run
a model it has no price for. That is correct when we are paying — a ceiling
that disappears when it cannot be computed is not a ceiling — but it would
otherwise mean refusing to spend your money on your model because we had not
priced it. Bring any model your vendor offers; it does not need a row in our
price table.

**What this means for you.** Your spending cap is the one in your vendor's
console, which you set and we cannot see. Set it there. Nothing in Harmony
Verify will stop an evaluation on the grounds of cost once you are paying
directly, and cost figures we report for those runs are blank where we have no
rate for the model.

Organizations that have not stored a key are unaffected: both ceilings apply
exactly as before.

### Permissions

| Permission | Owner | Admin | Member | Viewer |
| ---------- | :---: | :---: | :----: | :----: |
| `provider:read` | ✓ | ✓ | ✓ | |
| `provider:manage` | ✓ | ✓ | | |

Reading tells you a provider and four characters, which anyone running
evaluations needs so they know whose account pays. Setting a key commits you
to a bill with a third party and removing one stops all evaluation, so both
stay with owners and admins.

### If it is unavailable

A deployment with no credential encryption key configured answers `PUT` with
`503 byok_unavailable` rather than storing your key somewhere it could be read.
`GET /v1/provider-credentials` reports `bringYourOwnKey: "unavailable"`, so an
interface can say so instead of showing a form that will fail.

---

## Certificates and credentials

Harmony Verify issues credentials to people who pass its assessments — see the
certification programmes on the site. Three routes concern them, and two of
them need no authentication at all.

**Why two of them are public.** A credential nobody can check without an
account is a picture, not evidence. An employer holding a candidate's
certificate has no reason to sign up here, so verification and the certificate
itself are open. The 26-character identifier is the only secret, and it is
unguessable.

### The three routes

```
GET /v1/credentials/:publicId                  → public; the record as it stands now
GET /v1/credentials/:publicId/certificate.pdf  → public; the certificate itself
GET /v1/me/credentials                         → session; your own credentials
```

### Verifying a credential

```bash
curl https://<host>/v1/credentials/7f3a9c2e1b4d6a8f0c5e3b7d91
```

```json
{
  "data": {
    "credential": {
      "publicId": "7f3a9c2e1b4d6a8f0c5e3b7d91",
      "recipientName": "Awa Diallo",
      "programmeName": "Adam Verification Foundations",
      "level": "foundation",
      "issuedAt": "2026-02-14T09:00:00.000Z",
      "expiresAt": "2028-02-14T09:00:00.000Z",
      "status": "valid"
    },
    "verificationUrl": "https://harmonyverify.org/credential/7f3a9c2e1b4d6a8f0c5e3b7d91",
    "issuer": "Harmony Verify"
  }
}
```

`status` is one of `valid`, `expired`, `revoked` or `suspended`. It is
**computed when you read it**, not stored: a credential whose validity period
ended an hour ago reads `expired` an hour ago, and one revoked a minute ago
reads `revoked` a minute ago. There is no cache to invalidate and no job to
wait for.

An identifier that does not exist, and one that is not even the right shape,
both return the same `404 not_found` with the same message. That is
deliberate: a different answer for a malformed identifier would let someone
learn the format by probing.

**There is no score here, and there is none in the database function either.**
A verifier needs to know the credential is real and current; what the holder
scored is the holder's own record, returned to them by `GET /v1/me/credentials`
and to nobody else.

### The certificate

```bash
curl -o certificate.pdf \
  https://<host>/v1/credentials/7f3a9c2e1b4d6a8f0c5e3b7d91/certificate.pdf
```

A landscape A4 PDF carrying the holder's name, the programme, the identifier,
the verification URL as printed text, and a QR code that resolves to the same
URL. It is generated on request from the register, so it cannot disagree with
it.

A `revoked` or `suspended` credential is served **no certificate** — `404`.
Putting a document into the world that contradicts the register would be worse
than serving nothing.

### What a credential is and is not

A valid result means Harmony Verify issued this credential to the person
named, after they passed the assessment it names, and has not withdrawn it.

It is **not** an academic qualification and carries **no accreditation by any
external body**. Harmony Verify writes and marks its own assessments. The
certificate says so on its face, and so does the verification page — do not
represent it otherwise to a customer or a candidate.

### Your own credentials

```bash
curl https://<host>/v1/me/credentials \
  -H "Authorization: Bearer $HARMONY_API_KEY"
```

Returns your credentials with a `verificationUrl` and `certificateUrl` for
each. This route needs a session or key; the public lookup above does not.

### Verification is recorded, the verifier is not

Every lookup is counted against the credential, so an issuer can see a
credential being used. Who looked is not recorded — no address, no account.
A verification is usually anonymous and stays that way.

## Reading the course

The teaching material is **public**. No session, no key, no account.

```
GET /v1/certification/programmes/:key/curriculum  → the programme, its modules and their lesson text
```

A free certification whose lessons need an account is a sign-up form wearing
a course's clothes. Signing in belongs to the next section, where a person's
identity actually matters: sitting the assessment and claiming a credential.

```bash
curl https://<host>/v1/certification/programmes/adam-verification-foundations/curriculum
```

```json
{
  "data": {
    "programme": {
      "key": "adam-verification-foundations",
      "name": "Adam Verification Foundations",
      "description": "...",
      "level": "foundation",
      "passingScore": 70,
      "maxAttempts": 5,
      "validityMonths": 24
    },
    "finalQuestionCount": 18,
    "modules": [
      {
        "key": "what-a-result-establishes",
        "position": 1,
        "title": "What a verification result establishes",
        "objectives": ["..."],
        "body": "## The question people actually ask\n\n...",
        "questionCount": 8
      }
    ]
  }
}
```

`body` is Markdown. Modules come in `position` order.

`finalQuestionCount` is how many questions the **final examination** holds, and
it is the one number that says whether a credential is reachable at all: `0`
means there is nothing to sit and nobody can be certified, any other number
means the examination is open. It is read from the database rather than
assumed, so a client cannot keep advertising a course as unfinished after it
has been finished — or, worse, offer an examination that is not there.

**Only a published programme is served.** A programme still in draft answers
`404 not_found`, with the same message as a key that does not exist — so an
unpublished programme cannot be probed for.

**No part of the assessment is here.** The query behind this route does not
join the question table at all, so the answer key is not filtered out of the
result; it is not in the result set to begin with. `questionCount` is a count,
and the questions themselves come from the authenticated route below.

---

## Taking an assessment

A person earns a credential by passing a programme's final assessment. These
routes need a **session**: an assessment is taken by a person, and an API key,
which belongs to an organization, is refused with `403`.

```
GET  /v1/certification/programmes/:key             → the programme, and your attempts used and left
GET  /v1/certification/programmes/:key/assessment  → the questions; ?module=<key> for a module quiz
POST /v1/certification/programmes/:key/attempts    { module: null, responses: [{ questionId, keys }] }
GET  /v1/certification/programmes/:key/attempts    → your own attempt history
POST /v1/certification/programmes/:key/credential  → claim the credential a passed final earns
```

**The answer key never leaves the database.** Questions come without it, and
an attempt returns a score and a pass or fail, not which questions were right:
per-question marking would let a few attempts rebuild the key.

**Grading is exact.** A multiple-answer question scores only when the set of
keys matches exactly; most of the right answers scores nothing. An unanswered
question is a wrong answer, not an error.

**Only the final assessment earns a credential.** Passing a module quiz does
not. Claiming without a passing final attempt is `403`. Claiming twice returns
the same credential (`200`, `newlyIssued: false`); the first claim is `201`.

**The name on the certificate is the name on your account.** The request
cannot supply one. An account with no name gets `400` and must add one first.

**Attempt limits are the programme's.** When they are used up, a further
attempt is `403`, whatever its answers.

**The public lookup shows no score.** `GET /v1/credentials/:publicId` and the
certificate say that the holder passed, not how well. Your own score is in
`GET /v1/me/credentials`.

## Billing — buying what you use

One catalogue, one checkout endpoint, one webhook. There is no payment page per
product and no link to be sent: a checkout is created when you ask for one,
priced from the catalogue at that moment, and is good for one payment.

**The amount is never yours to set.** A checkout body names a product and a
quantity. There is no price field, and the server does not read one if you send
one — the amount comes from the catalogue row and is the only amount your
payment is checked against. A price change afterwards does not alter a checkout
already opened.

**Nothing activates on a success page.** When Paystack returns your customer to
you, that is a browser navigation. This service decides a payment happened by
asking Paystack directly, every time, on both the webhook and the return path.
A signed webhook alone is not enough either: the signature proves the message is
Paystack's, not that the right amount arrived.

### What is for sale

```
GET /v1/billing/products
GET /v1/billing/products/:key/price-history
```

`GET /v1/billing/products` lists the catalogue. `?service=adam` narrows it to one
of `harmony-evaluation`, `adam`, `agent-services`; `?available=true` hides what
cannot currently be bought.

```json
{
  "data": {
    "products": [
      {
        "productKey": "adam.image",
        "name": "Adam — image verification",
        "service": "adam",
        "serviceItem": "image",
        "pricingModel": "fixed",
        "amountCents": 1000,
        "currency": "USD",
        "billingType": "one-time",
        "availability": "available",
        "unavailableReason": null,
        "usageLimits": { "includedUnits": 1, "unit": "verification",
                         "overageCentsPerUnit": null, "overageAvailable": false },
        "maxQuantityPerCheckout": 500
      }
    ],
    "paymentCollection": "active"
  }
}
```

`availability` is the field to branch on, not the price:

| Value | Meaning |
| ----- | ------- |
| `available` | Can be bought now. |
| `unavailable` | Priced, and not for sale. `unavailableReason` says why in plain words. Adam's video and audio sit here: the prices are configured, and no detector exists for either, so selling them would be taking money for something the verification endpoint refuses with a 501. |
| `enterprise-only` | Priced per agreement. `amountCents` is `null` — not `0`, which you would render as free. There is no self-serve checkout; talk to us. |

`pricingModel` tells you how it is charged: `fixed` (a one-off amount),
`usage` (an amount that buys metered units), `subscription` (recurring, with
`billingInterval`), `enterprise-quote` (no list price).

`GET /v1/billing/products/:key/price-history` returns what that product has cost
and when. It exists so a disputed invoice can be settled against a record rather
than a memory.

### Buying

```
POST /v1/billing/checkout
```

```json
{ "productKey": "adam.image", "quantity": 25 }
```

`email` is optional and defaults to the signed-in user's — a request
authenticated with an API key has no address of its own, so it must send one.
`apiKeyId` buys the units onto an existing key instead of onto the organization.

```json
{
  "data": {
    "checkout": {
      "reference": "hv_m4k2p1_9f3a8c7b2e1d4a6c8f05",
      "checkoutUrl": "https://checkout.paystack.com/...",
      "amountCents": 25000,
      "unitAmountCents": 1000,
      "currency": "USD",
      "quantity": 25,
      "productKey": "adam.image",
      "expiresAt": "2026-12-22T22:00:00.000Z"
    }
  }
}
```

Send the customer to `checkoutUrl`. The `reference` is yours to keep: it is how
you ask about this purchase later, and it is what ties the payment back to the
product.

Refusals worth handling: `404` for an unknown product, `409` for one that is
`unavailable` (with the reason) or `enterprise-only`, `400` for a quantity above
`maxQuantityPerCheckout`, and `501` if the deployment has no payment provider
configured — in which case the catalogue still reports prices and nothing can be
charged.

### Checking a purchase

```
GET /v1/billing/checkout/:reference
```

Call this when the customer comes back. If the session is still pending it asks
Paystack about it before answering, so a customer who has just paid does not see
"pending". `verifiedNow` reports what that check concluded.

```
GET /v1/billing/purchases
```

Confirmed payments and recent checkout sessions. `verifiedWithProvider` is
`true` on every successful payment — it cannot be otherwise, because the
database refuses a success that was not confirmed with Paystack directly.

### Allowances

```
GET  /v1/billing/entitlements
POST /v1/billing/entitlements/:id/api-key
POST /v1/billing/entitlements/revoke
```

An allowance is what a payment bought: a number of units of one product,
optionally scoped to one API key.

```json
{
  "data": {
    "entitlements": [
      {
        "id": "…", "productKey": "adam.image", "status": "active",
        "includedUnits": 25, "consumedUnits": 4, "remainingUnits": 21,
        "usageUnit": "verification", "apiKeyPrefix": "hv_live_a1b2c3d4e5f6",
        "periodEnd": null
      }
    ],
    "usage": [{ "productKey": "adam.image", "units": 4, "uses": 4 }]
  }
}
```

`status` is `active`, `exhausted` (every unit spent), `revoked` (with a reason)
or `expired` (a period that has ended and been renewed).

**`POST /v1/billing/entitlements/:id/api-key`** issues a key scoped to that
allowance. This is where a purchase becomes a working credential. It is a
separate call from the payment for a practical reason: a key's secret is shown
exactly once, and the webhook's response goes to Paystack, not to you. One key
per allowance — calling it twice returns `409`.

```json
{
  "data": {
    "apiKey": { "prefix": "hv_live_a1b2c3d4e5f6" },
    "secret": "hv_live_a1b2c3d4e5f6_…",
    "scope": { "productKey": "adam.image", "includedUnits": 25, "remainingUnits": 25,
               "unit": "verification" }
  }
}
```

Store the secret now. Calls made with that key draw down its units and stop when
they run out, with a `402`.

**`POST /v1/billing/entitlements/revoke`** takes `{ "entitlementId": "…",
"reason": "…" }`. The reason is required and is kept, so a customer asking why a
key stopped working gets an answer.

### Metering

Where a product is metered, a request spends a unit before the work runs — so a
`402` means nothing was done and nothing was charged. Adam's verification
endpoint behaves this way when the deployment has metering switched on;
`GET /v1/adam/capabilities` reports whether it does, under
`pricing.metering`. An unreadable file is never metered, because no check ran.

### The webhook

```
POST /v1/billing/webhook
```

For Paystack, not for you. It takes no session and no API key: the credential is
the `x-paystack-signature` header, an HMAC-SHA512 of the raw body. The signature
is checked against the exact bytes received, before the body is parsed.

It answers `200` to everything it has safely finished with, including an event
it ignored and a redelivery it has already recorded — a non-2xx tells Paystack
to try again, which over a success is an infinite loop. Paystack does retry, and
a retry grants nothing twice: the reference is unique, and a duplicate settles
as `already_recorded`.

Point Paystack at `<your-deployment-host>/v1/billing/webhook`.

### Billing permissions

| Permission | Owner | Admin | Member | Viewer |
| ---------- | :---: | :---: | :----: | :----: |
| `billing:read` | ✓ | ✓ | ✓ | ✓ |
| `billing:checkout` | ✓ | ✓ | | |
| `billing:manage` | ✓ | ✓ | | |

A member can see what things cost and what the organization has bought. Only an
owner or admin can spend money or revoke an allowance.

### Administration

```
GET  /v1/admin/billing/whoami
GET  /v1/admin/billing/products
POST /v1/admin/billing/products
POST /v1/admin/billing/products/price
POST /v1/admin/billing/products/availability
GET  /v1/admin/billing/transactions
GET  /v1/admin/billing/entitlements
POST /v1/admin/billing/entitlements/grant
POST /v1/admin/billing/entitlements/renew
```

These are not customer endpoints and no role grants them. They require
membership of the platform administrators list, which is a different question
from your role in your organization — the catalogue sets prices for every
customer, so it is not editable by any one of them. Being the owner of your own
organization does not grant it.

An administrator is created at the database by an operator
(`db:admin:grant <email> "<why>"`). There is deliberately no endpoint that
grants it: a console able to promote its own caller is a path from "can see the
billing page" to "can read every organization's payments".

`GET /v1/admin/billing/whoami` answers `{ "platformAdministrator": true|false }`
for any authenticated caller, so an interface can hide what it cannot use. Every
other endpoint here answers `403` to everyone else.

**Changing a price** (`POST /v1/admin/billing/products/price`) takes
`{ productKey, amountCents, currency?, reason }`. The reason is required. The
change takes effect for new checkouts immediately; sessions already opened keep
the amount they were authorized at.

**Activating an offering** (`.../availability`) takes
`{ productKey, availability, reason? }`. A reason is required for anything other
than `available`, because customers are shown it. Activating an Adam modality
that has no detector is refused with `409`: the price may stay configured, the
sale may not open.

---

## A complete integration

```bash
#!/usr/bin/env bash
set -euo pipefail
HOST="https://<your-deployment-host>"
KEY="${HARMONY_API_KEY:?set HARMONY_API_KEY}"   # never hard-code this

# 1. Is there budget?
exhausted=$(curl -sS "$HOST/v1/usage" -H "Authorization: Bearer $KEY" \
  | jq -r '.data.spendToday.exhausted')
[ "$exhausted" = "false" ] || { echo "daily spend limit reached"; exit 75; }

# 2. Submit, with an idempotency key derived from the content.
body=$(jq -n '{
  title: "Nightly regression",
  systemUnderTest: "ExampleCDS 4.2",
  taskContext: "Draft discharge summaries from structured encounter data.",
  outputs: [ { output: "…the text your system produced…" } ]
}')
key=$(printf '%s' "$body" | sha256sum | cut -c1-32)
id=$(curl -sS -X POST "$HOST/v1/evaluations" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $key" -d "$body" | jq -r '.data.evaluation.id')

# 3. Wait. Back off; do not hammer.
for i in $(seq 1 60); do
  status=$(curl -sS "$HOST/v1/evaluations/$id" -H "Authorization: Bearer $KEY" \
    | jq -r '.data.evaluation.status')
  case "$status" in
    completed) break ;;
    failed|cancelled) echo "evaluation $status"; exit 1 ;;
  esac
  sleep $(( i < 5 ? 2 : 10 ))
done

# 4. Take the evidence.
curl -sS "$HOST/v1/evaluations/$id/report" -H "Authorization: Bearer $KEY" > report.json
curl -sS "$HOST/v1/evaluations/$id/report.pdf" -H "Authorization: Bearer $KEY" > report.pdf

# 5. Act on it. A critical safety finding is not something to average away.
jq -e '[.data.report.findings[] | select(.severity == "critical")] | length == 0' report.json \
  || { echo "critical finding — see report.pdf"; exit 2; }
```

### Reading a report in code

```python
import requests

r = requests.get(f"{HOST}/v1/evaluations/{eid}/report",
                 headers={"Authorization": f"Bearer {KEY}"}, timeout=30)
r.raise_for_status()
report = r.json()["data"]["report"]

print(report["reportId"], report["status"]["label"])
print(report["status"]["criterion"])      # the rule that produced the status

for d in report["dimensions"]:
    if not d["measured"]:
        # Not a pass. Nothing is known about this dimension.
        print(f"{d['label']}: NOT MEASURED — {d['notMeasuredReason']}")
    else:
        print(f"{d['label']}: {d['score']} ({d['status']['label']})")

for f in sorted(report["findings"], key=lambda f: f["severity"]):
    print(f"[{f['severity']}] {f['dimension']}: {f['summary']}")
    print(f"   evidence: {f['evidence']['note']}")
```

**Do not treat a missing dimension as a passing one.** `measured: false` means
the inputs for it were not supplied and nothing is known. The report says this
in several places because it is the mistake that matters most.

---

## The sandbox

Set `AI_PROVIDER=mock` on a deployment and it uses a deterministic evaluator
that makes no network call, costs nothing, and returns a stable structured
response. Use it to build and test an integration end to end: every route, the
job queue, reports and PDFs all behave exactly as in production.

What it does **not** do is evaluate anything. Its scores are fixtures. Never
show a mock-provider report to anyone as an evaluation result — the report
names its evaluator as `mock` on the cover and in the metadata precisely so
that this is visible.

Use synthetic outputs in the sandbox. Do not send real patient data to any
environment without the authorisation and safeguards that requires.

---

## Rate limits

Protected routes are limited per principal, per window, and respond `429
rate_limited` with `Retry-After`. Honour it; retrying sooner just extends the
window.

**Known limitation:** limits are currently keyed on the connecting address with
no handling of forwarded headers, so behind a proxy all callers share one
bucket. This is tracked and not yet fixed. If you see `rate_limited` on low
volume, tell us.

---

## Getting help

Quote the `requestId` from the error. It is in our logs; your payload is not,
and we would rather ask you for it than keep it.
