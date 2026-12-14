# Harmony Verify — outreach system

**14 December 2026.** What your contact file contains, which tool each audience
needs, and three email drafts. Nothing has been sent. No account has been
connected. No contact data has left this machine.

---

## 1. Your contacts, cleaned

From `harmony_experts_updated-15-8_1.xlsx`, sheet *Medical Experts*:

| | Count |
|---|---|
| Rows in the sheet | 2,311 |
| No email address on file | 82 |
| Addresses that were malformed | **0** |
| Duplicate addresses | **0** |
| **Unique contacts, one per person** | **2,230** |
| …of which hold a second address | 25 (kept, not mailed twice) |

Two things the first pass got wrong and the second fixed:

- 24 rows separate a person's two addresses with a pipe (`t.bourne@imperial.ac.uk | tbourne@imperial.ac.uk`). A splitter without `|` called all 24 malformed. They are fine.
- Some rows name two people in one cell (*"Kimberly Stegmaier / Barbara Keane"*). Where each address identifiably belongs to one of them by surname, they are split into separate people. Where the pairing would be a guess, the compound name is kept as written.

**Who they are.** All academic and hospital staff: 503 at UCL, 357 at Imperial,
then Copenhagen, Paris-Saclay, Brown, Sussex, ETH, Charité, TUM, Maryland.

| Country | People |
|---|---|
| UK | 982 |
| France | 505 |
| USA | 238 |
| Switzerland | 120 |
| Germany | 91 |
| Denmark | 84 |
| Canada | 70 |
| Italy | 61 |

634 are full professors, 220 associate professors, 152 faculty.

**Files** — in `contacts/`, which is gitignored because this repository is
public and these are real people's work addresses and phone numbers.

**One audience, not four.** This file is entirely clinicians and academics.
There are no customers, prospects or investors in it. Those lists do not exist
yet, and I have not invented them.

---

## 2. Why MailerLite showed you one contact — and the bigger problem

The import failure is the smaller issue. MailerLite reads CSV and XLSX; it does
not read PDF. A pasted PDF collapses into a single field, which is almost
certainly the one contact you saw. The XLSX you sent imports cleanly.

**The bigger issue is that you should not import this list into MailerLite at
all.**

> *"It is against our Anti-spam policy to contact subscribers from whom you do
> not have explicit, provable consent. Therefore, it is against our policies to
> send cold emails using MailerLite."* — [MailerLite help centre](https://www.mailerlite.com/help/who-can-i-send-emails-to-with-mailerlite)

Their [anti-spam policy](https://www.mailerlite.com/legal/anti-spam-policy)
specifically bars addresses "scraped or copy and pasted from the web", and adds
that *just because people publish their email address doesn't mean they want to
hear from you*. Breach means the account **may be immediately terminated**.

[Brevo](https://www.brevo.com/legal/antispampolicy/) is the same: explicit,
active, specific consent, and no third-party or scraped lists. Their free tier
is 300 emails a day with a "Sent with Brevo" badge you cannot remove.
[Mailchimp](https://mailchimp.com/legal/acceptable_use/) bars "publicly
available" lists outright.

**What would actually happen** if you uploaded 2,230 scraped academic addresses
and pressed send: a professor marks it spam, the complaint rate crosses the
threshold within hours, the account is terminated, and —the part that matters —
**harmonyverify.org gets a sending reputation that follows it**. You would lose
the ability to send ordinary email from your own domain. That is a much worse
outcome than a slow start.

And 85% of this list — 1,904 people — are in the UK, EU or Switzerland, where
GDPR applies and a lawful basis is required. I am not your lawyer and this is
not legal advice, but the commercial reality is unambiguous enough to act on.

---

## 3. The right tool for each audience

| Audience | Tool | Why |
|---|---|---|
| **Customers & opted-in prospects** | **MailerLite free** — 1,000 subscribers, 12,000 emails/month | This is exactly what it is for: people who gave you their address. Your account already exists. |
| **Clinicians (these 2,230)** | **Your own mailbox, one at a time** | Not a campaign tool. A personal, individually-addressed email from `dareleyvana@harmonyverify.org`. |
| **Investors** | **Your own mailbox, one at a time** | An investor who receives a mail-merge knows instantly. Never a campaign. |

**My recommendation for the clinicians, which differs from what you asked for.**
Do not mail 2,230 people. Mail **50**.

Pick the 50 whose specialty is closest to what Harmony Verify evaluates —
oncology, radiology, cardiology, clinical informatics — and write to each one
individually. Reasons, in order of how much they matter:

1. It is legal and reputationally safe.
2. A blast to 2,230 professors returns approximately nothing. These are people
   who receive forty emails a day and ignore anything that looks bulk.
3. Fifty personal emails asking a specific question of someone whose work you
   have actually read will out-perform 2,230 identical ones by a wide margin.
4. You can send fifty from Gmail without tripping a limit, and you learn what
   lands before spending the rest of the list.

The remaining 2,180 are not wasted. They are a sequencing decision.

**If you want to scale that later**, the category is "cold outreach" rather than
"email marketing", and those tools send through your own mailbox rather than a
shared pool: Instantly, Lemlist, Mailshake. All paid, none needed yet, and none
should be bought before the first fifty have been answered.

---

## 4. Three drafts

Plain text, not HTML. On a professor's phone, plain text looks like a person
and an HTML template looks like a campaign. Keep the navy and gold for the
website; an email signature does not need a brand system.

Each one is short because short gets read.

---

### A — Customers and potential customers

> **Subject:** Harmony Verify — where we are
>
> Hi {first_name},
>
> It's been a while, so a quick update on what we've been building.
>
> Harmony Verify evaluates AI output used in healthcare — the question of
> whether a model's answer can actually be trusted, assessed against a rubric
> rather than a vibe. We've also built Adam, which checks images, video, audio
> and written claims for signs of manipulation.
>
> I'd rather hear about you than talk about us. What are you running into at
> the moment with AI in your work — anything that would be worth us solving?
>
> If it's easier to talk than type, I'm happy to find twenty minutes.
>
> Affriee Darele Yvana
> Founder, Harmony Verify
> dareleyvana@harmonyverify.org

---

### B — Clinicians and healthcare professionals

> **Subject:** A question about trusting AI output, from someone building an evaluation tool
>
> Dear Professor {last_name},
>
> I'm building Harmony Verify, a tool that evaluates whether AI-generated
> medical information can be relied on. I'm at the stage where the evaluation
> criteria matter more than the code, and I'd rather get them from clinicians
> than invent them.
>
> If you had a few minutes, I'd value your view on any one of these:
>
> - What makes an AI system trustworthy enough to use in your work?
> - When you read an AI-generated answer, what tells you it's wrong?
> - What actually goes wrong with the AI tools you encounter day to day?
> - What would have to be true before you'd rely on one?
>
> A two-line reply to whichever one you have an opinion about would genuinely
> help. If you'd be interested in going further — looking at our criteria, or
> at how we validate — I'd love that, but a single answer is plenty and there's
> no expectation either way.
>
> Thank you for reading this.
>
> Affriee Darele Yvana
> Founder, Harmony Verify
> dareleyvana@harmonyverify.org
>
> *If you'd rather not hear from me again, just say so and I won't write again.*

---

### C — Investors

> **Subject:** Harmony Verify — evaluating AI used in healthcare
>
> Hi {first_name},
>
> I'm Affriee Darele Yvana, building Harmony Verify from Côte d'Ivoire.
>
> The problem: AI is being used to produce medical information, and almost
> nobody can tell whether a given output is reliable. A model that's fluent,
> confident and wrong is harder to catch than one that fails loudly — and in a
> clinical setting the fluent wrong answer is the dangerous one.
>
> We evaluate those outputs against a structured rubric and return a record
> you can hand to a governance committee. A second product, Adam, checks
> images, video, audio and written claims for signs of manipulation.
>
> It's early and I'd rather say so. If it's the kind of thing you look at, I'd
> welcome a conversation.
>
> Affriee Darele Yvana
> Founder, Harmony Verify
> dareleyvana@harmonyverify.org

---

## 5. What I need from you to go further

Nothing has been configured. Each of these needs you:

1. **The customer and investor lists.** They aren't in the file you sent. If
   they exist somewhere, send them and I'll clean them the same way.
2. **Which 50 clinicians.** Tell me the specialties to prioritise and I'll cut
   the list and prepare 50 individually-addressed drafts for you to read before
   anything is sent.
3. **The sending address.** Is `dareleyvana@harmonyverify.org` a real mailbox
   you can send from today, or does it need setting up? If Gmail/Workspace is
   connected to this session I can prepare drafts in it — I would not send them.
4. **SPF, DKIM and DMARC on harmonyverify.org.** Without these, mail from your
   domain lands in spam regardless of what it says. I can tell you the exact
   records; adding them is a DNS change only you can make.

Say the word and I'll do the next step. I won't send anything until you've read
it and said yes.
