# Outreach

Two pipelines, one machine, and a human in the middle of every send.

```
import → classify → personalise → generate → queue → YOU APPROVE → send → track
   → classify the reply → follow up (three times, then stop)
```

Nothing chains past the queue on its own. The system prepares work; a person
decides whether it leaves the building. That is the whole design, and the only
part of it that must not be optimised away.

---

## The two pipelines

They share the code and nothing else — different qualification bars, different
messages, different volumes, different definitions of winning.

### Pipeline A — experts to reviewers

| Stage | Target |
| --- | --- |
| Contacts in the list | 2,000 |
| Actually written to | 100 |
| Real conversations | 20 |
| **Active reviewers** | **10** |

A wide mouth and a narrow throat. Of 2,000 names, roughly one in twenty is worth
a first approach; the rest are held in the list, with the reason they were held
recorded next to them.

### Pipeline B — companies to pilots

| Stage | Target |
| --- | --- |
| Companies targeted | 20 |
| Written to | 20 |
| Real conversations | 5 |
| **Signed pilot** | **1** |

No volume to hide behind. Every one of the twenty is chosen deliberately, so the
qualification test is harder: the company must produce clinical output, *and* the
contact must be someone who can authorise a pilot. Failing either, the contact is
not worth one of the twenty slots.

**Messages sent is not a metric.** It is recorded and labelled as effort. "I sent
500 emails" describes a busy week, not a business. `pnpm outreach metrics` prints
the funnel above and names the single stage that is actually blocking progress.

---

## Running it

```sh
pnpm build                    # once, and after any change to the packages
pnpm outreach help
```

Every command takes `--pipeline expert|customer` and `--db <path>` (default
`./data/outreach.db`, which is git-ignored — see [Data](#data)).

### 1. Import

```sh
pnpm outreach import contacts/experts.xlsx \
  --pipeline expert \
  --source "public faculty directories, collected August 2026" \
  --sheet "Medical Experts"
```

Reads `.xlsx` and `.csv` with no dependencies. `--source` is required: it is a
plain-words statement of where the contacts came from, stored on every row, and a
contact whose provenance nobody can state never gets mailed.

The importer is strict on purpose, because contact sheets are messy in specific
ways:

- `—`, `n/a`, `-` and `tbd` are empty cells, not addresses.
- One row holding two people and two addresses becomes two contacts, paired in
  order. Two people and *one* address becomes one contact and a warning, because
  guessing who owns the mailbox is how you email the wrong person.
- Section banners (`▶ FULL PROFESSOR`) are reported as headings, not counted as
  lost rows.
- Re-importing the same sheet adds only what is new. Existing rows are never
  overwritten — they may carry a send history the sheet knows nothing about.

Classification then sorts contacts into tiers A, B and C, and disqualifies the
rest **with a stored reason**. Nothing is silently dropped. Tier A is the pool to
work through first.

### 2. Queue

```sh
pnpm outreach queue --pipeline expert --limit 25
```

Drafts the messages that are due — first approaches for qualified contacts,
follow-ups for anyone whose next step has come round. Everything lands in
`pending-approval`. This command cannot send.

A contact missing a fact the template needs (no stated field, no institution) is
reported and skipped rather than mailed with a gap in the sentence. Fix it in the
sheet and re-import.

### 3. Review

```sh
pnpm outreach review --pipeline expert --limit 10
```

Prints each draft in full, with the contact, their tier, where they came from,
and any lint warnings — a subject that fakes a reply thread, marketing language a
clinician will discount, a body over 260 words.

Read them. All of them, for the first thirty.

### 4. Approve, or reject

```sh
pnpm outreach approve otm_… --as you@example.com
pnpm outreach reject  otm_… --as you@example.com --reason "wrong specialty"
```

`--as` must name a person; it is written to the audit log next to the message and
the contact. Editing a message clears its approval — approval attaches to the
words a human read, not to the row.

### 5. Send

```sh
pnpm outreach send --pipeline expert            # dry run: shows what would go
pnpm outreach send --pipeline expert --live     # actually delivers
```

Without `--live` nothing is sent. With it, every rule is re-checked immediately
before each send, because the world changes while a message sits in a queue:

- the message is approved,
- the recipient is not on the suppression list **at this instant**,
- the contact has not replied,
- this step follows the touches that came before it,
- 72 hours have passed since the last message to this person,
- the daily cap holds (20 by default, `OUTREACH_DAILY_CAP`),
- no more than 3 messages to one institution's domain today.

Sends run one at a time so a batch cannot overshoot a cap by racing itself.

### 6. Track the reply

```sh
pnpm outreach respond otc_… --body "…"     # or --file reply.txt
pnpm outreach pending                       # replies waiting on a human
```

Replies are classified deterministically, with stop-signals checked before
anything that could be a yes:

| Reply | Action |
| --- | --- |
| bounce | suppress, close |
| unsubscribe / "remove me" | suppress, close, **cancel anything queued** |
| out of office | *not a reply* — sequence unchanged, no conversation counted |
| not interested | close |
| referral | record, hand to a person |
| meeting requested | schedule a call |
| interested | send materials |
| not now | follow up later |
| anything else | **human review** |

The system never answers a reply. A clinician who writes back is a conversation
with a person, and this machine's job is to put it in front of one.

### 7. Follow up

Three touches, then silence: day 0, day 6, day 16 for experts; day 0, day 4, day
12 for companies. Any reply ends the sequence at once. There is no fourth email —
it is the one that turns "not right now" into "this company does not listen", and
this list is small and irreplaceable.

---

## Sourcing rules

These are not optional, and the code enforces the ones it can.

- **Publicly available information only.** Institutional faculty directories,
  published papers, conference programmes, company team pages.
- **No scraping that a site's terms or `robots.txt` forbid, and nothing that
  works around an anti-bot measure.** If a page is behind a login, a CAPTCHA or a
  rate limiter, it is not a source. There is no scraper in this repository, and
  adding one is a decision to make deliberately and narrowly.
- **Every contact carries a stated source.** Required at import; stored on the
  row; shown in the review screen.
- **Every message carries a working opt-out and a postal address.** The templates
  cannot render without them, and the linter refuses a body that lacks the
  opt-out line.
- **An opt-out is honoured the same day.** `pnpm outreach suppress <email>` adds
  an address permanently and cancels anything queued for it.
- **Targeted, not broad.** The caps exist so that a mistake costs twenty emails
  rather than two thousand.

---

## When to automate more

Not yet. Ask the system:

```sh
pnpm outreach metrics
```

It reports whether a pipeline has earned wider caps, against three tests:

1. **30 messages approved one at a time by a person.** Auto-approvals do not
   count — a pipeline cannot bootstrap its own automation.
2. **A response rate of at least 5%.** Below that, the messaging is not proven
   and sending more of it just burns the list.
3. **Bounces, complaints and unsubscribes under 3% of sends.** Above that, the
   problem is the list, and volume makes it worse.

Pass all three and widening the caps is an informed decision. Fail any one and
the answer is more hand-approved sends, not more automation.

---

## Data

Contact lists and the outreach database hold real people's contact details. They
are operational data, never repository content. `data/`, `contacts/` and `*.db`
are git-ignored; keep the source spreadsheets out of the repo too.

The sender identity — the name people reply to, the unsubscribe URL, the postal
address — lives in the environment, not in the code. See `.env.example`.
