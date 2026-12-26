# Deploying the API

Written from what the platform actually did, not from what its tools report.
Two of the three traps below cost a production rollback or a wrong answer
about a missing binary, so they are recorded rather than remembered.

## Where it runs

| | |
| --- | --- |
| Railway project | `harmony-verify-staging` (one environment, named `staging`) |
| Service | `harmony-api` |
| URL | `https://harmony-api-staging.up.railway.app` |
| Builder | RAILPACK, configured by `railway.json` |
| Branch Railway tracks | `main` — **wrong, and not fixable from the API** |

The project is named *staging* and serves the live site. Nothing is merged to
`main`, and `main` holds no backend at all.

## Trap 1 — Railway tracks `main`, and the API cannot change it

The service has a repo and **no branch**, so Railway falls back to the
repository's default branch, `main` — which holds no backend at all. Pushes to
the working branch are therefore ignored. This presented as "auto-deploy is
broken" and is auto-deploy working correctly on a branch that never changes.

**`connect-service-source` with a branch does not fix it.** It accepts the
branch, returns it in its response, triggers one build of that branch — and
stores nothing. Afterwards `get-service-config` and `describe-service` both
still report `source: { repo }` with no `branch` field, and the next
Railway-initiated build goes back to `main`. This was attempted twice, weeks
apart, with the same outcome both times.

Measured, not inferred: after setting the branch and getting it echoed back,
`redeploy latestCommit: true` built `5e37823` on `main` — a commit from nine
days earlier — putting the stale build live. The deploy that proved the point
caused the rollback it was looking for.

**This needs the Railway dashboard**: Service → Settings → Source → Branch.
Until it is set there, treat the tracked branch as `main`.

## Trap 2 — anything Railway starts by itself rolls the API backwards

Because the tracked branch is `main`, every build Railway initiates on its own
builds a commit from 8 December. That includes:

* **setting any service variable** — it triggers a redeploy, and the redeploy
  builds the tracked branch's head, not what is running;
* **`redeploy latestCommit: true`** — "latest commit" means latest on `main`;
* pressing Deploy in the dashboard.

Installing the media packages triggered exactly this and was caught mid-build;
it would have reverted document upload, source discovery, scoped keys and the
registration fix. The `latestCommit` probe above was not caught in time and did
revert them, for about half an hour, until it was redeployed by SHA.

**So: never change a variable or press Deploy without redeploying by SHA
immediately afterwards**, until the branch is set in the dashboard.

## Trap 3 — system packages must be asked for

RAILPACK installs Node and nothing else. `ffmpeg`, `ffprobe` and `pdftotext`
are not present by default, and for weeks they were not present at all — so
video and audio verification never ran in production, while the capabilities
endpoint advertised them from a static table.

They are installed through a service variable:

```
RAILPACK_DEPLOY_APT_PACKAGES = ffmpeg poppler-utils
```

`DEPLOY`, not `BUILD`: the build variant puts them in the build image only,
where the running server cannot reach them.

Never trust a package list to mean a package is there. Both endpoints probe
the machine and will tell you:

```
GET /v1/adam/capabilities       → mediaToolsAvailable, per-modality supported
GET /v1/documents/availability  → formats.pdf   (needs auth)
```

## Deploying — the only reliable way

Pushing does **not** deploy. Deploy the exact commit:

```
redeploy → commitSha: <full 40-character SHA>
```

It must be the full SHA; a short one is refused. Take it from
`git rev-parse HEAD` rather than from memory — a plausible-looking SHA that
does not exist fails with "No commit found".

Then check that the deployment that went live is the one you asked for, by
`meta.commitHash` and not by its status. Note that `meta.branch` reads `main`
for these deploys regardless, because that is the stored source; it does not
mean the wrong code was built.

A cheap check that the running build is current: a route added in the newest
commit answers `401` rather than `404`.

## The staged patch from 8 December

A patch has been sitting staged since 8 December, adding `AI_PROVIDER`,
`AI_MODEL`, `AI_MAX_COST_CENTS` and `ORG_DAILY_SPEND_LIMIT_CENTS`. It has
deliberately **not** been committed. `AI_PROVIDER` and `AI_MODEL` already
exist as live variables, so committing the patch would overwrite them, and if
`AI_PROVIDER` names a vendor with no key configured the worker will not start.

Check what it would change before committing it:

```
get-staged-changes → resources[].changes[]
```

## Frontend

The website is on Vercel and is a separate deployment. **Vercel updates
production on a promote, not on a push** — a push only builds a preview. See
the frontend notes rather than assuming a push went live.

## The site's credential URLs

`/credential/<publicId>` is not a file; it is a rewrite in `vercel.json`
to the verification page, and `/credential/<publicId>/certificate.pdf`
is a rewrite straight to the API.

Two traps, both of which produced a live 404 while every file was
present and `/credential` itself served correctly:

1. **The rewrite destination must be the clean URL, not the `.html`
   file.** With `cleanUrls: true`, `/credential.html` is a 308 redirect
   rather than a servable path, so a rewrite pointing at it resolves to
   nothing.

2. **`vercel.json` rejects unknown keys.** There is no comment syntax —
   a `_comment` property inside a rewrite fails schema validation and
   the whole deployment errors before it builds. Explanations go here
   instead.

Check both after any deploy that touches them, by requesting the real
URL rather than by reading the config:

```
curl -o /dev/null -w '%{http_code}\n' https://harmonyverify.org/credential/<some-id>
```

A missing credential should answer 200 with the page's "not found"
state, never a 404 from the CDN.
