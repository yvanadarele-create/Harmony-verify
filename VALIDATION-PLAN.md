# Market validation plan

8 December 2026 · for execution, not for filing

The aim is to stop guessing at three things: whether healthcare AI teams have
a problem worth paying to solve, what clinicians actually think makes an AI
output reliable, and what Adam costs to run. Everything below is sized to be
done by one person alongside building.

**The single rule that decides whether this works:** ask about what people
have already done, not what they would do. "Would you use an independent
evaluation platform?" gets a yes from almost everyone and means nothing. "What
did you do the last time one of your outputs was wrong?" gets the truth.

---

# 1. Harmony Verify — customer validation

## Who to contact

You have contacted prospects before. Start there, not from zero.

**Before writing a single new email**, build one list with three columns:
who you contacted, what they said, and what happened next. Anyone who replied
at all is worth more than ten new names — a lukewarm previous reply is a warm
lead now that you have something to show.

Then add new names in this order:

| Priority | Segment | Why first |
|---|---|---|
| 1 | Seed/Series A clinical documentation and CDS companies | Small enough to reach a decision-maker, large enough to have a safety problem |
| 2 | Health systems running an AI pilot | They have a governance committee asking questions they cannot answer |
| 3 | Clinical AI teams inside larger vendors | Budget exists, but the sale is slow |

**Target: 15 conversations.** Not 100 emails — 15 actual conversations. Below
about 10 you cannot tell a pattern from a coincidence.

## The nine questions

Ask in this order. The first four are about their world; do not mention
Harmony Verify until question six.

1. **What are you building, and what does it output?** (Establishes whether
   they are even in scope.)
2. **How do you check those outputs are right today?** Let them describe it.
   Do not offer options.
3. **Walk me through the last time an output was wrong. How did you find out?**
   *This is the most important question in the list.* If they cannot think of
   an example, they either have no problem or no visibility — and those are
   very different answers.
4. **Who asks you to prove the system is safe, and what do you show them?**
   (Regulator, board, customer, insurer, nobody.)
5. **What does that currently cost you in people and time?**
6. *Now describe Harmony Verify in two sentences.* **What is your first
   reaction?** Write down their first reaction verbatim, including hesitation.
7. **Which of these would you actually use: scored evaluation, evidenced
   findings, a PDF report for governance, API integration, or scheduled
   re-evaluation?** Make them rank, not approve. A ranking is information; a
   list of yeses is not.
8. **If you used this, how often — per release, weekly, continuously?**
9. **Is there a budget line this comes out of, and who signs it?** If the
   answer is "we would have to create one," that is a much longer sale and you
   need to know now.

**Do not ask what they would pay.** People guess badly and then anchor you.
Ask question 5 instead — what it costs them today — and price against that.

## What counts as a real signal

| Signal | Weight |
|---|---|
| They describe a specific past incident unprompted | **Strong** |
| They name an existing budget line | **Strong** |
| They ask to see a sample report | **Strong** |
| They introduce you to a colleague | **Strong** |
| "Interesting, send me more information" | **Near zero** |
| "We would definitely use that" | **Near zero** |

---

# 2. Clinicians — methodology validation

A different conversation with a different purpose. You are not selling. You
are asking them to help build the rubric, and that is a genuinely attractive
ask for the right person.

## Who

**Target: 5 clinicians**, across at least two specialties, each with real
exposure to clinical documentation or decision support. One is enough to start
— two reviewing the same cases is what produces an agreement figure.

Your existing network is the obvious place to look. **One caution:** a large
network is a list of contacts, not a panel of validators. Treat it as a source
of introductions, and count only the people who actually review something.

## The structured process

**Session 1 — criteria (60 minutes, no product shown)**

1. What makes an AI-generated clinical output reliable enough to act on?
2. If you were checking one, what would you look at first?
3. What kind of error would make you stop trusting the system entirely?
4. Where is the line between a defect and a style preference?
5. What should it have to show you before you believe a claim?

*Only then* show the current seven dimensions and ask: what is missing, what
is wrong, what would you merge?

**Session 2 — blind case review (90 minutes)**

Give them 10 of the 19 synthetic cases, **without** telling them which carry
planted defects. Ask them to mark what they find and how serious it is.

This produces three things at once: whether our planted defects are real
defects, whether the agent finds them, and a first agreement figure. It is the
highest-value hour in this entire plan.

**Session 3 — severity and escalation (45 minutes)**

1. What separates critical from high?
2. What must never be reported without a human looking?
3. When would you want to be called, and when is a report enough?
4. What should the system say when it cannot tell?

**Then: quarterly methodology review.** Not per-evaluation review. This is the
model change — experts build and audit the rubric, the engine applies it.

## Compensation

Pay for session 2. It is real work and unpaid review attracts people with
time rather than people with judgment. A defensible rate for 90 minutes of
specialist time is in the £150–£300 range; set it, state it up front, and put
it in the budget.

**What you must not do:** describe anyone who has attended a session as having
clinically validated the methodology. Validation is a documented review with a
recorded result, not attendance.

---

# 3. Adam — market validation

Adam's risk is the opposite of Harmony Verify's. Harmony has a narrow market
that may not pay. Adam has a huge market that may not pay *enough*, and a
technology that may not be reliable enough to sell honestly.

## The segments, and what to test for each

| Segment | Problem it might solve | Frequency | What they use now | Pays? |
|---|---|---|---|---|
| **Individuals** | "Is this voice note really my relative?" | Rare per person, enormous in aggregate | Nothing, or they guess | Unlikely individually — this is the free tier and the acquisition channel |
| **Journalists / newsrooms** | Verifying UGC before publishing | Weekly | Reverse image search, InVID, a colleague | **Maybe** — budgets are small but this is a job function |
| **Fraud / security teams** | Voice impersonation in payment fraud | Rising sharply | Callback procedures, training | **Most likely to pay properly** |
| **Content creators** | Proving their own work is authentic | Occasional | Nothing | Low |
| **Schools** | Student work | Constant | Turnitin and similar | **Avoid.** Text AI-detection is unreliable and biased against non-native writers. Selling into this use case would be the most damaging thing Adam could do |
| **Brands** | Deepfakes of executives | Rare, high stakes | Agencies, legal | High value, long sale |

## The strongest first use case

**Voice impersonation for fraud teams, with individuals on the free tier.**

Demand is real and growing, the harm is concrete and financial, audio files
are small and cheap to process, and — the part that matters — **honest
uncertainty is most valuable exactly here.** A fraud team does not need "this
is fake." They need "indicators consistent with synthetic speech, this cannot
confirm identity, verify by calling back on a known number."

## What to ask

**Fraud and security teams**
1. Have you seen a voice-impersonation attempt in the last year? What
   happened?
2. How did you decide whether it was real?
3. What would you have done with a tool that said "probably synthetic, but
   cannot confirm who is speaking"?
4. Who in your organisation would use it, and is there a budget?

**Journalists**
1. How often do you need to verify a piece of media before publishing?
2. What do you use now, and where does it fail?
3. Would a probabilistic answer be usable in your workflow, or do you need
   certainty you cannot get?

**Individuals** — do not interview. Put up the free tier and watch what people
upload. Behaviour beats opinion for a consumer product.

## The thing to test before building anything

**Take 20 real audio files — 10 synthetic, 10 genuine — and run them through
two candidate detection vendors.** You need to know the accuracy on *your*
test set before you sell anything, and before you can price it.

If the best available vendor is near chance on realistic material, Adam audio
is not a product yet, and that is better learned in a week than after a
launch.

---

# 4. Outreach drafts

Send these as plain text. No logo, no deck attached.

## A. Healthcare AI company

> **Subject:** How do you check your model's clinical outputs?
>
> Hi [name],
>
> I'm building Harmony Verify — independent evaluation of clinical AI outputs.
> Before I build any more of it, I'm trying to understand how teams like yours
> actually handle this today.
>
> Would you have 20 minutes to tell me how you check [product]'s outputs are
> right, and what goes wrong? I'm not selling anything — I genuinely need to
> know whether the problem I'm solving is the problem you have.
>
> I'll share what I learn across the conversations, if that's useful.
>
> [name], founder, Harmony Verify

**Why it is written this way:** it asks about their process, not about your
product; it is honest that you are pre-sales; and it offers something back.

## B. Clinician

> **Subject:** Help define how clinical AI output should be evaluated?
>
> Dear Dr [name],
>
> I'm building an independent evaluation service for healthcare AI — a system
> that scores AI-generated clinical outputs against a published rubric and
> flags what needs a human.
>
> The rubric is the part that has to be right, and I'm not a clinician. I'm
> looking for a small number of doctors to help define the criteria and review
> a set of synthetic test cases.
>
> It is about 90 minutes, paid, and your name appears on the methodology only
> if you want it to. The cases are invented — no patient data is involved at
> any point.
>
> Would you be open to a short call?
>
> [name], founder, Harmony Verify

**Why:** the ask is specific, bounded, paid, and gives them credit. Says "I'm
not a clinician," which is the thing that makes a clinician want to help.

## C. Fraud / security team (Adam)

> **Subject:** Voice impersonation — what are you seeing?
>
> Hi [name],
>
> I'm researching how organisations handle suspected voice impersonation —
> the call or voice note that sounds like a colleague or a family member.
>
> I'm building a tool that reports whether a recording shows indicators of
> synthetic speech. It deliberately does not claim to confirm who is speaking,
> because nothing reliably can.
>
> Have you run into this? I'd value 15 minutes on what you've seen and how you
> currently handle it.
>
> [name], Harmony Verify

**Why:** states the limitation in the first contact. With a security audience
that is the thing that buys you credibility.

---

# 5. Validation tracker

One spreadsheet, five tabs. Fill it in the same day as each conversation.

**Tab 1 — Harmony prospects**
`Company · Contact · Date · Channel · Previous contact? · Replied? · Called? ·
Described a past incident? · Existing budget? · Ranked capabilities (1-5) ·
Frequency · Verbatim first reaction · Next step`

**Tab 2 — Clinicians**
`Name · Specialty · Years · Session 1 done · Session 2 done · Cases reviewed ·
Defects found / planted · Agreed with our severity? · Paid · Consent to name`

**Tab 3 — Adam segments**
`Segment · Contact · Incident in last year? · What they use now · Would use a
probabilistic answer? · Budget exists? · Priority modality`

**Tab 4 — Cost measurements** (see section 6)

**Tab 5 — Decisions** — every pricing or product decision, the evidence behind
it, and the date. So that in three months you can tell which decisions were
evidence-based and which were guesses.

## Thresholds

| Question | Enough evidence when |
|---|---|
| Is the Harmony problem real? | **8 of 15** describe a specific past incident unprompted |
| Will they pay? | **5 of 15** name an existing budget line |
| Which capability matters? | One capability is ranked top by **half** |
| Is the rubric defensible? | **3 clinicians** complete session 2 and agree our planted defects are defects |
| Is Adam audio viable? | A vendor exceeds **80% accuracy on your own 20-file set**, with a usable false-positive rate |

---

# 6. Cost measurement

Harmony's can start the moment the API key is in place. Adam's cannot start
until a vendor is chosen.

## Harmony Verify — measurable this week

Everything needed is already instrumented: `evaluation_results` records usage
and `cost_millicents` per evaluation, including attempts that were billed and
discarded.

| Measurement | How | Status |
|---|---|---|
| Cost per evaluation, 1 output | Submit, read `costMillicents` | **Blocked on the key** |
| Cost per evaluation, 5 and 20 outputs | Same, three sizes | Blocked on the key |
| Cost of a retry | Force a failure, read `wastedUsage` | Blocked on the key |
| Cost across the 19-case set | `validation:detect` | Blocked on the key |
| Infrastructure per month | Railway usage page | **Do now** |
| Storage per 1,000 evaluations | Measure table growth | **Do now** |

**Record at least 30 real evaluations before claiming an average.** Cost
scales with output length, which varies more than people expect.

## Adam — sequenced

1. Choose two candidate vendors. Record list price **and any monthly minimum**
   — the minimum is what kills a cheap tier.
2. Run the 20-file audio test set through both. Record accuracy and cost.
3. Measure processing time and storage for a typical file.
4. Only then model per-analysis cost.

## The formula to fill in

```
Cost per evaluation = provider tokens
                    + file processing
                    + storage
                    + attributable infrastructure
                    + human review (only where it actually happens)

Monthly cost = fixed + (evaluations × cost per evaluation)
Gross margin = (price − cost per evaluation) ÷ price
```

Mark every unmeasured value **ESTIMATE** in the tracker. An estimate that
loses its label becomes a fact by the third time it is copied.

---

# 7. When you may set prices

Not before all four of these are true:

1. **30+ real evaluations measured**, across at least three submission sizes.
2. **10+ customer conversations**, with the budget question answered.
3. **One capability ranked top** by half of them.
4. **A detection vendor chosen and measured**, for Adam specifically.

Until then every number stays labelled a hypothesis — including the ones in
`PRICING-AUDIT.md`.

**Price against what the problem costs them today** (question 5), not against
your costs. Your costs set the floor; their current cost sets the ceiling; the
price sits between.

---

# 8. What to do this week

| # | Action | Depends on |
|---|---|---|
| 1 | Build the list of previous contacts and what they said | Nothing |
| 2 | Send 10 customer emails (draft A) | List |
| 3 | Send 5 clinician emails (draft B) | Network |
| 4 | Record Railway and storage costs | Nothing |
| 5 | Assemble the 20-file audio test set | Nothing |
| 6 | Shortlist two detection vendors, record minimums | Nothing |
| 7 | Add the Anthropic key to staging | **You** |
| 8 | Measure 30 real evaluation costs | #7 |

Items 1–6 need no key, no code and no approval from me. Item 8 is the one I
run as soon as item 7 exists.

---

## What this plan deliberately does not assume

That previous outreach produced customers. That a large expert network means
clinical validation. That interest equals willingness to pay. That AI
detection works well enough to sell as certainty. Or that any number in the
pricing audit is anything other than a hypothesis.
