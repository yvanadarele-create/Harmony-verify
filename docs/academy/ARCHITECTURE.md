# Academy — architecture and implementation plan (Phase 2)

**Status:** proposal for owner review · 21 Dec 2026 · branch `academy/phase-1-audit`
**Inputs:** `docs/academy/AUDIT.md`, `docs/academy/source/MASTER_BUILD_PROMPT_v2.md`
**Principle:** add to what works; change nothing the live product depends on. Every change below is additive: new tables, new routes, a new app, a new package. The one exception is a nullable column on `users`.

---

## 1. Shape of the system

```
browser ──► academy site (Vercel, static + vanilla JS)  ──/api/*──►  apps/api (Railway, same service)
                 apps/academy                                         ├─ existing /v1/* (unchanged)
                                                                      └─ new /v1/academy/*
                                                                             │
                                          PostgreSQL (same cluster; new academy_* tables, RLS)
                                                                             │
                                  academy job worker: certificate PDF · email · video render
                                                                             │
                     packages/credentials (new): IDs · Ed25519 signatures · Open Badges 3.0 · QR · certificate PDF
```

- **Same API service, new module** (`apps/api/src/academy/`). This reuses the router, sessions, password hashing, rate limiter, audit log, DB pool and deploy pipeline.
- **New frontend app** (`apps/academy/`). It follows the `apps/yvana` pattern:
  - **Public pages** (catalogue, course pages, blog, credential verification, policy pages) are **generated at build time from API/DB content**, so they are fast and indexable.
  - **App pages** (learning, assessment, dashboard, admin) are static shells with vanilla-JS modules that call `/api/v1/academy/*`.
- **Hosting:** a second Vercel project from the same repo (Root = `apps/academy`), with the same `/api/*` rewrite to Railway. The domain is pending (B4). The plan assumes `academy.harmonyverify.org`.

## 2. Identity and access

The current model pins every session to **one organization** (`Principal.organizationId`). Learners are people, not tenants.

**Design:**
1. **One platform organization:** `harmony-academy`, seeded by migration. Every Academy account gets a membership there with the existing role `member`, so sessions, cookies and `Principal` work unchanged.
2. **Academy roles** live in a new table, `academy_role_grants (user_id, role, granted_by, granted_at, revoked_at)`.
   - Roles: `learner`, `grader`, `instructor`, `support`, `marketing`, `admin`, `super_admin`.
   - A `learner` grant is implicit on registration.
   - Permissions are a static map in code (`academy/permissions.ts`), tested role by role. This matches v2 Part 7.
3. **Database context:** add `harmony.user_id` next to `harmony.organization_id` (a new `withLearner(userId)` helper in `db/pool.ts`).
   - Learner-owned tables get forced RLS: `user_id = harmony_current_user() OR harmony_academy_staff()`.
   - `harmony_academy_staff()` is a `SECURITY DEFINER` function that reads `academy_role_grants` for the current user.
   - This extends the existing drift test: every table with `user_id` must have a forced policy.
4. **Existing users** (Harmony Verify customers) can join the Academy. The "email already has an account" path becomes "sign in to add the Academy to your account". It never creates a second org.
5. **Additions to auth:**
   - `users.email_verified_at` (nullable; existing rows are untouched).
   - `academy_email_tokens` (verify/reset, hashed, single-use, 24 h / 1 h).
   - TOTP 2FA for staff roles (`academy_totp_secrets`, encrypted with the existing `secret-box`).

## 3. Data model (migrations 027–035)

All tables are prefixed `academy_`, use UUID primary keys and `created_at`/`updated_at`, and carry foreign keys plus indexes. **(T)** marks a translation child table `(parent_id, locale, …)` with a unique key on `(parent_id, locale)`.

| Migration | Tables |
|---|---|
| **027 identity** | `academy_role_grants`, `academy_email_tokens`, `academy_totp_secrets`, `academy_profiles` (locale, timezone, display_name_mode `full/initials/hidden`, portfolio_public, employer_contact_opt_in, marketing_consent_at), `users.email_verified_at` |
| **028 catalogue** | `academy_programmes` (division `PERSONAL/HARMONY_VERIFY`, slug, level, est_hours, status `draft/published/archived`, published_at), `academy_programme_t` **(T)** (title, summary, description, skills_taught, proves, does_not_prove, seo_title, seo_description), `academy_modules`, `academy_module_t` **(T)**, `academy_lessons` (kind `video/text/demo/exercise/check`, position, duration_s, required), `academy_lesson_versions` (body JSON blocks, version, published), `academy_lesson_t` **(T)**, `academy_resources` (storage_key, mime, size, sha256), `academy_competency_frameworks` (versioned) |
| **029 learning** | `academy_enrolments` (user, programme, source `free/order/admin`, status), `academy_lesson_progress` (user, lesson, state, position_s, completed_at), `academy_notes`, `academy_live_sessions`, `academy_attendance` |
| **030 assessment** | `academy_question_pools`, `academy_questions` (type `mcq_single/mcq_multi/short/scenario/practical`, version), `academy_question_t` **(T)**, **`academy_answer_keys`** (no learner grant, separate privileges), `academy_rubrics`, `academy_rubric_criteria`, `academy_rubric_levels`, `academy_assessments` (programme, kind `knowledge_check/final_exam/practical`, version, pass_mark, time_limit_s, max_attempts, cooldown_h, draw_rules JSON, status), `academy_attempts` (user, assessment_version, drawn_question_ids, started_at, deadline_at, submitted_at, state `in_progress/submitted/auto_graded/in_review/graded/appealed`), `academy_answers` (attempt, question, response JSON, autosaved_at), `academy_submissions` (practical files/URLs), `academy_grades` (attempt, grader_id, rubric_scores JSON, total, decision `pass/fail`, feedback), `academy_ai_grade_suggestions` (separate table, never decisive), `academy_appeals`, `academy_grader_calibrations`, `academy_accommodations` |
| **031 credentials** | `academy_credential_definitions` (issuer `PERSONAL_ACADEMY/HARMONY_VERIFY`, type `COMPLETION/COMPETENCY`, id_prefix, programme, validity_months, criteria_framework_version), `academy_credentials` (credential_id **UNIQUE**, verify_token_hash **UNIQUE**, user_id, definition_id, attempt_id, **UNIQUE(user_id, definition_id, attempt_id)** for idempotency, recipient_name_snapshot, issued_at, expires_at, status `valid/revoked/expired`, revoked_at, revocation_category, signature, signing_key_id, pdf_storage_key, pdf_sha256), `academy_credential_sequences` (per prefix+year, row-locked counter), `academy_credential_events` (issued/viewed/verified/revoked/expired/reissued, append-only), `academy_signing_keys` (public keys only; private key in env), `academy_credential_reports` (suspicious-credential reports) |
| **032 commerce** | `academy_prices` (programme/assessment, currency `XOF/EUR/USD`, amount_minor, active), `academy_orders`, `academy_order_items`, `academy_payments` (provider, provider_ref **UNIQUE**, status, raw_event_hash), `academy_payment_events` (webhook log, **UNIQUE(provider, event_id)**), `academy_refunds`, `academy_discount_codes`, `academy_discount_redemptions`, `academy_invoice_sequences` |
| **033 content & marketing** | `academy_articles`, `academy_article_t` **(T)**, `academy_glossary` (term_en, term_fr, note), `academy_claims` (the Claims Registry), `academy_campaigns`, `academy_utm_links`, `academy_conversion_events`, `academy_marketing_assets` (status `draft/approved`), `academy_video_projects` (status `script_generated/in_production/rendered/render_failed`), `academy_render_jobs`, `academy_research_records` (job postings: url, accessed_at, region, role, skills[]) |
| **034 consent & ops** | `academy_consents` (kind, granted/withdrawn, version of text), `academy_data_requests`, `academy_jobs` (generic queue: kind, payload, state, attempts, run_after, locked_at, idempotency_key **UNIQUE**), `academy_integration_settings` (provider, encrypted secret, last_tested_at, status) |
| **035 RLS & grants** | policies on every `user_id` table; `academy_answer_keys` and `academy_signing_keys` not readable by learner paths; seed `harmony-academy` org, credential definitions, empty programmes in `draft` |

Every staff mutation also writes to the existing **`audit_events`** (append-only, migration 006).

## 4. Credential engine (`packages/credentials`)

| Concern | Design |
|---|---|
| Public ID | `{PREFIX}-{YEAR}-{SEQ:06}`, e.g. `HV-EVAL-2027-000001`, `PA-BUILD-2027-000001`. Sequence from `academy_credential_sequences` with `SELECT … FOR UPDATE`, inside the issuing transaction |
| Anti-enumeration | Verification URL = `/credentials/{id}?t={token}`. The token is 128-bit random (CSPRNG), stored only as a SHA-256 hash. **Without the token, the page shows status only** (valid/revoked/expired + title), no name |
| Idempotency | `UNIQUE(user_id, definition_id, attempt_id)` plus the job `idempotency_key`. A repeat returns the existing credential |
| Eligibility (server-only) | COMPLETION: all required lessons complete + knowledge checks ≥ threshold. COMPETENCY: an attempt in state `graded`, decision `pass`, **by a human grader** (`grader_id` not null, grader holds an active `grader` grant). There is no client-callable issue route; only the issuance service, from the grading transaction or an audited admin action, which re-checks the same rule |
| Signature | Ed25519 via `node:crypto` (no dependency) over `canonicalJson` (reused from `@harmony/shared`) of `{credentialId, definition, recipientNameSnapshot, issuedAt, expiresAt, assessmentVersion, issuer}`. Private key in `ACADEMY_SIGNING_KEY` (PEM), public keys published at `/.well-known/academy-keys.json`. Rotation by `signing_key_id`. Note: the existing `signRecord` is a plain SHA-256 fingerprint, not a signature, and is not used for credentials |
| Open Badges 3.0 | JSON-LD `OpenBadgeCredential` export with the achievement, criteria URL and issuer profile. v1 ships a signed JSON with our Ed25519 proof. **Formal OB 3.0 conformance (DataIntegrity/VC-JWT proof) is a stretch goal**, labelled honestly as "Open Badges 3.0-structured" until it passes a conformance validator |
| QR | Byte-mode QR encoder, error correction level M. **Decision needed (D4):** vendor a small MIT encoder (e.g. `qrcode-generator`, no dependencies), or write our own (~400 lines). Recommendation: vendor it, pin the version, and add a decode test |
| PDF | On top of `@harmony/deliverables` `pdf-core` (deterministic, no dependency). Distinct templates for COMPLETION vs COMPETENCY, per issuer and per locale, with the disclaimer in the certificate's language. Stored in object storage, with its SHA-256 recorded |
| Verification page | Status, title, issuer, issue/expiry dates, assessment type, criteria framework link, "proves / does not prove", signature check result, timestamp. The name is shown only if the token is valid **and** the learner allows it. Includes a report form (rate-limited) and bulk check (≤20 IDs) |
| Revocation | Admin action with a category and private note → status change, event, learner email, page shows the public category |
| LinkedIn | "Add to profile" URL (parameters checked against LinkedIn docs at build time, B7 for organization ID) + share URL with a 1200×627 OG image per credential |

## 5. Assessment engine flow

```
start attempt ─► draw questions (seeded, per version) ─► autosave answers ─► submit (or server deadline auto-submit)
      │                                                                          │
      └─ checks: enrolled, attempts left, cooldown, accommodations              ▼
                                                    auto-grade MCQ ──► knowledge_check done
                                                    practical/short/scenario ──► grading queue
                                                                                 │
                                                  grader (calibrated) scores rubric; optional AI suggestion shown separately
                                                                                 ▼
                                                             grade → pass/fail → (pass) issue credential job
                                                                                 │
                                                             appeal → different grader → final
```

- Answer keys are read only inside `academy/grading/*`, through a DB role path learners never use. A test asserts that no learner-facing route's response contains key fields.
- Time limits are enforced on the server (`deadline_at`); the client timer is cosmetic.
- Integrity checks include similarity between submissions in the same assessment version, and a flag for impossibly fast completion. These are flags for review, never automatic penalties.

## 6. API surface (prefix `/v1/academy`)

- **Public:**
  - `GET /catalogue`, `GET /programmes/:slug`, `GET /articles`, `GET /articles/:slug`
  - `GET /credentials/:id`, `POST /credentials/verify-bulk`, `POST /credentials/:id/report`
  - `GET /.well-known/academy-keys.json`
- **Auth:** `POST /auth/register`, `POST /auth/verify-email`, `POST /auth/password-reset/request`, `POST /auth/password-reset/confirm`, `POST /auth/2fa/*`. Session sign-in reuses `/v1/auth/session`.
- **Learner:**
  - `GET /me/dashboard`, `PATCH /me/profile`
  - `POST /enrolments`, `GET /lessons/:id`, `PUT /lessons/:id/progress`, `POST /notes`
  - `POST /assessments/:id/attempts`, `PUT /attempts/:id/answers/:qid`, `POST /attempts/:id/submit`, `GET /attempts/:id/result`, `POST /attempts/:id/appeal`
  - `GET /me/credentials`, `GET /me/credentials/:id/pdf`, `GET /me/credentials/:id/badge.json`
  - `POST /checkout`, `GET /orders/:id`
  - `POST /me/data-export`, `POST /me/delete`
- **Staff** (`/admin/*`, by role): CRUD for programmes/modules/lessons/translations, questions/pools/rubrics/assessments, the grading queue, grades, appeals, calibrations, credentials (issue/revoke/reissue), learners (search/inspect/read-only impersonation), orders/refunds/discounts/prices, articles/glossary/claims, campaigns/UTM, marketing assets/video projects/render, integrations, consents/data requests, analytics, the audit viewer, exports (CSV).
- **Webhooks:** `POST /webhooks/payments/:provider`. It verifies the signature, deduplicates on `(provider, event_id)`, and runs a reconcile job.

An OpenAPI document is generated from a route table (the codebase already keeps a route list for its docs test), served to admins at `/admin/api-docs`.

## 7. Frontend (`apps/academy`)

- **Design:** reuse the `@harmony/design-system` tokens.
  - **Harmony Verify Academy** keeps navy #0A1325, #263F66, #45658A and the brand gold.
  - **The Personal Academy** keeps the same type and spacing with a warm accent (proposed terracotta `#B5562F`; contrast-checked before use) and navy text.
  - WCAG 2.2 AA, `prefers-reduced-motion`, and low-bandwidth video mode.
- **Locales:** `/fr/…` and `/en/…`. UI strings in `apps/academy/i18n/{fr,en}.json`; content from the database translation tables; `hreflang` and a per-locale sitemap. A page in a locale is built only if its required translated fields exist.
- **Public pages (built):** home, about (from Claims Registry), catalogue, programme pages, pricing, employers, credential policy, verification `/credentials/:id`, blog + articles, contact/FAQ, privacy, terms, accessibility, 404/500. JSON-LD for Organization, Person, Course, Article, BreadcrumbList and FAQPage; OG images.
- **App pages (client):** sign-in/up/verify/reset, dashboard, lesson player, assessment runner, results/appeal, credentials, portfolio settings, checkout, and the admin console (its 23 sections from v2 Part 7, built incrementally).

## 8. Integrations behind interfaces

| Interface | Dev adapter | Production adapter | Status |
|---|---|---|---|
| `EmailTransport` (extends `@harmony/notifications` `Transport`) | file/console mailbox (tests read it) | Brevo / Resend / Postmark | **B2** |
| `PaymentProvider` | fake provider with signed fake webhooks (tests only, never selectable in production) | Paystack (client exists); CinetPay evaluated | **B3**, disabled until a sandbox flow passes |
| `ObjectStorage` | local disk | S3-compatible (Cloudflare R2 / Railway volume) | **B6** |
| `VideoRenderer` | FFmpeg (installed locally and on the API image) | same, as a worker job | Buildable now; storage is B6 |
| `VideoProvider` (optional) | — | Higgsfield etc. only after the API/terms are verified | Later |
| `AiGradeSuggester` | none | existing provider layer (BYOK) | Optional; never decisive |

## 9. Testing and environments

- **Local Postgres in Docker** (Docker is installed). All migrations and DB tests run there first. `REQUIRE_DB_TESTS=1` in Academy CI so DB tests cannot be silently skipped.
- **Test layers:**
  - unit: credentials, grading math, permissions map, ID/sequence;
  - integration: API + DB, RLS, idempotency, webhooks;
  - end-to-end: Playwright on the built site, desktop and mobile, covering the 12 learner steps and 7 admin steps of v2 Part 13, plus the 7 negative tests.
- Playwright is the one new dev-dependency proposed (D5). It stays out of runtime.
- Accessibility (axe via Playwright), Lighthouse budgets on key public pages, and i18n completeness (both locales must have every key).
- **Production gate:** nothing reaches the live Railway database until B1 (staging) exists or the owner explicitly approves a production migration.

## 10. Build order: thin vertical slice first

Programme 2 (*AI Output Evaluator Foundations*) end to end, then widen.

| Step | Delivers | Done when |
|---|---|---|
| S1 | Local Postgres, migrations 027–031 + 034–035, `withLearner`, role grants, RLS drift guard extended | DB tests green with `REQUIRE_DB_TESTS=1` |
| S2 | `packages/credentials`: ID/sequence, Ed25519, QR, certificate PDF, OB3-structured JSON | Unit tests incl. QR decode, signature tamper test |
| S3 | Learner auth extras (verify email, reset, dev mailbox), profiles, privacy settings | Register → verify → sign in tested |
| S4 | Catalogue + lesson APIs + Programme 2 seed (real outline, 1 reviewed lesson per module, rest `[DRAFT]`) | Enrol → lesson → progress tested |
| S5 | Assessment engine + grading queue + appeals + calibration | Fail-cannot-issue and key-leak negative tests pass |
| S6 | Issuance, verification page, revocation, LinkedIn | QR from generated PDF opens a valid page on a mobile viewport |
| S7 | `apps/academy` public + learner pages (FR/EN) | Playwright 12-step learner journey passes |
| S8 | Admin console (courses, assessments, grading, credentials, learners) | Playwright 7-step admin journey passes |
| S9 | Commerce (orders, discounts, fake provider; Paystack behind B3) | Duplicate webhook test passes |
| S10 | Blog/SEO, Claims Registry, Marketing Studio, FFmpeg render pipeline | Render status only "ready" after ffprobe check |
| S11 | Widen to Programmes 1, 3, 4, 5 + Clinical Reviewer track | Each programme published in FR+EN |
| S12 | Deploy to staging → owner review → production | v2 final status report |

## 11. Decisions needed from the owner

| # | Decision | My recommendation |
|---|---|---|
| D2 | Build inside the monorepo, same conventions, no Next.js | **Yes** |
| D4 | QR encoder: vendor a small MIT library vs write our own | Vendor `qrcode-generator` (pinned, no dependencies) |
| D5 | Add Playwright as a dev-only dependency | Yes |
| B1 | Staging environment on Railway | Create before S12; local Docker covers S1–S11 |
| B2 | Email provider | Brevo (a connector already exists here, has a free tier, EU-based) |
| B4 | Domain | `academy.harmonyverify.org` |
| B5 | Personal Academy name | Your choice; it appears on certificates |
| B6 | Object storage | Cloudflare R2 (no egress fees) — costs money beyond the free tier |
