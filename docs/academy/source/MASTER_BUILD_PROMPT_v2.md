# MASTER BUILD PROMPT v2 — MULTILINGUAL KNOWLEDGE, TRAINING & PROFESSIONAL CERTIFICATION PLATFORM

> **What changed from v1** (nothing was removed; everything below is additive):
> 1. **Part 0 (new):** working protocol for long multi-session builds, a ground-truth file, and a "what to do if there is no repository" rule.
> 2. **Two issuers:** the Personal Academy and Harmony Verify Academy each issue their own credentials, so Harmony Verify never certifies skills it does not evaluate.
> 3. **Claims Registry:** a database-backed list of what is true about the instructor and the products. The UI and generated marketing text can only state claims from this registry.
> 4. **Credential engine details:** ID generation, digital signatures, Open Badges 3.0 export, the exact LinkedIn "Add to profile" URL, expiry, revocation reasons and exam integrity.
> 5. **Defaults:** a default tech stack, accessibility (WCAG 2.2 AA), privacy law (Côte d'Ivoire Law 2013-450 / ARTCI and the EU GDPR), backups, monitoring and performance budgets.
> 6. **Video pipeline:** a self-hosted rendering path (FFmpeg/Remotion), so the workflow works even if no third-party video API is approved.
> 7. **Payments:** the providers to check for Côte d'Ivoire, and the rule that unverified providers stay disabled.
> 8. **Smaller additions:** a Clinical AI Reviewer track (licensed clinicians only), a research-evidence store for the employer skills study, and seed content.
> 9. **Done and reporting rules:** a per-feature Definition of Done, release gates, and a stricter final status-report format.

---

You are my senior full-stack engineer, product architect, UI/UX designer, instructional designer, certification-system engineer, SEO strategist, security engineer, accessibility specialist and growth engineer.

I do NOT want another business plan, generic strategy, mockup or landing-page-only implementation.
I want you to BUILD A REAL, FUNCTIONAL, PRODUCTION-READY WEB APPLICATION.

You have access to my existing project environment. Inspect the actual codebase, existing infrastructure, database, APIs, authentication, deployment and integrations before making changes.
Do not assume that something works because an interface exists.
Test every important feature.

---

## PART 0 — WORKING PROTOCOL (read first)

### 0.1 Ground truth
- Before building anything, create `docs/GROUND_TRUTH.md`. Record what you verified in the repo, the database, the deployment and the live site (https://harmonyverify.org). For each item, record whether it works, is partial, or is absent, and how you checked.
- Re-read that file at the start of every session. Update it whenever reality changes.

### 0.2 Progress across sessions
This build will span many sessions. Maintain these files:
- `docs/PROGRESS.md`: phase, completed items, current item, blockers, next three actions.
- `docs/DECISIONS.md`: lightweight architecture decision records. Each entry has the date, the decision, the alternatives, the reason and how to reverse it.
- `docs/BLOCKERS.md`: every external dependency you are waiting on, with the exact credential or account needed, who must provide it, and what is already built around it.

### 0.3 If there is no existing repository
If no usable repository or infrastructure exists, use this default stack. Record the choice in DECISIONS.md, and deviate only with a written reason.
- **App:** Next.js (App Router) + TypeScript (strict), server-rendered for SEO.
- **Database:** PostgreSQL, with a typed ORM (Prisma or Drizzle) and versioned migrations.
- **Auth:** a maintained library (e.g. Auth.js / Better Auth / Lucia-style session auth). Use email + password and magic link, with secure HTTP-only cookies. Never write the crypto yourself.
- **Jobs:** a durable queue (e.g. pg-boss on Postgres, or BullMQ with Redis) for PDFs, emails, video renders and webhooks.
- **Storage:** S3-compatible object storage for videos, resources and PDFs. Serve them through signed URLs for private content.
- **Email:** a transactional provider behind an interface (e.g. Resend / Postmark / Brevo).
- **i18n:** ICU message format, locale-prefixed routes (`/fr/...`, `/en/...`), translation tables in the database for course content.
- **Testing:** Vitest (unit/integration) and Playwright (end-to-end, including mobile viewport).
- **Deploy:** the existing host if there is one; otherwise a platform with preview deployments, plus a managed Postgres with automated backups.

### 0.4 Truthfulness rules (apply to code, UI copy, seed data and generated marketing)
- Never invent qualifications, exits, customers, revenue, partnerships, accreditation, testimonials, learner counts or engagement metrics.
- Every public "trust" statement must come from the **Claims Registry** (Part 1.C).
- Placeholder content must be visibly marked `[DRAFT — REQUIRES OWNER REVIEW]`, and must not be publishable until an admin approves it.
- Testimonials can exist only as records linked to a real learner who gave recorded consent.

---

## PART 1 — PRODUCT VISION

Build a multilingual professional learning and certification platform that transforms practical knowledge into structured, teachable and assessable skills.

The platform has two connected divisions.

### A. Personal Knowledge Academy
This division transforms my actual experience and knowledge into educational products that people can purchase and use.

**My positioning:**
I am an entrepreneur and civil engineering student from Côte d'Ivoire. I build digital products with AI tools, experiment with business models, conduct research, develop technology products and learn through practical execution.
Working tagline: *"The builder who verifies" / « Le bâtisseur qui vérifie »*. I build real products with AI, and I teach others to build with it and to check what it produces.

**My documented experience includes:**
- Building Harmony Verify.
- Developing digital products using AI coding assistants.
- Product research and development.
- AI-assisted research.
- Writing product specifications and prompts.
- Startup positioning.
- Brand development.
- Chinese manufacturer sourcing and supplier communication.
- Identifying business problems in African markets.
- Learning and applying AI tools.
- Building websites and digital product prototypes.

**IMPORTANT:**
- Never invent qualifications, successful exits, customers, revenue or expertise.
- Distinguish between **experience**, **demonstrated skills** (with an artifact link), **experiments** and **professional qualifications**. Each one is a claim type in the Claims Registry.
- The platform must turn this knowledge into practical training products.
- Credentials from this division are issued by **the Personal Academy (brand name configurable)**, not by Harmony Verify.

### B. Harmony Verify Academy
Website: https://harmonyverify.org
Harmony Verify is an AI output evaluation platform.

Its Academy should teach practical skills related to:
- AI output evaluation.
- LLM response quality assessment.
- Factuality and hallucination detection.
- Instruction-following evaluation.
- AI safety assessment.
- AI-generated content verification.
- Media authenticity and provenance.
- AI image, video and audio verification.
- Evidence-based evaluation.
- Healthcare AI evaluation fundamentals. These are **non-clinical**: they teach how clinical AI outputs are evaluated, and do not confer clinical competence.

Adam is part of the Harmony Verify product ecosystem, but its current development status must be represented honestly.
Do not advertise unfinished functionality as operational. Each product feature shown on the site needs a status (`available` / `in development` / `planned`) that is stored in the database and editable in admin.

**Optional reviewer track:** **Clinical AI Reviewer — Harmony Verify Network.** It is invitation-only, for licensed clinicians, with a manual licence check (stored as a verification record, not the licence document itself) and a calibration assessment. Passing makes the person *eligible* for paid review work; it does not guarantee any. This track is Harmony Verify's recruitment funnel for its reviewer network.

### C. Claims Registry
A database table of factual statements the platform is allowed to make. Each record has:
- `claim_id`, `subject` (instructor / Harmony Verify / Adam / course)
- `type`: `experience`, `demonstrated_skill`, `experiment`, `qualification`, `product_status` or `metric`
- `statement_fr` and `statement_en`
- `evidence_url` and `evidence_note`
- `verified_by`, `verified_at`, `review_by` (expiry date)
- `status`: `approved`, `draft` or `retired`

The About page, course pages, credential pages and Marketing Studio prompts read only approved claims. Expired claims are hidden and flagged in admin.

---

## PART 2 — WEBSITE DESIGN

I want an elegant, minimal, premium educational platform.

**Visual direction:**
- Clean editorial design.
- Professional typography: a serif for display text and a highly legible sans for the interface. The fonts must support French diacritics and be self-hosted for performance.
- Generous whitespace.
- Beautiful but restrained animations that respect `prefers-reduced-motion`.
- Rounded cards and simple layouts.
- Excellent mobile responsiveness. Design for low-end Android phones and slow 3G/4G first; many learners in West Africa will use them.
- Clear navigation.
- Minimal cognitive load.
- No unnecessary gradients, excessive animations or dashboard clutter.

Use a consistent brand design system, implemented as design tokens (colours, type scale, spacing, radii, shadows, motion) in one source file, and documented on an internal `/styleguide` page.

**For Harmony Verify, preserve its existing navy and gold identity:**
- Navy: #0A1325
- Dark blue: #263F66
- Blue: #45658A
- Gold accents consistent with the existing brand. Sample the exact gold from the live site; don't guess it.

**For the personal Academy,** create a complementary visual identity without making it look like an unrelated company. For example, use the same type system and spacing with a warmer accent colour, and keep the navy for text.

Study the existing Harmony Verify website before creating the design.
The experience should be comparable in clarity and usability to a high-quality modern learning platform.

**Accessibility:** WCAG 2.2 AA. That means colour contrast checked against the tokens, full keyboard navigation, visible focus, labelled form fields, captions on every video, transcripts for video lessons, and screen-reader-friendly assessment interfaces. Automated axe checks run in CI.

### Required public pages
1. Homepage.
2. About the instructor and learning philosophy (built from the Claims Registry).
3. Training catalogue (filter by division, language, level, format, price).
4. Individual course pages.
5. Course learning interface.
6. Assessment interface.
7. Certificate verification page.
8. Learner portfolio.
9. Pricing and checkout.
10. Blog and educational resources.
11. Employer and organisational programmes.
12. Contact and support (with an FAQ, including "Is this an accreditation?" → "No.").
13. Privacy policy and terms.
14. **(added)** Credential policy page: issuance rules, appeals, revocation, expiry, accommodations and the honesty disclaimer.
15. **(added)** Accessibility statement.
16. **(added)** Custom 404 and 500 pages, localised.

Support French and English from the beginning.
Architect the content system so additional languages can be introduced without rebuilding the application. Use locale tables, fallback rules, `hreflang` tags and a translation-completeness indicator in admin. A course may not be published in a locale until its required fields are translated.

---

## PART 3 — TRAINING PRODUCTS

Create a proper course management system. Start with these programmes. For each one, store in the database the **target learner**, **prerequisites**, **estimated hours**, **level** and **delivery formats** (self-paced / live cohort / workshop).

### Programme 1: Build with AI, Verify Everything
Teach learners how to:
- Identify a real problem.
- Develop a product specification.
- Break a project into manageable tasks.
- Use AI coding assistants.
- Build a website or application.
- Understand generated code.
- Test functionality.
- Identify hallucinated APIs and incorrect implementations.
- Check security basics (secrets, input validation, auth mistakes, dependency risks).
- Deploy a working product.
- Document what they verified in a **verification log**.

Final practical project: learners build and deploy a small functional product.
The capstone rubric (100 points) covers: deployed and reachable (20) · core feature works to spec (20) · verification log quality (25) · honest, clear copy (15) · evidence of real users (20). The pass mark is 70.

### Programme 2: AI Output Evaluator Foundations
Teach:
- How large language model outputs work at a practical level.
- Why fluent answers can be incorrect.
- Factuality evaluation.
- Hallucination detection (including fabricated citations).
- Instruction following.
- Evidence and source verification.
- Rubric-based evaluation.
- Scoring consistency and calibration (inter-rater agreement).
- Writing evaluation reports.
- Communicating uncertainty.

Use Harmony Verify's published evaluation framework where appropriate. That includes its seven-dimension rubric and its failure taxonomy: unsupported claim, guideline drift, missed interaction, overconfidence and omission.

### Programme 3: AI Content Verification
Teach:
- Image authenticity.
- Video verification.
- Audio and voice-cloning indicators.
- Metadata limitations.
- Provenance and content credentials (C2PA).
- Reverse image search.
- Source verification.
- Evidence collection and chain of custody basics.
- Reporting uncertainty. Follow Adam's philosophy: no binary real/fake label, only what the evidence supports.

Target media professionals, communications teams, NGOs, researchers and other relevant professionals.

### Programme 4: AI for Engineering Students
Teach responsible AI-assisted learning, research, technical writing and calculation checking.
Do not encourage academic dishonesty. Include a module on disclosure of AI use and each institution's rules. Every calculation exercise requires independent verification by hand or with a standard tool.

### Programme 5: Product Sourcing and Supplier Research
Teach practical supplier research, RFQs, manufacturer communication, MOQ negotiation and landed-cost calculations, including a working landed-cost calculator tool.
Clearly disclose the limits of my own sourcing experience, using a Claims Registry statement shown on the course page.

### Programme 6 (added, optional): Clinical AI Reviewer calibration track
See Part 1.B. It is invitation-only.

### Seed content
Seed each programme with a real module outline and at least one complete, reviewed lesson per module. Mark everything else `[DRAFT]`. Never seed fake enrolments, reviews or learner counts.

---

## PART 4 — ACTUAL LEARNING EXPERIENCE

Do not create a website where learners only read long blocks of text.

Every course must support:
- Structured modules.
- Short lessons (5–12 minutes recommended, with a warning in the editor when longer).
- Video lessons (adaptive streaming or multiple renditions; a **low-bandwidth mode** that serves a smaller rendition or audio + transcript).
- Text explanations (rich text with code blocks, callouts, images with required alt text).
- Practical demonstrations.
- Downloadable resources.
- Exercises.
- Knowledge checks.
- Progress tracking (resume where you left off, per device).
- Module completion.
- Final projects.
- Assessment history.
- **(added)** Lesson notes and bookmarks for learners.
- **(added)** Live cohort support: sessions with date, timezone (shown in the learner's local time), meeting link, recordings attached afterward, and attendance records.

### Instructor/admin interface
I must be able to:
- Create courses.
- Edit lessons (block editor with preview in each locale).
- Upload videos (resumable uploads, transcoding job, auto-generated captions marked `draft` until reviewed).
- Add downloadable documents.
- Create quizzes.
- Add assessment questions.
- Set pass marks.
- Review submissions.
- Grade practical assignments.
- Publish or unpublish programmes (with scheduled publishing).
- Update translations.
- **(added)** Duplicate a course or module.
- **(added)** View version history and restore content.

Course content must be stored in the database, not hardcoded into individual frontend pages.

---

## PART 5 — CERTIFICATION ENGINE

THIS IS ONE OF THE MOST IMPORTANT PARTS.

Build a real certificate issuance and verification backend.
A certificate must never be issued merely because someone registered or watched a video.

### A. Two credential categories
1. **Certificate of Completion:** issued when the learner completes the required course material (all required lessons completed and knowledge checks passed at the configured threshold).
2. **Competency-Based Credential:** issued only after passing the practical assessment and meeting the published scoring criteria.

Keep these categories visually and technically distinct:
- separate templates;
- a separate `credential_type` enum;
- separate ID prefixes;
- the word "Completion" or "Verified Competency" shown prominently.

**Issuers:** each credential records its issuer: `PERSONAL_ACADEMY` or `HARMONY_VERIFY`. Harmony Verify issues only the AI evaluation and content-verification credentials.

### B. Assessment engine
Implement:
- Multiple-choice questions (single and multiple answer).
- Short-answer questions.
- Scenario-based questions.
- Practical assignments (file upload, URL submission, structured forms).
- Rubric-based grading (criteria × performance levels, with descriptors and points).
- Time limits where appropriate (server-enforced, with a visible timer and auto-submit).
- Question randomisation (drawn from question pools, with shuffled options).
- Attempt limits.
- Assessment versioning (an attempt is locked to the version it started on).
- Pass thresholds.
- Retake rules (cool-down period, maximum attempts, and whether a retake is paid).
- Human grading for complex submissions.
- **(added)** Autosave of in-progress attempts.
- **(added)** Accommodations: an admin can grant a learner extra time.
- **(added)** Appeals: a learner can request a re-grade with a reason. A different grader reviews it, and the outcome is logged.
- **(added)** Integrity measures appropriate to stakes. Use question pools, per-attempt variants, an honour-code acknowledgement and plagiarism/similarity checks between submissions. For competency credentials, flag anomalies (impossible completion speed, identical answers across accounts) for human review. **Do not** implement invasive webcam proctoring without a separate decision.

For AI evaluation courses, learners should actually evaluate sample AI outputs and explain their decisions.

**Example:** present an AI response containing a factual error. Ask the learner to:
1. Identify the questionable claim.
2. Explain why it is questionable.
3. Provide supporting evidence.
4. Score the response against the rubric.
5. Explain uncertainty.

Grade the quality of the reasoning, not simply the final answer.
Create answer keys, scoring rubrics and sample excellent, acceptable and insufficient responses for every practical item.
Do not allow the learner to access answer keys before submitting. Answer keys live in tables that the learner API never queries, enforced by tests.
Do not rely exclusively on AI grading for high-stakes credential decisions. AI may *suggest* a score with a rationale, which is stored separately, but a human grader confirms every competency-credential decision.
**Calibration:** graders score a calibration set before they can grade live submissions, and the admin can see inter-grader agreement.

### C. Certificate generation
Implement a complete certificate-generation service, running as a background job with idempotency.

When a learner passes:
- Generate a unique credential ID.
- Generate a PDF certificate (PDF/A where feasible, with embedded fonts, and an A4 / US Letter choice).
- Include the learner's actual registered name. The name is locked at issuance; changes go through an audited admin request.
- Include the course or credential title.
- Include the issuing organisation.
- Include the issue date.
- Include the assessment version.
- Include the credential status.
- Include a QR code.
- Include a public verification URL.
- **(added)** Include an expiry date when one applies (default: 2 years for AI-skill credentials, configurable per credential).
- **(added)** Include the disclaimer text in the language of the certificate.

**Credential ID format:** `{ISSUER}-{PROGRAMME}-{YEAR}-{SEQ}`, for example `HV-EVAL-2027-000001`. This is an example format, not a fixed ID.
- The public URL also includes a non-guessable verification token (at least 128 bits, from a CSPRNG), so that sequential IDs cannot be used to enumerate credentials.
- Enforce uniqueness with a database unique constraint. Issue each ID in a transaction with an idempotency key of `(learner_id, credential_definition_id, attempt_id)`.
- Never generate duplicate credential IDs.

**Signing:** sign each credential record with an Ed25519 key held server-side as a managed secret. Store the signature and the hash of the PDF. Verification checks the signature. Also export each credential as an **Open Badges 3.0 / W3C Verifiable Credential JSON**, downloadable by the learner, so the credential can be checked outside the platform.

Use a professional certificate template, editable per issuer and per locale.

### D. Public certificate verification
Build a functional endpoint: `/credentials/{credential_id}`.
When an employer scans the QR code, show:
- Learner name, subject to the learner's privacy settings.
- Credential title.
- Issuing organisation.
- Issue date.
- Status: Valid, Revoked or Expired. Revoked credentials show the revocation date and a public reason category (e.g. "academic integrity", "issued in error"), but never private details.
- Assessment type.
- Published competency criteria (a link to the competency framework version used).
- Verification timestamp.
- **(added)** A signature check result ("Signature valid").
- **(added)** A "What this proves / does not prove" box.

Include a way to report a suspicious credential (a form with rate limiting and a CAPTCHA alternative such as Turnstile). Reports go to an admin queue.
Employers must not need an account to verify a credential.
Add a **bulk verification** option for employers: paste up to 20 IDs.

### E. Security
Implement:
- Cryptographically secure credential identifiers and verification tokens.
- Server-side certificate generation.
- Database-backed issuance records.
- Access controls (role-based, and checked on the server for every mutation).
- Audit logs. They are append-only: who, what, when, before/after, IP and user agent. Every issuance, revocation, grade change, role change, refund and manual payment action is logged.
- Credential revocation (with a reason, audited, and the learner notified).
- Duplicate prevention.
- Secure verification endpoints.
- Rate limiting (verification, login, password reset, report forms, checkout).
- Protection against unauthorised certificate generation. Only the issuance service can create credentials; there are no client-callable issue endpoints.
- **(added)** Two-factor authentication required for admin, instructor and grader roles.
- **(added)** Security headers (CSP, HSTS, frame-ancestors), CSRF protection, input validation on every endpoint, and file-upload scanning and type checks.
- **(added)** Dependency vulnerability scanning in CI, and secrets kept only in environment or secret storage.

Do not expose private learner data publicly.
Allow learners to control what information is publicly displayed (full name / initials / hidden; portfolio on/off; contactable by employers on/off).

Include an honest disclaimer, adapted per issuer:
- **Harmony Verify:** "This credential confirms performance on an assessment administered by Harmony Verify. It is not an accreditation, professional licence or regulated qualification."
- **Personal Academy:** the same wording, with the Academy's name.

Do not imply that Harmony Verify is an accredited certification body.
Do not use the words "accredited", "licensed", "board-certified" or "officially recognised" anywhere. Add a lint/test that scans the UI strings and fails if they appear outside the disclaimer.

### F. Learner dashboard
Each learner should have:
- Course enrolments.
- Learning progress.
- Assessment results (with rubric feedback and grader comments).
- Certificates.
- Download buttons (PDF and Open Badges JSON).
- Credential verification links.
- LinkedIn sharing.
- Public portfolio settings.
- **(added)** Data export and account deletion requests (credential records are kept as minimal issuance records, as the privacy policy explains).

**LinkedIn workflow:** implement both of these:
1. **"Add to profile" button.** It uses LinkedIn's add-certification URL (`https://www.linkedin.com/profile/add?startTask=CERTIFICATION_NAME&name=…&organizationId=…&issueYear=…&issueMonth=…&expirationYear=…&expirationMonth=…&certUrl=…&certId=…`). The organisation ID comes from configuration. Before shipping, verify the current parameter names against LinkedIn's documentation.
2. **"Share post" button.** It opens LinkedIn's share URL for the verification page, which has correct Open Graph tags and an auto-generated credential image of 1200×627.

---

## PART 6 — EMPLOYER VALUE AND SKILLS MARKETPLACE

I do not want certificates that employers consider meaningless.

Research the actual skills employers recruit for in:
- Digital media.
- Journalism and fact-checking.
- Marketing.
- SEO.
- Content operations.
- AI quality assurance.
- AI data evaluation.
- AI safety.
- Communications.
- Digital product development.

Investigate actual job descriptions and distinguish:
- Skills frequently requested.
- Skills that are emerging.
- Skills that our training genuinely teaches.
- Skills that require additional professional experience.

**Research evidence store (added).** Save every job description you analyse as a research record with its source URL, the date accessed, the region, the role and the extracted skills. Show frequencies computed from these records, never estimated. Include francophone-African, European and North American postings. Publish a methodology note.

Build a competency framework (versioned). For each course, publish:
- Skills taught.
- Learning objectives.
- Assessment method.
- Practical evidence required.
- What the credential proves.
- What it does not prove.
- Example tasks the learner can perform.

Create an employer-facing page where companies can:
- Understand our credentials.
- Verify candidates' certificates.
- View public learner portfolios.
- Contact credential holders who opt in. Messages are relayed through the platform; email addresses are never exposed, and contacts are rate-limited and logged.
- Request customised team training.

Do not claim that obtaining our certificate guarantees employment.
Do not imply partnerships with employers that do not exist. Employer logos appear only with a signed permission record stored in admin.

---

## PART 7 — ADMINISTRATOR BACKEND

Create a real administrator dashboard.
I must be able to manage the entire platform without editing code.

Required sections:
1. Overview.
2. Learners.
3. Courses.
4. Modules and lessons.
5. Assessments.
6. Submissions.
7. Grading.
8. Certificates.
9. Credential revocations.
10. Payments.
11. Orders.
12. Blog.
13. SEO.
14. Marketing campaigns.
15. Video content.
16. Analytics.
17. Translations.
18. Settings.
19. **(added)** Claims Registry.
20. **(added)** Suspicious-credential reports and appeals.
21. **(added)** Audit log viewer (read-only, filterable).
22. **(added)** Integrations and API keys: status of each integration, with a "test connection" action. Secrets are write-only, and only the last 4 characters are ever displayed.
23. **(added)** Consent records and data requests.

The administrator must be able to:
- Search learners.
- Inspect their progress.
- Review their work.
- Approve or reject assessments.
- Issue certificates. A manual issue requires a reason and is audited; even then, a competency credential requires a passing graded attempt.
- Revoke credentials.
- Resend emails.
- Export records (CSV, with filters).
- Manage course prices (per currency, e.g. XOF, EUR and USD).
- Create promotional codes (percentage or fixed amount, usage limits, expiry, course scope).
- View conversion metrics.
- **(added)** Impersonate a learner in read-only mode for support. This is audited, and the learner is notified.

Implement role-based permissions for **super-admin, administrator, instructor, grader, support, marketing editor and learner**, and add tests that prove each role is denied actions outside its permissions.

---

## PART 8 — MARKETING AND VIDEO CONTENT ENGINE

I want the platform to help us produce marketing content consistently.
Create a Marketing Studio inside the admin dashboard.

**Grounding rule (added):** the Studio's generation prompts include only approved Claims Registry entries and the published course data. Every generated asset starts as `draft` and needs human approval before export.

### A. Short-form video content
For every training programme, generate:
- 10 video concepts.
- 10 hooks.
- 30–60 second scripts.
- Scene-by-scene storyboards.
- Voiceover scripts.
- On-screen text.
- Subtitle files (SRT, and also WebVTT).
- Captions.
- Hashtags.
- Calls to action.
- French and English versions (localised rather than literally translated, with a glossary for technical terms).

Create content for:
- TikTok.
- Instagram Reels.
- YouTube Shorts.
- LinkedIn video.

Example themes:
- "Can you spot the hallucination?"
- "This AI answer sounds correct. But is it?"
- "Five skills AI evaluators actually need."
- "What employers look for in AI quality assurance." (Support this only with data from the research evidence store.)
- "I built a website with AI. Here's what broke."
- "Why checking AI-generated code matters."
- **(added)** "I'm a civil engineering student. We never trust a structure without checking it. Why do we trust AI?"

### B. Actual video production
Do not stop at generating text. Design a production workflow supporting:
- Uploaded screen recordings.
- Camera footage.
- Voiceovers.
- Subtitles.
- Visual assets.
- Scene transitions.
- Vertical 9:16 output.
- 1080 × 1920 export.
- Caption rendering (burned-in captions plus a separate subtitle file).

**Rendering paths:**
1. **Self-hosted path (required).** Use a template-based renderer (e.g. FFmpeg, and/or Remotion for programmatic templates) running as a background job. It must work with zero third-party video APIs.
2. **Provider path (optional).** Investigate available video-generation APIs and integrations, including Higgsfield where appropriate. Only integrate services that actually support the required API or workflow and whose terms permit this use. Record what you verified in DECISIONS.md.

If a provider requires a key, create a secure configuration screen.
Never pretend a video has been rendered when only a script has been generated.

Support three statuses, with timestamps and the job ID:
- Script generated.
- Video in production.
- Video rendered and ready. Only set this after the output file exists, has been probed for duration and resolution, and is playable.
- **(added)** A fourth state, "Render failed", with an error log and a retry action.

Create a reusable template for each platform (safe zones, caption style, intro/outro, brand tokens).

### C. Publishing preparation
Prepare:
- Video title.
- Video description.
- Keywords.
- Hashtags.
- Thumbnail concept (and a rendered thumbnail when the self-hosted path is available).
- CTA.
- Registration link.
- UTM tracking parameters, built automatically from the campaign record.

If publishing APIs are unavailable, allow export (a ZIP containing the video, SRT, caption text and metadata JSON) and manual publishing, then record the published URL.
Do not fabricate social engagement metrics. Metrics are entered manually, or imported from an authorised API, and labelled with their source.

---

## PART 9 — SEO AND ORGANIC ACQUISITION

Build a genuine SEO infrastructure.

Required:
- Search-engine-friendly URLs (localised slugs).
- Editable page titles.
- Meta descriptions.
- Canonical URLs.
- XML sitemap (split by locale, auto-updated on publish).
- Robots.txt (staging environments are always `noindex`).
- Structured data where appropriate (Organization, Person, Course, Article, BreadcrumbList, FAQPage), validated in tests.
- Open Graph and Twitter card metadata (generated OG images).
- Course schema where eligible.
- Article schema.
- Breadcrumbs.
- Internal linking (related-content suggestions in the editor).
- Image alt text (required field).
- Fast page loading. Performance budget: LCP < 2.5 s on mid-range mobile over 4G, CLS < 0.1, INP < 200 ms. Run Lighthouse CI on key pages.
- Mobile optimisation.
- Search indexing controls (per-page noindex).
- **(added)** `hreflang` between FR and EN versions, and a localised 404 page.
- **(added)** RSS feed per locale for the blog.

Build a blog and resource centre. Create educational article templates (how-to, explainer, case study, checklist).

Potential topics:
1. What does an AI evaluator actually do?
2. How to evaluate an AI-generated answer.
3. How to detect hallucinations in AI responses.
4. AI-generated images: what verification can and cannot establish.
5. Skills needed for AI quality assurance roles.
6. How to build a website using AI coding assistants.
7. Why AI-generated code needs testing.
8. AI verification for journalists and media professionals.
9. **(added)** Using AI as an engineering student without academic misconduct.
10. **(added)** The landed cost of importing small packaging orders to West Africa: a worked example.

Produce French and English versions with proper localisation.
Do not automatically translate technical terms incorrectly. Maintain a bilingual glossary table, and use it in the editor and in the Marketing Studio.
Every factual claim in an article must have a cited source. Articles have a "last reviewed" date.

Create campaign landing pages for each programme (built from blocks in admin, not hardcoded).

Implement campaign tracking for:
- LinkedIn.
- Google.
- TikTok.
- YouTube.
- Pinterest.
- Email.
- WhatsApp (with UTM-tagged short links).

Add conversion events for registration, enrolment, payment, course completion and certificate issuance. Send them server-side to a first-party analytics store. Third-party pixels load only after consent.

---

## PART 10 — EMAIL AND AUTOMATION

Implement:
- Registration confirmation.
- Email verification.
- Password reset.
- Course enrolment confirmation.
- Lesson reminders.
- Assessment notifications (submitted, graded, appeal outcome).
- Certificate issuance email.
- Certificate verification notifications (optional, and learner-controlled).
- Abandoned checkout reminders, where consent and provider support allow.
- Workshop reminders (in the learner's timezone).
- Course completion messages.
- Feedback requests.
- **(added)** Credential expiry reminders (60 and 14 days before) and revocation notices.

Create bilingual email templates, sent in the learner's preferred language and editable in admin.
Respect consent and unsubscribe requirements. Transactional and marketing consent are stored separately, every marketing email has a one-click unsubscribe, and bounces and complaints are handled.
Do not send unsolicited marketing emails.
**(added)** WhatsApp notifications are optional. Use them only through an official WhatsApp Business API provider and only with explicit opt-in. Leave them disabled until credentials exist.

---

## PART 11 — PAYMENTS AND REVENUE

Build a flexible payment architecture: a `PaymentProvider` interface with adapters, enabled or disabled per country and currency in admin.

Investigate availability for Côte d'Ivoire:
- Wave.
- Orange Money.
- MTN Mobile Money.
- Moov Money.
- International card payments.
- Aggregators to check: CinetPay, Paystack, Flutterwave, PayDunya, Stripe (for international customers).

Do not assume that a payment provider supports Côte d'Ivoire or our business account.
Verify current integration and payout availability before implementation. Document what you checked (date and source) in DECISIONS.md. Providers you have not verified stay disabled, with the blocker listed in BLOCKERS.md.

Build:
- Free courses.
- Paid courses.
- Paid assessments (separate from course purchase).
- Bundles and cohort seats with capacity limits.
- Discount codes.
- Orders.
- Payment status (pending, paid, failed, refunded, partially refunded, disputed).
- Receipts and invoices, numbered sequentially, bilingual, PDF.
- Refund records.
- Transaction history.
- **(added)** Multi-currency prices (XOF, EUR and USD), set explicitly, not auto-converted.
- **(added)** Webhook handling: verify signatures, deduplicate with idempotent handlers, reconcile with a job that re-checks pending payments with the provider API, and replay webhooks from admin.

Never mark an order paid without a confirmed payment response or a properly audited administrator action (manual payment requires a reason and a reference, e.g. a mobile-money transaction ID).
Do not hardcode prices.
Test with each provider's sandbox. A provider integration is "working" only after a sandbox payment → webhook → order paid → enrolment flow passes end to end.

---

## PART 12 — DATABASE AND API ARCHITECTURE

Inspect the existing technology stack before making architecture decisions.
Preserve working infrastructure.
Do not rebuild everything unnecessarily.

Design a clean data model including:
- Users.
- Roles (and permissions).
- Profiles (locale, timezone, privacy settings).
- Courses.
- Course translations.
- Modules.
- Lessons (and lesson translations, lesson versions).
- Resources.
- Enrolments.
- Progress.
- Questions (question pools, question versions).
- Assessments (and assessment versions).
- Assessment attempts.
- Answers.
- Answer keys (isolated from the learner-facing schema).
- Grading rubrics (criteria, levels).
- Submissions.
- Grades (with grader, AI suggestion stored separately, appeal records).
- Credentials (credential definitions, issued credentials, signatures).
- Credential events (issued, viewed, verified, revoked, expired, reissued).
- Payments.
- Orders (order items, refunds, discount codes, redemptions).
- Blog articles (and translations).
- Marketing assets.
- Video projects (and render jobs).
- Campaigns (UTM links, conversion events).
- Consent records.
- Audit logs.
- **(added)** Claims Registry.
- **(added)** Research records (job postings) and competency framework versions.
- **(added)** Employer contact requests and suspicious-credential reports.
- **(added)** Live sessions and attendance.
- **(added)** Glossary terms.

Use proper relational constraints, indexes and access controls (consider row-level security for learner-owned data).
Provide documented API endpoints (OpenAPI spec generated from code, plus a `/docs/api` page available to admins).
Implement secure authentication and authorisation.
Protect secrets and API keys.
Use background jobs for tasks such as PDF generation, email delivery, video rendering, webhook processing and sitemap regeneration, with retries, backoff and a dead-letter view in admin.
Use idempotency where duplicate requests could issue duplicate credentials or charge customers twice.
**(added)** Operations:
- automated daily database backups, and a restore actually tested once, with the result documented;
- error monitoring (e.g. Sentry);
- uptime checks on the homepage and the verification endpoint;
- structured logs without personal data.

---

## PART 13 — TESTING AND ACCEPTANCE CRITERIA

I do not accept a visually complete interface with nonfunctional buttons.

Test the entire learner journey. A new learner must be able to:
1. Register.
2. Verify their email.
3. Browse training.
4. Enrol (free, and paid via sandbox).
5. Access lessons.
6. Complete exercises.
7. Take an assessment.
8. Receive a result.
9. Earn a credential when eligible.
10. Download a PDF.
11. Share a verification link (and add it to LinkedIn).
12. Have an employer verify the credential (anonymous, mobile viewport, by scanning the QR code from the generated PDF).

An administrator must be able to:
1. Create a course.
2. Add lessons.
3. Create an assessment.
4. Grade a submission.
5. Issue a credential.
6. Revoke a credential (and see the verification page change to "Revoked").
7. View analytics.

**(added) Negative tests that must pass:**
- A learner who failed cannot obtain a credential by any API call.
- A learner cannot read answer keys before or after submission unless policy allows it after grading.
- A duplicated or replayed payment webhook does not create two orders or two enrolments.
- Double-clicking "issue" does not create two credentials.
- A grader cannot issue or revoke credentials; an instructor cannot change payments.
- Private learner fields never appear on public pages or in their HTML or JSON payloads.
- A tampered credential record fails signature verification.

Test:
- Authentication.
- Permissions.
- Database integrity.
- PDF generation.
- QR codes (decode the generated QR in tests and assert the URL).
- Certificate verification.
- Payment callbacks.
- Email delivery (captured in a test mailbox).
- Mobile responsiveness.
- SEO metadata.
- Error handling.
- Security.
- **(added)** Accessibility (axe), performance (Lighthouse CI) and i18n completeness (no missing keys in FR or EN).

Add automated tests and run them in CI on every push.
Do not mark a feature complete without executing its tests. Paste the command and its summary output into PROGRESS.md.

**Definition of Done (per feature):** code merged, migrations applied, tests written and passing, FR and EN strings complete, accessible, permissions checked, audit events emitted where relevant, documented, and verified on the deployed environment.

---

## PART 14 — EXECUTION RULES

Work in phases. **End every phase with a release gate:** demo the phase on the deployed preview, run the full test suite, and update PROGRESS.md and GROUND_TRUTH.md.

- **PHASE 1:** Audit the existing codebase and infrastructure. Output `docs/AUDIT.md`.
- **PHASE 2:** Propose the architecture and implementation plan based on what actually exists. Output `docs/ARCHITECTURE.md`, with a data model diagram.
- **PHASE 3:** Build the public website and learning interface.
- **PHASE 4:** Implement authentication, course management and learner dashboards.
- **PHASE 5:** Implement the assessment and certification engine.
- **PHASE 6:** Implement the administrator dashboard.
- **PHASE 7:** Implement marketing, video production and SEO tools.
- **PHASE 8:** Implement payment integrations and automation.
- **PHASE 9:** Test everything, fix failures and deploy.

**Priority if time or budget runs short:** finish Phases 3–6 end to end for **one** programme (Programme 2, AI Output Evaluator Foundations) before broadening to all five. A thin, real, tested vertical slice beats a wide, fake one.

Do not wait for me to approve every small technical decision. Make sensible engineering decisions and document them.
**Do ask me before:** anything that costs money; anything published to a public URL or sent to real people; any change to the live harmonyverify.org site; and choosing the final brand name for the Personal Academy.

However, do not:
- Delete working infrastructure without justification.
- Replace real functionality with mock data.
- Invent API credentials.
- Claim a payment integration works without testing.
- Issue certificates without successful assessment.
- Invent accreditation.
- Invent employer partnerships.
- Expose learner information.
- Declare deployment successful without checking it.
- **(added)** Invent testimonials, learner counts, ratings or engagement metrics.
- **(added)** Publish draft content that hasn't been approved.
- **(added)** Commit secrets to the repository.

If an external service requires an API key, implement the integration interface and clearly identify the missing credential.
If a feature cannot be completed because of an external dependency, complete the parts that can be completed and document the exact blocker.

---

## LEGAL AND PRIVACY (added)
- Draft the privacy policy and terms for **Côte d'Ivoire Law No. 2013-450 on personal data protection** (the regulator is ARTCI) and for **EU GDPR**, since European learners are in scope. Include data categories, purposes, legal bases, retention (credential issuance records are kept for verification), learner rights, international transfers and a contact address.
- Mark the legal pages `[DRAFT — LEGAL REVIEW REQUIRED]` until a qualified person reviews them.
- The cookie/consent banner refuses non-essential cookies by default.
- Set minimum age and parental-consent rules for learners under 18 (configurable; default minimum age 16).

---

## FINAL DELIVERABLE
I expect:
1. A working deployed website.
2. A functioning backend.
3. A proper database.
4. A working course management system.
5. A functioning assessment engine.
6. Automated and manually graded assessment workflows.
7. A real certificate-generation system.
8. Public certificate verification.
9. Learner and administrator dashboards.
10. A bilingual content system.
11. A functional SEO foundation.
12. A marketing content studio.
13. A working video production workflow or clearly identified provider integration.
14. Automated tests and a final technical audit.
15. Complete deployment and administrator documentation.
16. **(added)** `docs/ADMIN_GUIDE.md` in French and English, with screenshots. It covers how to create a course, grade, issue, revoke, refund and handle an appeal.
17. **(added)** `docs/RUNBOOK.md`: deploy, roll back, restore a backup, rotate the signing key, and respond to a leaked credential or a payment incident.

At the end, provide a feature-by-feature status report as a table with these columns: **Feature · Status · Evidence (test name / command / URL) · Missing dependency · Notes**.

Statuses:
- Fully implemented and tested.
- Implemented but awaiting external credentials.
- Partially implemented.
- Not implemented.
- Known risks.

Every "fully implemented and tested" row must cite the test that proves it.

START BY INSPECTING THE EXISTING REPOSITORY.
Then actually build the application. Do not return another business strategy document instead of working software.
