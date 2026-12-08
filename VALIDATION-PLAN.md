# Market validation plan — v2

8 December 2026 · revised per founder direction · for execution

Two separate research programmes that share nothing but a tracker. Harmony
Verify's question is whether healthcare AI teams will pay to have outputs
evaluated. Adam's question is which of three very different markets has a
problem worth building for. **Run them separately and do not let findings from
one leak into the other.**

**The rule that decides whether any of this works:** ask what people have
already done, not what they would do. "Would you use an independent evaluation
platform?" gets a yes from almost everyone and means nothing. "What did you do
the last time one of your outputs was wrong?" gets the truth.

---
---

# PART ONE — HARMONY VERIFY

---

# 1. Customer validation

## Who to contact

You have contacted prospects before. **Start there.** Before writing one new
email, build a list of who you contacted, what they said, and what happened.
A lukewarm previous reply is worth more than ten new names now that there is
something to show.

| Priority | Segment | Why |
|---|---|---|
| 1 | Seed/Series A clinical documentation and CDS companies | Reachable decision-maker, real safety exposure |
| 2 | Health systems running an AI pilot | A governance committee is already asking questions they cannot answer |
| 3 | Clinical AI teams inside larger vendors | Budget exists, sale is slow |

**Target: 15 conversations.** Below about 10 you cannot distinguish a pattern
from a coincidence.

## Interview questions — customers

Ask in order. Do not mention Harmony Verify until question six.

1. What are you building, and what does it output?
2. How do you check those outputs are right today? *Let them describe it. Do
   not offer options.*
3. **Walk me through the last time an output was wrong. How did you find out?**
   The most important question here. No example means either no problem or no
   visibility, and those are very different answers.
4. Who asks you to prove the system is safe, and what do you show them?
5. What does that cost you today in people and time?
6. *Describe Harmony Verify in two sentences.* What is your first reaction?
   **Write it down verbatim, including the hesitation.**
7. Rank these by usefulness to you: scored evaluation · evidenced findings ·
   PDF report for governance · API integration · scheduled re-evaluation.
   *Make them rank. A list of yeses is not information.*
8. How often would you use it — per release, weekly, continuously?
9. Is there a budget line this comes from, and who signs it? "We'd have to
   create one" is a much longer sale, and you need to know now.

**Never ask what they would pay.** They guess badly and then anchor you.
Question 5 tells you what the problem costs them; price against that.

## What counts as evidence

| Signal | Weight |
|---|---|
| Describes a specific past incident unprompted | **Strong** |
| Names an existing budget line | **Strong** |
| Asks to see a sample report | **Strong** |
| Introduces a colleague | **Strong** |
| "Interesting, send me more info" | Near zero |
| "We'd definitely use that" | Near zero |

---

# 2. Clinician validation — independent review, disagreement, adjudication

**This replaces the earlier design, which was not validation.** Ten cases
reviewed by one clinician produces an opinion. What follows produces evidence.

## The principle that drives the design

**Measure whether clinicians agree with each other before measuring whether
they agree with us.**

If two qualified clinicians disagree about whether a planted defect is a
defect, then our agreement with either of them says nothing about whether we
are right — it says the criterion is ambiguous. **Inter-rater reliability
between the humans is the denominator for everything else**, and skipping it
is the single most common way a validation study produces a number that does
not mean what it appears to.

## Structure

### Stage 1 — criteria development (no product shown)

3–4 clinicians, separately, 60 minutes each.

1. What makes an AI-generated clinical output reliable enough to act on?
2. Checking one, what would you look at first?
3. What error would make you stop trusting the system entirely?
4. Where is the line between a defect and a style preference?
5. What should it have to show you before you believe a claim?
6. *Then show the seven dimensions.* What is missing, wrong, or should merge?

**Output:** a written criteria document with each clinician's input
attributed. Not yet a validated rubric.

### Stage 2 — independent blind review

**This is the core of the study. Design it properly or do not run it.**

| Parameter | Value | Why |
|---|---|---|
| Cases | **All 19**, not 10 | 10 cases with 11 planted defects gives confidence intervals too wide to conclude anything |
| Reviewers per case | **Minimum 2, independent** | One reviewer produces an opinion; two produce a measurement |
| Blinding | Reviewers do not know which cases carry defects, how many, or what the agent found | Otherwise you measure suggestibility |
| Isolation | Reviewers must not confer, and must not see each other's results | The whole point is independence |
| Record | Severity, rationale, and *confidence* per finding | Low-confidence agreement is weaker evidence than high-confidence agreement |

Each reviewer marks, per case: any defect found, its dimension, its severity,
and how confident they are.

### Stage 3 — disagreement analysis

Three distinct comparisons, and they answer different questions:

| Comparison | Question | Measure |
|---|---|---|
| **Clinician vs clinician** | Is the criterion itself unambiguous? | Cohen's kappa per dimension |
| **Clinician consensus vs planted intent** | Were our planted defects real defects? | Agreement rate |
| **Clinician consensus vs agent output** | Is the agent any good? | Per-dimension agreement, false positives, missed defects |

**Run them in that order, and stop at the first failure.** If clinicians do
not agree with each other on a dimension, that dimension's rubric is not ready
and the agent's score against it is uninterpretable. Reporting agent agreement
on an ambiguous criterion is how a validation study flatters a product.

Every disagreement gets categorised: ambiguous criterion · reviewer error ·
genuine clinical disagreement · agent error · case poorly constructed. The
category determines what gets fixed — the rubric, the case, or the agent.

### Stage 4 — adjudication

Disagreements between the two reviewers go to **a third clinician who has seen
neither result**, with the case and the criterion but not the prior verdicts.

The adjudicator decides, and **the reason is recorded**. Where the adjudicator
concludes the criterion itself was unclear, that is a rubric defect, not a
reviewer defect, and it goes back to stage 1.

### Stage 5 — quarterly methodology review

The panel reviews accumulated disagreements and revises the rubric. Rubric
changes are versioned — `rubricContentHash` already makes a change detectable
on every report, so a report issued under v1 stays interpretable after v2
ships.

## Sample size — stated honestly

19 cases × 2 reviewers is a **pilot**, not a validated methodology. It is
enough to find an ambiguous criterion, a badly built case or an obviously
failing dimension. It is not enough to state a per-dimension accuracy figure
with a usable confidence interval.

**What it licenses us to say:** "Our criteria were developed with N clinicians
and reviewed against 19 synthetic cases; inter-rater reliability was X; the
agent agreed with clinical consensus on Y of Z."

**What it does not license:** "clinically validated." That requires a larger
case set, more reviewers, and ideally cases we did not write ourselves.

## Compensation and integrity

Pay for stages 2 and 4 — real work, and unpaid review attracts people with
time rather than people with judgment. £150–£300 for 90 minutes of specialist
time is defensible; set it, state it up front, budget it.

**Never describe attendance as validation.** Validation is a documented review
with a recorded, published result — including when the result is poor.

---

# 3. Harmony Verify outreach drafts

### A. Healthcare AI company

> **Subject:** How do you check your model's clinical outputs?
>
> Hi [name],
>
> I'm building Harmony Verify — independent evaluation of clinical AI outputs.
> Before I build any more of it, I'm trying to understand how teams like yours
> handle this today.
>
> Would you have 20 minutes to tell me how you check [product]'s outputs are
> right, and what goes wrong? I'm not selling anything — I need to know
> whether the problem I'm solving is the problem you have.
>
> I'll share what I learn across the conversations, if that's useful.
>
> [name], founder, Harmony Verify

### B. Clinician — criteria development (stage 1)

> **Subject:** Help define how clinical AI output should be evaluated?
>
> Dear Dr [name],
>
> I'm building an independent evaluation service for healthcare AI — a system
> that scores AI-generated clinical outputs against a published rubric and
> flags what needs a human.
>
> The rubric is the part that has to be right, and I'm not a clinician. I'm
> looking for a few doctors to help define the criteria.
>
> It's a 60-minute conversation, no preparation needed, and I'd credit you on
> the methodology only if you want that. Nothing involves patient data — the
> test cases are invented.
>
> Would you be open to a call?
>
> [name], founder, Harmony Verify

### C. Clinician — blind review (stage 2)

> **Subject:** Paid review of 19 synthetic clinical AI cases
>
> Dear Dr [name],
>
> Following on from the criteria work — I'd like to ask you to review a set of
> 19 synthetic AI-generated clinical outputs and mark anything you consider a
> defect, with how serious it is.
>
> Three things I should be upfront about:
>
> - You will not be told which cases contain deliberate defects, or how many.
> - A second clinician reviews the same cases independently. Where you
>   disagree, a third adjudicates. This is deliberate — I need to know whether
>   the criteria are clear enough for two doctors to reach the same answer.
> - I will publish the result whatever it says, including if it shows our
>   system performs poorly.
>
> It's about 90 minutes, paid at £[rate]. No patient data at any stage.
>
> [name], founder, Harmony Verify

> **Why it is worded this way:** stating that you will publish a poor result is
> what distinguishes a validation study from a marketing exercise, and
> clinicians can tell the difference immediately.

---
---

# PART TWO — ADAM

Separate programme. **No segment is selected yet.** Three get investigated
independently and compared on evidence.

---

# 4. Three segments, investigated in parallel

Do not let one segment's findings shape another's questions. Run all three,
then compare.

| | **A. Individuals** | **B. Business / fraud** | **C. Media / journalism** |
|---|---|---|---|
| **Likely problem** | "Is this voice note really my relative?" | Voice impersonation in payment fraud and social engineering | Verifying user-generated media before publishing |
| **Frequency** | Rare per person, enormous in aggregate | Unknown — to measure | Unknown — plausibly weekly |
| **Uses now** | Nothing, or guesses | Callback procedures, training | Reverse image search, InVID, a colleague's eye |
| **Gap to test** | No accessible tool at the moment of fear | Procedure depends on the target noticing | Tools are image-first; audio and video are weak |
| **Pays?** | Unlikely individually | **Most likely to pay properly** | Small budgets, but it is a job function |
| **Feasibility** | High — small files, cheap | High | Mixed — video is expensive |
| **Risk** | Volume without revenue | Long enterprise sale | May need certainty we cannot give |

## What to compare them on

For each segment, collect the same six data points so they can be set side by
side:

1. **Incidence** — how many had a real incident in the last 12 months
2. **Current cost** — what the problem costs them now, in money or time
3. **Existing tool** — what they use, and precisely where it fails
4. **Tolerance for uncertainty** — would a probabilistic answer be usable, or
   do they need certainty? *This is the question that decides whether Adam can
   serve them honestly at all*
5. **Budget** — exists, or would have to be created
6. **Priority modality** — audio, image, video or text

## Interview questions

### Segment A — individuals
Do not interview at length. **Put up the free tier and watch what people
upload.** Behaviour beats opinion for a consumer product. Instrument: content
type, file size, repeat use, what they do after the result.

Short intercept survey after a result: *Did this tell you what you needed? ·
What will you do now? · Would you have paid for it?*

### Segment B — business and fraud teams
1. Have you encountered a suspected voice impersonation or deepfake attempt in
   the last 12 months? What happened?
2. How did you decide whether it was real?
3. What did it cost — money, time, or a near miss?
4. What would you have done with a tool saying "indicators consistent with
   synthetic speech, cannot confirm who is speaking"?
5. Who would use it, and is there a budget line?
6. Which matters most to you: audio, video, image or documents?

### Segment C — media and journalism
1. How often do you need to verify a piece of media before publishing?
2. What do you use now, and where does it fail?
3. Is a probabilistic answer usable in your workflow, or do you need certainty
   you cannot currently get?
4. What happens today when you cannot verify something in time?
5. Who pays for verification tools — the desk, the organisation, nobody?
6. Which modality causes you most trouble?

---

# 5. Education — investigated, not dismissed

My earlier recommendation to avoid education was too blunt. The correct
distinction is not *education vs not*, it is **which task.**

| Use case | Technically defensible? | Verdict |
|---|---|---|
| **Detecting AI-written student essays** | **No.** Text AI-detectors are unreliable on out-of-distribution writing and have documented bias against non-native English writers. A false accusation of academic misconduct is a serious harm to a specific student | **Do not build. Do not sell into it, even if asked** |
| **Verifying a submitted image or video is authentic** | **Yes** — provenance, C2PA, editing indicators are real signals | Worth investigating |
| **Checking whether a cited source exists and says what is claimed** | **Yes** — this is retrieval and comparison, not detection | Worth investigating, and arguably the most useful thing Adam could do for education |
| **Teaching media literacy with a tool that shows its reasoning** | **Yes** — and the uncertainty is the lesson | Worth investigating |
| **Verifying research data or figures** | Partly — image manipulation in figures is a real, detectable problem | Worth investigating |

**The line to hold:** Adam can assess *content* — does this image show
manipulation indicators, does this citation resolve, does this claim match its
source. Adam must not assess *authorship* of text, because the technology does
not support it and the cost of a false positive falls on a student.

**Questions for an institution**
1. What verification problems do you actually have — student work, research
   integrity, admissions documents, or something else?
2. What do you do today when you suspect a submitted image or source is not
   genuine?
3. Would a tool that verifies *sources and media* but explicitly refuses to
   judge whether text was AI-written be useful, or is text the only thing you
   care about?
4. Who in the institution owns this, and is there a budget?

**If the honest answer to question 3 is "text is all we care about," that
institution is not an Adam customer**, and saying so costs you one sale and
protects you from the category of product failure that ends companies.

---

# 6. Adam outreach drafts

### D. Business / fraud team

> **Subject:** Voice impersonation — what are you seeing?
>
> Hi [name],
>
> I'm researching how organisations handle suspected voice impersonation — the
> call or voice note that sounds like a colleague or a family member.
>
> I'm building a tool that reports whether a recording shows indicators of
> synthetic speech. It deliberately does not claim to confirm who is speaking,
> because nothing reliably can.
>
> Have you run into this? I'd value 15 minutes on what you've seen and how you
> handle it now.
>
> [name], Harmony Verify

### E. Journalist / newsroom

> **Subject:** How do you verify media before publishing?
>
> Hi [name],
>
> I'm researching verification workflows in newsrooms — specifically what
> happens when a piece of footage or audio arrives and you need to know
> whether it is genuine before you run it.
>
> I'm building a tool in this area and I want to understand the real workflow
> before I decide what it should do. One thing I already know it will not do
> is give you certainty; the honest output is "indicators found, here is what
> they are, here is what this cannot tell you."
>
> Would 15 minutes be possible?
>
> [name], Harmony Verify

### F. Educational institution

> **Subject:** Verifying sources and media, not detecting AI writing
>
> Dear [name],
>
> I'm researching verification needs in education, and I want to be clear
> about one thing at the outset: I am not building an AI-essay detector. Those
> tools are unreliable and they misfire most often on students who write
> English as a second language.
>
> What I am investigating is whether there is a need for verifying submitted
> images and media, and for checking whether a cited source exists and says
> what a student or researcher claims it says.
>
> Is that a problem you have? I'd value 20 minutes either way.
>
> [name], Harmony Verify

---

# 7. Validation tracker

One spreadsheet. **Harmony and Adam tabs stay separate and are not compared.**

**Tab 1 — Harmony prospects**
`Company · Contact · Date · Previous contact? · Replied · Interviewed ·
Described a past incident? · Who asks them to prove safety · Current cost ·
Verbatim first reaction · Capability ranking (1–5) · Frequency · Budget line
exists? · Next step`

**Tab 2 — Clinicians**
`Name · Specialty · Years post-qualification · Stage 1 done · Stage 2 done ·
Cases reviewed · Defects found · Agreed with second reviewer? · Adjudicated? ·
Paid · Consent to be named`

**Tab 3 — Clinician review results** *(one row per case per reviewer)*
`Case id · Reviewer · Defect found? · Dimension · Severity · Confidence ·
Matches planted intent? · Matches other reviewer? · Matches agent? ·
Disagreement category · Adjudicator verdict`

**Tab 4 — Adam segments** *(one row per interview)*
`Segment (A/B/C/Edu) · Organisation · Role · Incident in last 12 months? ·
What they use now · Where it fails · Tolerance for a probabilistic answer ·
Current cost · Budget exists? · Priority modality · Would pilot?`

**Tab 5 — Cost measurements** (section 8)

**Tab 6 — Decisions** — every product or pricing decision, the evidence behind
it, and the date. In three months this tells you which decisions were
evidence-based and which were guesses.

## Thresholds

| Question | Enough evidence when |
|---|---|
| Is the Harmony problem real? | **8 of 15** describe a specific past incident unprompted |
| Will they pay? | **5 of 15** name an existing budget line |
| Which capability matters? | One is ranked top by **half** |
| **Is a rubric dimension usable?** | **Clinician-to-clinician kappa above 0.6** on that dimension. Below that, the criterion is ambiguous and the agent's score against it is uninterpretable |
| Is the agent any good on a dimension? | Measured **only after** the above passes |
| Which Adam segment? | All three interviewed to **n≥5**, compared on the six data points |
| Is Adam audio viable at all? | A vendor exceeds **80% on your own 20-file set** at a usable false-positive rate |

---

# 8. Cost measurement

## Harmony Verify

Already instrumented: `evaluation_results` records usage and `cost_millicents`
per evaluation, including attempts billed and discarded.

| Measurement | How | Status |
|---|---|---|
| Cost per evaluation at 1, 5, 20 outputs | Submit three sizes, read `costMillicents` | **Blocked on the key** |
| Cost of a retry | Force a failure, read `wastedUsage` | Blocked on the key |
| Cost across all 19 cases | `validation:detect` | Blocked on the key |
| Infrastructure per month | Railway usage page | **Do now** |
| Storage per 1,000 evaluations | Table growth | **Do now** |

**Record 30+ real evaluations before claiming an average.** Cost scales with
output length, which varies more than people expect.

## Adam — sequenced, and nothing before step 1

1. Shortlist two vendors per modality. Record list price **and any monthly
   minimum** — the minimum is what kills a cheap tier.
2. Build a 20-file audio set: 10 synthetic, 10 genuine, realistic quality.
3. Run both vendors. Record accuracy, false-positive rate, cost, latency.
4. Only then model per-analysis cost.

If the best vendor is near chance on realistic material, Adam audio is not a
product yet — better learned in a week than after a launch.

## Formula

```
Cost per evaluation = provider tokens + file processing + storage
                    + attributable infrastructure + human review where it happens

Gross margin = (price − cost per evaluation) ÷ price
```

Mark every unmeasured value **ESTIMATE** in the tracker. An estimate that
loses its label becomes a fact by the third time it is copied.

---

# 9. When prices may be set

Not before all four:

1. **30+ real evaluations measured**, across three submission sizes.
2. **10+ customer conversations** with the budget question answered.
3. **One capability ranked top** by half of them.
4. **A detection vendor chosen and measured** — Adam only.

Until then everything, including `PRICING-AUDIT.md`, stays labelled a
hypothesis. Price against what the problem costs them today, not against your
costs: your costs set the floor, their current cost sets the ceiling.

---

# 10. This week

| # | Action | Needs |
|---|---|---|
| 1 | Build the list of previous contacts and outcomes | Nothing |
| 2 | Send 10 customer emails (draft A) | #1 |
| 3 | Send 4 clinician stage-1 emails (draft B) | Nothing |
| 4 | Record Railway and storage costs | Nothing |
| 5 | Assemble the 20-file audio set | Nothing |
| 6 | Shortlist two detection vendors per modality, record minimums | Nothing |
| 7 | Send 5 emails each to Adam segments B, C and education (drafts D, E, F) | Nothing |
| 8 | Add the Anthropic key to staging | **You** |
| 9 | Measure 30 real evaluation costs | #8 |

Items 1–7 need no key, no code and no approval from me.

---

## What this plan does not assume

That previous outreach produced customers. That a large expert network means
clinical validation. That interest equals willingness to pay. That voice fraud
is the right first Adam market — that is now a question, not a conclusion.
That education is uniformly off-limits. Or that any number in the pricing
audit is anything but a hypothesis.
