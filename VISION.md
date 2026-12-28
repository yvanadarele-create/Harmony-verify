# Harmony Verify — the limit of detection for machine judgement

A one-page statement of what we are building and why it has to exist.
Affriee Darele Yvana, founder. December 2026.

---

## The observation nobody has acted on

Clinical laboratories solved this a century ago.

Every assay publishes its **limit of detection**. A result below that limit is not
reported as zero — it is reported as *below detectable limits*, with the limit
stated. No competent laboratory reports a number it cannot stand behind, and no
clinician is asked to guess which numbers those are. The discipline is so
ordinary that it is invisible.

Clinical AI has no equivalent. A language model asked about a patient produces
fluent, complete, confident text for every question, including the questions it
had no basis to answer. There is no field on the output that says *this part was
not established*. The model does not know, and the clinician reading it cannot
tell the difference between a conclusion drawn from evidence and one drawn from
the shape of the sentence.

**That is the gap. Not accuracy — the absence of a stated limit.**

## Why it is the dangerous gap

The failure that reaches a patient is rarely a visibly wrong answer. A wrong
answer gets caught, because it looks wrong.

The failure that reaches a patient is a **complete-looking answer with something
missing from it**. The first real clinical output we evaluated scored 44 out of
100, and the critical finding was not a false statement. It was an omitted renal
monitoring requirement, next to stop advice that was not safe to follow. The text
read as finished. Nothing in it announced the hole.

Every evaluation company in this market measures how good an output is. We
measure **what could not be established** — and we refuse to issue a score for a
dimension where the evidence was insufficient.

## What that means in the product

Our panel scores a clinical output across seven dimensions. When a dimension
cannot be measured, the report says *not measured*, names the reason, and states
what would be required. In the first production run, calibration came back not
measured: that dimension needs at least three labelled outputs and we had two.
The engine said so rather than producing a plausible number.

This refusal is not a policy or a promise in a document. It is enforced in the
code by tests that fail if anyone removes it. The same discipline runs through
everything we build: Adam, our content verification engine, reports the exact
byte offset every signal was read from and will not output a probability for a
file that carries no evidence. It will say there is no evidence. That answer is
publishable; a confidence score is not.

A company whose product is honesty cannot be honest only in its marketing.

## The long-term goal

**Every clinical AI output should travel with an assurance record, the way a lab
result travels with its reference range.**

Not a certificate on a website. A record attached to the output itself, naming
what was evaluated, what was found, and — the part that does not exist today —
what could not be established and why. Readable by the clinician who acts on it,
by the health system that procured the tool, and by the regulator who asks later
what was known at the time.

Three things have to be built for that to be real, and they are the company:

1. **The engine** that produces the record. Running today, against a live model
   provider, at a cost per evaluation of four tenths of a cent.
2. **The expert layer** that lets a qualified clinician countersign a record
   where the stakes justify it. Infrastructure built, no reviews completed yet.
3. **The literacy** to read one. We teach and examine it, and issue a verifiable
   credential, because a record nobody can interpret protects nobody.

Adam applies the identical idea to a second domain: content, where the question
is also not *is this real* but *what can actually be established from the file*.

## Where we are, exactly

Live and verified: the evaluation engine against a real model provider, Adam
across images, video and audio, the certification and its credential, published
prices, payment accepted. 1,100 automated tests, including guards that fail the
build if the website claims more than the code delivers.

Not yet true: no customer has paid, no external clinician has completed a review,
and the allowance system is not yet enforced. Our own website says all three.

One founder. Direct outreach to clinical AI companies began this week.

## What we want from you

Judgement before capital. The specific question: is *clinical* a defensible wedge
beneath a well-funded general evaluation market, or a niche that caps the
company?

We believe it is defensible, because the general tools measure quality and we
measure the boundary of what is knowable — and because medicine is the one field
that has already decided, with the limit of detection, that stating the boundary
is not optional.

We would like to be argued with.

---

harmonyverify.org
