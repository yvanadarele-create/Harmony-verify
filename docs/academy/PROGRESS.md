# Academy — progress

**Current phase:** 2 (Architecture & plan) — **proposal written** 21 Dec 2026, awaiting owner decisions D2, D4, D5, B2, B4, B5 (see `ARCHITECTURE.md` §11). Next: build step S1 (local Postgres + migrations 027–031).

## Phase 2 — done
- Read the integration points: `auth/principal.ts` (sessions pinned to one org), `db/pool.ts` (`set_config('harmony.organization_id')`), `users` table, roles, `@harmony/deliverables` PDF core, `jobs/worker.ts`, `@harmony/shared` `signRecord` (a SHA-256 fingerprint, not a signature).
- Wrote `ARCHITECTURE.md`: identity model (platform org + academy role grants + `harmony.user_id` RLS), data model (migrations 027–035), credential engine, assessment flow, API surface, frontend, adapters, testing, 12-step build order.
- Moved strategy/prompt sources into `docs/academy/source/`.
- Restored two build-generated files (`apps/web/assets/css/main.css`, `price-table.js`) that the local build had modified, so the diff contains only Academy docs.

## Phase 1 — done
- Located repo via Vercel deployment metadata: `github.com/yvanadarele-create/Harmony-verify`, deployed branch `claude/harmony-website-build-opmt4n` @ `9122227`.
- Cloned to `C:\Users\darel\code\Harmony-verify`; work branch `academy/phase-1-audit` (local, not pushed).
- Probed live API: `GET https://harmony-api-staging.up.railway.app/health/ready` → ready, DB ok, AI provider not configured, 0 jobs.
- Ran locally:
  - `npx -y pnpm@10.33.0 install --frozen-lockfile` → exit 0
  - `npx -y pnpm@10.33.0 run build` → exit 0 (16 tasks)
  - `npx -y pnpm@10.33.0 test` → 802 pass / 1 fail (environmental: poppler not installed on Windows host, `apps/api/test/documents.test.ts:229`); DB tests skipped (no `DATABASE_URL`)
- Wrote `AUDIT.md`, `GROUND_TRUTH.md`, `DECISIONS.md`, `BLOCKERS.md`.

## Next three actions
1. Owner answers the four open decisions (domain, Personal Academy name, staging environment, email provider) — see `BLOCKERS.md` B1, B2, B4, B5.
2. Phase 2: write `docs/academy/ARCHITECTURE.md` — data model (migrations 027+), API surface, credential package design, page map — for owner confirmation.
3. Set up a local Postgres (Docker is installed on this PC) so DB-backed tests and new migrations run locally, never first against production.
