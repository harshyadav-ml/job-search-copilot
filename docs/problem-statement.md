# Problem Statement: Unified Job Search & Outreach Pipeline

> Working name: **Job Search Copilot** (placeholder; rename freely)
> Unifies: `job-agent` (discovery) · `resume-shapeshifter` (tailoring) · `Cold-Email-Parser` / "The Closer" (outreach)
> Date: 2026-10-26

---

## 1. Context

A serious job seeker runs the same three-stage loop for every opportunity:

1. **Find** relevant roles across fragmented job boards.
2. **Tailor** a resume so it honestly reflects fit for that specific role.
3. **Reach out** to a real person at the company with a short, personalized message.

Today each stage is handled by a separate tool, or by hand. This repository set already contains one working prototype for each stage:

| Stage | Project | What it does today | Output |
|---|---|---|---|
| Discover | `job-agent` | Scrapes Naukri (undetected-chromedriver + BeautifulSoup), RemoteOK (public API) and Wellfound (Firecrawl); normalizes and deduplicates into a unified `Job` schema; parses natural-language queries into search URLs | Timestamped CSV in `data/` |
| Tailor | `resume-shapeshifter` | Parses a resume and a JD with Groq (Llama 3.3 70B) + Zod, scores match 0-100, rewrites bullets with confidence and risk flags, runs gap analysis, exports tailored and side-by-side PDFs | `TailoringRun` (SQLite via Prisma) + PDFs |
| Outreach | `Cold-Email-Parser` ("The Closer") | Generates a short personalized cold email (template or LLM), requires human preview, sends or drafts via SMTP / Gmail API, enforces send caps and opt-outs, logs every action | `outreach_log.csv` + Gmail Sent/Drafts |

Each prototype works in isolation. None of them hands off to the next.

---

## 2. The Overarching Problem

**Job seeking is a pipeline problem, but job seekers are given point tools.** The output of one stage is the input of the next, yet the data is re-entered by hand, context is lost between stages, and the quality guardrails built into each tool do not carry across.

Concretely, a candidate today must:

- Monitor Naukri, RemoteOK, Wellfound and others separately, then manually copy promising listings out.
- Copy each job description into a resume tool, re-paste their resume, and review the rewrite.
- Separately work out whom to contact at the company, retype the role, company and a personalization hook into an email tool, and send it.
- Track by hand which jobs were found, which resumes were tailored, which emails were sent, and who asked not to be contacted.

The result is one of two failure modes:

- **High effort, low volume.** Doing all three stages well takes so long that the candidate applies to only a handful of roles.
- **High volume, low quality.** Shortcuts produce generic resumes and templated emails that get ignored, flagged as spam, or damage the sender's reputation.

The core problem this project solves:

> *How can a job seeker move from "a job exists somewhere on the internet" to "a truthful, tailored resume and a thoughtful, human-reviewed outreach email have been delivered to the right person", quickly, with one workflow, one data model, and one audit trail, without becoming a spam bot or fabricating experience?*

---

## 3. Why the Three Prototypes Do Not Yet Solve It

Analysis of the three codebases shows specific integration gaps.

### 3.1 No shared data model

- `job-agent` emits `Job` (`title`, `company`, `location`, `description`, `salary`, `url`, `posted_date`, `job_type`, `source`, `scraped_at`).
- `resume-shapeshifter` expects raw `jdRaw` text and a pasted resume, and produces `JobDescriptionProfile` / `TailoringRun`.
- The Closer expects a contact record (`recipient_email`, `company`, `role`, `candidate_name`, `candidate_background`, `personalization_note`, ...).

There is no mapping between these. A scraped `Job.description` is never fed to the tailoring engine, and the tailoring output (matched keywords, strengths, gaps) never informs the email's personalization hook or "fit" statement.

### 3.2 Mismatched stacks and runtimes

| Concern | job-agent | resume-shapeshifter | The Closer |
|---|---|---|---|
| Language | Python | TypeScript (Next.js) | Python (FastAPI) + Next.js UI |
| Storage | CSV files | SQLite (Prisma) | JSON + CSV + `token.json` |
| LLM | none (rule-based) | Groq, Zod-validated JSON | Groq, optional |
| State | stateless batch | per-run DB records | stateful globals + local files |

The Closer's backend depends on a persistent filesystem and in-memory globals, so it cannot run on serverless platforms without refactoring. `resume-shapeshifter` has a 5-7 call LLM orchestration that strains serverless timeouts. `job-agent` needs a real Chrome binary for Naukri. A unified system has to reconcile these runtime constraints.

### 3.3 The "last mile" contact is missing

Job boards give a listing URL, not a recipient. The Closer requires `recipient_email`. Nothing in the current chain finds or accepts a legitimate contact for a discovered job. This must be solved without scraping private individuals' personal data, and is a hard design constraint (see Section 6).

### 3.4 Guardrails are siloed

- Resume Shapeshifter enforces **truthfulness** (no invented employers, metrics or skills; confidence and risk flags; a review gate before export).
- The Closer enforces **outreach safety** (human preview, `DRY_RUN`, send caps, opt-out list, duplicate detection, no fabricated referrals).
- `job-agent` has **source hygiene** concerns (robots.txt, rate limiting, attribution requirements such as RemoteOK's link-back terms).

A unified pipeline must apply these as end-to-end invariants. For example, an email must never claim a skill that the tailoring step flagged as an unsupported gap.

### 3.5 Deliverability and reputation are a pipeline-level risk

The spam diagnosis for The Closer showed that emails sent via the Gmail API landed in spam because of missing headers, OAuth/`From` mismatch, repeated template structure, bare URLs, no warm-up and no throttling. Automating discovery and tailoring upstream increases the temptation to scale sending. Without pipeline-level rate control, upstream automation worsens this problem.

### 3.6 Fragmented audit trail

Three separate records exist (job CSVs, tailoring runs in SQLite, `outreach_log.csv`) with no common identifier. The user cannot answer simple questions such as "Which jobs did I tailor for but never contact?" or "What resume version went with the email I sent to Acme AI?"

---

## 4. Target User

**Primary:** an individual job seeker (students, early-career and mid-career professionals, with an initial focus on India-based and remote tech roles, matching the supported job sources) who wants to apply to a *moderate* number of well-matched roles with high personalization.

**Secondary:** career coaches, bootcamp placement teams and university career centers running this for cohorts, which implies multi-profile support later.

**User story:**

> As a job seeker, I want to describe the role I want once, review a ranked shortlist of real openings, get an honest tailored resume and a short personalized outreach email for the ones I choose, approve each send myself, and see everything I did in one place, so that I can reach many good opportunities without sending anything generic, false, or spammy.

---

## 5. Proposed Solution (End-to-End Workflow)

```text
Natural-language query
        ↓
[1] DISCOVER   — multi-source scrape/API → normalize → dedupe → Job records
        ↓
[2] MATCH      — score each Job against the candidate profile; shortlist
        ↓
[3] TAILOR     — JD parsing, resume rewrite, gap analysis, before/after score, PDFs
        ↓                       (human review gate: accept / revert changes)
[4] COMPOSE    — outreach email grounded in tailoring output + job facts
        ↓                       (human review gate: preview, edit, approve)
[5] DELIVER    — draft or send (dry-run by default, caps, throttling, opt-out check)
        ↓
[6] TRACK      — one audit trail per job: found → tailored → drafted/sent → replied/opted out
```

### Stage responsibilities and handoffs

| Stage | Reuses | Consumes | Produces |
|---|---|---|---|
| 1. Discover | `job-agent` scrapers, query parser, dedup | Query string | `Job[]` with stable `job_id` |
| 2. Match | `resume-shapeshifter` scoring (and Phase 9 embedding matching from `job-agent` roadmap) | `Job`, candidate resume profile | Ranked shortlist with explainable scores |
| 3. Tailor | `resume-shapeshifter` pipeline | `Job.description`, resume | `TailoringRun`, tailored PDF, comparison PDF, confirmed bullets |
| 4. Compose | The Closer generator (template + LLM) | `Job`, `TailoringRun` (strengths, confirmed claims), contact | Subject, body, validation result |
| 5. Deliver | The Closer sender, logger, opt-out | Approved email | Sent/drafted status, message or draft ID |
| 6. Track | Unified log | Events from all stages | Single timeline keyed by `job_id` |

### Core design ideas

1. **One canonical record per opportunity.** A `job_id` created at discovery follows the job through tailoring, composition and delivery.
2. **Evidence-grounded outreach.** The email's "fit" and "personalization" content may only draw from (a) facts on the job listing and (b) resume claims the user accepted in the review gate. This links Shapeshifter's truthfulness model to The Closer's no-fake-claims rule.
3. **Two mandatory human gates**, one for resume changes and one for each email, with the safe default (`DRY_RUN=true`) retained.
4. **Pipeline-level volume control.** Daily and per-session send caps, randomized send delays, duplicate and opt-out checks apply across the whole pipeline, not per tool.
5. **Honest contact sourcing.** The user supplies or confirms the recipient (a recruiter or hiring-manager address from the listing or the user's own research). The system never guesses or scrapes private individuals' emails.

---

## 6. Constraints and Non-Goals

### Hard constraints

- **Truthfulness:** never fabricate employers, titles, dates, degrees, certifications, technologies, metrics, referrals or relationships, in resumes or emails.
- **Human in the loop:** no email is sent without explicit per-email approval. No resume change is exported without review.
- **Safe by default:** dry-run on, low send caps, credentials only via environment variables, no secrets in the repository.
- **Honest identity:** emails are sent from the user's own account under their own name.
- **Respect opt-outs:** anyone who asks not to be contacted is suppressed permanently.
- **Source compliance:** respect each source's terms and rate limits (for example RemoteOK's attribution and link-back requirement, Naukri's robots.txt and anti-bot constraints, Firecrawl quotas).
- **Privacy:** resume and job text are not logged in raw form; only metadata.

### Non-goals

- Automatic mass applications or bulk emailing.
- Scraping personal contact data or guessing email addresses.
- Guaranteeing ATS ranking, interviews or replies.
- Replacing career advice.
- Evading platform security beyond what is already permitted for the user's own personal-use browsing.

---

## 7. Technical Challenges the Unified System Must Resolve

| Challenge | Why it matters | Direction |
|---|---|---|
| Language/runtime split (Python scrapers and mailer vs TypeScript tailoring) | Two runtimes, two deployments | Treat as services behind a thin API contract (Next.js frontend + Python backend), or port one side; decide explicitly |
| Shared schema | Handoffs break without it | Define a single `Opportunity` contract (JSON Schema / Zod + Pydantic) covering Job → TailoringRun → OutreachRecord |
| Persistence | CSV, SQLite and local files cannot share a timeline | One database (SQLite locally, PostgreSQL in production) keyed by `job_id`; CSV remains an export format |
| Hosting | Stateful FastAPI, headful Chrome and 60s LLM orchestration fit poorly on serverless | Frontend on Vercel; backend on a persistent host (Render/Railway/VPS); scraping isolated in a worker; long runs via background jobs or streaming |
| Naukri anti-bot scraping | Requires a local Chrome and is fragile | Run as a local or worker job; keep API/Firecrawl sources as the cloud-friendly paths |
| LLM cost and rate limits | Groq free tier is 30 RPM; shortlist x bullets x emails multiplies calls | Match and shortlist before tailoring; stagger and batch; cache JD parses; fall back to templates |
| Email deliverability | Spam placement ruins the final stage | Proper headers (`Reply-To`, `List-Unsubscribe`), verified OAuth/`From` alignment, varied structure, minimal links, warm-up, throttling |
| Gmail OAuth in "Testing" status | Tokens expire after about 7 days | Document the publish flow, or use SMTP app passwords for local use |
| Consistency between tailored resume and email | Email must not overstate what the resume supports | Email generator reads only confirmed `TailoringRun` data |

---

## 8. Success Criteria

The unified pipeline is successful when a user can, from one interface:

1. Enter a natural-language query (for example "machine learning intern roles in Bangalore") and receive a deduplicated, ranked shortlist drawn from at least three sources.
2. Select a job and generate a tailored resume with before/after match scores, gap analysis and a comparison PDF, with no job description copy-pasting.
3. Review and accept or revert each rewritten bullet, with risk flags visible.
4. Generate a personalized outreach email (under 150 words) whose claims all trace to the job listing or accepted resume content.
5. Preview, edit and approve the email, then save it as a draft or send it, subject to dry-run, caps, duplicate and opt-out checks.
6. See one timeline per job (discovered, matched, tailored, drafted or sent, replied or opted out) and export it as CSV.

### Measurable targets

- Time from query to first approved outreach email for a chosen job: under 10 minutes including review.
- Zero emails sent without explicit approval (verified by log audit).
- Zero emails containing claims flagged as unsupported by the tailoring step.
- At least 90% of sent emails reach Inbox, not Spam, in the sender's own tests (warmed-up account).
- 100% of actions recorded in the unified audit trail.

---

## 9. Scope Phasing

| Phase | Scope |
|---|---|
| **P0: Contract** | Define the shared `Opportunity` schema and the `job_id` convention; choose runtime architecture and storage |
| **P1: Discover → Tailor** | Feed `Job.description` directly into the Shapeshifter pipeline; persist link between Job and TailoringRun |
| **P2: Tailor → Compose** | Closer generator consumes confirmed TailoringRun data; email claim validation |
| **P3: Deliver + Track** | Unified send, cap and opt-out logic; single audit timeline; deliverability fixes |
| **P4: Match & Shortlist** | Embedding or LLM-based ranking of discovered jobs against the candidate profile |
| **P5: Polish** | Unified UI (shortlist → tailor → review → send), follow-up generator, reply tracking, multi-profile support |

---

## 10. One-Line Description

A single human-reviewed pipeline that finds real job openings, tailors a truthful resume for each one, and drafts and sends a personalized outreach email, with one data model, one set of safety guardrails and one audit trail from "job found" to "email sent".
