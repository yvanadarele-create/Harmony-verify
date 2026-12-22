# Academy — blockers

| # | Blocker | Needed from | Blocks | What is built around it |
|---|---|---|---|---|
| B1 | Separate staging environment or database on Railway (today one environment serves live traffic) | Owner (Railway, may cost money) | Running Academy migrations safely (Phase 4+) | Migrations will be written and tested against a local/throwaway Postgres first |
| B2 | Transactional email provider account + verified sending domain (`harmonyverify.org`) | Owner | Email verification, password reset, certificate emails | `@harmony/notifications` composition exists; a provider adapter will sit behind its `Transport` interface |
| B3 | Paystack account confirmed for Côte d'Ivoire payouts + sandbox keys (or another verified provider) | Owner | Paid courses, paid assessments | Paystack client exists in `@harmony/payments`; providers stay disabled until a sandbox flow passes |
| B4 | Academy domain decision (subdomain vs path) | Owner | Public URLs, sitemap, credential verification URLs baked into PDFs | — |
| B5 | Personal Academy brand name | Owner | Personal-division pages and credential issuer name | — |
| B6 | Object storage for videos/resources (e.g. S3-compatible bucket) | Owner (may cost money) | Video lessons, downloads, rendered marketing videos | — |
| B7 | LinkedIn Company Page organisation ID for Harmony Verify | Owner | "Add to profile" pre-filled issuer | Workflow can fall back to issuer name only |
