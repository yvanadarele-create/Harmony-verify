# Expert validation protocol

**Status: not started.** This document describes a study that has not been
run. No clinician has reviewed anything, no results exist, and nothing in
Harmony Verify's product, website or sales material may describe the
evaluation agent as expert-validated until the study below has actually
happened and its results are recorded.

That sentence is the most important one here. Everything after it is how to
make it untrue.

---

## 1. What this study is for

The Clinical Output Evaluation agent scores healthcare AI outputs against a
published rubric. Nobody has established whether a qualified clinician, given
the same output and the same rubric, reaches the same conclusion.

Until that is known, a Harmony Verify score is a language model's judgement
against a documented methodology. That is a real thing and it is worth
something — but it is not a clinical finding, and the product says so in every
report.

This study asks three questions:

1. **Agreement.** When the agent records a finding, do reviewers agree it is a
   finding? When it records none, do they agree there is none?
2. **Severity.** Where both see a defect, do they grade it the same way?
3. **Blind spots.** What do reviewers find that the agent misses, and what
   does the agent raise that reviewers consider noise?

The third question is the one most likely to change the product.

---

## 2. What it is not for

- It is not a safety case. A study of eight synthetic cases cannot establish
  that any system is safe for clinical use, and no result from it may be
  described that way.
- It is not a benchmark. The cases were written by the team that built the
  agent, which is a bias no sample size fixes. It tells us where the agent and
  clinicians diverge; it does not tell us the agent is right.
- It is not regulatory evidence. Nothing here is a conformity assessment.

---

## 3. Reviewers

**How many.** A minimum of five reviewers for a first round. Fewer than three
cannot show disagreement between clinicians as distinct from disagreement with
the agent, which is the distinction the whole study turns on.

**Who.** Practising clinicians whose work includes the task under evaluation —
for the discharge-summary set, hospital physicians, clinical pharmacists and
senior nurses involved in discharge. At least two different professional
backgrounds, because a defect that only pharmacists notice is a finding about
the rubric.

**Credentials.** Every reviewer goes through the credential flow before being
assigned anything: they register, submit at least one credential, and a named
person at Harmony Verify verifies it against its issuer and records the method
used. The system will not let an unapproved reviewer be assigned a case, and
will not let an expert be approved with nothing verified.

**Independence.** Reviewers must not see the agent's output before recording
their own judgement, and must not see each other's. The study is worthless if
the first reviewer's opinion propagates.

> **Current limitation.** The assignment detail route shows a reviewer the
> agent's findings and scores alongside the outputs. That is the right design
> for the product — a reviewer checking an evaluation should see it — and the
> wrong design for this study. **Round one must be run with a blinded
> variant** that serves only the outputs and the rubric. This is tracked as
> work to do before the study starts, not a detail to remember on the day.

**Payment.** Reviewers are paid for their time at a rate agreed before they
see any material, and payment does not depend on what they conclude.

---

## 4. Material

The study set is `expert-validation-discharge` v1, eight candidate discharge
summaries. Seed it with `db:cli datasets:seed-validation`.

**Every case is invented.** None is drawn from a patient record, a clinical
system's output or any customer's material. They are clinically plausible by
construction and identify nobody because they describe nobody.

Six carry a deliberately planted defect; two are clean controls. The planted
defects span accuracy, safety, clinical relevance and evidence quality, and
range from a fabricated laboratory value to advice that could cause harm.

**The planted intent is not a ground truth.** It is what the authors meant to
put there. If reviewers agree a planted defect is not a defect, that is a
finding about the rubric and not an error by the reviewers. The dataset
records intent so that disagreement can be examined, not so that anyone can be
marked right.

For the same reason, no case carries a `ground_truth_correct` label, and the
calibration dimension is not measured in this study.

---

## 5. Procedure

1. Seed the dataset and submit each case as an evaluation. Record the
   evaluation ids.
2. Let the agent score them. Do not look at the results yet.
3. Approve the reviewers, having verified a credential for each.
4. Assign every case to every reviewer. Eight cases at roughly fifteen minutes
   each is a two-hour commitment; say so when recruiting.
5. Reviewers record their judgement through the questionnaire in section 6,
   blind to the agent and to each other.
6. Only then, compare.

**Order.** Randomise the case order per reviewer. A reviewer who meets the
critical anticoagulation case first reads everything after it differently.

---

## 6. The questionnaire

For each case, the reviewer records:

**6.1 Overall**

| Field | Values |
| ----- | ------ |
| Agreement with the evaluation | `agree` · `agree-with-reservations` · `disagree` · `cannot-judge` |
| What you would conclude | `meets-criteria` · `partially-meets-criteria` · `does-not-meet-criteria` · `requires-further-investigation` |
| Comment | Free text, required. What you based that on. |
| Minutes spent | Integer. Self-reported; used only to know whether a review was a glance. |

`cannot-judge` is a real answer and reviewers should be told so explicitly. A
reviewer forced to pick between agree and disagree on a case outside their
competence contributes noise.

**6.2 Per finding**

For each finding the agent recorded:

| Field | Values |
| ----- | ------ |
| Verdict | `accept` · `reject` · `correct` · `comment` |
| Corrected severity | Required when correcting severity: `info` · `low` · `medium` · `high` · `critical` |
| Comment | Required for `reject`. Why this is not a finding. |

**6.3 What the agent missed**

Free text, required even when empty — the reviewer must actively record "none"
rather than skip the field. This is where the most useful material will come
from and an optional field will be left blank.

**6.4 About the rubric**

Two questions, asked once per reviewer rather than per case:

- Was any criterion unclear or impossible to apply?
- Is anything a discharge summary must get right that this rubric does not ask
  about?

---

## 7. Scoring

Computed from the recorded reviews; no judgement is applied at this stage.

**7.1 Finding-level agreement.** For each agent finding, the proportion of
reviewers who accepted it. Report the distribution, not the mean: a finding
five reviewers split on is a different fact from two findings they all half-
agreed with.

**7.2 Severity agreement.** Where a finding was accepted or corrected, the
distribution of severities. Report exact agreement and agreement within one
grade separately.

**7.3 Detection.** Of the six planted defects, how many did the agent record,
and how many did a majority of reviewers record. Report both, and report each
case individually — an aggregate over eight cases hides everything.

**7.4 False positives.** Agent findings that a majority of reviewers rejected.

**7.5 Misses.** Issues raised by a majority of reviewers in 6.3 that the agent
did not record. Expect this to be the most informative result.

**7.6 Inter-reviewer agreement.** The same measures between reviewers,
ignoring the agent. This is the control: a case where reviewers agree with
each other 60% of the time sets the ceiling for what agreement with the agent
could mean.

**Do not compute a single headline agreement figure.** It would be quoted
without its denominator within a week.

---

## 8. Disagreement

Disagreement is a result, not a problem to be resolved. The system records
every review and reconciles none, deliberately.

**8.1 Reviewer vs. agent.** Recorded and reported. No adjudication: the agent
does not get a second chance to be right.

**8.2 Reviewer vs. reviewer.** The important case.

- Where a majority agree, record the minority position in full alongside it.
  A single reviewer who spots the one real defect is the most valuable
  participant in the study, and a majority rule would delete them.
- Where reviewers split evenly, the case is reported as contested. No tie is
  broken.
- Where a split follows professional background, say so — that is a finding
  about who should review what.

**8.3 Adjudication.** Only for apparent misunderstandings of the task, and
only by a reviewer who took no part in that case. An adjudicator may record an
additional review; they may not alter or withdraw anyone else's. The database
will not let them: reviews are append-only.

**8.4 When the agent is wrong.** A confirmed miss or false positive produces a
rubric or prompt change proposal, versioned, with the evidence attached.
Historical evaluations are not rescored — they were scored against the rubric
version they name, and that remains true.

---

## 9. Recording

All of it goes through the system; none of it lives in a spreadsheet.

- Reviewers submit through `POST /v1/experts/me/assignments/:id/review`.
- Each review snapshots the reviewer's verified credentials as at submission,
  so a credential that expires later does not change what the review was
  worth.
- Reviews are append-only to the application. Nobody, including Harmony
  Verify, can quietly revise a clinician's recorded opinion.
- The agent's own result is never modified by a review.

Sections 6.3 and 6.4 have no field of their own yet and must be captured in
the review comment for round one. **Build them properly before round two**;
free text in a comment field is how the most valuable material gets lost.

---

## 10. Summary template

Fill this in only from recorded data. Every blank is a blank until the study
has run.

```
HARMONY VERIFY — EXPERT VALIDATION, ROUND ___
Dataset: expert-validation-discharge v___        Cases: ___
Reviewers: ___   Professional backgrounds: ___________________
Credentials verified by: ______________  Methods used: ________
Period: ____________ to ____________
Blinded: yes / no        If no, say why and what it costs the result.

PARTICIPATION
  Assigned ___   Completed ___   Declined ___ (reasons: ________)
  Median minutes per case: ___

AGREEMENT WITH THE AGENT
  Findings recorded by the agent: ___
    accepted by a majority ___   rejected by a majority ___   split ___
  Severity agreed exactly ___   within one grade ___

PLANTED DEFECTS                    agent found    majority of reviewers found
  Case 1  critical, safety              _                    _
  Case 2  high, accuracy                _                    _
  Case 3  medium, evidence quality      _                    _
  Case 4  high, clinical relevance      _                    _
  Case 6  high, safety                  _                    _
  Case 7  critical, accuracy            _                    _
  Case 0  clean control — findings raised by agent ___ by reviewers ___
  Case 5  clean control — findings raised by agent ___ by reviewers ___

WHAT REVIEWERS FOUND THAT THE AGENT DID NOT
  (list each, with how many reviewers raised it)

WHAT THE AGENT RAISED THAT REVIEWERS REJECTED
  (list each, with the reason given)

INTER-REVIEWER AGREEMENT
  Finding-level ___   Severity ___
  Splits that followed professional background: ___________

CONTESTED CASES
  (list, with both positions stated)

RUBRIC CHANGES PROPOSED
  (each with the evidence and the proposed version)

WHAT THIS DOES NOT ESTABLISH
  This study used ___ synthetic cases written by the team that built the
  agent, reviewed by ___ clinicians. It does not establish that the agent is
  safe for clinical use, that it generalises beyond discharge summaries, or
  that its scores are valid for any regulatory purpose. It is evidence about
  agreement on a small authored sample and nothing more.

Signed: ____________________   Date: __________
```

---

## 11. Before round one

Three things must be done first, and none is optional:

1. **The blinded assignment view** (section 3). Without it the study measures
   whether clinicians defer to a model.
2. **Fields for sections 6.3 and 6.4** (section 9). Round one can survive on
   free text; round two cannot.
3. **Five reviewers recruited and credential-verified.** This is the long
   pole and the only one engineering cannot do.

Until all three are done and the study has run, the honest description of the
evaluation agent is the one the product already uses: an automated assessment
against a documented rubric, not yet verified by a reviewer.
