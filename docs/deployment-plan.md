# Deployment Plan: Unified Job Search & Outreach Pipeline

> Implements the hosting, configuration and release parts of `architecture.md` (§3, §9.4, §11) and `implementation-plan.md` (Phase 0.3, 1, 8, 9)
> Honors `problem-statement.md` §6-7 and the 117 cases in `edge-cases.md` (cited as `EC-…`)
> Version 1.0 · 2026-10-26

---

## 0. How to Read This Plan

**Provenance markers.** Everything in this plan is either taken from the four reference documents or is a decision/proposal made here to fill a gap. To keep them separate:

- Unmarked content comes directly from the reference documents.
- **[Decision]** is a choice this plan makes where the documents allow more than one option.
- **[Proposed]** is a new name, value or mechanism the documents imply but never define (for example an env var name).
- **[Gap]** is something the documents do not cover or contradict each other on. All gaps are collected in §16.

**Scope.** This document answers: where each component runs, how it is built, what it depends on, which environment variables it needs, how releases and rollbacks work, and what must be true before `DRY_RUN=false`.

---

## 1. Deployment Summary

| Concern | Decision |
|---|---|
| Topology | Hybrid: **Web + Gateway on Vercel**; **Discovery, Tailoring, Outreach on one persistent host**; **managed PostgreSQL** |
| Why hybrid | Stateful FastAPI, Chrome for Naukri, async worker loops and OAuth token files do not fit serverless (`problem-statement.md` §3.2, §7) |
| Packaging | One Docker image per service; `docker-compose.yml` is the local and the single-host production definition |
| Async model | `tasks` table in Postgres + worker loop with `FOR UPDATE SKIP LOCKED`; **no Redis** |
| Database | PostgreSQL (Neon/Supabase) in production; Postgres via compose locally; SQLite **only** for unit tests |
| Secrets | Environment variables only, per service, from the host's secret store; never in the repo |
| Safe default | `DRY_RUN=true` everywhere until the Phase 9.4 controlled send |
| Release order | Backup → migrations → Discovery → Tailoring → Outreach → Web (contracts → producers → consumers, `EC-H8.1`) |

```mermaid
flowchart LR
    U["Job Seeker (browser)"] -->|HTTPS| V["Vercel\nNext.js Web + Gateway"]

    subgraph HOST["Persistent host (VPS / Render / Railway)"]
        direction TB
        P["Reverse proxy\n(TLS, only 443 exposed)"]
        D["discovery\napi + worker + Chrome"]
        T["tailoring\napi + worker + PDF renderer"]
        O["outreach\napi + worker (single replica)"]
        P --> D & T & O
    end

    V -->|"HTTPS + Bearer SERVICE_TOKEN"| P
    V -->|"pooled conn"| DB[("Managed PostgreSQL")]
    D & T & O -->|"direct conn"| DB

    D --> NK["Naukri"]
    D --> RO["RemoteOK API"]
    D --> WF["Firecrawl → Wellfound"]
    T --> GQ["Groq"]
    O --> GQ
    O --> GM["Gmail API (default) / SMTP"]
```

The browser talks only to the Gateway. Services accept only Gateway calls (bearer token), and never call each other (`architecture.md` §2, §9.4).

---

## 2. Environments

| Environment | Purpose | Database | Services run as | `DRY_RUN` |
|---|---|---|---|---|
| **local** | Development and the full end-to-end dry run | Postgres in compose | `docker compose up` | `true` |
| **test (CI)** | Phase 8 test pyramid, 14 mandatory scenarios | Postgres via `docker-compose.test.yml`; SQLite for unit tests only | Compose with **fake** Groq, Gmail, scrapers | `true` (socket creation patched to throw, scenario 12) |
| **production** | The user's real pipeline | Managed Postgres | Vercel + persistent host | `true` until §14.4, then `false` on **Outreach only** |

**[Decision]** No separate staging environment. The documents define none, and the project is a single-user tool whose real-world risk is the send step, which is protected by the dry-run default and the controlled first send. If you later add a staging stack, it must use its own database and its own Gmail test account.

**Local-only mode (no cloud).** The Discovery architecture explicitly allows "the user's machine" as a host (`architecture.md` §3). The full stack can run on one laptop with `docker compose up`; this is also the recommended way to run Naukri scraping if the cloud host's IP gets blocked (`problem-statement.md` §7).

---

## 3. Component Execution Environments

### 3.1 Summary

| Component | Runtime | Process model | Replicas | Persistent state | Host |
|---|---|---|---|---|---|
| Web + Gateway (`apps/web`) | Node 20, Next.js 16 App Router | Serverless functions + static assets | Managed by Vercel | None (state in Postgres) | Vercel |
| Discovery (`services/discovery`) | Python 3.11, FastAPI, uvicorn | `api` process + `worker` process (same image) | 1 | None required; CSV export dir optional | Persistent host |
| Tailoring (`services/tailoring`) | Node 20, Next.js API routes or Fastify, Prisma client | `api` process + `worker` process (same image) | 1 | Generated PDFs (volume or object storage) | Persistent host **[Decision]** |
| Outreach (`services/outreach`) | Python 3.11, FastAPI, uvicorn | `api` process + `worker` process (same image) | **Exactly 1** | OAuth `token.json` (volume) | Persistent host |
| Database | PostgreSQL | Managed | n/a | All pipeline state | Neon / Supabase |

### 3.2 Why Tailoring defaults to the persistent host **[Decision]**

`architecture.md` §3 allows Tailoring on Vercel Pro (`maxDuration=60`) *or* the persistent host. This plan picks the persistent host because:

1. The async model uses a worker loop (`SELECT … FOR UPDATE SKIP LOCKED`, lease and heartbeat per `EC-H8.4`). A long-lived loop cannot run on serverless functions.
2. Server-side PDF generation (`renderToBuffer`, fonts bundled locally) writes files that must be served later from `/v1/tailor-runs/{run_id}/files/{name}`. Serverless filesystems are ephemeral.
3. A 5-7 call LLM run with stagger and 429 backoff can exceed a 60 s function limit (`problem-statement.md` §3.2).
4. It removes the Vercel Pro dependency.

Fallback: if Tailoring must run on Vercel, tasks must be executed inside request handlers in short slices, and PDFs must go to object storage. This is untested in the documents; treat it as a variant, not the default.

### 3.3 Per-component notes

**Discovery**
- Needs a **real Chrome binary** for Naukri (`undetected-chromedriver`). If Chrome is missing or Naukri blocks the host, the source reports `degraded` (`error: "blocked"` or a missing-binary error) and RemoteOK/Wellfound continue (`implementation-plan.md` Step 2.4, `EC-H1.1`).
- **[Proposed]** If Naukri needs a non-headless browser, run Chrome under `Xvfb` inside the container rather than on a desktop host. Verify against the existing `job-agent` scraper before relying on it; the documents do not say whether the current scraper is headless.
- Scraping runs in the **worker process only**, never in the API process.
- Outbound-network dependent: `undetected-chromedriver` fetches a matching driver at runtime, so the container needs outbound HTTPS.

**Tailoring**
- Prisma is used as a **client only**: `npx prisma generate` at build, never `prisma migrate`. The schema source of truth is `db/migrations/` (`EC-H8.12`). See §8.3.
- Fonts for PDFs are bundled in the image (no CDN) (`implementation-plan.md` Step 3.6).
- LLM concurrency stays low to respect Groq's 30 RPM free tier (see §6.3 on the 2-vs-5 conflict).

**Outreach**
- **Run exactly one replica with one worker.** Reasons: randomized 3-8 s send throttle, in-process LLM cooldown (`LLM_SESSION_DISABLED` with TTL), session counter semantics, and exactly-once send guarantees are all simpler and safer with a single dispatcher. Scaling out is a non-goal for a single-user tool.
- Needs a durable place for the Gmail OAuth token (`implementation-plan.md` Step 9.1).
- Gmail API is the default send method. Many PaaS hosts block SMTP port 587, so SMTP is a local/VPS option only (`EC-H6.13`, 10 s connect timeout, `smtp_unreachable`).

**Web + Gateway**
- Holds no scraping, scoring or sending logic. It sequences calls, owns `pipeline_jobs`, and enforces the state machine (`architecture.md` §4.1).
- Server-to-service calls use a 60 s `AbortController` timeout, so every downstream call must be short; long work is task-polled via SSE (`implementation-plan.md` Steps 5.1, 5.5).
- `SERVICE_TOKEN` and the approval-token secret are **server-side only**; never prefixed `NEXT_PUBLIC_`.

---

## 4. Hosting Targets

### 4.1 Web + Gateway → Vercel

| Setting | Value |
|---|---|
| Framework | Next.js |
| Root Directory | `apps/web` |
| "Include source files outside of the Root Directory" | **Enabled** **[Decision]** — required so `packages/contracts` (npm workspace) resolves during build |
| Install command | `npm ci` (run at repo root by Vercel when workspaces are included) |
| Build command | `npm run build` (generated contract files are committed; the drift check runs in CI, not in the Vercel build) |
| Node version | 20.x (matches `engines` in root `package.json`) |
| Env vars | §6.1 |
| Function duration | Default is sufficient; no route should wait on a long downstream call |

### 4.2 Services → Persistent host

**[Decision] Primary: a single VPS running `docker compose`**, with a reverse proxy terminating TLS. This keeps all three services on one machine (one place for volumes, secrets and logs) and satisfies "persistent host (Render/Railway/VPS)".

| Item | Choice |
|---|---|
| OS | Ubuntu LTS with Docker Engine + compose plugin |
| Reverse proxy | **[Proposed]** Caddy (automatic TLS) in compose; routes `discovery.<domain>`, `tailoring.<domain>`, `outreach.<domain>` to the internal ports |
| Exposure | Only 443 (and 22 for SSH, key-only) is open. Service ports bind to the internal Docker network, not to `0.0.0.0` |
| Auth between Gateway and services | `Authorization: Bearer $SERVICE_TOKEN` over HTTPS |
| Firewall | Deny-all inbound except 443/22. Vercel has no fixed egress IPs on standard plans, so IP allow-listing the Gateway is **not** reliable; the bearer token and TLS are the control **[Gap]** |

**Alternative: Render or Railway**, one service per component:

| Service | Type | Disk | Notes |
|---|---|---|---|
| discovery | Docker web service + background worker | none | Needs the Chrome image; if the platform cannot run it, Naukri degrades |
| tailoring | Docker web service + background worker | persistent disk for PDFs (or object storage) | |
| outreach | Docker web service + background worker, **1 instance** | persistent disk for `token.json` | Prefer Gmail API (SMTP port blocking) |

On either option, run the worker as a separate process from the API (same image, different command). On PaaS this means a second service/dyno per component.

### 4.3 Database → Neon or Supabase PostgreSQL

| Item | Detail |
|---|---|
| Roles | `migrator` (DDL, used only by the release step) and `app_role` (DML only). `REVOKE UPDATE, DELETE ON events FROM app_role` (`implementation-plan.md` Step 1.1) |
| Connection strings | **Pooled** URL for the Gateway (serverless functions open many short connections). **Direct** URL for services on the persistent host and for migrations |
| Prisma (Tailoring) | Use the direct URL, or the pooled URL with the pooler-compatibility flag your provider documents |
| TLS | Required (`sslmode=require`) |
| Backups | Provider point-in-time recovery if available, **plus** a manual `pg_dump` immediately before every `migrate deploy` (`implementation-plan.md` Step 9.5) |
| Time zone | Store UTC; convert at display (`EC-H8.11`) |

---

## 5. Dependency Management

### 5.1 Pinned runtimes

| Runtime | Pin | Where |
|---|---|---|
| Node.js | 20 | `.nvmrc`, root `package.json` `engines`, Docker base `node:20-slim`, Vercel setting |
| Python | 3.11 | `.python-version`, Docker base `python:3.11-slim`, CI `setup-python` |
| PostgreSQL | One major version used by compose, CI and the managed DB | `docker-compose*.yml`, provider setting |

### 5.2 Node workspace

Root `package.json` workspaces (from `implementation-plan.md` Step 0.3): `["apps/*", "services/tailoring", "packages/contracts/zod"]`.

| Rule | Detail |
|---|---|
| Lockfile | One root `package-lock.json`, committed |
| Install | `npm ci` only (never `npm install`) in CI, Docker and Vercel |
| Contracts | `npm run contracts:jsonschema` (zod-to-json-schema) writes `packages/contracts/jsonschema/*.json` |
| Tailoring | `npx prisma generate` before build; `@react-pdf/renderer` used server-side via `renderToBuffer` |
| Audit | `npm audit` in CI; highs must be resolved before release (Step 8.3) |

### 5.3 Python services

Each of `services/discovery` and `services/outreach` has its own dependency file (`implementation-plan.md` Step 0.3 allows `pyproject.toml` or per-service `requirements.txt`).

**[Decision]** Per-service `requirements.in` (top-level, human-edited) compiled to a fully pinned `requirements.txt` with `pip-tools`; the compiled file is what Docker installs. Add `pip-audit` in CI.

| Service | Must include | Must remove / avoid |
|---|---|---|
| discovery | `fastapi`, `uvicorn`, `pydantic` (v2), `psycopg` (Postgres driver), `requests`, `beautifulsoup4`, `selenium`, `undetected-chromedriver`, Firecrawl client | `streamlit` and any CLI-only UI deps; `sentence-transformers` (embedding matching is post-v1; it would bloat the image) |
| outreach | `fastapi`, `uvicorn`, `pydantic` (v2), `python-multipart`, `psycopg`, Google API client + auth libraries (Gmail), Groq client | `streamlit`. The current Closer `requirements.txt` **omits** `fastapi`, `uvicorn`, `pydantic`, `python-multipart` and must be corrected (`implementation-plan.md` Step 9.1) |
| contracts (dev/CI only) | `datamodel-code-generator` | Not installed in production images |

Generated Pydantic models (`packages/contracts/pydantic/models.py`) are committed and copied into each Python image at build. They are **not** generated at deploy time.

### 5.4 Contract drift gate

`scripts/check-contracts.sh` regenerates JSON Schema and Pydantic models and runs `git diff --exit-code packages/contracts`. It is a required CI check; a failing drift check blocks every deploy (`implementation-plan.md` Step 0.4, `EC-H8.1`). Shared job-id vectors (`packages/contracts/vectors/job_id.json`) must pass in both TypeScript and Python (`EC-H8.2`).

### 5.5 System packages (Docker)

| Image | System packages |
|---|---|
| discovery | Google Chrome (stable), fonts, `xvfb` if headful is required **[Proposed]** |
| tailoring | Bundled font files for PDF (copied into the image, no network at runtime) |
| outreach | None beyond the base image |

---

## 6. Environment Variables

### 6.1 Principles

1. Secrets exist **only** in the environment of the service that needs them. The UI never receives them (`architecture.md` §9.4).
2. Every service has its own `.env.example` with every variable, a safe default or an empty placeholder, and **no real values**.
3. A variable named `NEXT_PUBLIC_*` is public by definition. Only `NEXT_PUBLIC_GATEWAY_URL` is allowed to carry that prefix.
4. Missing **required** variables must stop the service at startup with a clear message (fail closed). Safety variables parse truthy strings explicitly; `DRY_RUN` defaults to `true` when unset or unparsable (`architecture.md` §9.1).
5. Variables marked **[Proposed]** are not in `architecture.md` §11; add them to §11 when adopted so the single configuration table stays authoritative.

### 6.2 Variables by service

**Legend:** 🔒 secret · R = required (no default) · From = `A11` means `architecture.md` §11; otherwise the cited source.

#### Web + Gateway (`apps/web`)

| Variable | R | Secret | Default | Purpose | From |
|---|---|---|---|---|---|
| `NEXT_PUBLIC_GATEWAY_URL` | yes | no | `http://localhost:3000` | Public base URL of the Gateway (build-time) | A11 |
| `DATABASE_URL` | yes | 🔒 | `sqlite:///dev.db` (dev only) | **Pooled** Postgres URL for `pipeline_jobs` and `events` reads | A11 |
| `SERVICE_TOKEN` | yes | 🔒 | none | Bearer token sent to all three services | A11 |
| `DISCOVERY_URL` | yes | no | `http://localhost:8001` | Discovery base URL (server-side) | [Proposed] (`impl` 9.1 says "service URLs") |
| `TAILORING_URL` | yes | no | `http://localhost:8002` | Tailoring base URL | [Proposed] |
| `OUTREACH_URL` | yes | no | `http://localhost:8003` | Outreach base URL | [Proposed] |
| `APPROVAL_TOKEN_SECRET` | yes | 🔒 | none | Signs short-lived approval tokens bound to `draft_id` + body hash (`EC-H6.5`) | [Proposed] |
| `MASTER_MATCH_THRESHOLD` | no | no | `65` | Auto-select threshold | `impl` 7.1 |
| `MASTER_MAX_AUTO_TAILOR` | no | no | `5` | Auto-tailor cap per day | `impl` 7.1 |
| `MASTER_TAILOR_CONCURRENCY` | no | no | `2` | Tailoring concurrency in master run ("make it a setting") | `impl` 7.2 |

#### Discovery (`services/discovery`)

| Variable | R | Secret | Default | Purpose | From |
|---|---|---|---|---|---|
| `DATABASE_URL` | yes | 🔒 | `sqlite:///dev.db` (dev only) | Direct Postgres URL | A11 |
| `SERVICE_TOKEN` | yes | 🔒 | none | Expected bearer token | A11 |
| `FIRECRAWL_API_KEY` | for Wellfound | 🔒 | none | Wellfound via Firecrawl; absence or quota → source `degraded` (`firecrawl_quota_exceeded`) | A11 |
| `SCRAPE_DELAY_SECONDS` | no | no | `2.5` | Politeness delay, applied with jitter | A11 |
| `CORS_ALLOWED_ORIGINS` | no | no | localhost only | Explicit allow-list; **never `*`** | A11 |
| `PORT` | no | no | `8001` | Listen port (PaaS injects its own) | `impl` 9.1 |
| `REMOTEOK_CACHE_TTL_SECONDS` | no | no | `60` | Minimum interval between RemoteOK calls; reuse cached results (`EC-H1.18`) | [Proposed] |
| `CHROME_BIN` | no | no | auto-detect | Path to Chrome for Naukri | [Proposed] |

#### Tailoring (`services/tailoring`)

| Variable | R | Secret | Default | Purpose | From |
|---|---|---|---|---|---|
| `DATABASE_URL` | yes | 🔒 | `sqlite:///dev.db` (dev only) | Direct Postgres URL (Prisma client) | A11 |
| `SERVICE_TOKEN` | yes | 🔒 | none | Expected bearer token | A11 |
| `GROQ_API_KEY` | yes | 🔒 | none | LLM access | A11 |
| `GROQ_MODEL` | no | no | `llama-3.3-70b-versatile` | Abstracts model deprecation; checked at startup (`EC-H2.9`) | A11 |
| `LLM_TIMEOUT` | no | no | `30` | Seconds per LLM call | A11 |
| `LLM_MAX_CONCURRENCY` | no | no | `2` | Concurrent LLM calls (see §6.3) | [Proposed] (`EC-H2.8`) |
| `CORS_ALLOWED_ORIGINS` | no | no | localhost only | Explicit allow-list | A11 |
| `PORT` | no | no | `8002` | Listen port | `impl` 9.1 |
| `FILE_STORAGE_PATH` | no | no | `/var/lib/tailoring/files` | Directory (mounted volume) for generated PDFs | [Proposed] |

#### Outreach (`services/outreach`)

| Variable | R | Secret | Default | Purpose | From |
|---|---|---|---|---|---|
| `DATABASE_URL` | yes | 🔒 | `sqlite:///dev.db` (dev only) | Direct Postgres URL | A11 |
| `SERVICE_TOKEN` | yes | 🔒 | none | Expected bearer token | A11 |
| `GROQ_API_KEY` | for LLM mode | 🔒 | none | Optional; without it compose falls back to templates (`fallback_used: true`) | A11 |
| `GROQ_MODEL` | no | no | `llama-3.3-70b-versatile` | | A11 |
| `LLM_TIMEOUT` | no | no | `30` | | A11 |
| `SEND_METHOD` | no | no | `gmail_api` | `gmail_api` or `smtp`; **no automatic fallback** between them (`EC-H6.12`) | A11 |
| `SENDER_NAME` | yes | no | none | From display name; must equal the candidate name in the ledger (`EC-H4.5`) | A11 |
| `SMTP_HOST`, `SMTP_PORT` | SMTP only | no | Gmail defaults | SMTP path | A11 |
| `SMTP_USER` | yes | no | none | **Must equal the OAuth account email**; used by `verify_sender_alignment` | A11, `impl` 9.2 |
| `SMTP_PASSWORD` | SMTP only | 🔒 | none | App password | A11 |
| `DRY_RUN` | no | no | `true` | Safety flag. **Env-only; no UI toggle**; changing it requires a restart (`impl` 4.1, `EC-H8.18`) | A11 |
| `MAX_SENDS_PER_SESSION` | no | no | `5` | Session cap | A11 |
| `MAX_SENDS_PER_DAY` | no | no | `10` | Daily cap (never above 50). `0` = emergency stop | A11, `impl` 9.5 |
| `SEND_DELAY_MIN`, `SEND_DELAY_MAX` | no | no | `3`, `8` | Randomized seconds before each real send | A11 |
| `CORS_ALLOWED_ORIGINS` | no | no | localhost only | Explicit allow-list | A11 |
| `PORT` | no | no | `8003` | Listen port | `impl` 9.1 |
| `APPROVAL_TOKEN_SECRET` | yes | 🔒 | none | Same value as the Gateway; verifies approval tokens (`EC-H6.5`) | [Proposed] |
| `GMAIL_CREDENTIALS_PATH` | Gmail API | 🔒 (file) | `/run/secrets/credentials.json` | OAuth client file | [Proposed] |
| `GMAIL_TOKEN_PATH` | Gmail API | 🔒 (file) | `/var/lib/outreach/token.json` | OAuth token on a persistent volume | [Proposed] |
| `USER_TIMEZONE` | no | no | `Asia/Calcutta` | Window for the daily cap and "today" (`EC-H6.14`) | [Proposed] |
| `DEDUPE_WINDOW_DAYS` | no | no | `30` | Duplicate-recipient cooling-off (`impl` 4.4, "configurable") | [Proposed] |
| `DRAFT_TTL_HOURS` | no | no | `24` | Draft expiry, recompose required (`EC-H6.6`) | [Proposed] |
| `WARMUP_SCHEDULE` | no | no | `3,5,8,10` | Per-day cap ramp by account age (`EC-H8.19`) | [Proposed] |
| `SMTP_CONNECT_TIMEOUT` | no | no | `10` | Seconds (`EC-H6.13`) | [Proposed] |

### 6.3 Conflict to resolve: LLM concurrency **[Gap]**

`architecture.md` §9.5 says bullet rewrites use "a concurrency cap of 5", while `implementation-plan.md` (Step 7.2, risk register) and `EC-H2.8` say concurrency **2** to stay under Groq's 30 RPM free tier. This plan sets `LLM_MAX_CONCURRENCY=2` by default and treats 5 as an opt-in for paid tiers. Update `architecture.md` §9.5 to match.

### 6.4 Secret handling per target

| Target | Where secrets live | Notes |
|---|---|---|
| Local | `.env` per service (git-ignored) copied from `.env.example` | Compose reads `env_file:` |
| CI | CI secret store; **fake** keys for tests | Real Groq/Gmail credentials never reach CI |
| Vercel | Project Environment Variables (Production scope only for secrets) | `SERVICE_TOKEN`, `DATABASE_URL`, `APPROVAL_TOKEN_SECRET` server-side only |
| Persistent host | Compose `env_file` with mode `600` owned by the deploy user, or the platform's secret store | Not committed; not baked into images |
| OAuth files | `credentials.json` mounted read-only at `/run/secrets/`; `token.json` on a persistent volume (it is rewritten on refresh) | Directory mode `700` |

**Generation and rotation**

| Secret | Generate | Rotate when |
|---|---|---|
| `SERVICE_TOKEN` | 32+ random bytes (e.g. `openssl rand -hex 32`) | Suspected exposure; rotate on Gateway and all three services together |
| `APPROVAL_TOKEN_SECRET` | Same method; **different** value from `SERVICE_TOKEN` | Suspected exposure; invalidates pending approvals (acceptable) |
| `GROQ_API_KEY`, `FIRECRAWL_API_KEY` | Provider console | Suspected exposure or leaked log line |
| OAuth client secret | Google Cloud console | If `credentials.json`/`token.json` were ever tracked: **rotate and purge history** with `git filter-repo` before pushing anywhere (`implementation-plan.md` Step 0.3) |

**Leak prevention (`EC-H8.13`, `EC-H7.7`)**: pre-commit secret scan and the same scan in CI; log scrubber for `gsk_` and token patterns; error envelopes never echo configuration; CI greps logs and `events` payloads for secret patterns and raw resume/JD text.

---

## 7. Container Images and Local Orchestration

### 7.1 Image rules

- One Dockerfile per service, built from the **repo root** context (so `packages/contracts` is available).
- Multi-stage builds; run as a **non-root** user.
- Tag with the git SHA (`<service>:<sha>`) **and** keep the previously released tag so rollback is a redeploy (`implementation-plan.md` Step 9.5).
- `HEALTHCHECK` calls `/healthz`.
- No secrets, no `.env`, no `token.json`, no `*.db`, no `data/*.csv` in any image layer (enforce with `.dockerignore`, mirroring `.gitignore`).

### 7.2 Reference Dockerfiles (sketches)

**Discovery**

```dockerfile
FROM python:3.11-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends \
      wget gnupg ca-certificates xvfb fonts-liberation \
 && wget -qO- https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor > /usr/share/keyrings/chrome.gpg \
 && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/chrome.list \
 && apt-get update && apt-get install -y --no-install-recommends google-chrome-stable \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY services/discovery/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY packages/contracts/pydantic ./contracts
COPY services/discovery/src ./src
RUN useradd -m app && chown -R app /app
USER app
HEALTHCHECK CMD python -c "import urllib.request,sys; urllib.request.urlopen('http://localhost:8001/healthz')"
CMD ["uvicorn", "src.api:app", "--host", "0.0.0.0", "--port", "8001"]
```

The worker uses the same image with a different command (for example `python -m src.worker`). The sketch assumes an amd64 host; adjust the Chrome install for arm64.

**Tailoring**

```dockerfile
FROM node:20-slim AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/contracts ./packages/contracts
COPY services/tailoring ./services/tailoring
RUN npm ci --workspace services/tailoring --include-workspace-root \
 && npx prisma generate --schema services/tailoring/prisma/schema.prisma \
 && npm run build --workspace services/tailoring

FROM node:20-slim
WORKDIR /repo
COPY --from=build /repo ./
RUN useradd -m app && mkdir -p /var/lib/tailoring/files && chown -R app /var/lib/tailoring /repo
USER app
CMD ["npm", "start", "--workspace", "services/tailoring"]
```

**Outreach**

```dockerfile
FROM python:3.11-slim
WORKDIR /app
COPY services/outreach/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY packages/contracts/pydantic ./contracts
COPY services/outreach/src ./src
RUN useradd -m app && mkdir -p /var/lib/outreach && chown -R app /app /var/lib/outreach
USER app
CMD ["uvicorn", "closer.api:app", "--app-dir", "src", "--host", "0.0.0.0", "--port", "8003"]
```

Adjust module paths to match the repository layout in `architecture.md` §10 (`services/outreach/src/closer/api.py`).

### 7.3 `docker-compose.yml` (shape)

```yaml
services:
  postgres:
    image: postgres:<pinned-major>
    environment: { POSTGRES_DB: copilot, POSTGRES_USER: migrator, POSTGRES_PASSWORD: ${PG_PASSWORD} }
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck: { test: ["CMD-SHELL", "pg_isready -U migrator -d copilot"], interval: 5s, retries: 10 }

  migrate:                       # one-shot release step
    image: postgres:<pinned-major>
    depends_on: { postgres: { condition: service_healthy } }
    volumes: [./db/migrations:/migrations:ro]
    command: ["sh", "-c", "for f in /migrations/*.sql; do psql $$DATABASE_URL_MIGRATOR -f $$f; done"]
    env_file: [./.env.migrator]

  discovery:
    build: { context: ., dockerfile: services/discovery/Dockerfile }
    env_file: [./services/discovery/.env]
    depends_on: { migrate: { condition: service_completed_successfully } }
    shm_size: "1gb"              # Chrome needs shared memory
  discovery-worker:
    build: { context: ., dockerfile: services/discovery/Dockerfile }
    command: ["python", "-m", "src.worker"]
    env_file: [./services/discovery/.env]
    shm_size: "1gb"

  tailoring:
    build: { context: ., dockerfile: services/tailoring/Dockerfile }
    env_file: [./services/tailoring/.env]
    volumes: [tailoring_files:/var/lib/tailoring/files]
  tailoring-worker:
    build: { context: ., dockerfile: services/tailoring/Dockerfile }
    command: ["npm", "run", "worker", "--workspace", "services/tailoring"]
    env_file: [./services/tailoring/.env]
    volumes: [tailoring_files:/var/lib/tailoring/files]

  outreach:
    build: { context: ., dockerfile: services/outreach/Dockerfile }
    env_file: [./services/outreach/.env]
    volumes: [outreach_state:/var/lib/outreach, ./secrets/credentials.json:/run/secrets/credentials.json:ro]
    deploy: { replicas: 1 }
  outreach-worker:
    build: { context: ., dockerfile: services/outreach/Dockerfile }
    command: ["python", "-m", "closer.worker"]
    env_file: [./services/outreach/.env]
    volumes: [outreach_state:/var/lib/outreach]
    deploy: { replicas: 1 }

  web:                           # local only; production web runs on Vercel
    build: { context: ., dockerfile: apps/web/Dockerfile }
    env_file: [./apps/web/.env.local]
    ports: ["3000:3000"]

volumes: { pgdata: {}, tailoring_files: {}, outreach_state: {} }
```

Production on the VPS uses the same file without the `web` service and with a `caddy` service in front. The worker command names above are placeholders **[Proposed]**; the documents specify the worker behavior (Step 1.2) but not its entrypoint.

### 7.4 Ports

| Service | Internal port | Public exposure |
|---|---|---|
| web (local) | 3000 | `localhost:3000` |
| discovery | 8001 | via reverse proxy only |
| tailoring | 8002 | via reverse proxy only |
| outreach | 8003 | via reverse proxy only |
| postgres | 5432 | local only; managed DB in production |

---

## 8. Database Deployment

### 8.1 Migrations

- All DDL lives in `db/migrations/` (one directory, ordered, additive in v1). Tables: `searches`, `jobs`, `candidate_profiles`, `tailoring_runs`, `bullet_decisions`, `evidence_ledgers`, `outreach_drafts`, `outreach_attempts`, `optouts`, `events`, `tasks`, `pipeline_jobs` (`architecture.md` §8, `implementation-plan.md` Steps 1.1-1.2, 5.2).
- The `migrate` step is run by the **release pipeline**, never by a service at startup.
- Each service, on startup, checks the schema version and **refuses to start on mismatch** (`EC-H8.12`). Store the version in a `schema_version` table written by the last migration **[Proposed]**.
- Take a backup before each `migrate deploy`. Roll **forward** to fix schema problems; v1 migrations are additive (`implementation-plan.md` Step 9.5).

### 8.2 Constraints that must exist in production

Verify after the first migration (Phase 1 acceptance):

| Constraint | Verification |
|---|---|
| `outreach_drafts.run_id NOT NULL` with FK to `evidence_ledgers(run_id)` | Insert a draft without a ledger → fails |
| `one_send_per_draft` unique partial index on `outreach_attempts(draft_id) WHERE status = 'sent'` | Insert a second `sent` row → fails |
| `events`: no `UPDATE`/`DELETE` for `app_role` | `UPDATE events …` as `app_role` → permission error |

### 8.3 Prisma alongside shared migrations **[Decision]**

Tailoring's Prisma schema currently targets SQLite. For the unified deployment:

1. Change the datasource provider to `postgresql`.
2. Align `schema.prisma` with the tables in `db/migrations/` (introspect with `prisma db pull` once, review, commit).
3. In the pipeline, run **only** `prisma generate`. Do not run `prisma migrate`, which would create a second migration history (`EC-H8.12`).

### 8.4 Worker task table additions **[Gap]**

`implementation-plan.md` Step 1.2 defines `tasks` with `status` and `attempts` but no lease columns, while `EC-H8.4` requires a lease with heartbeat (`locked_until`) and a reaper that re-queues expired leases. Add `locked_until TIMESTAMPTZ` and `locked_by TEXT` to the `tasks` migration, and run the reaper inside each service's worker loop.

---

## 9. Networking and Access Control

| Concern | Control |
|---|---|
| Browser → Gateway | HTTPS (Vercel). **User authentication is not defined in the documents [Gap]** — see §16 item 1 |
| Gateway → services | HTTPS + `Authorization: Bearer $SERVICE_TOKEN`; services return `401` otherwise (`EC-H8.14`) |
| CORS on services | Explicit allow-list from `CORS_ALLOWED_ORIGINS`. Wildcard `*` with credentials (current Closer behavior) must be removed. Since only the Gateway's server code calls services, the list may contain only the Gateway origin |
| Services → DB | TLS, `app_role`, direct URL |
| Services → internet | Discovery: Naukri, RemoteOK, Firecrawl. Tailoring/Outreach: Groq. Outreach: Gmail API (or SMTP). Everything else denied if the host firewall supports egress rules **[Proposed]** |
| Rate limiting | Basic rate limit on Gateway mutating routes (`implementation-plan.md` Step 8.3) |
| Payload limits | Size limits per contract field; reject early with `413` (`EC-H8.15`) |

---

## 10. Gmail / Outreach Deployment Specifics

1. **Choose Gmail API** on cloud hosts (SMTP port blocking, `EC-H6.13`). Use SMTP app passwords only for local runs.
2. **Complete the OAuth consent flow on a machine with a browser**, then place `token.json` on the Outreach volume (`GMAIL_TOKEN_PATH`). The server never runs an interactive consent flow.
3. **Publish the OAuth consent screen**, or document that tokens in "Testing" status expire after about 7 days (`problem-statement.md` §7, `EC-H6.11`). Surface expiry on `/healthz` for Outreach.
4. **Alignment check**: `SMTP_USER` must equal the OAuth account. Outreach calls `users.getProfile` at startup and before every dispatch; mismatch returns `auth_error` and sends nothing (`EC-H6.10`).
5. **Required headers** on every message: `Reply-To`, `List-Unsubscribe` (mailto) with `List-Unsubscribe-Post`, `X-Mailer`; plain text only; headers set through the `EmailMessage` API, never string concatenation (`EC-H6.7`).
6. **OAuth scopes** must cover creating drafts, sending, and the Sent/Drafts lookup used to reconcile `pending` attempts by `Message-ID` (`EC-H6.8`). The documents do not name scopes; confirm the minimal set against the existing Closer code and record it here **[Gap]**.
7. **Startup reconciliation**: on boot, Outreach reconciles `pending` attempts against the provider before accepting dispatches (`EC-H6.8`, `EC-H6.17`).
8. **Dispatch is a queued task** (`202` + polling) because of the 3-8 s throttle (`EC-H6.15`). `architecture.md` §6.8 shows a synchronous response; align the contract text **[Gap]**.
9. **Warm-up**: 2-3 sends/day in week 1, rising slowly; the cap ramp is controlled by `WARMUP_SCHEDULE` and never exceeds `MAX_SENDS_PER_DAY` (hard ceiling 50).
10. **Single replica, single worker** (see §3.3).

---

## 11. CI/CD Pipeline

### 11.1 CI (every push and pull request)

| Stage | Command / check | Blocks merge |
|---|---|---|
| Contract drift | `scripts/check-contracts.sh` | Yes |
| ID vectors | TS + Python tests against `packages/contracts/vectors/job_id.json` | Yes |
| Unit | `vitest`, `pytest` (SQLite allowed here only) | Yes |
| Service integration | `docker compose -f docker-compose.test.yml up` with Postgres and fake Groq/Gmail/scrapers | Yes |
| 14 mandatory scenarios | Scripted E2E in dry run (Playwright for UI, API script for headless) | Yes |
| Coverage | ≥ 90% on guards, validators and the transition table | Yes |
| Security | `npm audit`, `pip-audit` (no highs); secret scan; log/event grep for raw resume/JD and secret patterns | Yes |
| Image build | Build the three service images, tag with git SHA | Yes |
| Every Critical `EC-*` | Maps to at least one automated test (`edge-cases.md` §13) | Tracked |

### 11.2 CD (merge to `main` → production)

Order matters: **contracts → producers → consumers** (`EC-H8.1`). Additive contract changes are deployed producer-first; a consumer must tolerate additive minors and reject unknown majors.

```mermaid
flowchart LR
    A["CI green"] --> B["pg_dump backup"]
    B --> C["migrate (migrator role)"]
    C --> D["deploy Discovery\n(producer of Job)"]
    D --> E["deploy Tailoring\n(producer of ledger)"]
    E --> F["deploy Outreach\n(consumer of ledger)"]
    F --> G["deploy Web + Gateway\n(consumer of all)"]
    G --> H["smoke tests"]
```

| Step | Detail |
|---|---|
| Backup | `pg_dump` taken and verified non-empty |
| Migrate | Applies `db/migrations` with the `migrator` role |
| Persistent services | Pull SHA-tagged images, `docker compose up -d` per service in the order above; wait for `/healthz` before the next |
| Vercel | Deploy from `main`; promote only after services are healthy |
| Safety gate | The pipeline **never** modifies `DRY_RUN`. Changing it is a manual, separate action (§14.4) |
| Failure | Any failed health check halts the release; run §13 |

---

## 12. Observability and Operations

| Item | Detail |
|---|---|
| Health | `/healthz` on every service; the Gateway aggregates into `/api/health` (`implementation-plan.md` Step 8.4). Outreach's health includes token expiry and alignment status |
| Startup checks | Schema version (`EC-H8.12`); Groq model availability returning `llm_model_unavailable` on failure (`EC-H2.9`); Outreach alignment (`users.getProfile`) |
| Logs | Structured JSON with `request_id` and `job_id` across services; **never** raw resume/JD text or secrets (`EC-H7.7`). Rotate Docker logs (`max-size`, `max-file`) |
| Audit | `events` is append-only; CSV export is generated from the database, with formula-injection escaping and `utf-8-sig` (`EC-H7.5`) |
| Alerts surfaced in UI | `pipeline.run_aborted`, repeated `auth_error`, Naukri `degraded`, token nearing expiry |
| Time | UTC in storage; caps use `USER_TIMEZONE` (`Asia/Calcutta`) |
| Backups | Provider PITR + pre-migration dumps; test a restore once before go-live |
| Disk | Alert on the Tailoring volume and Docker disk usage |
| Resource sizing | **[Proposed starting points, not measured]** Discovery ≥ 2 GB RAM (Chrome) with `shm_size: 1gb`; Tailoring and Outreach 512 MB-1 GB each. Revisit after the first end-to-end run |

---

## 13. Rollback and Emergency Procedures

| Situation | Action |
|---|---|
| Bad Web release | Vercel: promote the previous deployment |
| Bad service release | Redeploy the previously tagged image for that service (`implementation-plan.md` Step 9.5) |
| Bad migration | Restore from the pre-migration dump only if data was damaged; otherwise **fix forward** (additive migrations) |
| **Stop all sending immediately** | Set `MAX_SENDS_PER_DAY=0` on Outreach and restart only that service. Other services keep running |
| Return to safe mode | Set `DRY_RUN=true` on Outreach and restart |
| Suspected credential leak | Rotate the affected secret(s) per §6.4, redeploy; if OAuth files were exposed, revoke the token in the Google account and re-run the consent flow |
| Naukri blocked | Leave Discovery running (source `degraded`), or run Discovery locally for Naukri; do not escalate evasion (`problem-statement.md` §6 non-goals) |
| Worker crash mid-task | Lease expires and the reaper re-queues once; max attempts then `failed` (`EC-H8.4`). Sends are never auto-retried (`EC-H6.9`) |

---

## 14. Go-Live Procedure

### 14.1 Pre-deploy checklist (from `implementation-plan.md` Step 9.2)

- [ ] All variables in §6 set per service; no secret appears in the repo or any image layer.
- [ ] `DRY_RUN=true`, `MAX_SENDS_PER_SESSION=5`, `MAX_SENDS_PER_DAY=10` (or the warm-up value).
- [ ] `CORS_ALLOWED_ORIGINS` contains the Vercel production URL on every service; no wildcard.
- [ ] `SERVICE_TOKEN` identical on Gateway and all services; `APPROVAL_TOKEN_SECRET` identical on Gateway and Outreach.
- [ ] Google OAuth consent screen published (or 7-day expiry accepted and documented); `SMTP_USER` equals the OAuth account.
- [ ] Database constraints verified (§8.2); schema-version check passes on all services.
- [ ] Access protection in front of the Gateway is in place (§16 item 1).
- [ ] If the Closer repo ever tracked `token.json` / `credentials.json`: rotated and purged.

### 14.2 Must-fix before `DRY_RUN=false` (`edge-cases.md` §11)

All twelve must have passing automated tests in CI:

| # | Case | Requirement |
|---|---|---|
| 1 | EC-H5.1 / EC-H1.21 | No guessed or scraped-private recipients; `origin` required |
| 2 | EC-H5.9 / EC-H5.10 | Email claims limited to the ledger; no invented relationships |
| 3 | EC-H4.1 | Stale ledger versions cannot ground a send |
| 4 | EC-H6.1 / 6.2 / 6.3 | Everything re-validated at dispatch (body, recipient, opt-out) |
| 5 | EC-H6.4 / 6.5 | Exactly-once send; approval token bound to draft and body hash |
| 6 | EC-H6.8 | Pending attempt written before the provider call |
| 7 | EC-H6.7 | No header injection from scraped fields |
| 8 | EC-H6.10 | `From` matches the OAuth account |
| 9 | EC-H7.1 | Opt-out matching normalized |
| 10 | EC-H2.1 / EC-H5.11 | Prompt-injection tests pass |
| 11 | EC-H3.1 / EC-H3.2 | Review gate enforced server-side; edits re-checked |
| 12 | EC-H8.13 | No secrets in repo, logs or errors |

### 14.3 Post-deploy smoke tests (`implementation-plan.md` Step 9.3)

1. `GET /api/health` shows all three services up.
2. Run the master workflow in dry run; confirm the review inbox is populated.
3. Complete the review gate for one job; confirm ledger and PDFs.
4. Compose; confirm the validation checklist all passes.
5. Dispatch in dry run; confirm a `dry_run` event and **zero** provider connections.
6. Export the Timeline CSV; confirm `job_id`, `run_id`, `draft_id` columns.

### 14.4 First real send (controlled; `implementation-plan.md` Step 9.4)

1. Set `DRY_RUN=false` on **Outreach only**; restart that service.
2. Use **your own second address** as recipient, origin `user_provided`.
3. Choose **Draft** first; inspect headers in Gmail Drafts (`Reply-To`, `List-Unsubscribe`, correct `From`).
4. **Send**; check Inbox vs Spam; open "Show original" and confirm SPF, DKIM and DMARC pass.
5. Capture screenshots of the Timeline entry and the received email as proof.
6. Set `DRY_RUN=true` again until real outreach is intended. The UI must show a persistent LIVE/DRY RUN badge; consider an idle auto-revert window (`EC-H8.18`).

---

## 15. Optional: Scheduled Runs (post-v1)

If a scheduler is added, it runs on the persistent host (cron calling the same master-run function). Scheduled runs are limited to **discovery, matching and tailoring**; they stop at the review inbox and **never** dispatch (`implementation-plan.md` Step 7.4). The scheduler must not hold `APPROVAL_TOKEN_SECRET`, so it cannot create approvals even by mistake.

---

## 16. Gaps and Conflicts Found in the Source Documents

These need a decision from you; the plan's current handling is in the right column.

| # | Gap / conflict | Where | Handling in this plan |
|---|---|---|---|
| 1 | **No user authentication is defined for the Gateway.** A public Vercel URL would expose search, tailoring and, critically, the send controls to anyone with the link | `architecture.md` has only service-to-service auth | **Add an access layer before go-live**: Vercel Deployment Protection / password protection, or an access proxy in front of the Gateway. Not specified in the documents; a small auth step may need to be added to the implementation plan |
| 2 | Master run is a long function (`discovery.search` → wait → `match` → tailor) written in `apps/web/lib/master-run.ts`; it cannot complete inside a short serverless invocation | `implementation-plan.md` Step 7.2 | Run it from the CLI/persistent host, **or** restructure it into short steps driven by task polling (as the Gateway already does for SSE). Pick one before Phase 7 |
| 3 | Tailoring on Vercel conflicts with the worker-loop and PDF-file model | `architecture.md` §3 vs `implementation-plan.md` Steps 1.2, 3.6 | Default to the persistent host (§3.2) |
| 4 | `tasks` table lacks lease/heartbeat columns required by `EC-H8.4` | `implementation-plan.md` Step 1.2 | Add `locked_until`, `locked_by` (§8.4) |
| 5 | Dispatch shown as synchronous in the contract but required to be a queued task | `architecture.md` §6.8 vs `EC-H6.15` | Treat as queued (§10.8); update the contract text |
| 6 | LLM concurrency 5 vs 2 | `architecture.md` §9.5 vs `implementation-plan.md` 7.2, `EC-H2.8` | Default 2 (§6.3) |
| 7 | Prisma migration history vs the single `db/migrations/` directory | Shapeshifter uses Prisma; `EC-H8.12` wants one directory | Prisma as client only (§8.3) |
| 8 | Several env vars needed by the edge-case mitigations are absent from the §11 configuration table (`USER_TIMEZONE`, `DRAFT_TTL_HOURS`, `DEDUPE_WINDOW_DAYS`, `WARMUP_SCHEDULE`, `APPROVAL_TOKEN_SECRET`, service URLs, Gmail file paths, …) | `architecture.md` §11 | Listed as **[Proposed]** in §6.2; fold into §11 |
| 9 | Gmail OAuth scopes are not specified | All documents | Confirm against code (§10.6) |
| 10 | Whether the existing Naukri scraper needs a headful browser is not stated | `problem-statement.md` §3.2 says "real Chrome binary"; §7 says "headful Chrome" | Verify; use Xvfb if needed (§3.3) |
| 11 | Gateway–service traffic crosses the public internet when the Gateway is on Vercel; `architecture.md` says "private network where possible" | `architecture.md` §9.4 | HTTPS + bearer token; IP allow-listing is not reliable from Vercel (§4.2) |
| 12 | Resource sizing and the choice of reverse proxy are not specified | — | Proposed starting points only (§12, §4.2) |

---

## 17. Quick Reference

**Start everything locally (dry run)**

```bash
cp services/discovery/.env.example services/discovery/.env     # repeat per service + apps/web
docker compose up -d postgres
docker compose run --rm migrate
docker compose up -d discovery discovery-worker tailoring tailoring-worker outreach outreach-worker web
curl localhost:3000/api/health
```

**Production release (summary)**

```text
CI green → pg_dump → migrate → discovery → tailoring → outreach → web → smoke tests
(DRY_RUN stays true; flipping it is a separate, manual step)
```

**Emergency stop:** `MAX_SENDS_PER_DAY=0` on Outreach, restart Outreach.
