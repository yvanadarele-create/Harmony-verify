# Academy — decision records

## D1 · 21 Dec 2026 · Work from the deployed branch, never `main`
- **Decision:** Academy branches start from `claude/harmony-website-build-opmt4n` (`9122227`).
- **Why:** `main` holds no backend; building or deploying from it reverts production (`TECHNICAL-AUDIT.md` §7.1).
- **Reverse:** once the owner promotes the deploy branch to `main`, rebase Academy branches onto `main`.

## D2 · 21 Dec 2026 · Proposed: build inside the monorepo, same conventions (pending Phase 2 confirmation)
- **Decision (proposed):** Academy = new API module (`apps/api/src/academy`), new static app (`apps/academy`), new `packages/credentials`. No Next.js.
- **Alternatives:** separate Next.js app with its own auth (v2 default stack) — rejected for now because it duplicates auth, RLS, audit, jobs and PDF code that already works.
- **Why:** v2 Part 12 says preserve working infrastructure; the codebase's minimal-dependency stance is deliberate.
- **Reverse:** the API module is framework-independent; a different frontend can call the same endpoints later.

## D4–D5 · 21 Dec 2026 · Proposed (pending owner)
- D4: vendor a pinned MIT QR encoder rather than write one. D5: Playwright as dev-only dependency. Details in `ARCHITECTURE.md` §11.

## D6 · 21 Dec 2026 · Learners join one platform organization
- **Decision (proposed):** seed org `harmony-academy`; every Academy account is a `member` there; Academy roles live in `academy_role_grants`; learner rows are isolated by a new `harmony.user_id` RLS setting.
- **Why:** `Principal` requires exactly one organization; this keeps sessions, cookies and the existing auth untouched.
- **Reverse:** roles and user-keyed RLS do not depend on the org; it can be removed if the principal model changes.

## D3 · 21 Dec 2026 · pnpm via npx on this machine
- Node 25 ships without `corepack`; use `npx -y pnpm@10.33.0` (version pinned by `packageManager`).
