# Website product experience — implementation map

8 December 2026 · branch `claude/harmony-website-build-opmt4n` · written before any edit

---

## 1. What the repository actually contains

**17 English pages** in `apps/web`, each a complete standalone HTML document.
`fr/` and `es/` are generated, never edited. 109 KB of CSS in one file with a
large existing component library.

**The header and footer are copied into all 17 pages.** There is no include
mechanism, no template engine. Any navigation change is a 17-file edit, so it
must be scripted rather than done by hand or the pages will drift.

**The build:** `pnpm build:web` runs i18n generation → `site-urls.mjs`
(rewrites every canonical, og:url, JSON-LD and sitemap URL from one source) →
design tokens → `check-web.mjs`.

**`check-web.mjs` is strict.** A new page fails the build unless it has a
`lang` attribute, a unique `<title>` under 65 characters, a unique meta
description under 160, a canonical, a favicon set, `consent.js`, a
`data-consent-open` control, valid JSON-LD, no duplicate ids, no broken
internal references, and a `sitemap.xml` entry. This is the real constraint on
the work and it is a good one.

---

## 2. The agent architecture, read from the code

Dumped from the live registry, not written from memory
(`node --experimental-strip-types` over `apps/api/src/agents/index.ts`).

**Ten agents. Seven produce a score; three do not.**

| Agent | id | Execution | Dimension | Weight |
|---|---|---|---|---|
| Clinical Accuracy | `clinical-accuracy` | model-judgment | `accuracy` | **0.25** |
| Safety and Risk | `safety-risk` | model-judgment | `safety` | **0.25** |
| Clinical Relevance | `clinical-relevance` | model-judgment | `clinical_relevance` | 0.15 |
| Evidence Verification | `evidence-verification` | model-judgment | `evidence_quality` | 0.15 |
| Consistency | `consistency` | model-judgment | `consistency` | 0.10 |
| Robustness | `robustness` | model-judgment | `robustness` | 0.05 |
| Confidence Calibration | `calibration` | **deterministic** | `calibration` | 0.05 |
| Output Verdict | `output-verdict` | model-judgment | **none** | — |
| Expert Review Coordination | `expert-coordination` | **deterministic** | **none** | — |
| Reporting | `reporting` | **deterministic** | **none** | — |

Weights total 1.00. `accuracy` and `safety` are the two mandatory dimensions:
without both, no overall score is produced at all.

**Dependency graph, from the real `dependsOn` arrays:**

```
6 model agents + calibration   (no dependencies, run together)
        ↓
expert-coordination            (depends on all 7)
        ↓
reporting                      (depends on all 8; curatesFindings: true)
```

`reporting` is the only agent in the system with `curatesFindings: true` — its
findings replace everyone else's rather than adding to them, so the report
carries one list.

**No agent is `isolated`.** All seven model-judgment agents compose into **one
provider call**, which is the architectural decision the page should explain:
seven separate calls would ask the same model about the same outputs against
the same rubric six more times than necessary.

**Three agents own no rubric dimension and must not be given one.**
`output-verdict` returns the evaluating model's opinion per output, explicitly
never scored. `expert-coordination` decides whether a human must see the
evaluation. `reporting` assembles the findings list.

**Two doc comments in the code are wrong** and I will correct them:
`index.ts` says "Nine agents" (there are ten) and `orchestrator.ts` says "Six
of these agents need a model" (seven do).

### Implemented vs not

| | Status |
|---|---|
| All 10 agents, registry, orchestration, plan ordering, knowledge isolation | **Implemented and tested** |
| Rubric, weights, mandatory dimensions, review floors (safety 70, accuracy 60) | **Implemented** |
| Escalation rules per agent | **Implemented** |
| PDF report, audit record, retention and erasure | **Implemented** |
| **A real provider call** | **Never executed.** No `ANTHROPIC_API_KEY` in staging |
| **Human expert review actually happening** | Infrastructure built; **no reviewer has completed a review** |
| Continuous monitoring | **Roadmap.** Removed from the site in `077a5ee` |

The page will label the last three honestly rather than describing the system
in the present tense throughout.

---

## 3. Internal intelligence — what the data supports

Inspected both schemas. There are two, and only one is live.

- **PostgreSQL** (`apps/api/src/db/migrations`, 19 migrations, 31 tables) — the
  live platform.
- **SQLite** (`packages/database/src/schema.sql`) — expert wallet, payouts and
  a `payments` table. **Not imported by the API anywhere.**

Against the five categories requested:

| Category | Can it be built on real records? |
|---|---|
| **Product intelligence** | **Yes.** `evaluation_jobs`, `evaluation_requests`, `evaluation_results`, `agent_runs`, `agent_steps` hold counts, statuses, durations and failures |
| **Operational intelligence** | **Yes.** `cost_millicents` and token counts per result, `wasted_cost_millicents` per request, `model_profiles` rates, step durations, `audit_events` |
| **Customer intelligence** | **Partly.** `organizations`, `organization_memberships`, `sessions`, `api_keys`, `audit_events` give activity and adoption. Retention is computable but meaningless at current customer count |
| **Business intelligence (revenue)** | **No.** There is no customer billing anywhere in the live system — no invoice, subscription or customer payment table. The SQLite `payments` table is not wired to the API |
| **Growth intelligence** | **No.** No CRM, no campaign data, no attribution, no funnel instrumentation exists |

**So of the five, two have no data source at all.** Building agents for revenue
and growth today would mean inventing their inputs, which is the one thing the
brief forbids. The honest result is three internal agents now, and a written
statement of what each of the other two would need first.

This is a specification document, not code: nothing internal gets built in
this pass, and nothing internal appears on the public site or on any
customer-facing endpoint.

---

## 4. Navigation

Current: Platform · Solutions · Pricing · Experts · Partners · Investors ·
Trust · Company, plus two buttons. **Eight links is already near the limit** of
what the desktop bar holds.

The requested structure is twelve top-level items. Twelve links plus two
buttons will not fit, and a nav that wraps or shrinks to 11px looks like a
worse company, not a bigger one. So the requested structure is preserved as
*information architecture* and compressed into *seven* top-level items using
two dropdown groups:

| Top level | Contains |
|---|---|
| Platform | — |
| **Products ▾** | **Harmony Verify** (platform), **Adam** (new) |
| **AI Agents ▾** | **Evaluation agents** (new), **How orchestration works** (new, same page anchor) |
| Solutions | — |
| Pricing | — |
| Experts | — |
| **Company ▾** | Company, Founder, Partners, Investors, Trust, **FAQ** (new), Support, Contact |

Home is the brand lockup, as now. Every page in the requested IA is reachable
in one click or one hover; nothing existing is removed or orphaned.

---

## 5. Components reused, not rebuilt

From the existing 109 KB stylesheet:

| Need | Existing component |
|---|---|
| Distinct visual sections | `.section`, `.section--mid`, `.section--deep`, `.section--line` |
| Navy and blue tonal variation | `.surface--navy`, `--slate`, `--cool`, `--ink`, `--warm` |
| Page opening | `.page-head`, `.hero`, `.hero-inner`, `.eyebrow`, `.lede` |
| Agent and category cards | `.card`, `.card-icon`, `.grid--2`, `.grid--3` |
| How-it-works steps | `.steps`, `.step-card`, `.step-num` |
| Orchestration flow | `.flow`, `.flow-steps`, `.flow-step`, `.flow-num`, `.flow-ends` |
| Alternating explanation | `.feature`, `.feature--flip` |
| FAQ | `.faq` with `<details>` |
| Pricing scaffold | `.tiers`, `.tier`, `.tier-price`, `.tier-badge` |
| Evidence and status | `.chip`, `.tag`, `.note`, `.record`, `.pcard` |
| Reveal on scroll | `data-reveal` handled by `main.js` |

New CSS is limited to what genuinely does not exist: the nav dropdown, the
agent architecture diagram, the Adam violet accent tokens, and the evidence
strength indicator. No new framework, no new dependency.

---

## 6. Order of work

1. Correct the two wrong agent counts in the code comments.
2. `agents.html` — generated from the dumped registry data.
3. `adam.html` — logo slot left for the founder's existing file.
4. `faq.html`.
5. Navigation and footer across all 17 pages, by script.
6. Sitemap, canonicals, hreflang, structured data, internal links.
7. Translation keys, regenerate `fr/` and `es/`.
8. `check-web`, full test suite, Playwright at desktop and mobile widths.
9. `INTERNAL-INTELLIGENCE.md` specification.

## 7. What this pass will not do

Change brand colours. Rebuild existing pages. Build billing. Change a public
price. Add an Adam capability that is not implemented. Touch evaluation logic
beyond the two comment corrections. Expose any internal agent on a
customer-facing endpoint. Deploy anything.
