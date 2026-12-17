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
| Branch | `claude/harmony-website-build-opmt4n` |

The project is named *staging* and serves the live site. Nothing is merged to
`main`, and `main` holds no backend at all.

## Trap 1 — the deploy branch was never set

Until 17 December the service had a repo and **no branch**, so Railway fell
back to the repository's default branch, `main`. Every push to the working
branch was ignored, which looked like "auto-deploy is broken" and was in fact
auto-deploy working correctly on a branch that never changes.

It is now set to the working branch. Note for anyone checking it:
`get-service-config` and `describe-service` both still report
`source: { repo }` with **no `branch` field** even when a branch is set. The
field is not reported back. Confirm it the only way that means anything — look
at which commit a build actually picked:

```
list-deployments → meta.commitHash, meta.branch
```

## Trap 2 — changing a variable can roll the API backwards

Setting any service variable triggers a redeploy, and that redeploy builds
**the tracked branch's head**, not whatever is currently running. While the
branch was wrong this silently rebuilt a commit from nine days earlier; it was
caught mid-build and would have reverted document upload, source discovery,
scoped keys and the registration fix.

With the branch set correctly this is now safe. Before changing a variable in
the dashboard, still check that the branch head is what you want running.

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

## Deploying a specific commit

Pushing to the working branch now deploys on its own. To deploy a chosen
commit without pinning the service:

```
redeploy → commitSha: <full 40-character SHA>
```

It must be the full SHA; a short one is refused. Take it from
`git rev-parse HEAD` rather than from memory — a plausible-looking SHA that
does not exist fails with "No commit found".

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
