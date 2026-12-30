# Harmony Verify — technical audit

**Date:** 20 December 2026 · **Audited commit:** `bb8afc5` on `claude/harmony-website-build-opmt4n`
**Method:** repository inspection, live API probes, and the full test suite. Every
conclusion below names the file, route, migration or log line it rests on.
Anything not verified is marked **unverified** rather than asserted.

---

## 0. The one-line answer

The infrastructure is real and largely sound. **Seven of the ten evaluation
agents cannot produce a genuine judgement right now, because no model provider
is reachable.** That single fact explains why evaluations feel empty, and it is
configuration, not missing code.

---

## 1. Where the code actually lives

| | |
| --- | --- |
| Backend | `apps/api` — 26,153 lines of TypeScript |
| Frontend | `apps/web` — static HTML + 7,274 lines of vanilla JS, no framework |
| Shared | `packages/` — 12,635 lines (design system, agent definitions) |
| Working branch | `claude/harmony-website-build-opmt4n` — **this is production** |
| `main` | `5e37823`, 12 days stale, **contains no backend** |

There are 11 branches on the remote. Only the working branch matters; `main` is
a trap, not a release line (see §8).

**Backend host:** Railway project `harmony-verify-staging`, service `harmony-api`.
The project is named *staging* and serves live traffic. There is one environment.

**Frontend host:** Vercel, `harmonyverify.org`. `vercel.json` rewrites `/api/*`
to the Railway URL, so the browser never makes a cross-origin request and the
session cookie stays `HttpOnly`/`SameSite=Lax`. That is a good decision.

---

## 2. Working — verified

| Feature | Evidence |
| --- | --- |
| **45 API routes** across 11 modules | `http/routes/*.ts` |
| **Password hashing** uses scrypt, not a bare hash | `auth/passwords.ts` |
| **API keys stored hashed**, looked up by prefix | `026_agent_scoped_api_keys.sql:59-80`, `token_hash` + `prefix` |
| **Key shown once at creation** | `http/routes/api-keys.ts` |
| **Agent-scoped keys** — a key can run a subset of agents | `026`, `agent_scope text[]` |
| **26 migrations**, all applied in production | startup log: `migrate finished, alreadyApplied: 26` |
| **35 tables** | `CREATE TABLE` across `db/migrations/` |
| **Adam: all four modalities live** | `GET /v1/adam/capabilities` → image, video, audio, statement all `supported: true` |
| **ffmpeg + poppler installed** | `mediaToolsAvailable: true` (fixed 17 Dec; previously false) |
| **Document extraction** (Word/PDF → text) | `POST /v1/documents/extract`, `GET /v1/documents/availability` — live, returns 401 unauthenticated |
| **BYOK encryption at rest**, AES-256-GCM, key ring with rotation | `lib/secret-box.ts`, `025_provider_credentials.sql` |
| **BYOK now enabled** | startup log: `bringYourOwnKey: "available"` |
| **Test suite** | **875 of 876 pass** |
| **Security headers** on the frontend | `vercel.json` — `nosniff`, `Referrer-Policy`, `X-Frame-Options` |

---

## 3. Partially working

### 3.1 Row-level security — ~~6 of 35~~ **23 of 36, all forced**

**This section was wrong, and badly. Corrected 20 Dec.**

I measured RLS by grepping for literal
`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`. Migration 002 enables it inside a
`DO` loop using `EXECUTE format(...)`, so the grep missed every
dynamically-generated statement and understated coverage by a factor of four.

Measured properly — by querying a fresh database after all 26 migrations:

| | |
| --- | --- |
| Tables | 36 |
| **RLS enabled** | **23** |
| **RLS forced** | **23** (every one) |
| Policies | 23 |

**Not one of the 13 remaining tables has an `organization_id` column.** They
are global by design: reference data (`roles`, `permissions`,
`role_permissions`, `rubrics`, `rubric_versions`, `model_profiles`),
infrastructure (`schema_migrations`), platform-owned calibration data
(`datasets`, `dataset_items`, `dataset_approvals`), cross-customer reviewers
(`experts`, `expert_credentials`), and `users` — a person may belong to
several organizations, so the user row is not tenant-scoped, while
`organization_memberships`, which is, **is** forced.

So there was no gap to close. The mechanism is sound: policies compare against
`harmony_current_org()`, which reads a `SET LOCAL` session variable, so an
absent setting yields NULL and **no rows** — the safe default is invisibility.
`harmony_app` has neither `BYPASSRLS` nor superuser.

**What was genuinely missing was a test.** The suite asserted that every table
*with* a policy forces it, but never that every table that *needs* one has
one — different questions, and only the second catches a new tenant table
nobody protected. Two guards now do, in `test/security-hardening.test.ts`:
every table carrying `organization_id` must have a forced policy, and the
tables without RLS must match a named allowlist, so adding a global table is a
decision someone writes down. Creating an unprotected tenant table fails both.

**The lesson, recorded because I got it wrong: ask the database, never the SQL
text.**

### 3.2 Rate limiting covers 7 routes of 45

`limiter.check` is called in 7 places. The protected routes are the obvious
public ones; authenticated routes are largely unlimited. A single API key can
therefore drive unbounded load.

### 3.3 Reports name the provider but not whether it was real

`reports/build.ts:267` and `reports/pdf.ts:501` print
`Evaluator: {provider} / {model}`. That is the provider's **name**.

`agents/cost.ts:40-50` documents, in the codebase's own words, that the name
cannot be trusted for this — the spend-limit tests use a mock *named*
`anthropic`. The trustworthy field is `billing` (`billable` vs `simulated`),
and `executionMode` (`real_provider` / `mock` / `deterministic`) **is** computed
and persisted per dimension (`agents/evaluation.ts:223`).

**Correction, 20 Dec — the first version of this audit overstated this.** I
wrote that `executionMode` "never reaches the customer". That was too broad.
`db/repositories.ts:746` maps it, and `GET /v1/evaluations/:id/result` returns
the repository object wholesale, so **the API already exposed it**, and the
founder dashboard already showed it (`dashboard-app.js:300`). What was
genuinely missing was narrower and still mattered most:

| Surface | Before | After |
| --- | --- | --- |
| Database, per result and per dimension | present | present |
| `GET /v1/evaluations/:id/result` | present | present |
| Founder dashboard | shown | shown |
| **Text report** | absent | **banner + field** |
| **PDF report** | absent | **cover note + field** |
| **Customer result panel** | absent | **note above the score** |

The report is the artefact a customer keeps, forwards and may act on, so it is
the surface that mattered. **Fixed in `5f3b357`.** A simulated report now
carries, above the executive summary: *"NOT A REAL EVALUATION. No language
model was consulted…"* Removing the banner, or softening its wording, each
fail a test.

---

## 4. Mock — what is not real today

### The ten agents

| Agent | Execution | Works without a model? |
| --- | --- | --- |
| `calibration` | deterministic | **Yes** |
| `expert-coordination` | deterministic | **Yes** |
| `reporting` | deterministic | **Yes** |
| `clinical-accuracy` | model-judgment | No |
| `clinical-relevance` | model-judgment | No |
| `safety-risk` | model-judgment | No |
| `evidence-verification` | model-judgment | No |
| `consistency` | model-judgment | No |
| `robustness` | model-judgment | No |
| `output-verdict` | model-judgment | No |

Source: `agents/catalog/deterministic.ts`, `judgment.ts`, `model-agents.ts`,
`verdicts.ts`.

**Seven of ten need a model.** Live configuration, from the startup log:

```
aiProvider: "anthropic"   aiModel: "claude-sonnet-5-5"
anthropicKey: "absent"    openaiKey: "absent"
bringYourOwnKey: "available"   workerEnabled: true
```

No platform key, and no customer credential stored yet. Until one exists,
those seven agents cannot return a genuine judgement.

### The mock provider is honestly built

`providers/mock.ts` declares `billing: "simulated"`, reaches no network, and
derives scores from the input text plus a hash so results are stable and
fixture-driven. It is a legitimate test double. The risk is not that it lies —
it is that §3.3 means a reader of a report cannot tell it was used.

---

## 5. Missing

| Capability | Directive § | Status |
| --- | --- | --- |
| **Webhooks** (delivery, signatures, retries) | 6 | **No implementation at all** — no file in `apps/api/src` contains "webhook" |
| **Payments / billing** | — | Not built. The workspace quote says so in as many words: *"Payment is not collected."* |
| **Product analytics** (visitors, registrations, retention, revenue) | 10 | Not built |
| **Founder admin dashboard** (all customers, provider health, failed jobs) | 7 | `GET /v1/dashboard` exists but is scoped to one organization |
| **Content-Security-Policy / HSTS** | 8 | Absent from `vercel.json` |
| **Independent benchmark with external ground truth** | 4 | `datasets` / `dataset_items` / `dataset_approvals` tables exist; whether they hold an independently-sourced set is **unverified** |
| **Provider health checks** | 3 | Not found |
| **xAI Grok integration** | 3 | Not integrated. Only `anthropic` and `openai` are accepted (`http/routes/provider-credentials.ts:41`) |

> **Grok is not Groq.** The directive asks for xAI's *Grok*. The free key
> obtained this week is from *Groq*, a different company that serves open-weight
> models. The OpenAI-compatible client reaches Groq with no code change;
> Grok would need its own integration. Please confirm which is intended.

---

## 6. Security findings

| # | Finding | Severity | Evidence |
| --- | --- | --- | --- |
| S1 | ~~29 of 35 tables rely on application scoping~~ **Withdrawn — measurement error.** 23 of 36 tables are forced, and the other 13 hold no tenant data | **Not a finding** | §3.1 |
| S2 | No Content-Security-Policy; the workspace builds HTML by string concatenation | **Medium** | `vercel.json`; `apps/web/assets/js/workspace.js` |
| S3 | Authenticated routes mostly unrated-limited | **Medium** | §3.2 |
| S4 | Registration reveals whether an email already has an account (409) | **Low, deliberate** | `http/routes/auth.ts` — chosen so customers are not silently separated from their data |
| S5 | A live secret sits in `GROQAPIKEY`, a variable nothing reads | **Low, operational** | Railway variables vs `config.ts` |
| S6 | No HIPAA controls, and none are claimed | **Informational** | Correct as-is — do not claim otherwise without an audit |

Credential handling itself is good: AES-256-GCM, 32-byte keys, AAD bound to
`org:<id>`, key ring supports rotation, and the service refuses to boot on a
malformed key.

---

## 7. Technical risks

1. **`main` is a loaded gun.** It holds no backend. Any Railway action that
   builds "latest commit" from `main` reverts the API by two weeks. This has
   happened **three times** in four days, once for about 30 minutes.
   *Mitigated 20 Dec:* the deploy branch is now set and verified — a variable
   change built `bb8afc5` on the correct branch. The risk returns if anything
   resets it.

2. **Flaky worker-timing tests.** One test fails per full-suite run and it is a
   *different* one each time — all in job reclaim / stale-window logic
   (`test/remediation.test.ts:375`, `test/integration.test.ts:640`). Each passes
   alone. 875/876 is not 876/876, and a suite that cries wolf erodes the one
   discipline this product depends on.

3. **Two outages this week came from strict config parsing**, not from code
   defects: a missing `1:` prefix and a hex-encoded key. Both are now accepted.
   Both failed with messages that pointed at the database.

4. **Single environment.** The Railway project has one environment serving live
   traffic. There is no staging to break safely.

---

## 8. External services and credentials

| Service | Why | Integrated? | Variable | Cost | Needed |
| --- | --- | --- | --- | --- | --- |
| PostgreSQL | Everything | Yes | `DATABASE_URL`, `ADMIN_DATABASE_URL` | Included | Now |
| Railway | Backend host | Yes | — | Paid | Now |
| Vercel | Frontend host | Yes | — | Free tier | Now |
| **A model provider** | **7 of 10 agents** | Client ready | `OPENAI_API_KEY` + `OPENAI_BASE_URL`, or BYOK via the workspace | Groq has a free tier | **Now — this is the blocker** |
| Anthropic | Higher-quality judgement | Yes | `ANTHROPIC_API_KEY` | Paid | When funded |
| Credential encryption | BYOK at rest | Yes | `CREDENTIAL_ENCRYPTION_KEYS` | Free | **Done** |
| Payment processor | Revenue | No | — | Per transaction | Before charging |
| Error tracking | Operations | No | — | Free tier | Soon |
| Analytics | §10 | No | — | Free tier | Later |

---

## 9. Priorities

**P0 — makes the product do what it says**
1. Store a model credential so the seven judgement agents run. *Blocked on one
   action in the workspace.*
2. ~~Surface `executionMode` in the report~~ — **done, 20 Dec** (§3.3).
3. Run one real evaluation end to end and read the output critically.

**P1 — before any paying customer**
4. ~~Extend RLS~~ — **there was nothing to extend** (§3.1). Drift guards added
   instead, 20 Dec.
5. Rate-limit authenticated routes. **Now the top P1.**
6. Fix the flaky worker tests — or the suite stops meaning anything.
7. Add a Content-Security-Policy.

**P2 — commercial readiness**
8. Webhooks with signatures and retries (§6).
9. Payments.
10. Founder admin view (§7) and analytics (§10).

**P3 — the Tier 3 claim**
11. Independent benchmark with external ground truth; measure precision, recall,
    false positives and negatives before any accuracy claim is published.

---

## 10. What this audit did not cover

- Whether `datasets` holds an independently-sourced ground-truth set.
- Load, latency and concurrency behaviour under real traffic.
- The expert portal end to end (routes exist; the human workflow is untested here).
- Backup and restore (Railway-managed Postgres; restore has not been exercised).
- Any clinical validity question. Nothing here supports a clinical accuracy claim,
  and none should be made.
