# Academy — ground truth

*Re-read at the start of every session. Update when reality changes. Each line: state · how it was checked · date.*

## Platform (existing Harmony Verify)
| Item | State | Checked by | Date |
|---|---|---|---|
| harmonyverify.org serves the static site from Vercel project `harmony-verify` | Works | Vercel API + browser | 21 Dec 2026 |
| `/api/*` on harmonyverify.org reaches the Railway API | Works (200 on `/api/health/ready`) | curl | 21 Dec 2026 |
| API database | ok | `/health/ready` | 21 Dec 2026 |
| AI model provider | **Not configured** (`aiProviderConfigured: false`) | `/health/ready` | 21 Dec 2026 |
| Evaluation jobs ever completed in production | **0** | `/health/ready` job counts | 21 Dec 2026 |
| Clinician reviews completed | **0** (site states it) | harmonyverify.org copy | 20 Dec 2026 |
| Email delivery | **Absent** (only an in-memory transport) | `packages/notifications/src/index.ts` | 21 Dec 2026 |
| Payments | **Client only**, not wired, never charged | `packages/payments`, `TECHNICAL-AUDIT.md` §5 | 21 Dec 2026 |
| Staging environment | **Absent** | `TECHNICAL-AUDIT.md` §1, §7.4 | 20 Dec 2026 (not re-checked) |
| brandunion.online | Domain does not resolve | browser | 20 Dec 2026 |

## Academy
| Item | State |
|---|---|
| Any Academy code, table, page or route | **None yet** (Phase 1 complete, Phase 2 not started) |

## Facts about the owner that the platform may state (seed for the Claims Registry)
- Founder & CEO, Harmony Verify (site byline) — *experience*.
- Built the Harmony Verify platform with AI coding assistants — *demonstrated skill*, evidence: this repository and harmonyverify.org.
- Civil engineering student, Côte d'Ivoire — *fact (owner-stated, not independently verified)*.
- Brand Union, TeachMe AI, TikTrend, Vendor Union — *experiments*; no customers or revenue claimed.
- No accreditation, no clinical qualification, no paying customers recorded anywhere checked.
