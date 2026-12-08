# Internal intelligence agents — specification

8 December 2026 · specification only, nothing built in this pass

Agents that help run the company. **Not customer-facing.** They do not appear
in the public agent registry, on `/agents`, or on any endpoint a customer
token can reach, and this document explains the three mechanisms that make
that structural rather than a matter of care.

---

## 1. What the data actually supports

Inspected both schemas before designing anything. There are two, and only one
is live.

- **PostgreSQL** — `apps/api/src/db/migrations`, 19 migrations, 31 tables.
  The platform. Row-level security is **forced** on 19 tables, scoped by
  `current_setting('harmony.organization_id')`.
- **SQLite** — `packages/database/src/schema.sql`. Carries `payments`,
  `wallets`, `payouts`. **Not imported by the API anywhere**, so nothing in it
  is a record of anything that has happened.

Against the five categories requested:

| Category | Buildable on real records? |
|---|---|
| **Product intelligence** | **Yes** — fully |
| **Operational intelligence** | **Yes** — fully |
| **Customer intelligence** | **Partly** — activity and adoption yes, retention not yet meaningful |
| **Business intelligence (revenue)** | **No data source exists** |
| **Growth intelligence** | **No data source exists** |

### Why two of the five cannot be built

**Revenue.** There is no customer billing anywhere in the live system. No
invoice table, no subscription table, no customer payment record. The SQLite
`payments` table is not wired to the API, so it holds nothing. An agent
reporting revenue today would have to invent its inputs.

**Growth.** No CRM, no campaign data, no attribution, no funnel
instrumentation. Website analytics are consent-gated and not joined to
anything. "Conversion" has no numerator and no denominator.

**So the deliverable is three agents, not five.** Section 6 states exactly
what each of the other two needs before it can exist. Building five now would
mean two agents whose job is to produce confident-looking numbers from
nothing, which is the failure this company exists to argue against.

---

## 2. The three agents

### A. Product Intelligence Agent — `internal-product`

Answers: is the product being used, and does it work when it is?

| Measure | Source |
|---|---|
| Evaluations submitted, by period | `evaluation_requests.created_at` |
| Completion rate | `evaluation_requests.status`, `completed_at` |
| Failure rate and reason mix | `evaluation_requests.failure_reason` |
| Time from submission to result | `completed_at − created_at` |
| Agent run outcomes and failure kinds | `agent_runs.outcome`, `failure_kind` |
| Retry pressure | `agent_runs.attempts`, `evaluation_jobs.attempts` |
| Per-step duration | `agent_steps.created_at` by `ordinal` |
| Queue health | `evaluation_jobs.state`, `run_after`, `locked_at` |
| Share of evaluations needing human review | `evaluation_results.requires_human_review` |
| Score distribution and withheld-score rate | `overall_score`, `overall_calculable`, `overall_withheld_reason` |
| Rubric version in use | `evaluation_results.rubric_version_id` |

**The one worth watching:** `overall_withheld_reason`. A rising rate of
withheld scores means customers are submitting material the rubric cannot
measure, which is a product signal long before it is a support ticket.

### B. Operational Intelligence Agent — `internal-operations`

Answers: what does running this cost, and where does it break?

| Measure | Source |
|---|---|
| Provider cost per evaluation | `evaluation_results.cost_millicents` |
| Token volume in and out | `input_tokens`, `output_tokens` |
| **Wasted spend** — attempts billed and discarded | `evaluation_requests.wasted_cost_millicents` |
| Cost by provider and model | `evaluator_provider`, `evaluator_model` |
| Rate changes over time | `model_profiles` |
| Error pattern by kind | `agent_runs.failure_kind` |
| Slowest step | `agent_steps.detail` durations |
| Organisations near their spend ceiling | `organizations.daily_spend_limit_millicents` vs spend |

**The one worth watching:** `wasted_cost_millicents`. It is money spent on
attempts that produced nothing, it is already recorded per request, and it is
the number most likely to be quietly growing.

### C. Customer Intelligence Agent — `internal-customers`

Answers: who is using this, and are they coming back?

| Measure | Source |
|---|---|
| Active organisations by period | `evaluation_requests.organization_id` distinct |
| First and most recent activity | `MIN`/`MAX(created_at)` per organisation |
| API vs console usage | `created_by_api_key_id IS NULL` |
| Key activity and staleness | `api_keys.last_used_at`, `revoked_at` |
| Seats per organisation | `organization_memberships` |
| Capability adoption | which rubric dimensions actually get measured |
| Support and failure signals | `audit_events.action`, `outcome`, `reason` |

**Stated limit:** retention and churn are computable and currently
meaningless. With a customer count in low single digits, a cohort curve is a
picture of one or two decisions. This agent must report the count alongside
any rate, and must refuse to emit a retention percentage below a minimum
cohort size.

---

## 3. Measured, estimated, unavailable

Every figure carries one of three labels, and the label is part of the value
rather than a note beside it:

| Label | Meaning |
|---|---|
| **Measured** | Read from a column. Carries its row count. |
| **Estimated** | Derived using an assumption. Carries the assumption in the same line. |
| **Unavailable** | No data source. Named, not omitted and not zero. |

A zero and an unavailable must never render the same way. "Revenue: $0" and
"Revenue: no data source" lead to opposite decisions, and the first one is a
lie this system is structurally capable of telling.

---

## 4. How these stay off the customer surface

Three mechanisms, in order of strength.

**1. A separate registry.** `AGENTS = defaultRegistry()` in
`apps/api/src/agents/index.ts` is what the catalogue endpoint and the
evaluation path both read. Internal agents are registered nowhere near it —
proposed location `apps/api/src/internal/agents/`, with its own registry
constructed in its own module. A test should assert that
`defaultRegistry().ids()` contains no id beginning `internal-`, so the two
cannot merge by accident.

**2. A separate database role.** The platform runs as `harmony_app` with
forced row-level security scoped to one organisation. Internal intelligence
is cross-tenant by definition, so it cannot use that role — and it must not
be given a bypass. Proposed: a `harmony_insight` role with **no SELECT on any
base table**, granted only on aggregate views owned by `harmony_definer`.

**3. Aggregate views, not tables.** Each view:
- returns counts, sums, rates and durations — never customer content, never a
  prompt, never an output, never a finding's text;
- suppresses any group below a minimum organisation count, so a
  "cross-tenant" figure cannot be read back as one customer's numbers;
- excludes rows whose content has been erased from anything that could
  reconstruct them, matching the retention guarantee the platform publishes.

A fourth, weaker mechanism: no internal agent is reachable from any route
mounted under the customer API. Weaker because it is a routing decision rather
than a permission, which is why it is listed last and not relied on.

---

## 5. What these agents must never do

Not aspirations — each needs a mechanism, and the mechanism is named.

| Prohibition | How it is enforced |
|---|---|
| **Never change a price** | No write access to any pricing source. Pricing lives in `packages/pricing-engine` as code, so a price change is a commit and a deploy, not a database write |
| **Never spend money** | No provider credentials in the internal role's environment |
| **Never run a campaign or activate a promotion** | No outbound send capability of any kind |
| **Never contact a customer** | No access to the notification path |
| **Never read customer content** | Granted only on aggregate views; base tables are not reachable by the role |
| **Never write to platform tables** | Role has SELECT only |
| **Never report a number it cannot source** | Every figure carries its label and row count |

Anything that changes the business is a recommendation addressed to the
founder, delivered as text, requiring a human action to take effect. An agent
that can both decide and act on the decision has no point at which anyone can
say no.

---

## 6. What the other two categories need first

**Business intelligence (revenue)** needs, in order:
1. A decision about billing — the brief says do not build it, so this waits.
2. A customer payment record in the live PostgreSQL schema: what was charged,
   to whom, when, for what, and whether it was collected.
3. Then an agent can report revenue, and not before.

Until then the honest internal figure is cost, which is fully measurable
today, and the agent should report cost without implying anything about
margin.

**Growth intelligence** needs:
1. A record of where enquiries come from. The validation plan's tracker is the
   first version of this and it is a spreadsheet, which is the right size for
   now.
2. Enough conversations for a rate to mean something. At current volume every
   percentage has a denominator under ten.

A growth agent reading a spreadsheet of fifteen conversations would add
nothing a person reading the same spreadsheet does not already see.

---

## 7. What is not in this pass

No code. No migration. No role created. No view created. No endpoint. No
internal agent registered anywhere. This document is the specification, and
the first implementation step is the aggregate views in section 4, because
nothing else can be built safely before the access boundary exists.
