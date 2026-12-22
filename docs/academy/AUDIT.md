# Academy build — Phase 1 audit

**Date:** 21 Dec 2026 · **Audited commit:** `9122227` on `claude/harmony-website-build-opmt4n` (the deployed branch)
**Work branch:** `academy/phase-1-audit` (local only, not pushed)
**Scope:** what already exists that the Academy and certification platform (MASTER_BUILD_PROMPT v2) can reuse, what is missing, and what is risky.
**Method:** repository inspection, live probes, a local install/build/test run, and the repo's own `TECHNICAL-AUDIT.md` (20 Dec 2026). That file was cross-checked where I could, not trusted blindly.

---

## 1. One-paragraph answer

The repository is a serious, well-documented Harmony Verify platform, not a mock-up. It has a static marketing site, a Node/TypeScript API on Railway with 26 migrations and Postgres row-level security, a hand-built deterministic PDF engine, a record-signing helper, a Postgres-backed job worker, a Paystack client and about 900 tests. **None of it is a learning platform.** There are no courses, learners, enrolments, assessments, grading queues, credentials, email delivery, email verification or password reset. The Academy is therefore a **new product built on top of reusable foundations**, not an extension of existing features. That is good news: nothing working has to be torn down.

## 2. Where things live (verified)

| Thing | Where | Evidence |
|---|---|---|
| Deployed branch | `claude/harmony-website-build-opmt4n`, 47 commits ahead of `main` | `git rev-list` |
| `main` | Stale, **contains no backend**. Building from it reverts production | `TECHNICAL-AUDIT.md` §7.1, confirmed by `git` |
| Frontend | `apps/web`: static HTML/CSS/vanilla JS, no build step. FR/ES generated from EN by `scripts/i18n` | `apps/web/package.json`, `apps/web/i18n/{fr,es}.json` |
| Personal site | `apps/yvana`: static, generated from `content.mjs`. Probably the Vercel project `affriee-darele-yvana` (not confirmed) | `apps/yvana/README.md` |
| Backend | `apps/api`: Node ≥22, raw `node:http` router, `pg`, **one runtime dependency** | `apps/api/package.json` |
| Database | PostgreSQL on Railway, 26 migrations, 35+ tables, forced RLS on tenant tables, separate owner/app roles | `apps/api/src/db/migrations`, `DEPLOYMENT.md` |
| Frontend host | Vercel project `harmony-verify` → `harmonyverify.org`; `/api/*` is rewritten to Railway | Vercel API, `vercel.json` |
| Backend host | Railway project `harmony-verify-staging`, a single environment that **serves live traffic** | `TECHNICAL-AUDIT.md` §1 |
| Live API health | `ready`, database ok, worker enabled, **AI provider not configured**, 0 jobs ever completed | `GET /health/ready` (probed 21 Dec) |

## 3. Reusable for the Academy

| Need (v2 prompt) | Existing asset | Reuse verdict |
|---|---|---|
| Users, sessions, password hashing | `/v1/auth/register`, `/v1/auth/session`, `/v1/auth/me`; scrypt; HttpOnly cookie | **Reuse.** Add learner role, email verification and password reset |
| Roles and permissions | `roles`, `permissions`, `role_permissions`, org memberships | **Partly.** The model is organisation-centred; Academy roles (learner, instructor, grader, admin) need a separate, platform-level grant |
| Tenant isolation | Forced RLS with a drift-guard test | **Reuse the pattern.** Learner-owned rows get RLS keyed on user, not org |
| Audit log | `audit_events`, append-only (migration 006) | **Reuse** for issuance, revocation and grading events |
| Background jobs | `evaluation_jobs` claim/stale/reclaim worker | **Reuse the pattern** with a generic job table (PDF, email, render) |
| PDF generation | `@harmony/deliverables` deterministic PDF engine, no third-party deps | **Reuse** for certificates. A QR encoder must be added |
| Record signing | `signRecord` / `canonicalJson` in `@harmony/shared` (an HMAC helper; algorithm not yet read in full) | Reuse canonical JSON. Prompt v2 asks for Ed25519 (`node:crypto` supports it without a new dependency) |
| Secrets at rest | AES-256-GCM key ring (`lib/secret-box.ts`) | **Reuse** for provider keys in the admin integrations screen |
| Rate limiting | `http/rate-limit.ts` (only 7 of 45 routes use it) | **Reuse** on verification and login routes |
| Payments | `@harmony/payments`: Paystack initialise/verify | **Reuse the client.** No orders, webhooks or wiring exist (`TECHNICAL-AUDIT.md` §5) |
| Email | `@harmony/notifications`: composition plus `MemoryTransport` only | **Composition reusable. No real transport exists**, so nothing is ever sent |
| i18n | Build-time FR/ES generation for static HTML | **Fine for marketing pages.** Course content must live in database translation tables (v2 Part 2) |
| Design system | `@harmony/design-system` tokens (navy #0A1325, Cinzel/Newsreader/Inter/Plex Mono) | **Reuse.** The Academy gets a complementary accent |
| Evaluation framework | Seven-dimension rubric (`agent/rubric.ts`, `rubric_versions`), failure taxonomy (`@harmony/cognitive-data`), calibration set | **Core teaching material** for Programme 2 |
| Adam | `apps/api/src/adam`, four modalities, "no real/fake label" explanations | **Teaching material** for Programme 3, and a live demo tool |
| Static site tooling | `scripts/check-web.mjs` (links, metadata, SEO), sitemap and URL generation | **Reuse** for public Academy pages |

## 4. Missing (must be built)

Courses, modules, lessons and translations · enrolments and progress · question pools, assessments, attempts and answer keys · rubric grading queue and human grading · credentials, credential events, revocation and public verification · QR codes · Open Badges 3.0 export · LinkedIn sharing · learner dashboard and portfolio · instructor/admin UI for all of the above · email transport, verification and password reset · orders, refunds, discount codes, webhooks · video upload/transcode/storage (no object storage is configured) · Marketing Studio and video render jobs (FFmpeg is installed on the live API host per `TECHNICAL-AUDIT.md`; it is also installed on this PC) · Claims Registry · blog/CMS · consent records · Content-Security-Policy.

## 5. Risks that shape the plan

1. **One environment serves live traffic.** Any Academy migration runs against the production database. → Ask the owner to create a separate Railway environment (or at least a separate database) before Phase 4 migrations. **Blocker B1.**
2. **`main` is a trap.** → All Academy work branches from the deployed branch. Never merge to or deploy from `main` without the owner's decision.
3. **No email transport.** Registration, verification, reset and certificate emails cannot work. → A provider account is needed. **Blocker B2.** Brevo and MailerLite connectors exist in this workspace, but using either needs the owner's choice.
4. **No AI provider key.** This does not block the Academy: v2 requires human grading for credentials, and the AI-suggested score is optional.
5. **Paystack in Côte d'Ivoire is unverified** for this business account. → Keep it disabled until a sandbox payment → webhook → paid order passes. **Blocker B3.**
6. **Flaky worker-timing tests** (one random failure per run, per `TECHNICAL-AUDIT.md`). The new Academy job runner must not copy the same timing assumptions.
7. **No staging.** Video storage, backups and restores have never been tested.

## 6. Local build and test run (this machine, 21 Dec)

- Toolchain: Node v25.8.1. `corepack` is absent on Node 25, so pnpm runs as `npx pnpm@10.33.0`.
- `pnpm install --frozen-lockfile`: **passed** (29 s).
- `pnpm run build`: **passed**, 16 of 16 build tasks (3 min 36 s). The only warning is that `@yvana/site` declares no build outputs.
- `pnpm test`: **802 of 803 passed**. The cross-package suite passed 189 of 189, and `apps/api` passed 613 of 614.
  - **The 1 failure is environmental:** `documents.test.ts:229` asserts that *"poppler is installed in this container"*. Poppler (the PDF-to-text tool) is installed on the Railway image, not on this Windows PC.
  - **Database-backed tests were skipped**, because no `DATABASE_URL` is set locally. RLS and migration behaviour were **not** re-verified here; they rely on `TECHNICAL-AUDIT.md`.
  - The flaky worker-timing failure that `TECHNICAL-AUDIT.md` reports did **not** occur in this run.

## 7. Architecture recommendation (input to Phase 2)

**Build the Academy inside this monorepo, using its existing conventions**, rather than adding a Next.js app:
- `apps/api/src/academy/*`: new routes and repositories in the same API, as new tables with an `academy_` prefix and their own migrations (027+), RLS keyed on `user_id`.
- `apps/academy`: a new static, server-rendered-at-build site (same pattern as `apps/yvana`) for public SEO pages (catalogue, course pages, blog), plus vanilla-JS app pages for learning, assessments, the dashboard and admin, calling the API through the same `/api/*` rewrite.
- `packages/credentials` (new): ID generation, Ed25519 signing, Open Badges 3.0 JSON, QR encoding, certificate PDF on top of `@harmony/deliverables`.

**Why:**
- It preserves working infrastructure: auth, RLS, audit log, jobs, PDF engine, design tokens, deploy pipeline.
- It keeps the codebase's minimal-dependency stance.
- It avoids a second auth system.

**Cost:** an admin UI in vanilla JS is more work than in a framework. If that becomes the bottleneck, decide then (record it in DECISIONS.md).

**Open owner decisions** (do not proceed past Phase 2 without them):
1. The Academy domain: a subdomain (`academy.harmonyverify.org`) or a path.
2. The Personal Academy brand name.
3. A staging environment.
4. The email provider.
