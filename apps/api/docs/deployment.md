# Deploying Harmony Verify

**Status: nothing is deployed.** No staging environment exists, no production
environment exists, and no service has been purchased. This document is how
to create one when the accounts and the authorisation exist; it is not a
record that anything was done.

The website is deployed separately on Vercel and is not affected by any of
this. The API is independently deployable and shares nothing with it but the
brand.

---


## Measuring the panel against reality

Two commands, and they are not of equal worth.

```bash
# Detection against defects planted before the run.
pnpm db validation:detect [--limit=N]

# Agreement with reviews real reviewers actually submitted.
pnpm db validation:agreement <organizationId>
```

**`validation:detect`** runs the agent panel over the synthetic validation
dataset, whose defects were planted deliberately and never shown to the
evaluator, and reports how many it found, how many it found but understated,
and how often it flagged a clean control. The ground truth is independent of
both the system under test and the evaluator, which makes it the strongest
figure obtainable without a clinician in the room.

It spends real money. `--limit=N` runs the first N cases so a first run against
a new model is cheap. With `AI_PROVIDER=mock` it spends nothing and measures
nothing: the mock is a handful of regular expressions, and the report says so
in its first lines rather than its last.

**`validation:agreement`** compares the panel against reviews qualified people
submitted. This is the figure that matters and it cannot be manufactured. With
no reviews it says so, which is the correct output rather than a failure.

### Why the agreement report refuses to be quoted

Run against the development database it will produce something like
`76.9% agreement (193/251)`. That figure is worthless: those 251 reviews are
fixtures the test suite created, with verified credentials and plausible
verdicts, because the fixtures exist to exercise the real path. The arithmetic
is correct and the rows are real rows, which is exactly what makes it
dangerous.

Nothing can separate a fixture from a clinician by inspecting the data. So the
report marks itself unquotable unless all three hold:

* `HARMONY_VALIDATION_CLAIM=1` — the operator asserts this deliberately,
* `NODE_ENV=production` — a development database holds fixtures, and
* no review carries a placeholder issuing body.

Fail any one and the report opens with a banner saying the figures may not be
quoted, and why. Do not remove that gate to make a number presentable.


## What you need before starting

| | What | Why |
| - | ---- | --- |
| 1 | A managed PostgreSQL 16 instance with point-in-time recovery | The database is the product's memory. The one everything was built against runs in a development container and disappears with it. |
| 2 | Somewhere to run a Node 22 process | The API and its worker are one process today. |
| 3 | A secret store | Four secrets, listed below. None belongs in an environment variable you can read off a dashboard. |
| 4 | TLS termination | Sessions are cookie-based. |
| 5 | Your authorisation to spend money | Nothing above is free, and nothing will be bought without you saying so. |

Harmony Verify needs no Kubernetes, no Redis and no message broker. The job
queue is PostgreSQL rows with `FOR UPDATE SKIP LOCKED`, which is the right
tool at this size and one fewer thing to operate. Add infrastructure when
something demonstrably needs it.

---

## Two database roles, never one

This is the single most important thing on this page.

```sql
-- The owner. Runs migrations and seeds. Never used by the application.
CREATE ROLE harmony LOGIN PASSWORD '<generated>';
CREATE DATABASE harmony_verify OWNER harmony;

-- harmony_app is created by migration 002. Give it a password:
--   APP_DB_PASSWORD=<generated> db:cli bootstrap
```

`DATABASE_URL` points at `harmony_app`. `ADMIN_DATABASE_URL` points at
`harmony` and is set only when running migrations.

Row-level security does not apply to a table's owner. An application
connected as `harmony` has no tenant isolation at all — every customer can
read every other customer's evaluations, and nothing errors. The preflight
check below exists almost entirely to catch this.

---

## Order of operations

```bash
# 1. Schema, as the owner.
ADMIN_DATABASE_URL=... db:cli migrate

# 2. Give the application role its password.
ADMIN_DATABASE_URL=... APP_DB_PASSWORD=... db:cli bootstrap

# 3. Publish the rubric, as the owner.
ADMIN_DATABASE_URL=... db:cli seed

# 4. Check what you have actually built, as the application.
DATABASE_URL=... db:cli deploy:preflight     # exit 1 on any blocker

# 5. Start it. Only after step 4 exits 0.
node --experimental-strip-types src/index.ts
```

Step 4 is not optional and is not a formality. It verifies nineteen
properties on the database you are about to use, including that the
application is not a superuser, that every tenant table has a policy, that an
unscoped read returns nothing, that reference data is read-only, that `users`
and `experts` are unreachable, that the audit log cannot be edited, and that
the set of `SECURITY DEFINER` functions is exactly the expected one. Wire it
into the deploy script and gate on its exit code.

---

## Secrets

Four, and the store holds all four:

| Secret | Notes |
| ------ | ----- |
| `harmony` password | Owner. Used during deploys, not at runtime. |
| `harmony_app` password | Runtime. |
| `ANTHROPIC_API_KEY` | Only when a live provider is authorised. Until then `AI_PROVIDER=mock`. |
| `SESSION_*` / cookie settings | `COOKIE_SECURE=true` in anything that is not plain local HTTP. |

Never in the repository, never in a build log, never pasted into a chat. Two
credentials were pasted into this project's chat during development and both
need rotating; that is in the audit report and it is still outstanding.

---

## Configuration that matters

```bash
NODE_ENV=production
DATABASE_URL=postgres://harmony_app:...@host/harmony_verify
COOKIE_SECURE=true

AI_PROVIDER=mock                  # until a live provider is authorised
ORG_DAILY_SPEND_LIMIT_CENTS=500   # per organization per day; deliberately low
AI_MAX_COST_CENTS=100             # per evaluation
AI_MAX_ATTEMPTS=3                 # raising this raises what one submission can cost

RETENTION_DEFAULT_DAYS=730        # per organization override lives in the database
RETENTION_PURGE_ENABLED=true

RATE_LIMIT_MAX=30
WORKER_STALE_SECONDS=300          # retries must finish inside this
```

**`AI_PROVIDER=mock` produces fixtures.** They are deterministic, cost
nothing and make no network call, which makes the mock exactly right for
staging. Its scores are not evaluations and must never be shown to anyone as
one. Every report names its evaluator on the cover so that this is visible.

---

## Backups

Point-in-time recovery on the managed instance, and a restore you have
actually performed. A backup nobody has restored is a hypothesis.

Test it like this, into a scratch database:

```bash
ADMIN_DATABASE_URL=<restored> db:cli migrate   # must report 0 applied
DATABASE_URL=<restored as app role> db:cli deploy:preflight
```

If `migrate` applies anything, the restore is from before the current schema.
If the preflight finds blockers, the restore did not carry the privileges and
policies — which is the failure mode that matters, because the data would
look fine.

Two things are irreversible and no backup helps: an erased evaluation's
content is gone by design, and the retention sweep erases on its own
schedule. Both are intentional; both mean a restore will not bring content
back that was erased before the backup.

---

## What to watch

The log is JSON, one object per line, and carries no prompt or output text —
there are probe checks that assert this.

| Watch | Because |
| ----- | ------- |
| `provider call failed` with `kind` | A rising rate of `transport` is the vendor; `auth` is your key. |
| `recorded provider spend on a failed evaluation` | Money spent with nothing to show. |
| `job failed` with `permanent: true` | Will not retry. Someone should look. |
| `retention sweep finished` with `failed > 0` | Content past its date is still here. |
| `spend_limit_reached` responses | A customer is being refused; they may need a higher ceiling. |
| Queue depth | `SELECT count(*) FROM evaluation_jobs WHERE state = 'pending'` |

There is no metrics endpoint and no alerting. Both are real gaps for a
production service and neither is built.

---

## Rolling back

Migrations are forward-only. There is no down-migration and there will not be
one: a down-migration that drops a column is a data-loss tool that runs
automatically.

To roll back a release, deploy the previous application version. If it cannot
run against the current schema, the migration in between needed to be
written as two releases — expand, deploy, contract — and was not.

---

## Before the first real customer

Beyond the preflight's warnings, these are open and tracked in the audit
report:

- **M4** — rate limits collapse behind a proxy. Every deployment is behind
  one, so this needs a trusted-proxy setting before public exposure.
- **M7** — row-level security is not forced, so the preflight's role checks
  are the only thing between a misconfigured URL and no isolation.
- **R6** — the audit log is append-only to the application but alterable by a
  privileged operator, undetectably.
- **R7** — no multi-factor authentication.
- **R9** — no transactional email, so no verification and no password reset.
- **R13** — no qualified professional has validated the evaluation agent.

None of these is a reason not to build a staging environment. Several are
reasons not to put a customer's clinical material into one.
