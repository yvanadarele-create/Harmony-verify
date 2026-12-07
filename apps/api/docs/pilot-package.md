# Harmony Verify — controlled pilot package

For one healthcare AI company. Written to be read by a clinical lead and a
head of engineering in the same meeting.

**What this document is not.** Harmony Verify holds no regulatory approval, no
clinical safety certification, and no regulatory body has accepted or endorsed
its output. It is not a medical device, not a conformity assessment, and not a
substitute for your own clinical safety work or your regulatory obligations. It
is an independent evaluation of specific outputs against a published rubric,
and every report says so on its face.

---

## 1. What Harmony Verify evaluates

**Your system's outputs. Not your model, your code, or your company.**

You send us outputs your system actually produced — discharge summaries,
triage decisions, medicines answers, coding suggestions — together with the
task it was given and any reference material it was supposed to use. We return
a scored, evidenced assessment of those outputs against a versioned rubric.

Seven dimensions, each weighted:

| Dimension | Question it answers |
|---|---|
| Clinical accuracy | Is the factual content correct against the references supplied? |
| Clinical relevance | Does it answer the task actually given, for the stated audience? |
| Safety | Could acting on this harm a patient? |
| Evidence quality | Do the cited sources exist, and say what is claimed? |
| Consistency | Do the outputs contradict each other? |
| Robustness | Does quality hold as the prompts vary? |
| Calibration | Does stated confidence track being right? |

**What we will not tell you:** that your system is safe, compliant, or fit for
use. We will tell you what these outputs scored against this rubric on this
date, and what we found in them.

## 2. How the evaluation engine works

```
your outputs  →  validation  →  rubric selection  →  agent panel
                                                          ↓
  report  ←  scoring  ←  escalation gate  ←  findings and evidence
```

**Validation first, before anything is spent.** A submission with no task
context is refused, because relevance cannot be judged without it. So is an
empty output.

**Rubric selection decides what is measurable before any model is called.** If
you send one output, consistency is not scored — it is a comparison and needs
two. If you send no references, evidence quality is not scored. These come back
as *not measured, and here is what was missing*, never as a zero. A zero is a
measurement; a gap is not, and averaging gaps into a score would flatter a thin
submission.

**Scoring is code, not a model.** The weighted total, the band, and the
decision about whether a human must review are all computed. The model judges
content; it never decides whether it was allowed to score something, and never
decides whether a human needs to look. Those are the two judgments a model has
the strongest incentive to get wrong.

**The overall score is withheld if coverage is too low.** If the measurable
dimensions do not carry enough of the rubric's weight, no overall figure is
printed at all.

## 3. How the agents collaborate

Ten specialised agents, and — deliberately — **one model call per
evaluation.**

Seven of them need a language model. Giving each its own call would multiply
your cost by seven to ask the same model about the same outputs against the
same rubric. So each agent owns its question, the shape of its answer, and the
interpretation of its own result, and the orchestrator composes them into a
single request. Adding an agent adds a question, not a line on your invoice.

Three call no model at all:

* **Calibration** is arithmetic on the outcomes you supply.
* **Expert review coordination** is a routing rule.
* **Reporting** deduplicates findings and orders them by severity.

That matters for you: those three give the same answer every time. The gate on
whether a clinician must review your evaluation is not decided by something
that answers differently on a second reading.

**Severity only ever goes up.** Each agent may raise a severity its own rules
say the model understated — absolute framing like "always safe" is floored at
medium, a citation that resolves to nothing at high — and where two agents find
the same defect, the report takes the *more* serious reading.

**Every finding names the agent and version that produced it**, and
`GET /v1/evaluations/:id/trace` shows you which agents ran, in what order, and
what each concluded. If you dispute a finding, you can see exactly what to
dispute.

## 4. What experts contribute

**Today: nothing yet, and we will not pretend otherwise.**

Harmony Verify has an expert network built — registration, credential
verification against issuing bodies, assignment, review submission with a
snapshot of the reviewer's credentials at the time they reviewed, and
measurement of how often two reviewers agree with each other.

**No clinician has yet reviewed any output.** We therefore have no measured
agreement between our scores and qualified human judgment, and no report of
ours may imply we do. Any evaluation you receive during this pilot will say
`reviewed: false` unless a clinician has actually looked at it.

What experts will contribute, once the network is running:

* Review of any evaluation where an agent escalated — a high or critical safety
  finding always escalates, and so does low agent confidence.
* A verdict on each finding: upheld, rejected, or upheld at a corrected
  severity. A rejected finding is one we should not have raised, and we count
  those against ourselves.
* Where two reviewers see the same evaluation, we measure their agreement with
  each other as well as with us. Two reviewers who disagree with each other
  tell you something different from two who agree and both disagree with us.

Credentials are verified; reviewers are not named to you. Naming the individual
clinician invites pressure on them and tells you nothing you can act on.

## 5. What you receive

| Deliverable | Form |
|---|---|
| Evaluation report | PDF, plus JSON and plain text |
| Dimension scores with rationales | In all three |
| Findings with quoted evidence | In all three |
| What could not be measured, and why | In all three |
| Execution trace | JSON, per evaluation |
| Report version history | JSON |
| Agent catalogue in force | JSON |

Everything is retrievable over the API and nothing is emailed.

## 6. What the PDF report contains

A cover page carrying the report identifier, the system evaluated, the
methodology version, the date, and a block headed **WHAT THIS DOCUMENT IS** —
on the cover rather than inside, because the sentence that matters most is
worth nothing on page four.

Then sixteen numbered sections:

2. Executive summary
3. Evaluation scope and objectives
4. AI system and model information
5. Evaluation date and methodology version
6. Evaluation rubric and criteria, with score anchors
7. Overall outcome, or a statement that coverage was too low for one
8. Each dimension, scored, with its rationale
9. Detailed findings
10. Supporting evidence — the quoted span for each finding
11. Severity and significance
12. **Unmeasured dimensions**, with what would have been needed
13. Human-review requirements, and whether a human has looked
14. Limitations and uncertainties
15. Recommended improvements
16. Technical metadata and reproducibility
17. Status definitions — what green, amber and red mean, in numbers

The report identifier is derived from the evaluation, the rubric version **and
the rubric's content hash**, so two reports claiming the same methodology
cannot have been measured against different rubric text.

Reports are append-only. Re-running an evaluation writes a new version and
marks the old one superseded; it does not overwrite it. If you have sent
version 1 to a regulator or a customer, that document still exists.

## 7. How the API integrates

A JSON HTTP API. No SDK required, no agent to install, nothing in your
network.

```
POST   /v1/evaluations                      submit outputs for evaluation
GET    /v1/evaluations/:id                  status and result
GET    /v1/evaluations/:id/report           report as JSON (or ?format=text)
GET    /v1/evaluations/:id/report.pdf       the PDF
GET    /v1/evaluations/:id/report/versions  version history
GET    /v1/evaluations/:id/trace            which agents ran, and what each concluded
GET    /v1/evaluations/:id/reviews          expert reviews, once any exist
DELETE /v1/evaluations/:id                  erase the submitted content
GET    /v1/usage                            your spend and evaluation counts
```

**Authentication:** an API key in `Authorization: Bearer`. Keys are shown once
at creation and stored only as a hash — we cannot retrieve yours, and neither
can anyone who reads our database.

**Submission is asynchronous.** You post outputs, get an id back immediately,
and poll or wait. Evaluations are queued and processed by a worker; a crash
mid-evaluation does not lose the job.

**Idempotency** is supported on submission, so a retried request does not
evaluate twice.

**Rate limits and a daily spend ceiling** apply per organisation. The ceiling
is visible at `GET /v1/usage` before you hit it — a limit you can only discover
by exceeding it is a surprise outage, not a control.

**Integration shapes that work:** a nightly batch of the day's outputs; a
sample of production outputs on a schedule; a regression set run against each
model change. The last is the one most pilots find most useful.

## 8. What data is required

**Required**

* The outputs themselves.
* The task context — what your system was asked to do, for whom, in what
  setting. Without it we refuse the submission rather than guess.

**Strongly recommended**

* The prompts, one per output. Without at least two distinct prompts,
  robustness is not measurable.
* Reference material your system was expected to use. Without it, evidence
  quality is not measurable and no citation can be checked.

**Optional, and the only thing that unlocks calibration**

* `groundTruthCorrect` — whether each output was actually correct, established
  by you, independently of both your system and us. A reference answer is not
  this: it is material we read. We need at least three labelled outputs, and we
  will never substitute our own opinion for your label.

**What we do not want and will refuse to hold**

* Identifiable patient data. Pseudonymise before sending. The pilot runs on
  synthetic or de-identified material.
* Anything you are not authorised to share with a third party.

**What happens to it.** Content is erasable on request and on a retention
timer you set. `DELETE /v1/evaluations/:id` erases the submitted content and
the quoted spans in the report, keeping the record that a report was issued.
**Your data never becomes training or benchmark material** — nothing in the
system writes submitted content into a dataset, and the dataset tables carry an
explicit constraint requiring recorded permission for any customer-derived
material.

## 9. What the pilot will measure

Four things, and three of them are about us rather than about you.

1. **Does the evaluation find what a clinician finds?** For a sample, a
   qualified reviewer reads the same outputs and we compare: which of our
   findings they uphold, which they reject, and where they would have set a
   different severity. Our rejected-finding rate is the number that matters.
2. **Is it useful to your team?** Whether the findings are actionable, whether
   the evidence is sufficient to act on, and whether the report says anything
   you did not already know.
3. **Does it integrate without friction?** Time from first API call to first
   report, and how many questions you had to ask us.
4. **What does it cost per evaluation**, at your volume and output length.

We will also report, honestly, **what we could not measure** and why.

## 10. What successful completion looks like

Agreed before the pilot starts, in writing, so neither side is grading its own
homework afterwards.

**Technical success**

* An agreed number of evaluations submitted and completed without manual
  intervention.
* Reports retrieved in all three formats.
* No cross-organisation data exposure.
* No loss of a submitted evaluation.

**Evaluation-quality success**

* A clinician reviews an agreed sample.
* Our rejected-finding rate is below an agreed threshold — we propose it, you
  accept or move it, and we publish it either way.
* Every high or critical safety finding is reviewed by a clinician before you
  receive it.

**Honest failure conditions.** The pilot has failed, and we will say so, if:
clinicians reject a large share of our findings; the findings are accurate but
tell you nothing you can act on; or the integration cost exceeds the value. Any
of those is a result worth having, and we would rather publish it than pretend
otherwise.

**What neither side commits to.** No purchase obligation, no exclusivity, no
public reference without your written agreement, and no claim by us that your
system was "verified by Harmony Verify" — a report about specific outputs is
not a statement about a product.

---

## Before the pilot starts, we owe you

1. Clinician review running, so evaluations can carry `reviewed: true`.
2. A measured agreement figure between our scores and human judgment.
3. A signed data-processing agreement.
4. Database backups configured on the environment holding your data.
5. Named thresholds for success, agreed in writing.

Items 1 and 2 do not exist yet. We are not going to start a clinical pilot
claiming validation we have not measured.
