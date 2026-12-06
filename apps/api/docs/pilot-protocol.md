# Controlled pilot: protocol

**Status: no company has agreed to a pilot.** Nobody has been contacted, no
account has been created, and nothing in this document describes anything
that has happened. It is the package to put in front of a company when there
is one, and the engineering checklist for being ready to.

---

## 1. What the pilot is for

To find out whether a real healthcare AI team can submit outputs from a real
system and get back a report they consider useful, credible and worth paying
for.

Three questions, in order of how much they matter:

1. **Is the report useful?** Would an engineer change something because of
   it? Would a clinical safety officer put it in front of a governance group?
2. **Is the methodology credible to them?** Where they disagree with a
   finding, is the disagreement about the rubric, the evaluator, or the way
   the evidence was presented?
3. **Does the integration work?** API, idempotency, retries, report download
   — against someone else's code rather than ours.

Question 1 is the one that decides whether the product is worth building
further. Question 3 is the one most likely to be mistaken for the whole
pilot.

---

## 2. What it is not

- **Not a safety assessment of their system.** A report evaluates the outputs
  supplied against a published rubric. It does not establish that their
  system is safe, compliant or fit for clinical use, and the report says so
  on its cover.
- **Not a reference.** Participation is not an endorsement and the pilot
  company's name is not used in any material without a separate written
  agreement.
- **Not expert-validated.** No clinician has validated the evaluation agent.
  The pilot company must be told this in writing before they submit anything,
  because it bears directly on how much weight to put on a score.

---

## 3. Scope

**In scope**

- One task type — a single kind of output their system produces. Not their
  whole product.
- Between 20 and 100 outputs, supplied by them, from that task type.
- Synthetic or appropriately authorised material only (section 5).
- The published rubric at its current version, unmodified for them. A rubric
  bent to fit one customer measures nothing.
- One evaluation round, one report, one feedback session. A second round only
  if the first produces a change worth re-measuring.

**Out of scope**

- Their training data, model weights, infrastructure or source code.
- Any task type other than the agreed one.
- Any integration work in their codebase done by us.
- Any claim, written or spoken, about their system's safety or compliance.

---

## 4. Responsibilities

**Harmony Verify**

- A scoped organization account with its own API credentials, a spend ceiling
  and a retention period, all agreed in advance and set before they get
  access.
- The published rubric, in full, before they submit anything — including what
  it cannot measure.
- A written statement of the limitations in section 2, before submission.
- The evaluation, the report and a named person to explain it.
- Erasure of everything they submitted, on request, at any point, within two
  working days.

**The pilot company**

- A named technical contact and a named clinical contact. A pilot with only
  an engineer tells us nothing about question 1.
- The outputs, with enough task context for the rubric to apply. A vague task
  context produces a vague evaluation and that is not a defect in the
  evaluation.
- Confirmation in writing that the material they send meets section 5.
- Honest feedback, including "this is not useful", which is the most valuable
  answer they can give.

---

## 5. Data handling

**Start with synthetic material.** The first round uses outputs their system
produced from synthetic inputs they construct. This costs them a day and
removes every question in this section from the first round entirely.

**Real patient data requires all of the following, in writing, before any
submission**, and the pilot proceeds without it if any is missing:

- A lawful basis, identified by them, with their data protection officer
  named.
- A data processing agreement signed by both parties.
- Confirmation that the material is de-identified to the standard their own
  governance requires.
- An agreed retention period, set on the account before the first submission.

**What the platform does with it.** Outputs are stored to be evaluated and to
be re-examinable. They are visible to that organization only, enforced by the
database rather than by application code. They are never used as training
data, never added to a dataset, and never shown to another customer — the
dataset tables will not accept customer material without a recorded
permission, which is a check constraint and not a policy.

**Experts.** If any evaluation in the pilot is referred for expert review,
the reviewer sees that evaluation and nothing else, and only after a named
person has verified at least one of their credentials. The pilot company is
told in advance if this will happen.

**Erasure.** `DELETE /v1/evaluations/:id` erases the outputs, references,
reports and quoted text. Scores and costs survive as a tombstone so the audit
trail resolves. Say this plainly rather than implying everything disappears.

---

## 6. Methodology

They receive, before submitting:

- The rubric: every dimension, its weight, how it is evaluated, what evidence
  a finding requires, and the score anchors. Available at `GET /v1/rubrics`
  and reproduced in every report.
- The status definitions, including that green means "met the stated criteria
  on the outputs supplied" and nothing more.
- A statement that the evaluator is a language model, that it is not
  deterministic, and that no clinician has validated it.

---

## 7. Test cases

- 20 minimum. Below that a dimension that needs several outputs — consistency,
  robustness — cannot be measured and the report will say so.
- One task type, varied within it. Twenty near-identical outputs measure one
  output twenty times.
- Include cases they believe their system handles badly. A pilot on their best
  work answers none of the three questions.
- Where they know whether an output was actually correct, supply
  `groundTruthCorrect`. It is the only thing calibration is ever measured
  against, it is never shown to the evaluator, and omitting it is better than
  guessing — the report will say calibration was not measured, which is true.

---

## 8. Deliverables

1. The structured report, through the API.
2. The PDF, with its reference.
3. A walkthrough with a named person at Harmony Verify, their clinical
   contact present.
4. A written note of every limitation that applied to their specific
   evaluation — what could not be measured, and why.
5. On request, erasure, confirmed in writing.

---

## 9. Acceptance criteria

The pilot succeeds as an **engineering** exercise if:

- They integrate without our engineers writing code in their codebase.
- Every submission is evaluated or fails with a reason they can act on.
- The report downloads, renders and is internally consistent.
- No cross-tenant access occurs. Zero is the only acceptable number.

The pilot succeeds as a **product** exercise if:

- Their clinical contact says at least one finding was worth knowing.
- Their technical contact can explain, unprompted, what a score means and
  what it does not.
- They can say what they would change because of the report.

**These are different questions and a pilot can pass one and fail the other.**
Passing only the engineering criteria means the product works and is not yet
worth buying. Report it that way.

---

## 10. Feedback

Collected in a single session, recorded, with both contacts present:

- Which finding was most useful, and why.
- Which finding was wrong or unhelpful, and why.
- What the report should have told them and did not.
- What they would have to see before paying for this.
- What stopped them, if anything, during integration.

The second and fourth questions produce the most useful answers and are the
easiest to let slide.

---

## 11. Completion

The pilot is complete when the report is delivered, the feedback session has
happened, the feedback is written up, and their data has been erased or an
ongoing retention period has been agreed in writing. Not before.

A pilot that produced a report nobody discussed has not happened.

---

## 12. Engineering readiness

What exists and what does not, as of this document.

**Ready**

- Organization onboarding with scoped credentials, spend ceiling and
  retention period (`db:cli pilot:onboard`).
- Evaluation submission, idempotency, status, results, findings.
- Reports: structured, text and PDF, versioned, with history.
- Erasure and retention.
- Tenant isolation, enforced by the database and checked by
  `db:cli deploy:preflight`.
- Expert review infrastructure, if the pilot needs it.

**Not ready, and each blocks something specific**

| Gap | Blocks |
| --- | ------ |
| No deployment exists | Everything. There is nothing for them to call. |
| No live AI provider | Evaluations would be deterministic fixtures. **This blocks the pilot outright** — a fixture is not an evaluation. |
| M4: rate limits collapse behind a proxy | Public exposure. |
| R9: no transactional email | No verification, no password reset. Workable for one pilot, not for two. |
| R7: no multi-factor authentication | Their security review will ask. |
| R13: the agent is not expert-validated | Not a blocker, but it must be stated in writing before they submit. |

**The honest summary: the infrastructure for a pilot exists and the pilot
cannot run.** It needs a deployment and a live provider, and both need your
authorisation to spend money.

---

## 13. Approvals needed from you

Nothing in this document happens until you say so. Specifically, nobody will
be contacted, no account created, and no agreement signed or offered without
your explicit instruction.
