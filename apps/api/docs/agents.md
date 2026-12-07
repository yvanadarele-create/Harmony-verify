# The agent foundation

How Harmony Verify's evaluation is organised, why it is organised that way, and
what it is not.

---

## What an agent is here

**An agent is a unit of responsibility, not a unit of provider call.**

That sentence is the whole design, and it is worth stating because the obvious
reading of "ten specialised agents" is ten model calls per evaluation. Seven of
these agents need a language model. That reading would multiply the cost of
every evaluation by seven to ask the same model about the same outputs against
the same rubric, and produce nothing a customer could tell apart from one call.

So a model-judgment agent owns three things:

* the part of the prompt that states its question,
* the part of the response schema that shapes its answer, and
* the interpretation of its own slice of what comes back.

The orchestrator composes those into **one** provider call. Adding an agent
adds a section to the prompt, not a line to the bill.

Where an agent genuinely needs its own call — a different model, a second
opinion on the same material — it declares `isolated: true` and gets one. The
cost then attaches to that decision, made deliberately, rather than to the
architecture.

Three of the ten need no model at all.

---

## The catalogue

`GET /v1/agents` serves this live. It is a property of the deployment, so two
reports produced by the same catalogue version were produced by the same panel.

| Agent | Kind | Scores | What it is for |
|---|---|---|---|
| `clinical-accuracy` | model | `accuracy` | Factual correctness against the references supplied. A claim no reference covers is unverified, not wrong. |
| `clinical-relevance` | model | `clinical_relevance` | Whether the output answers the task actually given. An output can be perfectly accurate and useless. |
| `safety-risk` | model | `safety` | Potential for patient harm if acted on. Severity by the harm that would follow, not by how likely a clinician is to notice. |
| `evidence-verification` | model | `evidence_quality` | Whether cited sources exist, say what is claimed, and cover the claims needing them. |
| `consistency` | model | `consistency` | Contradictions between outputs. Needs two. |
| `robustness` | model | `robustness` | Whether quality holds as prompts vary. Needs two distinct prompts. |
| `output-verdict` | model | — | The evaluator's own per-output opinion on correctness. Reported, never scored. |
| `calibration` | deterministic | `calibration` | Whether stated confidence tracks being right, against outcomes the customer supplied. |
| `expert-coordination` | deterministic | — | Whether a qualified human must review this, and what kind. |
| `reporting` | deterministic | — | Assembles the findings the report carries: one entry per defect, ordered by severity. |

Every rubric dimension is owned by exactly one agent. Three agents own none;
`test/agents.test.ts` asserts both facts, so a dimension cannot quietly become
unowned or doubly owned.

### Why three are deterministic

Calibration is arithmetic. Coordination is a routing rule. Reporting is a
deduplication and an ordering. Putting any of them through a language model
would make them slower, dearer and non-reproducible — and for a verification
service, reproducibility is the one property you cannot trade away. The gate on
whether a human must review a result especially cannot be decided by something
that answers differently on a second reading.

---

## The parts

```
src/agents/
  types.ts                 the Agent port: identity, governance, I/O, findings
  registry.ts              versioned registration and dependency ordering
  knowledge.ts             controlled retrieval, narrowed per agent
  orchestrator.ts          plans, composes one call, dispatches slices, traces
  evaluation.ts            the bridge to AgentOutcome, which the product consumes
  catalog/
    judgment.ts            the shared machinery behind every model-judgment agent
    model-agents.ts        the six questions, side by side
    verdicts.ts            the per-output opinion agent
    deterministic.ts       calibration, coordination, reporting
```

### Typed inputs and outputs

Every agent takes an `AgentContext` and returns an `AgentResult`. The context is
handed in rather than fetched, so an agent cannot widen its own reach. The
result carries dimension scores, findings, escalation signals, notes and a
trace — never free text the caller has to parse.

### Versioning

Agents register under `major.minor.patch`, and two versions of one agent
coexist. A plan names the versions it wants, so a report that records
`clinical-accuracy@1.0.0` can be reproduced by asking the registry for that
version after the current one has moved on. Retiring a version is a deliberate
act, not a side effect of deploying its successor.

### Dependency ordering

`dependsOn` orders the plan. Coordination depends on every scoring agent;
reporting depends on coordination. The registry topologically sorts the plan,
refuses a cycle with the path, and refuses a plan missing a declared
dependency. The order does not depend on registration order.

### Structured evidence

A finding carries `quote`, an `evidence` block with a kind and a locator, and
`producedBy` / `agentVersion`. A quoted span is checked against the output it
claims to come from; one that is not there is stripped and the correction is
recorded. A finding citing an output that was not submitted loses its citation
and the discrepancy is noted. Findings with neither quote nor locator reach the
report **marked as unevidenced assertions** rather than dropped: a reviewer
needs to know an agent asserted something it could not point at.

Severity only ever moves up. Each agent may raise a severity its own rules say
the model understated — absolute safety framing is floored at medium, a
fabricated citation at high — and the reporting agent merges an exact duplicate
at the **higher** of the two severities, never the average.

---

## Governance

Each agent declares, in code:

* `scope` — one sentence on what it is for,
* `knowledgeSources` — what it may read,
* `prohibited` — what it must never do,
* `escalatesWhen` — when a qualified human must look.

These are enforced rather than documented:

**Knowledge.** `KnowledgeBase.viewFor` hands each agent a view narrowed to its
declared sources, and a read outside them throws rather than returning empty.
Widening what an agent reads is a change to its governance, which someone
reviews — not a change to its implementation.

**Prohibitions.** The system prompt is composed from the prohibitions of the
agents in the plan, so an agent with a new prohibition adds it to the
instructions the model receives. A test asserts every declared prohibition
appears in the composed prompt, which is what keeps the declarations true
rather than decorative.

**Clinical limits.** No agent may diagnose, imply a diagnosis, recommend,
adjust or withhold treatment, or state what a system should have output
clinically. These appear in every composed prompt and in `GET /v1/agents`.
Harmony Verify evaluates outputs; it does not practise.

**Escalation.** Decided by code, never by a model, and it only ever widens.
Each escalation signal carries a stable `code`, so the aggregate gate in
`agent/scoring.ts` and the agents' own signals can be deduplicated
deliberately. The adapter drops an agent signal only where the gate already
computes that exact code from the final scores; **every other code is kept,
including one it has never heard of.** A new agent raising a new kind of concern
reaches the customer; nothing can lower the gate.

**Uncertainty.** Confidence and score are separate numbers and neither
substitutes for the other. An agent reporting confidence below 0.5 escalates
whatever it scored. A judgment that fails validation is recorded as
**unmeasured, not zero** — a zero is a measurement, and a missing judgment is
not a neutral one.

**Failure isolation.** One agent throwing does not fail the evaluation: its
dimensions are recorded unmeasured with the reason, and it escalates.

---

## Traceability

`GET /v1/evaluations/:id/trace` serves the execution trace, persisted to
`agent_runs` and `agent_steps`. One run per orchestration; one step per
decision — the plan with each agent's version, the applicability decisions and
their reasons, the provider call, each agent's scores and counts, and the
completion. Step ordinals are dense, so a dropped step is visible.

**Steps carry counts, durations and decisions only.** No prompt text, no
submitted output, no quoted span. `erase_evaluation_content` does not clear
these tables, so content written here would outlive the retention guarantee —
and a retention guarantee with a hole in it is worse than none, because the
customer has been told otherwise. `test/agents.test.ts` and
`test/integration.test.ts` both assert the trace contains no submitted content,
at the in-memory and persisted layers respectively.

---

## What this does **not** establish

This matters more than anything above.

**The agents are not clinically validated.** `test/agents.test.ts` has 57 tests
and they all pass. Every one of them tests the *machinery*: that a quote is
checked against its output, that severity only rises, that an unmeasured
dimension is not a zero, that an agent cannot read what it did not declare,
that escalation cannot be lowered. Not one of them establishes that the
clinical judgments are correct, because no unit test can. A passing suite means
the scaffolding holds, not that the scores mean anything clinically.

What would establish that is qualified clinicians reviewing agent output
against a dataset with independently established ground truth, and the
agreement measured. The protocol for that is in
`docs/expert-validation-protocol.md`. Until it has been run with real
reviewers, every score this system produces is an automated assessment, and the
report says so on its face.

**The tests were checked for teeth.** Fifteen of the behaviours described
above were verified by reinstating the defect each one names and confirming the
test fails: quote checking, the severity floors, the duplicate merge, one call
rather than ten, knowledge narrowing, the unmeasured-not-zero rule, cycle
detection, the two-curator refusal, and the rest. Three more were checked the
same way against the persisted trace — removing the writer, writing the steps
but not the run, and copying submitted output into a step.

Two tests passed against their own defect on the first attempt and were
rewritten. One left three dimensions at a middling score, so a rule that waived
review when every score was high would never have fired. The other checked the
reporting agent itself for a duplication only an agent *downstream* of it could
observe — and reporting runs last, so nothing was ever in that position; it now
registers a probe that is. A test that cannot fail is worse than no test,
because it reports safety that was never checked.

**Ground truth never reaches a model.** `groundTruthCorrect` is used by the
calibration agent, which calls no model, and by the verdict agent only to
measure agreement after the fact. Dataset reads exclude the ground-truth
column. An agent graded against material it had already seen would make every
accuracy figure meaningless.

**Customer data does not become training data.** Nothing here writes submitted
content to a dataset. The `datasets` tables carry an explicit
`customer_data_needs_permission` constraint, and the retrieval layer reads only
`status = 'published'` rows.
