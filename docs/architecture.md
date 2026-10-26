# Architecture: Unified Job Search & Outreach Pipeline

> Working name: **Job Search Copilot**
> Implements: `problem-statement.md`
> Composes: `job-agent` → `resume-shapeshifter` → `Cold-Email-Parser` ("The Closer")
> Version: 1.0 · 2026-10-26

---

## 1. Design Goals

| # | Goal | Consequence for the design |
|---|---|---|
| G1 | One canonical record per opportunity | A `job_id` is minted at discovery and is the foreign key everywhere |
| G2 | Reuse the three existing codebases with minimal rewrite | Each prototype becomes a service behind an HTTP + JSON contract |
| G3 | Truthfulness carries end to end | Tailoring emits an **evidence ledger**; outreach may only cite from it |
| G4 | Humans approve every irreversible action | Two review gates (resume, email); `DRY_RUN=true` default |
| G5 | Volume is controlled at pipeline level | Send caps, throttling, opt-out and dedupe live in one place (Outreach) but are fed by pipeline state |
| G6 | Fit the runtime constraints of each service | Persistent host for stateful/headful work; serverless only for the UI |
| G7 | One audit timeline | Append-only `events` table, exportable to CSV |

---

## 2. System Context

```mermaid
flowchart LR
    U["Job Seeker"] --> WEB["Web UI + Gateway\n(Next.js)"]

    subgraph SVC["Microservices"]
        D["① Discovery Service\n(Python, from job-agent)"]
        T["② Tailoring Service\n(TypeScript, from resume-shapeshifter)"]
        O["③ Outreach Service\n(Python/FastAPI, from The Closer)"]
    end

    WEB -->|REST + JSON| D
    WEB -->|REST + JSON| T
    WEB -->|REST + JSON| O

    D --> NK["Naukri\n(undetected-chromedriver)"]
    D --> RO["RemoteOK API"]
    D --> WF["Wellfound\n(Firecrawl)"]
    T --> GQ["Groq\n(Llama 3.3 70B)"]
    O --> GQ
    O --> GM["Gmail API / SMTP"]

    D & T & O --> DB[("PostgreSQL\n(SQLite in dev)")]
```

The browser only ever talks to the **Gateway**. The Gateway orchestrates the three services, owns the user-facing state machine, and is the only component that moves data from one service to the next. Services never call each other directly, so each can be tested and deployed alone.

---

## 3. Deployment Topology

| Component | Runtime | Host | Why |
|---|---|---|---|
| Web UI + Gateway | Next.js 16 (App Router) | Vercel | Stateless, static assets + thin API routes |
| Discovery Service | Python 3.11 + FastAPI + worker | Persistent host (Render/Railway/VPS) or the user's machine | Naukri needs a real Chrome binary; scraping is slow and bursty |
| Tailoring Service | Node 20 (Next.js API routes or standalone Fastify) | Vercel Pro (`maxDuration=60`) or same persistent host | 5-7 sequential LLM calls; stateless apart from DB |
| Outreach Service | Python 3.11 + FastAPI | Persistent host | Stateful (OAuth `token.json`, send counters, opt-out list) |
| Database | PostgreSQL (Neon/Supabase); SQLite locally | Managed | Shared timeline; each service owns its tables |
| Secrets | Env vars per service | Host secret store | Never in repo |

Long-running work (discovery, tailoring) is **asynchronous**: the service returns `202 Accepted` with a `task_id`; the Gateway polls or subscribes to SSE. This removes serverless-timeout risk from the UI path.

---

## 4. Module Responsibilities

### 4.1 Web UI + Gateway (`apps/web`)

| Module | Responsibility |
|---|---|
| `app/search` | Query box → shortlist table (score, source, posted date) |
| `app/job/[jobId]` | Single-job workspace: JD, tailoring review, email composer, status timeline |
| `app/timeline` | Unified audit view and CSV export |
| `app/api/pipeline/*` | Gateway routes: validate input, call services, persist stage transitions |
| `lib/contracts/` | Zod schemas (source of truth) generated into JSON Schema for Python Pydantic models |
| `lib/orchestrator.ts` | Stage state machine (Section 7), retries, idempotency keys |
| `components/ReviewGate.tsx` | Resume accept/revert (reused from Shapeshifter) |
| `components/EmailPreview.tsx` | Preview, edit, approve, `send / draft / skip` |

The Gateway holds no business logic about scraping, scoring or sending. It only sequences calls and enforces that gates were passed.

### 4.2 Discovery Service (`services/discovery`, from `job-agent`)

| Module | Responsibility |
|---|---|
| `processors/query_parser.py` | NL query → `{role, role_aliases[], location, urls{naukri, wellfound}}` |
| `scrapers/remoteok.py` | `GET https://remoteok.com/api`, client-side filter, attribution kept |
| `scrapers/naukri.py` | undetected-chromedriver + BeautifulSoup with fallback selectors |
| `scrapers/wellfound.py` | Firecrawl API → structured Markdown/HTML → parse |
| `processors/normalize.py` | Map every source to the `Job` model; ISO dates; salary strings |
| `processors/dedupe.py` | Cross-platform dedupe; mint stable `job_id` |
| `writers/csv_writer.py` | Kept as an **export** path: `data/jobs_{role}_{loc}_{ts}.csv` |
| `api.py` | `POST /v1/searches`, `GET /v1/searches/{id}`, `GET /v1/jobs/{job_id}` |

Owns tables: `searches`, `jobs`.

### 4.3 Tailoring Service (`services/tailoring`, from `resume-shapeshifter`)

| Module | Responsibility |
|---|---|
| `lib/groq.ts` | Groq client, `json_object` mode, 429 backoff, Zod retry with error injection |
| `prompts/*` | `jd-extraction`, `resume-parser`, `match-scoring`, `bullet-rewriter`, `gap-analysis` |
| `lib/schemas.ts` | Zod schemas (`ResumeProfile`, `JobDescriptionProfile`, `MatchScore`, `TailoredResume`, `ResumeGap`) |
| `routes/match` | **New:** cheap pre-score for shortlisting (no rewriting) |
| `routes/tailor-run` | Full pipeline: parse → score → rewrite → gaps → rescore |
| `lib/evidence.ts` | **New:** builds the evidence ledger from accepted bullets and resume facts |
| `lib/pdf.ts` + `components/pdf/*` | Tailored resume PDF and comparison PDF |
| `lib/heuristics.ts` | Unsupported-claim detection (fabricated `%`, `$`, new technologies, new proper nouns) |

Owns tables: `candidate_profiles`, `tailoring_runs`, `bullet_decisions`.

### 4.4 Outreach Service (`services/outreach`, from The Closer)

| Module | Responsibility |
|---|---|
| `generation/template.py` | Deterministic templates with **structural variation** (not just word swaps) |
| `generation/llm.py` | Groq-based writer constrained to the evidence ledger |
| `generation/validate.py` | Word count ≤ 150, single CTA, banned phrases, **claim-vs-ledger check** |
| `delivery/gmail.py` | Gmail API draft/send, sender-alignment check, headers (`Reply-To`, `List-Unsubscribe`, `X-Mailer`) |
| `delivery/smtp.py` | SMTP fallback with App Password |
| `guards/limits.py` | Daily + per-session cap, randomized 3-8 s delay between sends |
| `guards/optout.py` | `optout_list` lookups; blocks compose and send |
| `guards/dedupe.py` | One outreach per `(recipient_email)` per cooling-off window |
| `audit/logger.py` | Writes `outreach_attempts` and emits `events` |
| `api.py` | `POST /v1/emails/compose`, `POST /v1/emails/{id}/dispatch`, `GET /v1/optouts` |

Owns tables: `outreach_drafts`, `outreach_attempts`, `optouts`.

---

## 5. Canonical Identifiers and Conventions

```text
job_id      = "job_" + first 16 hex of sha256( normalized_url )            # stable across rescrapes
run_id      = "run_" + cuid                                                # tailoring run
draft_id    = "drf_" + cuid                                                # outreach draft
event_id    = uuid v7                                                      # audit event
profile_id  = "prof_" + cuid                                               # candidate profile
```

`normalized_url` = lowercase scheme/host, tracking query params removed, trailing slash stripped. If a listing has no canonical URL, fall back to `sha256(lower(company)|lower(title)|source)`.

Every cross-service payload carries:

```json
{ "schema_version": "1.0", "request_id": "req_01J...", "idempotency_key": "job_a1b2c3d4e5f60718:tailor:1" }
```

Timestamps are ISO 8601 UTC. Enumerations are lowercase strings. Unknown enum values are rejected, not coerced.

---

## 6. Data Flow: Exact JSON Contracts

Pipeline overview:

```mermaid
sequenceDiagram
    actor User
    participant GW as Gateway
    participant D as Discovery
    participant T as Tailoring
    participant O as Outreach
    participant DB as Database

    User->>GW: query
    GW->>D: ① POST /v1/searches
    D-->>GW: 202 {task_id}
    D->>DB: jobs[]
    GW->>D: GET /v1/searches/{id}
    D-->>GW: Job[]
    GW->>T: ② POST /v1/match (batch, shortlist)
    T-->>GW: match scores
    User->>GW: select job
    GW->>T: ③ POST /v1/tailor-runs
    T-->>GW: TailoringRun
    User->>GW: ④ review gate (accept/revert)
    GW->>T: POST /v1/tailor-runs/{id}/decisions
    T-->>GW: EvidenceLedger
    GW->>O: ⑤ POST /v1/emails/compose
    O-->>GW: Draft + validation
    User->>GW: ⑥ approve email
    GW->>O: POST /v1/emails/{id}/dispatch
    O-->>GW: DispatchResult
    GW->>DB: events (every step)
```

### 6.1 Contract ① — Search request (Gateway → Discovery)

`POST /v1/searches`

```json
{
  "schema_version": "1.0",
  "request_id": "req_01JB8Q2X0A",
  "query": "find machine learning intern roles in bangalore",
  "sources": ["naukri", "remoteok", "wellfound"],
  "limit_per_source": 25,
  "max_age_days": 14
}
```

Response `202 Accepted`:

```json
{
  "search_id": "srch_01JB8Q2X7K",
  "status": "queued",
  "parsed_query": {
    "role": "machine learning intern",
    "role_aliases": ["ml intern", "machine learning engineer intern"],
    "location": "bangalore",
    "urls": {
      "naukri": "https://www.naukri.com/machine-learning-intern-jobs-in-bangalore",
      "wellfound": "https://wellfound.com/role/l/machine-learning-intern/bangalore"
    }
  }
}
```

`GET /v1/searches/{search_id}` when complete:

```json
{
  "search_id": "srch_01JB8Q2X7K",
  "status": "completed",
  "source_status": {
    "naukri":    { "status": "ok",       "count": 21, "error": null },
    "remoteok":  { "status": "ok",       "count": 9,  "error": null },
    "wellfound": { "status": "degraded", "count": 0,  "error": "firecrawl_quota_exceeded" }
  },
  "jobs": [ /* Job[] — see 6.2 */ ],
  "attribution": [
    { "source": "remoteok", "text": "Jobs via Remote OK", "url": "https://remoteok.com" }
  ],
  "export_csv": "data/jobs_machine-learning-intern_bangalore_20261026_111500.csv"
}
```

A degraded source never fails the whole search; it is reported per source. `attribution` is mandatory and must be rendered by the UI (RemoteOK terms).

### 6.2 Contract ② — `Job` (Discovery → everything)

This is the canonical opportunity record. It extends the `job-agent` model with identifiers and provenance.

```json
{
  "job_id": "job_a1b2c3d4e5f60718",
  "search_id": "srch_01JB8Q2X7K",
  "title": "Machine Learning Intern",
  "company": "Acme AI",
  "location": "Bangalore",
  "description": "Plain-text JD, HTML stripped, bullet glyphs normalized...",
  "description_html_removed": true,
  "salary": "Not specified",
  "url": "https://www.naukri.com/job-listings-machine-learning-intern-acme-ai-bangalore-0-to-1-years-123456",
  "apply_url": "https://acmeai.com/careers/ml-intern",
  "posted_date": "2026-10-22",
  "job_type": "internship",
  "tags": ["python", "pytorch", "nlp"],
  "source": "naukri",
  "also_found_on": ["wellfound"],
  "scraped_at": "2026-10-26T05:45:12Z",
  "listing_contacts": [
    { "kind": "email", "value": "careers@acmeai.com", "origin": "listing_text" }
  ]
}
```

Rules:

- `job_type` ∈ `full-time | internship | contract | part-time | unknown`.
- `listing_contacts` contains **only** contacts that appear verbatim on the listing page. Never inferred or guessed. It may be an empty array, and that is the common case.
- `description` is the exact text passed to the Tailoring Service as `jdRaw`.

### 6.3 Contract ③ — Candidate profile (Gateway-owned, stored by Tailoring)

Created once, reused for every job.

```json
{
  "profile_id": "prof_ck9x2a",
  "candidate": {
    "name": "Alex Chen",
    "email": "alex@gmail.com",
    "portfolio_url": "https://github.com/alexchen",
    "linkedin_url": null
  },
  "resume_raw": "ALEX CHEN\nPython developer...",
  "resume_format": "text",
  "resume_profile": { /* ResumeProfile, parsed once and cached */ },
  "target_roles": ["machine learning intern", "backend intern"],
  "target_locations": ["bangalore", "remote"]
}
```

`resume_profile` follows the existing `ResumeProfile` interface (contact, summary, skills, experience, projects, education, certifications).

### 6.4 Contract ④ — Shortlist pre-score (Gateway → Tailoring)

A cheap call (one LLM call per job, or embedding similarity) so full tailoring runs only on chosen jobs. This addresses the Groq 30 RPM limit.

`POST /v1/match`

```json
{
  "schema_version": "1.0",
  "profile_id": "prof_ck9x2a",
  "jobs": [
    { "job_id": "job_a1b2c3d4e5f60718", "title": "Machine Learning Intern", "company": "Acme AI", "description": "..." },
    { "job_id": "job_77aa10c2be9d4455", "title": "Backend Intern", "company": "StartupXYZ", "description": "..." }
  ]
}
```

Response:

```json
{
  "results": [
    {
      "job_id": "job_a1b2c3d4e5f60718",
      "match_score": 71,
      "score_range": [61, 81],
      "top_matches": ["python", "nlp"],
      "top_gaps": ["pytorch"],
      "explanation": "Strong Python and NLP overlap; PyTorch not evidenced in resume."
    }
  ],
  "failed": [
    { "job_id": "job_77aa10c2be9d4455", "error": "llm_rate_limited" }
  ]
}
```

`score_range` is always `score ± 10`, consistent with the Shapeshifter decision to avoid false precision in the UI.

### 6.5 Contract ⑤ — Tailor run (Gateway → Tailoring)

`POST /v1/tailor-runs`

```json
{
  "schema_version": "1.0",
  "idempotency_key": "job_a1b2c3d4e5f60718:tailor:1",
  "profile_id": "prof_ck9x2a",
  "job": {
    "job_id": "job_a1b2c3d4e5f60718",
    "title": "Machine Learning Intern",
    "company": "Acme AI",
    "description": "Plain-text JD..."
  }
}
```

Response `202`: `{ "task_id": "task_01JB...", "run_id": "run_ck9y1b", "status": "running" }`

`GET /v1/tailor-runs/{run_id}` when complete (extends `TailoringRun` with `job_id`, `profile_id`, `status`, and `steps`):

```json
{
  "run_id": "run_ck9y1b",
  "job_id": "job_a1b2c3d4e5f60718",
  "profile_id": "prof_ck9x2a",
  "status": "success",
  "steps": {
    "parse_resume": "cached",
    "parse_jd": "ok",
    "score_original": "ok",
    "rewrite_bullets": "ok",
    "gap_analysis": "ok",
    "score_tailored": "ok"
  },
  "jdProfile": {
    "jobTitle": "Machine Learning Intern",
    "company": "Acme AI",
    "requiredSkills": ["Python", "PyTorch", "NLP"],
    "preferredSkills": ["Docker"],
    "responsibilities": ["Train and evaluate NLP models"],
    "qualifications": ["Pursuing a degree in CS or related field"],
    "tools": ["PyTorch", "Docker"],
    "keywords": ["NLP", "model evaluation"],
    "seniorityLevel": "intern",
    "domainSignals": ["machine learning"],
    "softSkills": ["communication"]
  },
  "originalScore": {
    "overallScore": 58,
    "skillCoverageScore": 55,
    "responsibilityAlignmentScore": 60,
    "keywordScore": 52,
    "seniorityScore": 90,
    "criticalMissingRequirements": ["PyTorch"],
    "explanation": "Good Python base, limited ML framework evidence."
  },
  "tailoredResume": {
    "tailoredSummary": "Python developer with hands-on NLP project experience...",
    "tailoredSkills": ["Python", "NLP", "scikit-learn", "Docker"],
    "tailoredExperience": [
      {
        "company": "Freelance",
        "title": "Automation Developer",
        "bullets": [
          {
            "bullet_id": "b_0001",
            "original": "Built Python scripts to automate report generation.",
            "tailored": "Built Python automation pipelines that generate reports from raw data.",
            "changeReason": "Aligns 'pipelines' and 'data' with JD language.",
            "keywordsAddressed": ["Python", "data"],
            "confidence": "high",
            "riskFlag": ""
          },
          {
            "bullet_id": "b_0002",
            "original": "Worked on a text classifier for support tickets.",
            "tailored": "Developed an NLP text classifier for support tickets.",
            "changeReason": "Names NLP explicitly; original describes a text classifier.",
            "keywordsAddressed": ["NLP"],
            "confidence": "medium",
            "riskFlag": "verify-nlp-framing"
          }
        ]
      }
    ]
  },
  "tailoredScore": { "overallScore": 74, "skillCoverageScore": 70, "responsibilityAlignmentScore": 76, "keywordScore": 78, "seniorityScore": 90, "criticalMissingRequirements": ["PyTorch"], "explanation": "..." },
  "gaps": [
    {
      "name": "PyTorch",
      "importance": "high",
      "jdEvidence": "Required: hands-on PyTorch experience",
      "resumeEvidence": "",
      "suggestedAction": "Add only if you have used it; otherwise mention willingness to learn in interview.",
      "canSafelyAdd": false
    }
  ],
  "artifacts": {
    "tailored_pdf_url": null,
    "comparison_pdf_url": null
  }
}
```

PDFs are generated **after** the review gate so they reflect confirmed bullets. Hence `null` here.

### 6.6 Contract ⑥ — Review gate decisions (Gateway → Tailoring)

`POST /v1/tailor-runs/{run_id}/decisions`

```json
{
  "schema_version": "1.0",
  "decisions": [
    { "bullet_id": "b_0001", "action": "accept" },
    { "bullet_id": "b_0002", "action": "edit", "final_text": "Developed a text classifier (NLP) for support tickets." }
  ],
  "acknowledged_risk_flags": ["verify-nlp-framing"],
  "acknowledged_at": "2026-10-26T06:10:44Z"
}
```

`action` ∈ `accept | revert | edit`. The service rejects the request (`409 review_incomplete`) if any bullet with a non-empty `riskFlag` is missing a decision or is absent from `acknowledged_risk_flags`.

Response, containing the **Evidence Ledger** (the key handoff to Outreach):

```json
{
  "run_id": "run_ck9y1b",
  "job_id": "job_a1b2c3d4e5f60718",
  "review_status": "complete",
  "evidence_ledger": {
    "ledger_version": "1.0",
    "candidate_name": "Alex Chen",
    "approved_claims": [
      {
        "claim_id": "c_01",
        "text": "Built Python automation pipelines that generate reports from raw data.",
        "source": "bullet:b_0001",
        "skills": ["Python", "automation"],
        "origin": "resume_accepted"
      },
      {
        "claim_id": "c_02",
        "text": "Developed a text classifier (NLP) for support tickets.",
        "source": "bullet:b_0002",
        "skills": ["NLP", "text classification"],
        "origin": "user_edited"
      }
    ],
    "approved_skills": ["Python", "NLP", "automation", "Docker"],
    "forbidden_claims": [
      { "term": "PyTorch", "reason": "gap_cannot_safely_add" }
    ],
    "match_summary": {
      "tailored_score": 74,
      "top_matches": ["Python", "NLP"],
      "top_gaps": ["PyTorch"]
    }
  },
  "artifacts": {
    "tailored_pdf_url": "/v1/tailor-runs/run_ck9y1b/files/tailored.pdf",
    "comparison_pdf_url": "/v1/tailor-runs/run_ck9y1b/files/comparison.pdf"
  }
}
```

The ledger is the only thing about the candidate that Outreach is allowed to rely on. `forbidden_claims` is derived from gaps where `canSafelyAdd=false` and from any reverted bullet's added terms.

### 6.7 Contract ⑦ — Compose email (Gateway → Outreach)

`POST /v1/emails/compose`

```json
{
  "schema_version": "1.0",
  "idempotency_key": "job_a1b2c3d4e5f60718:compose:1",
  "job": {
    "job_id": "job_a1b2c3d4e5f60718",
    "title": "Machine Learning Intern",
    "company": "Acme AI",
    "url": "https://acmeai.com/careers/ml-intern",
    "description_excerpt": "Acme AI is building workflow automation for support teams..."
  },
  "recipient": {
    "email": "careers@acmeai.com",
    "name": null,
    "origin": "listing_text"
  },
  "sender": {
    "name": "Alex Chen",
    "email": "alex@gmail.com",
    "portfolio_url": "https://github.com/alexchen"
  },
  "evidence_ledger": { /* exactly the object from 6.6 */ },
  "personalization_note": "Acme AI recently launched an AI workflow automation product",
  "options": {
    "mode": "llm",
    "include_portfolio_url": false,
    "max_words": 150
  }
}
```

`recipient.origin` ∈ `listing_text | user_provided | user_research`. It is **required**, and the Outreach Service refuses values it does not know. `personalization_note` must be supplied by the user or taken from the listing; it is never invented by the service.

Response:

```json
{
  "draft_id": "drf_ck9z3c",
  "job_id": "job_a1b2c3d4e5f60718",
  "subject": "Machine Learning Intern at Acme AI: a short introduction",
  "body": "Hi there,\n\nAcme AI's recent AI workflow automation launch caught my eye...\n\nBest,\nAlex Chen",
  "word_count": 96,
  "generation_mode": "llm",
  "fallback_used": false,
  "validation": {
    "passed": true,
    "checks": {
      "word_limit": "pass",
      "single_cta": "pass",
      "no_placeholder_text": "pass",
      "claims_in_ledger": "pass",
      "no_forbidden_terms": "pass",
      "no_fabricated_relationship": "pass",
      "link_density": "pass"
    },
    "unsupported_claims": []
  },
  "guards": {
    "optout": "clear",
    "duplicate": "clear",
    "session_sends_remaining": 4,
    "daily_sends_remaining": 9,
    "dry_run": true
  }
}
```

If validation fails, the response is `200` with `validation.passed=false` and a populated `unsupported_claims` array, for example:

```json
"unsupported_claims": [
  { "text": "experience with PyTorch", "reason": "forbidden_term:PyTorch" }
]
```

The Gateway then blocks the Approve button and surfaces the problem. If `guards.optout="blocked"`, compose returns `403` with `error: "recipient_opted_out"` and no draft is created.

### 6.8 Contract ⑧ — Dispatch (Gateway → Outreach)

Called only after the user presses an explicit button in the UI.

`POST /v1/emails/{draft_id}/dispatch`

```json
{
  "schema_version": "1.0",
  "idempotency_key": "drf_ck9z3c:dispatch:1",
  "action": "draft",
  "final_subject": "Machine Learning Intern at Acme AI: a short introduction",
  "final_body": "Hi there,\n\n...user-edited text...\n\nBest,\nAlex Chen",
  "user_approved": true,
  "approved_at": "2026-10-26T06:20:03Z"
}
```

`action` ∈ `send | draft | skip`. The service re-validates `final_body` against the ledger (the user may have edited it) and rejects with `422` if it now contains unsupported claims. `user_approved` must be `true` for `send` and `draft`; the Gateway never sets it on the user's behalf.

Response:

```json
{
  "draft_id": "drf_ck9z3c",
  "job_id": "job_a1b2c3d4e5f60718",
  "status": "drafted",
  "provider": "gmail_api",
  "provider_message_id": null,
  "provider_draft_id": "r-8472910475",
  "dry_run": false,
  "sender_alignment": { "token_email": "alex@gmail.com", "from_email": "alex@gmail.com", "aligned": true },
  "error": null,
  "timestamp": "2026-10-26T06:20:05Z"
}
```

`status` ∈ `dry_run | drafted | sent | skipped | failed | opted_out | skipped_duplicate | skipped_limit`.

Failure example (never throws to the caller):

```json
{
  "status": "failed",
  "error": { "code": "smtp_auth_error", "message": "App Password rejected", "retryable": false }
}
```

### 6.9 Contract ⑨ — Audit event (every service → `events`)

Append-only. Every stage transition emits one event.

```json
{
  "event_id": "01JB8R3M0Z...",
  "ts": "2026-10-26T06:20:05Z",
  "job_id": "job_a1b2c3d4e5f60718",
  "profile_id": "prof_ck9x2a",
  "service": "outreach",
  "type": "email.drafted",
  "ref": { "run_id": "run_ck9y1b", "draft_id": "drf_ck9z3c" },
  "actor": "user",
  "payload": { "recipient_email": "careers@acmeai.com", "subject": "...", "word_count": 96, "status": "drafted" },
  "error": null
}
```

Event types: `search.completed`, `job.discovered`, `job.matched`, `tailor.started`, `tailor.completed`, `tailor.review_completed`, `email.composed`, `email.validation_failed`, `email.drafted`, `email.sent`, `email.skipped`, `email.failed`, `contact.opted_out`. Raw resume and JD text are never placed in `payload` (only lengths and hashes).

`outreach_log.csv` becomes a **view/export** of `email.*` events with the original eight columns (`timestamp, recipient_email, company, role, subject, status, error_message, word_count`) plus `job_id`, `run_id`, `draft_id`.

---

## 7. Pipeline State Machine (per Job)

```mermaid
stateDiagram-v2
    [*] --> discovered
    discovered --> matched : /v1/match
    matched --> shortlisted : user selects
    shortlisted --> tailoring : POST tailor-runs
    tailoring --> tailored : run success
    tailoring --> tailor_failed : retries exhausted
    tailor_failed --> tailoring : user retry
    tailored --> review_complete : decisions accepted, risk flags acknowledged
    review_complete --> composed : compose passes validation
    composed --> compose_blocked : validation fails or opted out
    compose_blocked --> composed : user edits or fixes input
    composed --> approved : user clicks approve
    approved --> drafted : action=draft
    approved --> sent : action=send
    composed --> skipped : user skips
    drafted --> sent : user sends the draft later
    sent --> replied : manual mark
    sent --> opted_out : recipient asks to stop
    opted_out --> [*]
    skipped --> [*]
    replied --> [*]
```

Hard transition rules enforced by the Gateway:

| Transition | Precondition |
|---|---|
| `tailored → review_complete` | Every bullet decided; every risk flag acknowledged |
| `review_complete → composed` | A valid evidence ledger exists for that `run_id` |
| `composed → approved` | `validation.passed == true` and `guards.optout == "clear"` |
| `approved → sent/drafted` | `user_approved == true`, supplied by a user action |

A job cannot reach `composed` without passing through `review_complete`. This is how truthfulness guarantees survive the service boundary.

---

## 8. Data Model (Shared Database)

Each service owns its tables and does not write to another service's tables. Cross-service reads go through the Gateway or through `events`.

```mermaid
erDiagram
    SEARCHES ||--o{ JOBS : yields
    JOBS ||--o{ TAILORING_RUNS : "tailored by"
    CANDIDATE_PROFILES ||--o{ TAILORING_RUNS : uses
    TAILORING_RUNS ||--o{ BULLET_DECISIONS : reviewed
    TAILORING_RUNS ||--o| EVIDENCE_LEDGERS : produces
    EVIDENCE_LEDGERS ||--o{ OUTREACH_DRAFTS : grounds
    JOBS ||--o{ OUTREACH_DRAFTS : targets
    OUTREACH_DRAFTS ||--o{ OUTREACH_ATTEMPTS : dispatched
    JOBS ||--o{ EVENTS : timeline
    OPTOUTS }o--o{ OUTREACH_DRAFTS : blocks
```

| Table | Owner | Key columns |
|---|---|---|
| `searches` | Discovery | `search_id`, `query`, `parsed_query` (json), `source_status` (json), `created_at` |
| `jobs` | Discovery | `job_id` (PK), `search_id`, `title`, `company`, `location`, `description`, `url`, `apply_url`, `posted_date`, `job_type`, `source`, `also_found_on` (json), `listing_contacts` (json), `scraped_at` |
| `candidate_profiles` | Tailoring | `profile_id`, `resume_raw`, `resume_profile` (json), `candidate` (json), `target_roles` (json) |
| `tailoring_runs` | Tailoring | `run_id`, `job_id` (FK), `profile_id` (FK), `status`, `jd_profile`, `original_score`, `tailored_resume`, `tailored_score`, `gaps` (all json) |
| `bullet_decisions` | Tailoring | `run_id`, `bullet_id`, `action`, `final_text`, `decided_at` |
| `evidence_ledgers` | Tailoring | `run_id` (PK), `ledger` (json), `created_at` |
| `outreach_drafts` | Outreach | `draft_id`, `job_id`, `run_id`, `recipient_email`, `recipient_origin`, `subject`, `body`, `validation` (json), `generation_mode` |
| `outreach_attempts` | Outreach | `attempt_id`, `draft_id`, `status`, `provider`, `provider_id`, `error`, `timestamp` |
| `optouts` | Outreach | `email` (PK), `reason`, `added_at` |
| `events` | All (append-only) | `event_id`, `ts`, `job_id`, `service`, `type`, `ref` (json), `actor`, `payload` (json), `error` (json) |

Constraints worth enforcing at the database level:

- `outreach_drafts.run_id` is `NOT NULL` and must reference an `evidence_ledgers` row. This blocks emails that bypass tailoring.
- `outreach_attempts` has a unique index on `(draft_id, status)` for `sent`, preventing a double send.
- `events` has no `UPDATE` or `DELETE` permission for the application role.

---

## 9. Cross-Cutting Concerns

### 9.1 Guardrail Placement

| Guardrail | Enforced in | Mechanism |
|---|---|---|
| No fabricated experience | Tailoring | Prompt rules, Zod, `riskFlag`, heuristics (`\d+%`, `\$`, new tech terms, new proper nouns) |
| Review before export/compose | Gateway + Tailoring | `409 review_incomplete`; ledger only created after review |
| Email claims ⊆ ledger | Outreach `validate.py` | Compare skills/claims in body against `approved_claims` and `forbidden_claims`; runs on compose **and** on dispatch |
| No invented referrals/relationships | Outreach `validate.py` | Phrase blocklist ("referred by", "as we discussed", "our mutual") unless the user supplied it |
| Human approval | Gateway + Outreach | `user_approved=true` only from a UI action; Outreach refuses otherwise |
| Opt-out | Outreach | Checked at compose and again at dispatch |
| Volume control | Outreach `limits.py` | Per-session cap (default 5), daily cap (default 10 warm-up, never above 50), 3-8 s randomized delay |
| Honest contact sourcing | Outreach | `recipient.origin` required; no contact discovery code exists in any service |
| Dry run default | Outreach | `DRY_RUN` parsed with truthy strings; defaults to `true` |
| Source terms | Discovery | Rate limits, robots.txt check, attribution surfaced in responses |

### 9.2 Error Model

All services return the same envelope on non-2xx:

```json
{
  "error": {
    "code": "review_incomplete",
    "message": "2 bullets with risk flags have no decision.",
    "retryable": false,
    "details": { "bullet_ids": ["b_0002"] }
  },
  "request_id": "req_01JB8Q2X0A"
}
```

| Code | HTTP | Meaning |
|---|---|---|
| `schema_invalid` | 400 | Payload fails contract validation |
| `not_found` | 404 | Unknown `job_id` / `run_id` / `draft_id` |
| `review_incomplete` | 409 | Review gate not satisfied |
| `recipient_opted_out` | 403 | Recipient on opt-out list |
| `duplicate_recipient` | 409 | Already contacted within window |
| `claims_unsupported` | 422 | Body contains claims outside ledger |
| `send_cap_reached` | 429 | Session or daily cap hit |
| `llm_rate_limited` | 503 | Groq 429; `retryable: true`, falls back to template where possible |
| `source_unavailable` | 502 | Scraper source failed (reported per source, not fatal) |
| `auth_error` | 502 | SMTP/Gmail credential or OAuth problem |

### 9.3 Failure Degradation

| Failure | Behavior |
|---|---|
| A job source fails | Search completes with `source_status` marking it `degraded`; other sources proceed |
| Groq rate-limited during tailoring | Retry with backoff; after 3 attempts return `status: "partial"` with the successful steps, as in Shapeshifter |
| Groq unavailable during compose | Fall back to template mode, `fallback_used: true` |
| Gmail API token expired | Return `auth_error` with re-auth instructions; never silently switch identity to SMTP |
| Event write fails | Request still succeeds; failure is logged locally and retried (audit is best-effort but alerted) |
| Duplicate request | Same `idempotency_key` returns the stored response rather than re-running (prevents double sends) |

### 9.4 Security and Privacy

- Secrets (`GROQ_API_KEY`, `FIRECRAWL_API_KEY`, `SMTP_PASSWORD`, OAuth `credentials.json`/`token.json`) live only in service environments; the UI never receives them.
- Services accept requests only from the Gateway (shared bearer token or private network). Fix the current wildcard CORS (`*` with credentials) to an explicit origin allow-list from `CORS_ALLOWED_ORIGINS`.
- Resume and JD text are stored in the database but never written to logs or `events`.
- Gmail `From` must match the OAuth token's account; Outreach verifies via `users.getProfile` at startup and per dispatch.
- Outgoing messages include `Reply-To`, `List-Unsubscribe` (mailto) and `X-Mailer`; plain-text only; no portfolio URL by default.

### 9.5 Rate and Cost Control

```text
discover (N jobs)  →  match (N cheap calls)  →  user picks K  →  tailor (K × ~6+bullets calls)  →  compose (K calls)
```

Expensive work is gated behind user selection (K ≪ N). `jd_profile` parsing is cached by `sha256(description)`; `resume_profile` is parsed once per profile. Bullet rewrites keep the 50 ms stagger and a concurrency cap of 5.

---

## 10. Repository Layout

```text
job-search-copilot/
├── apps/
│   └── web/                         # Next.js UI + Gateway
│       ├── app/{search,job/[jobId],timeline}/
│       ├── app/api/pipeline/
│       ├── components/
│       └── lib/{orchestrator.ts,contracts/}
├── services/
│   ├── discovery/                   # from job-agent
│   │   ├── src/{api.py,scrapers/,processors/,writers/}
│   │   └── tests/
│   ├── tailoring/                   # from resume-shapeshifter
│   │   ├── app/api/{match,tailor-runs}/
│   │   ├── lib/{groq.ts,evidence.ts,heuristics.ts,pdf.ts}
│   │   ├── prompts/
│   │   └── prisma/
│   └── outreach/                    # from The Closer
│       ├── src/closer/{api.py,generation/,delivery/,guards/,audit/}
│       └── tests/
├── packages/
│   └── contracts/                   # single source of truth for JSON
│       ├── zod/                     # TypeScript schemas
│       ├── jsonschema/              # generated, versioned
│       └── pydantic/                # generated for Python services
├── db/
│   └── migrations/
├── docs/{problem-statement.md,architecture.md}
├── docker-compose.yml               # local: web + 3 services + postgres
└── .env.example
```

`packages/contracts` is the enforcement point: Zod is authoritative, JSON Schema is generated from it, and Pydantic models are generated from the JSON Schema. A CI step fails if generated files drift.

---

## 11. Configuration

| Variable | Service | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | all | `sqlite:///dev.db` | Shared DB |
| `SERVICE_TOKEN` | all | none (required) | Gateway-to-service auth |
| `FIRECRAWL_API_KEY` | discovery | none | Wellfound |
| `SCRAPE_DELAY_SECONDS` | discovery | `2.5` | Politeness |
| `GROQ_API_KEY` | tailoring, outreach | none | LLM |
| `GROQ_MODEL` | tailoring, outreach | `llama-3.3-70b-versatile` | Model name abstracted for deprecations |
| `LLM_TIMEOUT` | tailoring, outreach | `30` | Seconds |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | outreach | Gmail defaults | SMTP path |
| `SEND_METHOD` | outreach | `gmail_api` | `gmail_api` or `smtp` |
| `SENDER_NAME` | outreach | none (required) | From display name |
| `DRY_RUN` | outreach | `true` | Safety flag |
| `MAX_SENDS_PER_SESSION` | outreach | `5` | Session cap |
| `MAX_SENDS_PER_DAY` | outreach | `10` | Daily cap (raise slowly during warm-up) |
| `SEND_DELAY_MIN`, `SEND_DELAY_MAX` | outreach | `3`, `8` | Seconds between sends |
| `CORS_ALLOWED_ORIGINS` | all services | localhost only | Explicit allow-list |
| `NEXT_PUBLIC_GATEWAY_URL` | web | `http://localhost:3000` | Build-time |

---

## 12. Implementation Mapping: What Changes in Each Existing Project

| Project | Keep | Change | Add |
|---|---|---|---|
| `job-agent` | Scrapers, query parser, normalize, dedupe, CSV writer | Wrap CLI pipeline in FastAPI; replace per-run CSV as primary store with DB writes (CSV stays as export) | `job_id` minting, `listing_contacts` extraction, `also_found_on`, attribution block, async task runner |
| `resume-shapeshifter` | Prompts, Zod schemas, Groq client, scoring, PDFs, Review Gate UI | Add `bullet_id`; accept `job_id` and `profile_id`; generate PDFs only after review; move run storage to shared DB | `/v1/match`, `/decisions` endpoint, `evidence.ts`, cached resume profile, 409 review enforcement |
| `Cold-Email-Parser` | Generator, sender, logger, Gmail/SMTP, caps, opt-out | Replace JSON file/in-memory globals (`sender_profile`, `_generation_counters`, `active_source_file`) with DB-backed state; apply spam-diagnosis patches (headers, throttling, no bare URLs, template structural variation, alignment check) | Ledger-aware `validate.py`, `recipient.origin`, `outreach_drafts`/`attempts` tables, idempotent dispatch, daily cap |

---

## 13. Build Order

1. **Contracts first.** Write `packages/contracts` (Zod, generated JSON Schema, Pydantic) and the `events` table.
2. **Discovery wrapper.** Expose existing scrapers via FastAPI; mint `job_id`; persist `jobs`.
3. **Tailoring adapters.** Accept `Job`; add `bullet_id`, `/decisions`, and ledger generation.
4. **Outreach adapters.** Ledger-aware validation; DB-backed state; spam-diagnosis patches.
5. **Gateway orchestrator.** Implement the state machine with the transition rules in Section 7.
6. **UI.** Shortlist → job workspace (review gate, composer) → timeline.
7. **Hardening.** Idempotency tests, contract-drift CI, end-to-end dry-run, then a single real send to the user's own address.

---

## 14. Verification Checklist

- [ ] A search returns `Job[]` with stable `job_id`s; rerunning the same search yields the same ids.
- [ ] A failing source marks `degraded` without failing the search.
- [ ] Tailoring a job requires only `job_id` and `profile_id` (no pasted JD).
- [ ] Compose is impossible (`409`) before the review gate is complete.
- [ ] An email that mentions a `forbidden_claims` term is blocked at compose **and** at dispatch.
- [ ] `user_approved` cannot be set by any service except via a user action routed through the Gateway.
- [ ] Opted-out recipients are blocked at compose and dispatch.
- [ ] Repeating a dispatch with the same `idempotency_key` never sends twice.
- [ ] Every stage appears in the `events` timeline for its `job_id`; CSV export matches.
- [ ] `DRY_RUN=true` opens no SMTP/Gmail connection.
- [ ] Contract-drift CI fails when Zod and Pydantic schemas disagree.
