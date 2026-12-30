# Who to reach, and what to send them

Written 27 December 2026. Everything claimed here about the product is something
that has been verified running, not something planned. Where a capability is not
yet real, it says so — because the first prospect who catches an overclaim is the
last conversation you get with them.

---

## What you are actually selling

Three products, three different buyers. They are not variations of one pitch.

| | Harmony Verify | Adam | Agent API |
|---|---|---|---|
| What it does | Scores one clinical AI output against a seven-dimension rubric using a ten-agent panel, and says which dimensions it could not measure | Reads what a file declares about itself and measures its structure, with the exact locator for every signal | Sells one named agent from the panel as prepaid API calls, scoped to a key |
| Price | 30,000 XOF one · 18,000 in a pilot of 50 · 5,000 in the monthly 300 | 6,000 image · 9,000 video · 15,000 audio | 30 XOF a call |
| Proven | A real clinical output scored 44.21, unacceptable — safety 20, with a critical finding for omitted renal monitoring and unsafe stop advice | Returns, e.g., `PNG tEXt record "parameters" at offset 33` | Keys are scoped per agent and the balance is a hard stop |
| Honest limit | Calibration needs at least three labelled outputs or it reports "not measured" | No pixel or frame classifier. Will not identify a speaker. A file with no metadata gets "insufficient evidence" | No developer documentation site yet |

---

## ICP 1 — Harmony Verify. Start here.

**Not hospitals.** Hospitals buy in twelve months and do not build the AI. The
people who need proof that clinical AI output is safe are the people shipping it.

**The company**

- Builds a clinical AI product — an LLM writing discharge summaries, triage
  advice, patient messages, coding suggestions, or clinical decision support.
- Seed to Series A. Five to fifty people. Has engineers, has at most one
  clinical advisor, has no evaluation function.
- Already has output in front of a clinician or a patient, or is weeks away.

**The trigger that makes them answer** — reach out within days of one of these:

1. They just raised, and announced a clinical product.
2. A hospital, insurer or government pilot is in procurement, and the security
   questionnaire has a clinical-safety section nobody can fill in.
3. They published a model card, a "responsible AI" page, or a safety blog post.
   Someone there already cares, and has nothing to point at.
4. A competitor in their category was publicly criticised for an unsafe output.

**Who to write to**

The founder or CTO at that size, because they sign. Where the team is larger:
Head of Clinical, Clinical Safety Officer, or the VP Engineering who owns the
questionnaire. Not a marketing contact.

**What they have to believe to buy**

- That an external, documented evaluation is worth more to a buyer than their
  own internal testing — because it is the one thing they cannot mark themselves.
- That an evaluation which lists what it could not measure is stronger evidence,
  not weaker. This is the whole argument, and it is where most will push back.

**The pain, in their words**

"Our enterprise buyer asked how we evaluate clinical safety and we sent them our
prompt-testing spreadsheet."

**Where the list comes from** — build it yourself, do not buy it:

- Funding announcements in digital health over the last eighteen months
  (Rock Health and Galen Growth publish quarterly rounds; both are free to read).
- Y Combinator and Techstars companies tagged health or healthcare AI.
- LinkedIn search: "clinical AI" or "clinical decision support" plus "founder"
  or "CTO", company size 2–50.
- Speakers at digital-health conferences — the agenda page is a qualified list.
- **Francophone is your edge.** France, Belgium, Quebec, Senegal, Morocco and
  Tunisia all have clinical AI companies and far fewer suppliers writing to them
  in French. The site already exists in French and Spanish. Most of your
  competitors are English-only.

Target sixty names. Not six hundred.

---

## ICP 2 — Adam. Run it second, not in parallel.

Adam's buyer is not Harmony Verify's buyer, and splitting your attention in week
one halves both.

**Who**

- Newsrooms and fact-checking desks that must publish a defensible claim —
  especially African ones working in French and English, where a verification
  desk is one or two people with no forensic tooling.
- Election observers and civil-society monitors, in any country with an election
  inside the next twelve months.
- Insurance claims and fraud teams, where a photograph is evidence.
- Lawyers needing the provenance of an exhibit.

**What makes Adam different, said plainly**

Adam will not tell them "87% likely AI-generated". It tells them what the file
says about itself and exactly where that was read, and it lists what it did not
check. A journalist can print that. A lawyer can put it in a bundle. A
probability score is neither printable nor defensible.

**The filter that saves you time**

A prospect who wants a confident yes-or-no on a file with no metadata is not your
customer, and no amount of selling changes that. Say the limit in the first
email. The ones who stay are the ones who understand evidence.

---

## ICP 3 — Agent API. Do not campaign this yet.

It is a developer product with no documentation site, so cold outreach will
produce questions you cannot answer with a link. Sell it as an upsell to the
customers you win above: once someone trusts the panel, selling them the
safety-risk agent inside their own CI is an easy second conversation.

---

## The campaign: one output, one report, no charge

You have one asset nobody else in your position has: an engine that produces a
real, specific, uncomfortable report for **four tenths of a cent**. Fifty free
audits cost you about twenty cents of compute.

So do not sell the product. Send the report.

**The offer:** they send one clinical AI output — synthetic or de-identified,
which is what a vendor can share freely anyway — and you send back the full
evaluation. Scores per dimension, the findings with their evidence, and the list
of what could not be measured. No charge, no call required, no obligation.

**Why this works and a discount does not:** the report argues for itself. When it
comes back at 44 out of 100 with a critical safety finding, they do not need you
to explain the value. And when it comes back clean, they have something to send
their enterprise buyer, which is worth more to them than the fee.

**The rule you must not break:** never accept or request real patient data. Say
"synthetic or de-identified" in every email. If someone sends real patient data
anyway, tell them, delete it, and ask for a de-identified version.

---

## Email sequence — ICP 1

Four touches over eighteen days. Plain text, no images, no tracking pixels, no
attachment. Send from dareleyvana@harmonyverify.org, one at a time, by hand.

### 1 — Day 0

> Subject: the clinical safety section of your security questionnaire
>
> {Name} — you shipped {product} this year. When a hospital or insurer asks how
> you evaluate clinical safety, what do you send them?
>
> Most teams your size send their own prompt-testing notes, because that is what
> exists. The problem is not that the notes are bad. It is that you wrote them
> about yourself.
>
> I built an evaluation panel that scores one clinical output across seven
> dimensions — accuracy, clinical relevance, safety, evidence quality,
> consistency, calibration, robustness — and, unusually, states which dimensions
> it could not measure and why.
>
> Send me one output. Synthetic or de-identified. I will send back the full
> report, no charge. If it is clean you have something to forward to your buyer.
> If it is not, you would rather know than find out from them.
>
> Affriee Darele Yvana
> harmonyverify.org

### 2 — Day 4, only if no reply

> Subject: re: the clinical safety section
>
> To be concrete about what comes back. A real output I ran through the panel
> scored 44.21 out of 100 — unacceptable. Safety came back at 20, with a critical
> finding: the output omitted renal monitoring and advised stopping a medication
> in a way that was not safe to follow.
>
> Calibration came back "not measured", because that dimension needs at least
> three labelled outputs and I had two. The report says so rather than guessing.
> That sentence is the reason to trust the other six numbers.
>
> One output, and you will have the same thing about your own system.

### 3 — Day 11

> Subject: what this costs you if you wait
>
> The cost of an evaluation is not the fee. It is that the first person to find
> an unsafe output in {product} should be you, not a clinician, and not a
> journalist.
>
> An evaluation is 30,000 XOF — about fifty dollars — and the first one is free.
> There is no annual contract and nothing to install; you send output through an
> API or paste it into the workspace.

### 4 — Day 18, the honest close

> Subject: closing the loop
>
> I will stop writing after this one.
>
> Plainly: Harmony Verify has no customers yet. You would be the first, and the
> first gets my direct attention, a say in what the rubric covers for your
> specialty, and pricing that will not be repeated.
>
> If clinical safety evaluation is not a problem you have this quarter, say so
> and I will leave you alone. If it is, the free evaluation stands.

---

## Email sequence — ICP 2 (Adam), first touch

> Subject: a verification you can print
>
> {Name} — when your desk gets a photograph or a recording that might be
> generated, what do you publish about it?
>
> Most tools return a percentage. You cannot print a percentage, and you cannot
> defend one if the subject complains.
>
> Adam reads what a file declares about itself and measures its structure, and it
> gives you the exact locator for every signal — "PNG tEXt record 'parameters' at
> offset 33" — along with a list of what it did not check.
>
> It will not tell you a file is fake. If there is no evidence in it, it says
> there is no evidence. I think that is what a verification desk needs and what
> a confidence score cannot give.
>
> Send me one file and I will send back the report, no charge. 6,000 XOF for an
> image after that — about ten dollars — charged per file, nothing monthly.

---

## When they ask "who else uses this"

Tell the truth, and make it the offer: *"Nobody yet. You would be the first,
which is why the first evaluation is free and why you get to tell me what the
rubric is missing for your specialty."*

A founder who has done procurement will respect that answer. One who would only
buy what everyone else has bought was never going to be your first customer.

---

## Three things not to say, ever

1. **No accuracy or confidence percentages for Adam.** The product refuses to
   produce them. Do not promise in an email what the engine will not print.
2. **No accreditation or official recognition** that has not actually been
   obtained. Not implied, not hinted.
3. **No invented scarcity.** No countdowns, no "three slots left", no original
   price crossed out. The pricing you have is defensible on its own; inventing
   pressure around it is the one thing that would make a careful buyer leave.

---

## Before the first person can pay you

One thing is still unproven: no real payment has ever settled. The checkout
opens, Paystack accepts francs, and the page shows the right amount — but the
webhook, the settlement and the granting of the allowance have never run with
real money. Pay one 6,000 XOF checkout yourself before you send a payment link
to anyone. Reaching out does not need it. Taking money does.
