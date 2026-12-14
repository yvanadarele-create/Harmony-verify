# Contact data — never commit anything in this folder

This repository is **public**. The files here hold 2,230 named individuals'
work email addresses, phone numbers and institutions. Publishing them would be
a personal-data breach affecting real people, 85% of whom are in the UK or EU
and covered by GDPR.

`.gitignore` excludes everything here except this README. Do not override it.

| File | Rows | What it is |
|---|---|---|
| `clinicians-valid.csv` | 2,230 | One row per person, deduplicated, ready to segment |
| `no-email-on-file.csv` | 82 | Named people with a phone number but no address |

Both are derived from `harmony_experts_updated-15-8_1.xlsx`. Nothing was
invented: a missing field is empty, and no address was repaired or guessed.
