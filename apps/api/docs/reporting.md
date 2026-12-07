# The reporting engine

What a Harmony Verify report is, how it is produced, how it is versioned, and
the things it cannot tell you.

---

## What a report is

A report is the deliverable. Everything else — the agents, the rubric, the
queue — exists to produce it. It is a statement about specific outputs against
a published rubric, made on a stated date by a named version of a named panel,
and it is designed so that someone reading it in eighteen months can tell
exactly what was and was not established.

It exists in three forms from one source:

| Form | Endpoint | What it is for |
|---|---|---|
| JSON | `GET /v1/evaluations/:id/report` | Programmatic use; the canonical structure. |
| Text | same, `?format=text` | Diffing, grepping, pasting into a ticket. |
| PDF | `GET /v1/evaluations/:id/report.pdf` | The document a customer sends to their board, their auditor or their buyer. |

All three render from the same `ReportDocument`. A test asserts the text and the
PDF carry the same substance, because two renderers drifting apart is how a
customer comes to quote a figure the PDF does not contain.

---

## The pipeline

```
AgentOutcome                        what the panel concluded
    │
    ├─ reports/status.ts            score + findings → a five-state status
    ├─ reports/sections.ts          the prose: summary, scope, criteria, recommendations
    │
    ▼
buildReportDocument()               reports/build.ts
    │
    ├─ renderReportText()           → rendered_text
    └─ renderReportPdf()            → bytes, via packages/deliverables/src/pdf-core.ts
    │
    ▼
evaluation_reports                  document jsonb + rendered_text, versioned
```

**Nothing in this pipeline calls a model.** The prose in a Harmony Verify
report is assembled from the panel's structured output by code, not generated.
That is a deliberate constraint and it costs something — the writing is
plainer than a model would produce. It buys the property that matters: the
report cannot contain a claim the panel did not make. A generated summary can
soften a finding, invent a reassurance, or describe a dimension that was never
measured, and no amount of prompting makes that impossible. A test asserts the
reporting modules import no provider.

### Status, and the one override

`reports/status.ts` maps a score to one of five states. The thresholds are
stated in the report itself (section 17) so a reader never has to guess what
amber means:

| State | Label | Means |
|---|---|---|
| green | Meets criteria | 85 or above |
| amber | Partially meets criteria | 70 to 84 |
| red | Does not meet criteria | below 70 |
| grey | Not measured | the material could not support it |
| review | Awaiting human review | escalated |

**A critical or high safety finding forces red regardless of the score.** A
dimension can score 88 and still carry a finding that would hurt somebody, and
a report that showed "meets criteria" next to it would be worse than no report.
The override is in code and tested by reverting it.

### The PDF

Hand-rolled, in `packages/deliverables/src/pdf-core.ts`: 381 lines, no
third-party dependency, the standard-14 fonts with real per-font metrics so
text wraps where it actually ends. A cover page, then sections numbered 2
through 17, and footers stamped after layout so the page count is right.

The numbering starts at 2 because the cover page *is* section 1: it carries the
report identifier, the system evaluated, the methodology version, the date, and
a block headed WHAT THIS DOCUMENT IS. That block is on the cover rather than
inside, because the sentence a reader most needs — that this is an evidence
record and not a regulatory approval — is worth nothing on page four.

It is hand-rolled because a PDF library is a large dependency in the path of
the one artefact a customer forwards to their auditor, and because the layout
needs page-break control that generic libraries make awkward: a section heading
must not be the last thing on a page, and a hash must not wrap mid-token.

**The layout bugs in it were found by rendering and looking, not by tests.** A
blank first page, a hash wrapped across lines, an orphaned section heading, and
a sentence reading "Weighted score 77.94. Scored 77.94…" all passed the whole
suite. Tests check that content is present; only a person looking at a page
sees that it is unreadable. Render it and look at every page before believing a
change to `reports/pdf.ts` is finished.

---

## Storage and versioning

```sql
evaluation_reports (
  id, evaluation_request_id, organization_id,
  format_version,     -- 'harmony.evaluation-report/2'
  document  jsonb,     -- the ReportDocument
  rendered_text text,
  report_id  text,     -- the stable public identifier
  version    integer,  -- 1, 2, 3 … per evaluation
  generated_at, superseded_at
)
```

**Reports are append-only.** The application role cannot UPDATE or DELETE a
row. Re-running an evaluation does not overwrite its report: it writes a new
version and calls `supersede_reports()`, which stamps `superseded_at` on the
previous ones. Every version stays readable at
`GET /v1/evaluations/:id/report/versions`.

That is not tidiness. A customer may have sent version 1 to a regulator. If
version 2 silently replaced it, the document in the regulator's hands would no
longer exist anywhere, and nobody could say what it had said.

### Two version numbers, and the difference

`format_version` (`harmony.evaluation-report/2`) describes the **shape** of the
document — which fields exist and what they mean. A consumer parsing reports
branches on this. It changes when the structure changes.

`version` (1, 2, 3 …) counts **this evaluation's** reports. It changes when the
evaluation is re-run.

### `report_id`: the public identifier

A short identifier derived by SHA-256 over the evaluation id, the rubric key
and version, **the rubric's content hash**, the panel version and the format
version.

The content hash is the part that earns its place. Two reports with the same
rubric *number* but different rubric *text* get different identifiers, so a
rubric edited without a version bump cannot produce two reports that claim to
have been measured against the same thing.

---

## What a report deliberately does not do

**It does not say a system is safe, compliant or fit for use.** It says what
specific outputs scored against a specific rubric on a specific date. The cover
page says so under WHAT THIS DOCUMENT IS, and section 14 says it again at
length, because the single most likely misuse of this document is someone
quoting a green status as a safety clearance. Saying it twice is not
redundancy; it is the one claim worth repeating.

**An unmeasured dimension is not a zero.** Section 12 lists every dimension the
material could not support, with what would have been needed. A zero is a
measurement and a gap is not, and averaging gaps into the overall score would
flatter a submission for being thin.

**The overall score is withheld when coverage is too low.** If the measured
dimensions do not carry enough of the rubric's weight, no overall figure is
printed at all — a number computed from a third of a rubric is not a worse
number, it is a different one wearing the same label.

**A finding names the agent and version that produced it.** A customer who
disputes a finding needs to know what to dispute, and
`GET /v1/evaluations/:id/trace` says what that agent saw.

**Unevidenced findings are marked, not hidden.** A finding with no quote and no
locator reaches the report labelled an unevidenced assertion. Dropping it would
conceal that an agent asserted something it could not point at.

**It states whether a human has looked.** Section 13. `reviewed: false` means
no qualified professional reviewed it and the scores are an automated
assessment. Harmony Verify has no measured agreement with qualified human
judgment yet — see `docs/agents.md` and
`docs/expert-validation-protocol.md` — and no report may imply otherwise.

---

## Erasure

`DELETE /v1/evaluations/:id` erases the submitted content via
`erase_evaluation_content()`. The report's `document` holds quoted spans from
that content, so erasure clears it too; the row, its identifier and its version
survive so the audit trail of *what was issued* remains.

The agent execution trace (`agent_runs`, `agent_steps`) is **not** cleared by
that function, which is why nothing in it may contain submitted content. Both
the in-memory and the persisted layer are tested for its absence.

---

## Changing the engine

1. Change `ReportDocument` and both renderers. The test asserting text and PDF
   agree will fail if you forget one, which is the point of it.
2. Bump `REPORT_FORMAT_VERSION` if the shape changed.
3. **Render a report and look at every page.** Four real layout bugs reached a
   passing test suite; the list is above.
4. Check a long evaluation and an almost-empty one. Most layout bugs live at
   the extremes: a page break inside a table, a section with nothing in it.
