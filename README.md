# Job Search Copilot

**A single, human-reviewed pipeline that finds real job openings, tailors a truthful resume for each one, and drafts a personalized outreach email, with one data model, one set of safety guardrails and one audit trail from "job found" to "email sent".**

> Working name: *Job Search Copilot* (rename freely).
> Unifies three prototypes: [`job-agent`](#the-three-modules) · [`resume-shapeshifter`](#the-three-modules) · [`Cold-Email-Parser` ("The Closer")](#the-three-modules)

---

## Table of Contents

- [Why this exists](#why-this-exists)
- [How it works](#how-it-works)
- [The three modules](#the-three-modules)
- [Key design principles](#key-design-principles)
- [Architecture](#architecture)
- [JSON data handoffs](#json-data-handoffs)
- [Pipeline state machine](#pipeline-state-machine)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Deployment](#deployment)
- [Safety and compliance](#safety-and-compliance)
- [Testing](#testing)
- [Documentation](#documentation)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)

---

## Why this exists

Job seeking is a pipeline problem, but job seekers are given point tools. The output of one stage is the input of the next, yet data is re-entered by hand, context is lost between stages, and guardrails don't carry across. The result is either:

- **High effort, low volume**: doing all three stages well takes so long you apply to a handful of roles, or
- **High volume, low quality**: generic resumes and templated emails that get ignored, flagged as spam, or damage your sender reputation.

Job Search Copilot connects the stages so you can go from *"a job exists somewhere on the internet"* to *"a truthful tailored resume and a thoughtful, human-approved email are ready for the right person"* without becoming a spam bot or fabricating experience.

## How it works

```text
Natural-language query
        ↓
[1] DISCOVER  multi-source scrape/API → normalize → dedupe → Job records
        ↓
[2] MATCH     score each job against your profile; shortlist
        ↓
[3] TAILOR    JD parsing, resume rewrite, gap analysis, before/after score, PDFs
        ↓                    (human gate: accept / revert / edit each change)
[4] COMPOSE   email grounded only in the job listing + your approved resume claims
        ↓                    (human gate: preview, edit, approve)
[5] DELIVER   draft or send (dry-run by default, caps, throttling, opt-out check)
        ↓
[6] TRACK     one timeline per job: found → tailored → drafted/sent → replied/opted out
```

A **master workflow** automates everything that is safe to automate (discover → match → auto-tailor the top matches) and then stops at a **review inbox**. It never sends anything.

## The three modules

| Stage | Module | Stack | What it does |
|---|---|---|---|
| Discover | `job-agent` → `services/discovery` | Python 3.11, FastAPI | Scrapes Naukri (undetected-chromedriver), RemoteOK (public API) and Wellfound (Firecrawl); normalizes and deduplicates into a canonical `Job` with a stable `job_id` |
| Tailor | `resume-shapeshifter` → `services/tailoring` | Node 20, TypeScript, Groq (Llama 3.3 70B), Zod, Prisma | Parses resume and JD, scores match 0-100, rewrites bullets with confidence and risk flags, runs gap analysis, exports tailored and comparison PDFs, emits the **evidence ledger** |
| Outreach | `Cold-Email-Parser` → `services/outreach` | Python 3.11, FastAPI, Gmail API / SMTP | Composes a short personalized email (template or LLM), validates every claim against the ledger, enforces caps / opt-outs / dedupe, saves a draft or sends |

A **Web UI + Gateway** (Next.js) sequences the calls and enforces the pipeline state machine. Services never call each other directly.

## Key design principles

1. **One canonical record per opportunity.** `job_id = "job_" + sha256(normalized_url)[:16]` follows a job through every stage.
2. **Evidence-grounded outreach.** The email may only cite facts from the job listing and resume claims you accepted during review. Anything flagged as unsupported (`forbidden_claims`) cannot appear, checked at compose **and** again at dispatch.
3. **Two mandatory human gates.** Resume review and per-email approval. `DRY_RUN=true` is the default.
4. **Honest contact sourcing.** You supply or confirm the recipient. The system never guesses or scrapes private individuals' emails; every recipient carries a required `origin`.
5. **Pipeline-level volume control.** Per-session and daily send caps, warm-up schedule, randomized delays, duplicate and opt-out checks.
6. **Clean JSON contracts.** Zod is authoritative → JSON Schema → generated Pydantic models, with a CI drift check.
7. **Fail closed, never coerce silently.** Missing or ambiguous data blocks the action and says why.

## Architecture

```mermaid
flowchart LR
    U["Job Seeker"] --> WEB["Web UI + Gateway\n(Next.js)"]

    subgraph SVC["Microservices"]
        D["Discovery\n(Python)"]
        T["Tailoring\n(TypeScript)"]
        O["Outreach\n(Python / FastAPI)"]
    end

    WEB -->|REST + JSON| D
    WEB -->|REST + JSON| T
    WEB -->|REST + JSON| O

    D --> NK["Naukri"]
    D --> RO["RemoteOK API"]
    D --> WF["Wellfound (Firecrawl)"]
    T --> GQ["Groq"]
    O --> GQ
    O --> GM["Gmail API / SMTP"]

    D & T & O --> DB[("PostgreSQL\n(SQLite for unit tests)")]
```

- **Async by design:** long work returns `202 Accepted` with a `task_id`; the Gateway polls or streams progress via SSE. Tasks live in a Postgres `tasks` table (`FOR UPDATE SKIP LOCKED`), so **no Redis is needed**.
- **One audit trail:** an append-only `events` table (no `UPDATE`/`DELETE` for the app role), exportable as CSV.
- **Database-level safeguards:** drafts must reference an evidence ledger; a unique index prevents a second `sent` row per draft.

## JSON data handoffs

Every cross-service payload carries `schema_version`, `request_id` and `idempotency_key`.

| # | Contract | Direction |
|---|---|---|
| 1 | Search request / `SearchResult` | Gateway ↔ Discovery |
| 2 | `Job` (canonical opportunity record) | Discovery → everything |
| 3 | `CandidateProfile` | Gateway → Tailoring (parsed once, cached) |
| 4 | Shortlist pre-score (`/v1/match`) | Gateway ↔ Tailoring |
| 5 | Tailor run (`TailoringRun`) | Gateway ↔ Tailoring |
| 6 | Review decisions → **Evidence Ledger** | Gateway ↔ Tailoring |
| 7 | Compose email (`Draft` + validation + guards) | Gateway ↔ Outreach |
| 8 | Dispatch (`send` / `draft` / `skip`) | Gateway ↔ Outreach |
| 9 | Audit event | Every service → `events` |

Example: the `Job` record handed from Discovery to Tailoring.

```json
{
  "job_id": "job_a1b2c3d4e5f60718",
  "title": "Machine Learning Intern",
  "company": "Acme AI",
  "location": "Bangalore",
  "description": "Plain-text JD, HTML stripped...",
  "url": "https://www.naukri.com/job-listings-...",
  "apply_url": "https://acmeai.com/careers/ml-intern",
  "posted_date": "2026-10-22",
  "job_type": "internship",
  "source": "naukri",
  "also_found_on": ["wellfound"],
  "listing_contacts": [
    { "kind": "email", "value": "careers@acmeai.com", "origin": "listing_text" }
  ]
}
```

The **evidence ledger** is the only thing Outreach may rely on about the candidate:

```json
{
  "ledger_version": "1.0",
  "candidate_name": "Alex Chen",
  "approved_claims": [{ "claim_id": "c_01", "text": "Built Python automation pipelines...", "origin": "resume_accepted" }],
  "approved_skills": ["Python", "NLP", "automation"],
  "forbidden_claims": [{ "term": "PyTorch", "reason": "gap_cannot_safely_add" }],
  "match_summary": { "tailored_score": 74, "top_matches": ["Python", "NLP"], "top_gaps": ["PyTorch"] }
}
```

Full schemas are in [`docs/architecture.md`](docs/architecture.md).

## Pipeline state machine

```mermaid
stateDiagram-v2
    [*] --> discovered
    discovered --> matched
    matched --> shortlisted
    shortlisted --> tailoring
    tailoring --> tailored
    tailoring --> tailor_failed
    tailor_failed --> tailoring
    tailored --> review_complete : every risk flag acknowledged
    review_complete --> composed : validation passes
    composed --> compose_blocked
    compose_blocked --> composed
    composed --> approved : user click only
    approved --> drafted
    approved --> sent
    composed --> skipped
    drafted --> sent
    sent --> replied
    sent --> opted_out
```

A job cannot reach `composed` without passing `review_complete`, and cannot reach `approved` without a user click. This is how truthfulness guarantees survive the service boundary.

## Repository layout

```text
job-search-copilot/
├── apps/
│   └── web/                  # Next.js UI + Gateway (orchestrator, state machine)
├── services/
│   ├── discovery/            # from job-agent        (Python, FastAPI)
│   ├── tailoring/            # from resume-shapeshifter (TypeScript)
│   └── outreach/             # from The Closer       (Python, FastAPI)
├── packages/
│   └── contracts/            # zod/ → jsonschema/ → pydantic/ (single source of truth)
├── db/migrations/            # one migration directory for all services
├── docs/                     # design documents (see below)
├── scripts/                  # check-contracts.sh, CLI runner, smoke tests
├── docker-compose.yml
└── .env.example
```

> Adjust this tree to match what is actually in your repository.

## Getting started

> Commands below follow the plan in [`docs/deployment-plan.md`](docs/deployment-plan.md). Verify names against your repo before relying on them.

**Prerequisites:** Docker + Docker Compose, Node 20, Python 3.11, a [Groq API key](https://console.groq.com/), and (for Wellfound) a Firecrawl key.

```bash
# 1. Clone
git clone https://github.com/<your-username>/<your-repo>.git
cd <your-repo>

# 2. Create env files from the templates (repeat for each service and apps/web)
cp services/discovery/.env.example services/discovery/.env
cp services/tailoring/.env.example services/tailoring/.env
cp services/outreach/.env.example  services/outreach/.env
cp apps/web/.env.example           apps/web/.env.local

# 3. Start the database and apply migrations
docker compose up -d postgres
docker compose run --rm migrate

# 4. Start everything (dry run)
docker compose up -d discovery discovery-worker tailoring tailoring-worker outreach outreach-worker web

# 5. Check health
curl localhost:3000/api/health
```

Then open `http://localhost:3000`, create your candidate profile, and run a search such as *"machine learning intern roles in Bangalore"*.

**Keep `DRY_RUN=true` while exploring.** No real email is sent until you deliberately change it (see [Safety](#safety-and-compliance)).

## Configuration

Secrets live only in the environment of the service that needs them. Never commit `.env`, `token.json` or `credentials.json`.

| Variable | Service | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | all | `sqlite:///dev.db` (dev only) | Shared database (use PostgreSQL in real runs) |
| `SERVICE_TOKEN` | all | required | Gateway-to-service bearer token |
| `GROQ_API_KEY` | tailoring, outreach | none | LLM access |
| `GROQ_MODEL` | tailoring, outreach | `llama-3.3-70b-versatile` | Model name (abstracted for deprecations) |
| `LLM_TIMEOUT` | tailoring, outreach | `30` | Seconds |
| `FIRECRAWL_API_KEY` | discovery | none | Wellfound scraping |
| `SCRAPE_DELAY_SECONDS` | discovery | `2.5` | Politeness delay |
| `SEND_METHOD` | outreach | `gmail_api` | `gmail_api` or `smtp` (no automatic fallback) |
| `SENDER_NAME` | outreach | required | From display name |
| `SMTP_USER` | outreach | required | Must equal the OAuth account |
| `DRY_RUN` | outreach | `true` | Safety flag, env-only |
| `MAX_SENDS_PER_SESSION` | outreach | `5` | Session cap |
| `MAX_SENDS_PER_DAY` | outreach | `10` | Daily cap (`0` = emergency stop; never above 50) |
| `SEND_DELAY_MIN` / `SEND_DELAY_MAX` | outreach | `3` / `8` | Seconds between real sends |
| `CORS_ALLOWED_ORIGINS` | services | localhost only | Explicit allow-list, never `*` |
| `NEXT_PUBLIC_GATEWAY_URL` | web | `http://localhost:3000` | Build-time public URL |

The deployment plan also proposes extra variables (service URLs, `APPROVAL_TOKEN_SECRET`, Gmail file paths, `USER_TIMEZONE`, and others); see [`docs/deployment-plan.md`](docs/deployment-plan.md) §6 for the complete per-service reference.

## Deployment

**Recommended topology (hybrid):**

| Component | Host | Why |
|---|---|---|
| Web + Gateway | Vercel | Stateless; root directory `apps/web` |
| Discovery, Tailoring, Outreach | One persistent host (VPS with Docker Compose, or Render / Railway) | Worker loops, Chrome for Naukri, durable OAuth token, PDF storage |
| Database | Neon / Supabase PostgreSQL | Managed, point-in-time recovery |

Key points:

- Run **Outreach as exactly one replica**; send caps and exactly-once semantics assume a single dispatcher.
- Use the **Gmail API** on cloud hosts (SMTP port 587 is often blocked).
- Release order: `pg_dump` backup → migrate → Discovery → Tailoring → Outreach → Web → smoke tests.
- **Add an access layer in front of the Gateway** (for example Vercel password protection) before going live, since the design defines service-to-service auth but not end-user login.

Details, Dockerfile sketches, CI/CD, rollback and the go-live checklist: [`docs/deployment-plan.md`](docs/deployment-plan.md).

## Safety and compliance

- **Truthfulness:** never fabricate employers, titles, dates, degrees, skills, metrics, referrals or relationships, in resumes or emails.
- **Human in the loop:** no email is drafted or sent without an explicit click; no resume change is exported without review.
- **Safe by default:** `DRY_RUN=true`, low caps, secrets via environment variables only.
- **Honest identity:** emails go out from your own account under your own name; `From` must match the OAuth account.
- **Respect opt-outs:** opted-out recipients are blocked at compose and at dispatch.
- **Source compliance:** respect robots.txt, rate limits and terms. RemoteOK requires attribution and a link-back, which the UI must render.
- **Privacy:** raw resume and JD text are never written to logs or events.

**First real send (controlled):** set `DRY_RUN=false` on Outreach only, send a **draft then a send to your own second address**, inspect headers (`Reply-To`, `List-Unsubscribe`, `From`), confirm SPF/DKIM/DMARC pass and inbox placement, then return to dry run. Emergency stop: `MAX_SENDS_PER_DAY=0` and restart Outreach.

### Non-goals

Automatic mass applications or bulk emailing, scraping personal contact data or guessing email addresses, guaranteeing ATS ranking, interviews or replies, and evading platform security.

## Testing

| Level | Scope |
|---|---|
| Unit | Dedupe, ID minting, ledger builder, validators, guards, transition table (`pytest`, `vitest`) |
| Contract | Every payload validates in both directions; `scripts/check-contracts.sh` fails CI on drift |
| Service integration | Each service against Postgres with fake Groq, Gmail and scrapers |
| End-to-end (dry run) | Scripted query → drafted, via Playwright and an API script |
| Failure injection | Source down, Groq 429 / invalid JSON, expired token, DB write failure |

The plan defines **14 mandatory scenarios** (for example: forbidden skill blocks compose, double dispatch makes one provider call, `DRY_RUN=true` opens no socket) and **117 documented edge cases** across the scraper → LLM → email handoffs. A subset of 12 must have passing tests before `DRY_RUN=false`.

## Documentation

All design documents live in [`docs/`](docs/):

| Document | What it covers |
|---|---|
| [`problem-statement.md`](docs/problem-statement.md) | The problem, integration gaps, target user, success criteria, phasing |
| [`architecture.md`](docs/architecture.md) | System design, module responsibilities, exact JSON contracts, state machine, data model |
| [`implementation-plan.md`](docs/implementation-plan.md) | 10-phase step-by-step plan (about 4 weeks, one developer) |
| [`edge-cases.md`](docs/edge-cases.md) | 117 failure points at each handoff, with mitigations and tests |
| [`deployment-plan.md`](docs/deployment-plan.md) | Hosting, environment variables, dependency management, CI/CD, rollback, go-live |

## Roadmap

| Phase | Scope |
|---|---|
| P0 | Contracts, `job_id` convention, storage choice |
| P1 | Discover → Tailor (no pasted JDs) |
| P2 | Tailor → Compose (ledger-grounded email, claim validation) |
| P3 | Deliver + Track (caps, opt-out, single audit timeline, deliverability fixes) |
| P4 | Match and shortlist (LLM or embedding ranking) |
| P5 | Unified UI polish, follow-ups, reply tracking, multi-profile support |

**Post-v1 backlog:** reply and bounce tracking, follow-up generator with cooling-off, embedding-based matching, multi-profile support for coaches and cohorts, scheduled unattended discovery/tailoring (never sending), more sources behind the same `Job` contract, deliverability dashboard.

## Contributing

1. Fork the repo and create a feature branch.
2. Keep contracts authoritative: edit Zod schemas, then run the contract build; CI fails on drift.
3. Add or update tests, especially for guards, validators and the state machine.
4. Never commit secrets, `token.json`, `credentials.json`, `*.db` or generated CSVs.
5. Open a pull request describing the change and which edge cases it touches (`EC-*` IDs).

## License

Add a license file (for example MIT) and state it here.

## Acknowledgements

- Job data: [Remote OK](https://remoteok.com) (attribution and link-back required), Naukri, Wellfound via [Firecrawl](https://www.firecrawl.dev/)
- LLM inference: [Groq](https://groq.com/)
