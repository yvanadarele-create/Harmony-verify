# Deploying the API

The repository root carries `railway.json` so a Railway service can build and
run `apps/api` out of the monorepo. The same sequence works on any host.

## The build command builds the dependency graph, not one package

```
pnpm install --frozen-lockfile && pnpm turbo run build --filter=@harmony/api
```

`pnpm --filter @harmony/api build` is the obvious thing to write and it fails:
the API imports four workspace packages, and `tsc` cannot resolve their types
until their own output exists. The first Railway build died on `Cannot find
module '@harmony/shared'`.

`turbo` is used rather than pnpm's `...` syntax because `turbo.json` already
declares `build: { dependsOn: ["^build"] }`. The deployment and a local build
then follow the same rule, instead of two rules that can drift apart.

## The start sequence, and why it is in that order

```
migrate   →  bootstrap  →  seed  →  serve
```

**`migrate`** runs as the owner role, from `ADMIN_DATABASE_URL`. It creates the
tables, the row-level-security policies, and the two roles the application
needs: `harmony_app` (created `NOLOGIN`) and `harmony_definer`.

**`bootstrap`** gives `harmony_app` a password and `LOGIN`, read from
`APP_DB_PASSWORD`. It has to come after `migrate` on a fresh database, because
the role does not exist until the migrations create it — and before the server
starts, because the server connects as that role and would otherwise be
refused.

**`seed`** publishes the current rubric version. Also owner-only: reference
data is read-only to the application role by design, so a seed run on the
wrong connection fails with `permission denied for table rubrics` and the CLI
says so in those words rather than leaving you to guess.

**`serve`** connects as `harmony_app` from `DATABASE_URL`.

All four are idempotent, so a redeploy re-runs them harmlessly.

## Two connection strings, and why it is not one

| Variable | Role | Used by |
|---|---|---|
| `ADMIN_DATABASE_URL` | the owner | `migrate`, `bootstrap`, `seed` only |
| `DATABASE_URL` | `harmony_app` | everything the running service does |

This is the single most important line of configuration in the deployment.
**Row-level security does not apply to a table's owner.** Point `DATABASE_URL`
at the owner and every policy in the schema becomes inert: tenant isolation is
silently gone, every query sees every organization's data, and nothing fails.
There is no error to notice.

`pnpm db:deploy:preflight` checks exactly this, as a blocker, along with
twenty-one other properties. Run it after every deploy and before anything
reaches a user.

## Environment variables

Required:

| Variable | Notes |
|---|---|
| `DATABASE_URL` | the application role, **not** the owner |
| `ADMIN_DATABASE_URL` | the owner; migrations only |
| `APP_DB_PASSWORD` | what `bootstrap` sets; must match the password in `DATABASE_URL` |
| `SESSION_SECRET` | 32 bytes or more of randomness |
| `HOST` | **`0.0.0.0`** on a managed host. The default is `127.0.0.1`, which is the right default locally and unreachable behind a load balancer. |
| `PORT` | injected by most hosts |
| `AI_PROVIDER` | `mock`, `anthropic` or `openai` |

With `AI_PROVIDER=mock` the service needs no model key at all. That is the
right setting for a staging environment: evaluations run end to end, cost
nothing, and the mock's scores are never mistaken for judgments because the
provider is recorded on every report.

Never put a model key in `railway.json`, a Dockerfile, or any file in this
repository. The repository is public.

## `NODE_ENV` on staging

Set it to `staging`, not `production`. Three things read it:

* API keys are prefixed `test` rather than `live`, so a staging key cannot be
  mistaken for a customer's;
* several preflight checks are warnings rather than blockers, which is correct
  for an environment with no users; and
* the validation-agreement report refuses to call its figures quotable, which
  it should, because staging holds fixtures.

## Verifying a deploy

```bash
curl -s https://<host>/health          # liveness
curl -s https://<host>/health/ready    # database, provider, worker, job counts
pnpm db:deploy:preflight               # against the deployed database
```

`/health/ready` reporting `"database":"ok"` and `"worker":"enabled"` is the
first thing to check. A deploy that serves `/health` but not `/health/ready` is
usually a `DATABASE_URL` that is wrong or a database that is not reachable from
the service.
