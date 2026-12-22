# De la direction à la création — Phase 1: audit and plan

*21 Dec 2026. Working title only: the product's brand name is the founder's decision (still open).*

## 1. What the founder asked for, in one paragraph

A paid educational journey in five stages (Direction → Self-understanding → Understanding the world → Building a solution → Execution) that takes someone with ambition but no direction to a concrete project. Short videos plus practical exercises whose work is saved. French first, English second. It must not promise wealth, and it must not invent her experiences. The prompt's own last rule governs scope: **"Build the smallest complete and valuable version first, then create a clear path toward expansion."**

## 2. What already exists (audited, not assumed)

| Asset | Where | Reusable for this product? |
|---|---|---|
| Node 22 + TypeScript API, raw `node:http`, one runtime dependency (`pg`) | `apps/api` | **Yes.** Registration, scrypt password hashing, HttpOnly session cookies, rate limiting, audit log, health/readiness endpoints, migrations with checksums and an advisory lock |
| PostgreSQL with forced row-level security and a drift guard that fails the build if a table is left unprotected | `apps/api/src/db` | **Yes.** It is the strongest guarantee available for "users never access another user's private information" |
| AI provider abstraction (Anthropic, OpenAI-compatible, deterministic mock), with timeouts, retries, per-call cost and an organisation spend ceiling | `apps/api/src/agent` | **Yes**, for the AI mentor. The mock provider lets the mentor be tested with no key and no cost |
| Paystack client (initialize, verify) | `packages/payments` | **Partly.** It is not wired to webhooks or entitlements yet, and Paystack's availability for an Ivorian business is **unverified** |
| Notifications `Transport` interface, in-memory only | `packages/notifications` | Interface yes. No real email provider is connected (Brevo was chosen for the Academy, but there is no account yet) |
| Deterministic PDF engine | `packages/deliverables` | Yes, for downloadable worksheets and the vision document |
| Her personal site, generated from one content file, with a "nothing invented" rule | `apps/yvana` | Yes: the "About the founder" facts come from here and only from here |
| 900-test suite; CI runs it against real Postgres | `apps/api/test`, `.github/workflows/ci.yml` | Yes: the new product joins the same gate |

**Not present:** any staging environment (the only Railway environment serves live traffic), video hosting, object storage, a transactional email account, a verified payment provider, React, GSAP, Three.js, Sentry.

The Academy database work (S1) from 21 Dec was undone at the founder's request. It is recoverable from git (`4b5459e` in the reflog) if useful: its per-person row security (`harmony.user_id`) is exactly what learner workspaces need here.

## 3. Architecture recommendation

The prompt prefers Python/FastAPI and React "where the existing project does not justify another choice". It also says: "If the repository already uses a different mature architecture, evaluate whether migration is genuinely necessary."

- **Backend — stay on the existing Node/TypeScript API. Do not add Python.** Everything section 11 requires (sessions, hashing, rate limits, RLS, audit, health checks) already exists and is tested. A second backend language would duplicate it, double the deployment surface and add no learner value. This product becomes a module (`apps/api/src/learn`) with its own migrations.
- **Frontend — a new React + TypeScript app built with Vite (`apps/learn`).** The dashboard, lesson player, exercise forms and CMS are genuinely interactive. The existing sites are static HTML, which is right for them and wrong for this. GSAP is loaded on the public pages only. **No Three.js in v1:** nothing in the journey needs 3D, and the prompt says not to add it for its own sake.
- **Video:** a hosted video service with captions (to be chosen; it costs money, so it needs the founder's approval). Unlisted YouTube is acceptable for the first private cohort.
- **Monitoring:** Sentry, with scrubbing, once the founder creates an account (free tier).

## 4. The smallest complete version (v1)

v1 is "complete" in the prompt's Definition of Done sense, but narrow:

| In v1 | Deferred, with a path |
|---|---|
| Public pages: home, journey, curriculum, about, pricing, FAQ, contact, legal | Blog/SEO hub |
| Register, verify email, log in/out, reset password | Social login |
| **Six lessons = the six videos**, each with objective, video, text, exercise, reflection questions, assignment and completion criteria | Stages 4–5 beyond the six videos |
| Exercise submissions saved, editable and versioned. Completion = submitted work, not page views | Peer review |
| Workspaces: vision document, knowledge map, problem journal, one project with milestones | Multiple projects, collaboration |
| Free tier (video 1 + vision exercise) and one paid programme, unlocked by a server-verified payment webhook | Subscriptions, coupons, workshops |
| CMS: lessons in Draft → Review → Published → Archived, FR/EN, versioned so learners' history survives edits | Scheduled publishing, media library |
| AI mentor that asks questions rather than answering for the learner. It works with the mock provider, uses a real model only once a key is set, and the course still works without it | Mentor review of assignments |
| Admin analytics: registrations, completions per lesson, where learners stop, paid customers, revenue | Cohort retention curves |

## 5. Build order (each phase verified before the next)

1. **Content first (started).** The six videos are the product. Without them, the platform has nothing to sell, and they can be recorded and sold before any of the software exists (see §7).
2. Foundation: migrations, learner isolation, auth extensions (email verification, reset), design system.
3. Learning: lessons, player, exercises, submissions, progress, workspaces.
4. Founder CMS and analytics.
5. Payments: provider abstraction, orders, webhooks (idempotent), entitlements.
6. AI mentor.
7. QA: unit, integration, end-to-end journeys A–E, accessibility, build.
8. Deployment: **only after a staging environment exists**, because the live Railway database applies migrations on start.

## Progress

**21 Dec 2026, step 1 (content):** the six videos are written in French and English, each with a full production document, plus `videos/SERIES-GUIDE.md`.

**21 Dec 2026, step 2 (foundation), backend done and tested; nothing deployed:**

- **Database (migration 027):** lessons, versioned lesson content, entitlements and submissions. The platform organization and a `learner` role with no permissions. The rules are enforced by Postgres:
  - paid content can't be read without a live entitlement;
  - the application can't create an entitlement;
  - submitted work is append-only;
  - learners can't see each other's work.
- **Assignments** (`apps/api/src/learn/assignments.ts`): the six exercises as data. The server checks completion; the browser never decides it.
- **Content import** (`apps/api/src/learn/content.ts`): reads the twelve script files. **A lesson can't be published while a founder passage is still marked.** Today all twelve still have one, so none can be published until Yvana fills in or deletes those passages.
- **Learner API:** `/v1/learn/...` (register, lessons, submissions, progress), documented in `apps/api/docs/api.md`.
- **Operator commands:**
  - `learn:import` and `learn:publish <id> <fr|en>`;
  - `learn:grant <email> <name> <reason>` and `learn:revoke`: give or remove access by hand (for example after a mobile-money payment), with an audit line.
- **Tests:** `apps/api/test/learn.test.ts`, 22 tests, 11 of them against a real Postgres as the application role. The full API suite passed 895 of 896 tests; the one failure is the PDF tool missing on this machine, which was already the case before this work.

**22 Dec 2026, step 3 (learner website), built and tried locally; nothing deployed:**

- **`apps/learn`:** plain HTML/CSS/JS with no framework and no build step, like the two existing sites. This replaces the React app this plan first proposed: the site is small, and no build means nothing to maintain.
- **Pages:**
  - the home page (the series question, the six-lesson path, what the course is not, how access works);
  - each lesson (video or an honest "not online yet", the text, the exercise);
  - progress;
  - sign-up and sign-in.
- **Languages:** French and English throughout.
- **Exercises:** forms built from the API's definitions. Every save is kept, and the server reports what is still missing.
- **Tried in the browser on a throwaway local database:**
  - sign-up;
  - an incomplete save, then a complete one;
  - a locked paid lesson;
  - a hand grant;
  - the honesty rule in lesson 5;
  - progress;
  - sign-out;
  - phone width.
  - For that try-out only, the founder passages were removed in the local copy so the lessons could be published.
- **Deployment requirement:** the site and the API must share one origin (`/v1/*` proxied to the API). See `apps/learn/README.md`.

**Not built yet:**
- email verification and password reset (they need an email account);
- the founder's editing screens;
- payments;
- the AI mentor;
- a staging environment.

**Deployment warning:** the API runs migrations when it starts, so deploying this branch to the current Railway service would apply migration 027 to the live database. Don't deploy before a staging environment exists or the owner approves it.

## 6. Decisions only the founder can make

1. **The product's name.** The series is called "De la direction à la création"; the platform needs a name.
2. **Staging environment** on Railway (a small monthly cost) before anything is deployed.
3. **Payment provider** for Côte d'Ivoire: Paystack's eligibility must be confirmed for her business entity. A mobile-money-first provider may fit better. This has fees and needs an account.
4. **Video hosting** (cost).
5. **Her personal stories.** The scripts mark every place where a real story of hers belongs as `[À COMPLÉTER PAR YVANA]`. No story is invented.

## 7. A shortcut that respects the prompt

The founder said earlier that she wants something simple: short videos, step by step, that she can sell soon. The six scripts can be recorded and sold to a first group (unlisted videos plus a payment link) while the platform is built, so it is tested by real learners rather than designed in the dark. This is a choice, not a replacement: the platform plan above stands.
