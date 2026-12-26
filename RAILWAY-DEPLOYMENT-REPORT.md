> **Historical.** This is a point-in-time report from 8 December 2026 and parts
> of it are now wrong: the commit named below is long superseded, and "Railway
> deploys from any branch you point it at" turned out to be only half true —
> the branch was accepted and never stored, so the service kept building
> `main`. For how deployment actually works, see
> [`apps/api/docs/deploying.md`](apps/api/docs/deploying.md).

# Harmony Verify backend on Railway — findings and report

7 December 2026. Written for a non-engineer; the technical detail is in
`DEPLOYMENT.md`.

---

## The most important thing first

**PR #1 is not your backend.** Your brief assumes the backend lives on the
branch behind PR #1. It does not. I checked all three branches in the actual
repository:

| Branch | Backend files in `apps/api` | Migrations | Test files |
|---|---|---|---|
| `main` | **0** | 0 | 0 |
| `feat/clinical-output-evaluation-engine` (PR #1) | **6** | 0 | 0 |
| `claude/harmony-website-build-opmt4n` | **118** | **19** | **18** |

PR #1 is a thin early sketch — two commits, 27 files, one test file, no
database migrations. It is also **not an ancestor** of the working branch: the
two diverged and contain *different* implementations. PR #1 has
`apps/api/src/app.ts`, `server.ts` and a `packages/evaluation-engine`; the
working branch has `apps/api/src/index.ts`, 19 migrations, a ten-agent
evaluation panel and `packages/deliverables`.

**So merging PR #1 would not give you the backend, and would add a second
competing implementation of the same idea.** That is a decision for you, but
nothing in the deployment needs it.

And your failed build makes sense now: it deployed `main` commit `36c8218f`,
which is the homepage film change. `main` contains no backend at all, so
Railpack found a workspace and nothing to start.

---

## Your seven questions

**1. Which branch has the latest complete backend?**
`claude/harmony-website-build-opmt4n`. 50 commits, 118 backend files, 19
migrations, 570 passing tests.

**2. Does `apps/api` contain the backend and its own package.json?**
Yes. `apps/api/package.json` is the package `@harmony/api`. Entry point
`apps/api/src/index.ts`, which builds to `apps/api/dist/src/index.js`.

**3. The correct Railway Root Directory?**
**The repository root — leave Root Directory empty.** This is the one most
likely to be set wrongly. `apps/api` *looks* like the right answer and breaks
the build: the API imports four sibling workspace packages, and the build tool
(`turbo`) and the lockfile live at the root. Point Railway at `apps/api` and
it cannot see them.

**4. The correct build and start commands?**
Already committed in `railway.json` at the repository root, so Railway reads
them automatically and nobody has to type them into a form:

* Build: `pnpm install --frozen-lockfile && pnpm turbo run build --filter=@harmony/api`
* Start: migrate → bootstrap → seed → serve, in that order

The order is forced. Migrations create the restricted database role as
"cannot log in"; `bootstrap` gives it a password; the server connects as it.
Out of order, the server is refused. All four steps are safe to re-run.

**5. Does it need a separate worker service?**
**No.** The background worker runs inside the API process (`WORKER_ENABLED`
defaults to true) and the deployment log confirms "worker started" alongside
"http listening". A separate worker service is possible later for scale — set
`WORKER_ENABLED=false` on the API and run a second service with it true — but
the architecture does not require it and a second service would double the
cost for no benefit at staging volume.

**6. Environment variables and PostgreSQL?**
Strictly required: **`DATABASE_URL`** only. For the start sequence you also
need `ADMIN_DATABASE_URL` and `APP_DB_PASSWORD`. Everything else has a safe
default.

Two connection strings, not one, and this is the critical security point:

| Variable | Which database user | Used by |
|---|---|---|
| `ADMIN_DATABASE_URL` | the owner | migrations only |
| `DATABASE_URL` | `harmony_app` (restricted) | the running service |

Row-level security — the thing that stops one customer seeing another's data —
**does not apply to a database's owner**. Point `DATABASE_URL` at the owner and
every isolation rule in the schema silently stops working, with no error
anywhere. The preflight script checks this as a hard blocker.

**`ANTHROPIC_API_KEY` is not needed.** Staging runs `AI_PROVIDER=mock`, a
built-in stub, so the service holds no model key at all. That is deliberate:
nothing to leak, nothing to spend.

**A correction to my own earlier work:** I set `SESSION_SECRET` on the Railway
service believing it was required. It is not — `apps/api` does not read it.
Sessions use random tokens hashed into the database. It is harmless and can be
removed; I am telling you because I set it and would rather correct myself than
leave you with a wrong idea of what the service needs.

**7. Can you deploy without merging PR #1 into main?**
**Yes, and it is already done.** Railway deploys from any branch you point it
at. Nothing was merged, and `main` was not touched.

---

## What is deployed now

I did this earlier in this session, after you approved it.

| Item | Value |
|---|---|
| Railway project | `harmony-verify-staging` (new, private) |
| Environment | `staging` — genuinely named that, not "production" |
| Services | `harmony-api` and `Postgres` |
| URL | `https://harmony-api-staging.up.railway.app` |
| Branch deployed | `claude/harmony-website-build-opmt4n`, commit `d4cd68a` |
| Storage | 500 MB volume, on the database only |

**From Railway's own logs:** all 19 migrations applied, the restricted role got
its password, the rubric was published, the server is listening on
`0.0.0.0:8080`, and the worker started. Running since 19:11 with no crashes or
restarts, using 37 MB of memory and about 0.2% of a CPU.

Your old project `hearty-patience` is now redundant and can be deleted.

**Your Vercel site was not touched.** No frontend was deployed to Railway and
`main` was not modified.

---

## The one blocker

**I cannot reach the deployed URL from this session, so I have not seen it
answer a request.** My environment's outbound proxy refuses
`*.up.railway.app` — "no rule or network setting allows this host" — and the
network change that would fix it was declined. I am not going to call a
deployment verified on the strength of a green status panel.

**The exact next action — one command on your computer:**

```
curl -s https://harmony-api-staging.up.railway.app/health/ready
```

Or just open that address in a browser. You should see:

```json
{"data":{"status":"ready","database":"ok","aiProvider":"mock",
          "worker":"enabled","jobs":{"pending":0,...}}}
```

If `"database":"ok"` and `"worker":"enabled"` appear, the backend is genuinely
operational and items 1–3 of the test list below move to verified.

---

## Report

**1. Branch used** — `claude/harmony-website-build-opmt4n` (not PR #1).

**2. Railway services** — project `harmony-verify-staging`, environment
`staging`, services `harmony-api` and `Postgres`. No worker service, by design.

**3. Backend URL** — `https://harmony-api-staging.up.railway.app`

**4. PostgreSQL connected** — yes, per the deployment log: 19 migrations
applied and the rubric seeded, which cannot happen without a working
connection.

**5. Worker running** — yes, in the API process. The log shows "worker started".

**6. Missing environment variables** — none for staging. `ANTHROPIC_API_KEY`
would be needed only to run real model evaluations instead of the mock; say the
word and I will tell you where to add it without it passing through this chat.

**7. Tests** — all 570 API tests and 193 package tests pass against a real
PostgreSQL, covering every behaviour you listed:

| Behaviour you asked about | Local result |
|---|---|
| API health and readiness | 7 tests pass |
| Database connectivity | 9 pass |
| Authentication | 36 pass |
| API key creation and validation | 10 pass |
| Organisation isolation | 19 pass |
| Evaluation submission | 13 pass |
| Background job processing | 31 pass |
| Result retrieval | 61 pass |
| PDF report generation | 7 pass |
| Report history and versions | 11 pass |
| Error handling and recovery | 94 pass |

**These ran against a local database, not against the deployed instance.** That
distinction is the whole of the blocker above.

**8. Security and deployment problems**

* **Outstanding, and yours to do: rotate two live keys** exposed in plaintext
  chat earlier in this project — one live Paystack secret key and one live Anthropic API key. Neither has ever entered a commit; I verify that on every
  commit. Both must still be rotated at the provider, because they were seen.
* All credentials on the staging service were generated fresh this session.
  Nothing previously exposed was reused, and no secret value appears in this
  report, in the repository, or in any log.
* `NODE_ENV=staging`, so API keys issued there are prefixed `test` and cannot
  be mistaken for live customer keys.
* 105 of 105 security audit checks pass. Preflight: 18 of 22, 0 blockers,
  4 known warnings.

**9. Resource usage and cost** — two always-on services: the API at 37 MB and
~0.2% CPU, and Postgres with a 500 MB volume. On Railway's usage-based pricing
that is a small footprint, but **I cannot read your plan or remaining balance**
— no billing tool is available to me — so please check Usage in your Railway
dashboard. Expect a few dollars a month for two idle services rather than tens.
I created nothing beyond the API, the database and its volume, and will not add
anything without asking.

**10. Is the backend genuinely operational?**

**IMPLEMENTED, NOT FULLY VERIFIED.**

It is deployed, it started cleanly, it migrated its own database, and it has
run for hours without a restart. One command from you turns that into
COMPLETE AND VERIFIED.

---

## Status by area

| Area | Status |
|---|---|
| Codebase inspection and branch identification | **COMPLETE AND VERIFIED** |
| Railway configuration (root, build, start, health) | **COMPLETE AND VERIFIED** |
| PostgreSQL and migrations | **COMPLETE AND VERIFIED** |
| Secure environment variables | **COMPLETE AND VERIFIED** |
| Staging deployment | **IMPLEMENTED, NOT FULLY VERIFIED** |
| Functional testing of the deployed service | **BLOCKED BY EXTERNAL DEPENDENCY** |
| Rotation of the two exposed keys | **BLOCKED BY EXTERNAL DEPENDENCY** (yours) |
| Real-model evaluation on staging | **NOT STARTED** (deliberate: mock only) |
