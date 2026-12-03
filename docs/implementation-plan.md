
# Implementation Plan: Unified Job Search & Outreach Pipeline

> Implements `architecture.md` · Solves `problem-statement.md`
> Integrates: `job-agent` → `resume-shapeshifter` → `Cold-Email-Parser` ("The Closer")
> Version 1.0 · 2026-10-26 · Estimated duration: 4 weeks (one developer)

---

## 0. How to Read This Plan

- Work is split into **10 phases**. Each phase ends with a working, testable increment; never start a phase with the previous one red.
- Every step lists **files touched**, **commands**, and an **acceptance check**.
- "Master workflow" means: after the user submits a query, the system runs discovery, matching, tailoring, and drafting **automatically**, and pauses only at the two human gates (resume review, email approval). Nothing irreversible happens without a human click.
- Keep `DRY_RUN=true` for the entire build. The only real send happens in Phase 9.

```mermaid
gantt
    title Integration Timeline (working days)
    dateFormat  X
    axisFormat  Day %s

    section Foundation
    P0 Repo + contracts          :p0, 0, 2
    P1 Database + events         :p1, 2, 3
    section Services
    P2 Discovery service         :p2, 3, 6
    P3 Tailoring adapters        :p3, 6, 9
    P4 Outreach adapters         :p4, 9, 13
    section Integration
    P5 Gateway orchestrator      :p5, 13, 16
    P6 UI                        :p6, 16, 19
    P7 Master workflow runner    :p7, 19, 21
    section Release
    P8 Testing + hardening       :p8, 21, 24
    P9 Deploy + first real send  :p9, 24, 26
```

---

## Phase 0: Repository Consolidation & Contracts (Days 1-2)

**Goal:** One monorepo, one source of truth for every JSON shape.

### Step 0.1: Create the monorepo skeleton

```bash
mkdir job-search-copilot && cd job-search-copilot
git init
mkdir -p apps/web services/{discovery,tailoring,outreach} packages/contracts/{zod,jsonschema,pydantic} db/migrations docs scripts
```

### Step 0.2: Import the three projects with history

Use `git subtree` so history is preserved:

```bash
git subtree add --prefix=services/discovery <job-agent-repo-url> main
git subtree add --prefix=services/tailoring <resume-shapeshifter-repo-url> main
git subtree add --prefix=services/outreach  <cold-email-parser-repo-url> main
```

If the Cold-Email-Parser repo bundles the Next.js UI (`frontend/`) with the FastAPI backend, move the UI to `apps/web` only after Phase 6; until then leave it in place so the old flow keeps working as a reference.

### Step 0.3: Root tooling

- `package.json` with npm workspaces: `["apps/*", "services/tailoring", "packages/contracts/zod"]`.
- `pyproject.toml` (or per-service `requirements.txt`) for Python services; pin Python 3.11.
- `.gitignore`: `.env`, `.env.local`, `token.json`, `credentials.json`, `*.db`, `__pycache__/`, `data/*.csv`, `outreach_log.csv`, `.next/`, `node_modules/`.
- `.env.example` per service (copy variables from `architecture.md` Section 11).
- `docker-compose.yml` with `web`, `discovery`, `tailoring`, `outreach`, `postgres`.

**Secrets check (do this now):** the existing Closer repo contains `token.json` and `credentials.json`. Confirm neither is tracked; if they are, rotate the OAuth client secret and purge them from history (`git filter-repo`) before pushing anywhere.

### Step 0.4: Author the contracts package

`packages/contracts/zod/src/` (authoritative):

| File | Schemas |
|---|---|
| `common.ts` | `Envelope` (`schema_version`, `request_id`, `idempotency_key`), `ErrorEnvelope`, ID regexes |
| `job.ts` | `Job`, `SearchRequest`, `SearchResult`, `SourceStatus` |
| `profile.ts` | `CandidateProfile` |
| `match.ts` | `MatchRequest`, `MatchResult` |
| `tailor.ts` | `TailorRunRequest`, `TailoringRun` (extends existing schemas, adds `bullet_id`, `job_id`, `profile_id`), `DecisionsRequest` |
| `ledger.ts` | `EvidenceLedger`, `ApprovedClaim`, `ForbiddenClaim` |
| `outreach.ts` | `ComposeRequest`, `Draft`, `Validation`, `DispatchRequest`, `DispatchResult` |
| `event.ts` | `AuditEvent`, `EventType` enum |

Generation pipeline:

```bash
# zod -> JSON Schema
npm run contracts:jsonschema        # uses zod-to-json-schema, writes packages/contracts/jsonschema/*.json
# JSON Schema -> Pydantic
pip install datamodel-code-generator
datamodel-codegen --input packages/contracts/jsonschema --input-file-type jsonschema \
  --output packages/contracts/pydantic/models.py --output-model-type pydantic_v2.BaseModel
```

Add `scripts/check-contracts.sh` that regenerates and runs `git diff --exit-code packages/contracts`; wire into CI so drift fails the build.

### Step 0.5: ID helpers (one implementation per language, tested against shared vectors)

- `mint_job_id(url)` = `"job_" + sha256(normalize_url(url))[:16]`.
- Shared test vectors file `packages/contracts/vectors/job_id.json` (input URL → expected id). Both the TypeScript and Python implementations must pass it, so ids match across services.

**Acceptance:** `npm run contracts:build` succeeds; both ID implementations pass the vectors; CI drift check is green.

---

## Phase 1: Shared Database & Audit Events (Day 3)

**Goal:** One database, one append-only timeline, before any service writes to it.

### Step 1.1: Migrations

Write SQL migrations in `db/migrations/` for the tables listed in `architecture.md` Section 8: `searches`, `jobs`, `candidate_profiles`, `tailoring_runs`, `bullet_decisions`, `evidence_ledgers`, `outreach_drafts`, `outreach_attempts`, `optouts`, `events`, plus a `tasks` table (below).

Database-level safeguards (implement as constraints, not application code):

```sql
ALTER TABLE outreach_drafts ALTER COLUMN run_id SET NOT NULL;
ALTER TABLE outreach_drafts ADD FOREIGN KEY (run_id) REFERENCES evidence_ledgers(run_id);
CREATE UNIQUE INDEX one_send_per_draft ON outreach_attempts(draft_id) WHERE status = 'sent';
REVOKE UPDATE, DELETE ON events FROM app_role;
```

### Step 1.2: Task table for async work (no Redis needed)

```sql
CREATE TABLE tasks (
  task_id TEXT PRIMARY KEY, service TEXT, kind TEXT,
  status TEXT CHECK (status IN ('queued','running','done','failed')),
  payload JSONB, result JSONB, error JSONB,
  attempts INT DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ
);
```

Each service runs a small worker loop: `SELECT ... WHERE status='queued' FOR UPDATE SKIP LOCKED LIMIT 1`. This is enough for a single-user tool and removes a deployment dependency.

### Step 1.3: Event emitter libraries

- `services/tailoring/lib/events.ts` and `services/{discovery,outreach}/.../events.py`, each exposing `emit(type, job_id, ref, payload, actor, error=None)`.
- Rule: payloads contain lengths and hashes, never raw resume or JD text.

### Step 1.4: Local DB

```bash
docker compose up -d postgres
psql $DATABASE_URL -f db/migrations/001_init.sql
```

Use SQLite only for unit tests; run integration tests against Postgres.

**Acceptance:** migrations apply cleanly on an empty DB; an attempt to `UPDATE events` as the app role fails; inserting an `outreach_drafts` row without a ledger fails.

---

## Phase 2: Discovery Service (Days 4-6)

**Goal:** `job-agent` exposed as an async HTTP service that returns canonical `Job` records.

### Step 2.1: Refactor the pipeline into callable functions

`src/main.py` currently parses CLI args and runs everything. Extract:

```python
# services/discovery/src/pipeline.py
def run_search(query: str, sources: list[str], limit: int, max_age_days: int) -> SearchOutcome: ...
```

Keep the CLI as a thin caller of `run_search` so `python3 -m src.main --query "..."` still works and still writes the CSV export.

### Step 2.2: Add the fields the contracts require

| Change | File | Detail |
|---|---|---|
| Mint `job_id` | `processors/dedupe.py` | Normalize URL; fall back to `company\|title\|source` hash |
| `also_found_on` | `processors/dedupe.py` | When merging cross-platform duplicates, keep the highest-quality record and list the other sources |
| `apply_url`, `tags` | `scrapers/*.py`, `models.py` | RemoteOK provides both; Naukri/Wellfound: best-effort |
| `listing_contacts` | `processors/contacts.py` (new) | Regex emails from the description text only; never infer or construct addresses; drop `noreply@` style addresses |
| Plain-text `description` | `processors/normalize.py` | Strip HTML, normalize bullet glyphs, collapse whitespace |
| Per-source status | `pipeline.py` | Wrap each scraper in try/except; return `{status, count, error}` |
| Attribution | `pipeline.py` | RemoteOK link-back text always included in the response |

### Step 2.3: FastAPI layer

```python
# services/discovery/src/api.py
POST /v1/searches          -> 202 {search_id, status, parsed_query}   # inserts into tasks
GET  /v1/searches/{id}     -> status + jobs + source_status + attribution
GET  /v1/jobs/{job_id}     -> Job
GET  /healthz
```

- Validate request/response with generated Pydantic models.
- Require `Authorization: Bearer $SERVICE_TOKEN`.
- Worker persists `searches` and `jobs`, emits `search.completed` and one `job.discovered` per new job.

### Step 2.4: Operational constraints for scrapers

- Naukri: keep `undetected-chromedriver`, run in the worker process only. Document that the host needs Chrome installed; for cloud hosts without it, mark `naukri` as `degraded` rather than crashing.
- Enforce `SCRAPE_DELAY_SECONDS` (2.5 s) with jitter; check `robots.txt` before Naukri requests; RemoteOK at most one request per minute with response caching in the DB.
- Firecrawl: read quota errors and map them to `firecrawl_quota_exceeded`.

### Step 2.5: Tests

- Unit: dedupe merges (same job on two sources yields one `job_id` and `also_found_on`), contact extraction (valid, malformed, `noreply`), HTML stripping.
- Contract: response validates against the Pydantic `SearchResult`.
- Integration (recorded fixtures): RemoteOK JSON sample from the API docs; saved Naukri/Wellfound HTML.
- Regression: the existing test suite (Phase 8 of `job-agent`) must still pass.

**Acceptance:** `POST /v1/searches` with `"find machine learning intern roles in bangalore"` returns `202`; polling yields jobs with stable `job_id`s; killing one source yields `degraded` and the rest succeed; rerunning yields identical ids.

---

## Phase 3: Tailoring Service Adaptations (Days 7-9)

**Goal:** Resume Shapeshifter accepts a `job_id` instead of pasted text, enforces the review gate server-side, and emits the evidence ledger.

### Step 3.1: Persistent candidate profile

- New route `POST /v1/profiles` accepting `resume_raw` + candidate info; parses once with the existing resume-parser prompt and stores `resume_profile`.
- Every later tailor run reuses the stored profile (saves one LLM call per job and avoids inconsistent parses).

### Step 3.2: Shortlist pre-scorer (`/v1/match`)

- New `prompts/quick-match.ts`: one small JSON call per job (title, company, truncated JD → `match_score`, `top_matches`, `top_gaps`, `explanation`).
- Process in batches of 5 with the existing 50 ms stagger and 429 backoff.
- Failures per job go in `failed[]`; they never fail the batch.
- Always return `score_range = [score-10, score+10]` (clamped).
- Cache by `sha256(job description)`.

### Step 3.3: Accept `job_id` and add `bullet_id`

- `POST /v1/tailor-runs` takes `{profile_id, job}`; the service uses `job.description` as `jdRaw`. Remove the requirement for the client to paste anything.
- Add stable `bullet_id` (`b_0001`, ...) generated at parse time from experience/bullet index so decisions can reference bullets unambiguously.
- Convert the orchestrator to the async task model: `202` with `run_id` and `task_id`; GET returns progress per step (`parse_resume: cached`, `parse_jd`, ...). Keep partial-success behavior (`status: "partial"`).
- Idempotency: if a run exists for `idempotency_key`, return it.

### Step 3.4: Server-side review gate

`POST /v1/tailor-runs/{run_id}/decisions`:

1. Validate `decisions[]` cover every bullet that has a non-empty `riskFlag`, and that `acknowledged_risk_flags` includes each flag. Otherwise `409 review_incomplete` listing the missing `bullet_id`s.
2. Re-run `heuristics.ts` on any `final_text` supplied via `edit` (fabricated `%`, `$`, new tech terms, new proper nouns vs original). Reject edits that fail with `422 claims_unsupported`.
3. Persist `bullet_decisions`.
4. Build the ledger (Step 3.5).
5. Only now generate the tailored and comparison PDFs from confirmed bullets (reverted bullets use `original`).

### Step 3.5: Evidence ledger builder (`lib/evidence.ts`)

Algorithm:

```text
approved_claims = for each bullet with action in {accept, edit}: { text: final or tailored, skills: keywordsAddressed ∩ resume skills, source }
                  for each reverted bullet: { text: original, origin: "resume_original" }
approved_skills = resumeProfile.skills ∪ skills inferred from approved claims
forbidden_claims = gaps where canSafelyAdd == false
                   ∪ terms introduced by reverted/rejected rewrites that are absent from the resume
match_summary   = { tailored_score, top_matches, top_gaps }
```

Store in `evidence_ledgers` keyed by `run_id`; emit `tailor.review_completed`.

### Step 3.6: PDF generation on the server

`@react-pdf/renderer` currently runs client-side. Server-side generation is needed so the pipeline can produce artifacts without a browser:

- Use `renderToBuffer` from `@react-pdf/renderer` inside the service; bundle fonts locally (no CDN).
- Store files in object storage or a mounted volume; serve via `GET /v1/tailor-runs/{run_id}/files/{name}`.
- Keep the client-side download path as fallback.

### Step 3.7: Tests

- Unit: ledger builder (reverted bullet excluded from skills it introduced; `canSafelyAdd=false` becomes forbidden), heuristics (`30%` added, `$` added, new tech), decisions validation (409 vs 200).
- Contract: `TailoringRun`, `DecisionsRequest`, `EvidenceLedger` Zod round-trip.
- LLM mocks: invalid JSON, markdown-fenced JSON, 429, empty response (reuse edge cases from the Shapeshifter edge-case doc).

**Acceptance:** from a stored profile and a `Job`, a run completes without any pasted text; calling decisions with an unacknowledged risk flag returns `409`; a complete decisions call returns a ledger and PDF URLs.

---

## Phase 4: Outreach Service Adaptations (Days 10-13)

**Goal:** The Closer composes from the evidence ledger, validates claims, and runs on durable state with the deliverability fixes applied.

### Step 4.1: Remove in-memory and file-based state

| Current state | Replacement |
|---|---|
| `sender_profile` global | `candidate_profiles` read via request payload `sender` (gateway supplies it); no server global |
| `_generation_counters` | `outreach_drafts.generation_count` column |
| `active_source_file` | Removed; input is always the compose request |
| `settings.DRY_RUN` runtime toggle | Env only; UI shows state but cannot flip it to false without a restart |
| `settings.LLM_SESSION_DISABLED` | Keep as in-process cooldown (acceptable: short-lived and per-instance) with a TTL |
| `optout_list.txt` | `optouts` table; one-time import script |
| `logs/outreach_log.csv` + root symlink | `events` + `outreach_attempts`; CSV becomes an export endpoint; delete `_sync_root_symlink` |
| `data/contacts.json` read/write | Removed from the flow (contacts arrive per request) |

### Step 4.2: Ledger-grounded generation

- `ComposeRequest` carries `evidence_ledger`; generation functions accept it and nothing else about the candidate.
- LLM prompt rewrite (`generation/llm.py`):
  - Provide only: job title, company, JD excerpt, `approved_claims` (text), `approved_skills`, `forbidden_claims`, `personalization_note`.
  - Rules: under 150 words; one ask; no URLs; do not mention any skill not in `approved_skills`; never imply a referral or prior conversation; plain text; no "elite copywriter" persona text (spam report: prompt leakage risk).
  - Output format: strict JSON `{subject, body}` validated with Pydantic; strip code fences before parsing.
- Template path: keep as fallback; implement **structural variation** (at least 3 skeletons differing in paragraph count, CTA position and sign-off) selected by a hash of `job_id` so reruns are stable but different recipients get different structures.
- Subject generation: drop "Quick note" pattern; rotate among several subject skeletons that mention role and company without a fixed template.

### Step 4.3: Validation (`generation/validate.py`)

Checks, each returning `pass|fail` plus details:

| Check | Method |
|---|---|
| `word_limit` | `len(body.split()) <= max_words` |
| `single_cta` | At most one question/ask sentence heuristic; fail if two distinct asks |
| `no_placeholder_text` | Reject `None`, `{...}`, `[Name]`, empty salutation |
| `claims_in_ledger` | Extract skill/technology tokens from body (use a skills lexicon built from the ledger plus a curated tech list); every technical term in the body must appear in `approved_skills` or the JD text |
| `no_forbidden_terms` | Case-insensitive match against `forbidden_claims[].term` |
| `no_fabricated_relationship` | Blocklist: "referred by", "mutual", "as we discussed", "spoke with", "your colleague" unless `recipient.origin == user_research` and the user supplied the note |
| `link_density` | URLs ≤ 0 by default, ≤ 1 if `include_portfolio_url` |

Run the same function at compose and at dispatch (on `final_body`).

### Step 4.4: Guards

- `guards/optout.py`: lookup in `optouts`; blocked recipients return `403 recipient_opted_out` at compose and dispatch. Add endpoint `POST /v1/optouts` (manual add) and a documented reply-handling procedure (user marks "stop" replies; no automated inbox parsing in v1).
- `guards/dedupe.py`: block if `recipient_email` has a `sent` or `drafted` attempt within 30 days (configurable).
- `guards/limits.py`: per-session cap (`MAX_SENDS_PER_SESSION`, 5), daily cap (`MAX_SENDS_PER_DAY`, 10) computed from `outreach_attempts` where `status='sent'` and `timestamp >= today`; random 3-8 s sleep before each real send.
- Recipient origin check: reject unknown `recipient.origin`.

### Step 4.5: Deliverability patches (from the spam diagnosis)

Apply in `delivery/gmail.py` and `delivery/smtp.py`:

1. Headers: `Reply-To`, `List-Unsubscribe: <mailto:{sender}?subject=unsubscribe>`, `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, `X-Mailer`.
2. `verify_sender_alignment()` at startup and before each dispatch: `users.getProfile` email must equal `SMTP_USER`; on mismatch return `auth_error` with the two addresses; do **not** send.
3. No automatic SMTP fallback after a Gmail API failure (different identity and DKIM path). Surface the error; user chooses.
4. Plain text only; no portfolio URL unless the request opts in.
5. Document: publish the OAuth consent screen (or accept 7-day token expiry), run the warm-up schedule (2-3/day week 1, rising slowly), verify SPF/DKIM/DMARC if using a custom domain.

### Step 4.6: Idempotent dispatch

`POST /v1/emails/{draft_id}/dispatch`:

1. Look up existing attempt by `idempotency_key`; if found return the stored result.
2. Require `user_approved == true` for `send`/`draft`.
3. Re-validate (`validate.py`), guards, alignment.
4. If `DRY_RUN`: record `dry_run`, open no connection.
5. Execute the provider call inside try/except for the specific errors from the Closer edge-case list (`SMTPAuthenticationError`, `SMTPRecipientsRefused`, `OSError`, Gmail `HttpError 429/401`, `RefreshError`); map each to a coded error and never raise to the caller.
6. Insert `outreach_attempts` and emit `email.sent|drafted|failed|skipped`.

### Step 4.7: Tests

- Validation: each check has pass and fail fixtures; ledger-forbidden term (`PyTorch`) blocks.
- Guards: opt-out, duplicate window, session and daily cap, `skipped_limit`.
- Dispatch: idempotency (same key twice yields one provider call, via a fake provider), dry run opens no socket (patch `smtplib.SMTP` to raise if constructed).
- Headers: parse the generated MIME and assert presence of all four headers.
- Replay the earlier edge-case suite (missing recipient name, missing portfolio, Unicode, long fields).

**Acceptance:** compose from a ledger yields a draft that passes validation; injecting a forbidden term fails compose and dispatch; two identical dispatch calls cause one provider call; `DRY_RUN=true` opens no connection.

---

## Phase 5: Gateway Orchestrator (Days 14-16)

**Goal:** One component that drives the entire flow and enforces the state machine.

### Step 5.1: Service clients

`apps/web/lib/clients/{discovery,tailoring,outreach}.ts`: typed fetch wrappers using the generated Zod schemas; attach `SERVICE_TOKEN`; 60 s `AbortController` timeout; retry on `retryable: true` errors with exponential backoff; always forward `request_id`.

### Step 5.2: Pipeline state storage

Add a `pipeline_jobs` table owned by the Gateway:

```sql
CREATE TABLE pipeline_jobs (
  job_id TEXT PRIMARY KEY, profile_id TEXT, state TEXT, run_id TEXT, draft_id TEXT,
  match_score INT, last_error JSONB, updated_at TIMESTAMPTZ
);
```

`state` values match the diagram in `architecture.md` Section 7.

### Step 5.3: Transition guard (the single place rules live)

```ts
// apps/web/lib/orchestrator.ts
const ALLOWED: Record<State, State[]> = {
  discovered: ['matched'], matched: ['shortlisted'], shortlisted: ['tailoring'],
  tailoring: ['tailored', 'tailor_failed'], tailor_failed: ['tailoring'],
  tailored: ['review_complete'], review_complete: ['composed'],
  composed: ['approved', 'compose_blocked', 'skipped'], compose_blocked: ['composed'],
  approved: ['drafted', 'sent'], drafted: ['sent'], /* ... */
};
function transition(job, to, evidence) {
  if (!ALLOWED[job.state].includes(to)) throw new IllegalTransition(job.state, to);
  if (to === 'review_complete' && evidence.review_status !== 'complete') throw new Gate('review_incomplete');
  if (to === 'composed' && !evidence.ledger_id) throw new Gate('no_ledger');
  if (to === 'approved' && !(evidence.validation.passed && evidence.guards.optout === 'clear' && evidence.user_action === 'approve_click'))
    throw new Gate('approval_requirements');
}
```

`user_action: 'approve_click'` is set only by the route handler that serves the UI button; background code paths cannot supply it.

### Step 5.4: Gateway routes

| Route | Behavior |
|---|---|
| `POST /api/pipeline/search` | Create search at Discovery; return `search_id` |
| `GET /api/pipeline/search/{id}` | Proxy status; on completion insert `pipeline_jobs` (`discovered`) |
| `POST /api/pipeline/match` | Call Tailoring `/v1/match` for the shortlist batch; transition to `matched` |
| `POST /api/pipeline/jobs/{id}/tailor` | Transition `shortlisted → tailoring`; start run |
| `GET /api/pipeline/jobs/{id}` | Aggregate view: Job + run progress + draft + timeline |
| `POST /api/pipeline/jobs/{id}/review` | Forward decisions; on success `review_complete` and ledger id |
| `POST /api/pipeline/jobs/{id}/compose` | Requires `review_complete`; calls Outreach compose |
| `POST /api/pipeline/jobs/{id}/dispatch` | Requires user click; calls Outreach dispatch |
| `GET /api/pipeline/timeline` / `/export.csv` | Read from `events` |

### Step 5.5: Progress streaming

Use Server-Sent Events from `GET /api/pipeline/jobs/{id}/stream` that polls the downstream task status every 2 s and pushes `{step, status}` updates. This removes serverless timeout concerns for the UI (each poll is short).

### Step 5.6: Tests

- Table-driven tests for every legal and illegal transition.
- Mock services returning each error code; assert the Gateway surfaces the right state (`tailor_failed`, `compose_blocked`).
- Assert no route can reach `approved` without the click flag.

**Acceptance:** with mocked services, a scripted run goes `discovered → ... → drafted`; every illegal jump throws; killing a service mid-run lands the job in the correct failure state and a retry resumes it.

---

## Phase 6: User Interface (Days 17-19)

**Goal:** One coherent flow instead of three separate apps.

### Step 6.1: Move and merge UI

- Copy Shapeshifter's `components/` (ScoreCard, GapAnalysis, BulletCard, ConfidenceBadge, ReviewGate, PDF buttons) and The Closer's contact/compose/logs components into `apps/web/components/`. Resolve naming overlaps (two `ErrorBanner`s, two toast systems): keep Shapeshifter's Shadcn-based versions and restyle Closer screens to match.
- Single design-token file; one layout with nav: **Search · Shortlist · Jobs · Timeline**.

### Step 6.2: Screens

| Screen | Content |
|---|---|
| Search | Query input, source toggles, per-source status chips (ok/degraded), RemoteOK attribution footer |
| Shortlist | Table: title, company, source(s), posted date, match score ± range, top matches/gaps; multi-select → "Tailor selected" |
| Job workspace | Tabs: **Job** (JD, source link), **Resume** (score before/after, side-by-side bullets with accept/revert/edit, risk flags, gap list, PDFs), **Email** (recipient field with origin selector, personalization note, composed draft, validation checklist, guard status, editable body, buttons), **Timeline** |
| Timeline | All events by job, filters by status, CSV export |

### Step 6.3: Gate UX rules (non-negotiable)

- Resume tab: Compose button disabled until review complete; shows count of unreviewed risk flags.
- Email tab: **Draft** and **Send** disabled unless validation passed and opt-out is clear; Send also shows remaining session and daily caps and a persistent "DRY RUN" badge when active.
- Recipient entry requires choosing `origin` (listing text / I provided / my research); show listing contacts as one-click suggestions only when present.
- Edits to the email body re-run validation (debounced) against the ledger and show unsupported claims inline.
- Persist unsent edits in `sessionStorage` to survive refresh; invalidate when the ledger changes.

### Step 6.4: Accessibility and responsiveness

Reuse existing responsive rules (stack columns below 768 px, tabs for original/tailored), pair colors with text labels on badges, keyboard reachability for all gate controls.

**Acceptance:** a tester completes search → shortlist → tailor → review → compose → draft using only the UI, in dry-run, without ever pasting a job description.

---

## Phase 7: Master Workflow Runner (Days 20-21)

**Goal:** The "automated master workflow": run everything that is safe to automate unattended, and queue the human steps.

### Step 7.1: Define what is automatic vs gated

| Stage | Automation | Gate |
|---|---|---|
| Discover | Fully automatic (on demand or scheduled) | none |
| Match | Fully automatic over all discovered jobs | none |
| Select | Auto-select jobs with `match_score >= threshold` (default 65) up to `max_auto_tailor` (default 5/day) | User can override list |
| Tailor | Automatic for selected jobs | none |
| Review | **Human** | Required |
| Compose | Automatic once review is complete **and** a recipient is present | none |
| Approve / Send | **Human** | Required |

### Step 7.2: Master runner

`apps/web/lib/master-run.ts` (invoked by route, CLI, or scheduler):

```ts
async function masterRun(profileId: string, query: string, opts: { threshold: number; maxAutoTailor: number }) {
  const search = await discovery.search(query);                    // 1 discover
  const jobs   = await waitFor(discovery.get(search.id));
  const scored = await tailoring.match(profileId, jobs);           // 2 match (batched)
  const picks  = scored.filter(s => s.match_score >= opts.threshold)
                       .sort(byScoreDesc).slice(0, opts.maxAutoTailor);
  for (const p of picks) await orchestrator.transition(p.job_id, 'shortlisted');
  await runWithConcurrency(picks, 2, async p => {                  // 3 tailor
    await orchestrator.startTailor(p.job_id);
  });
  return buildInbox(picks);                                        // items now waiting on human review
}
```

Concurrency of 2 for tailoring keeps Groq usage inside the 30 RPM free tier; make it a setting.

### Step 7.3: Review inbox

A "Needs your attention" list on the home screen: jobs in `tailored` (review pending), `composed` (approval pending), and `compose_blocked` (needs fix). This is the human side of the workflow.

### Step 7.4: Entry points

- UI button: **Run master workflow** with query, threshold, and max count fields.
- CLI for developers: `scripts/copilot.ts run --query "..." --profile prof_x --threshold 65 --max 5`.
- Optional scheduler (post-v1): a cron on the persistent host calls the same function daily; scheduled runs stop at the inbox and never dispatch. Only discovery, matching and tailoring are eligible for unattended execution.

### Step 7.5: Safety limits specific to automation

- Hard ceiling on auto-tailored jobs per day (`max_auto_tailor`) to bound LLM cost.
- A master run never sets `user_approved`; asserted by a test that scans the runner's code path for dispatch calls.
- If more than 50% of matched jobs fail tailoring, abort the run and emit an alert event (`pipeline.run_aborted`).

**Acceptance:** one click produces an inbox of N tailored jobs awaiting review; no email draft or send occurs until a human completes the gates; rerunning the same query does not duplicate jobs (stable ids) or re-tailor jobs that already have a run (idempotency keys).

---

## Phase 8: Testing & Hardening (Days 22-24)

### Step 8.1: Test pyramid

| Level | Scope | Tooling |
|---|---|---|
| Unit | Dedupe, id minting, ledger builder, validators, guards, transition table | `pytest`, `vitest` |
| Contract | Every payload in `architecture.md` Section 6 validates in both directions; drift check | Zod, Pydantic, CI script |
| Service integration | Each service against Postgres with fake externals (Groq, Gmail, scrapers) | `docker compose -f docker-compose.test.yml` |
| End-to-end (dry run) | Gateway + all services; scripted query → drafted | Playwright for UI path, API script for headless path |
| Failure injection | Source down, Groq 429/empty/invalid JSON, token expired, DB write failure | Fake servers returning each error |

### Step 8.2: Mandatory scenario list

1. Happy path ending in `dry_run`.
2. One source degraded; search still completes.
3. Groq 429 during tailoring: retries, then `partial`; retry resumes only missing steps.
4. Reviewer leaves a risk flag unacknowledged: compose blocked (409).
5. Reviewer reverts a bullet that introduced `PyTorch`: `PyTorch` appears in `forbidden_claims`; an email mentioning it fails compose.
6. User edits the email to add a forbidden term: dispatch returns 422.
7. Opted-out recipient: compose returns 403.
8. Same recipient twice within 30 days: second is `skipped_duplicate`.
9. 6th real send in one session: `skipped_limit`.
10. Dispatch called twice with one idempotency key: one provider call.
11. Gmail `From`/token mismatch: dispatch refuses with `auth_error`.
12. `DRY_RUN=true`: socket creation patched to throw; test passes.
13. Master run repeated: no duplicate jobs or runs.
14. Kill the Outreach service between compose and dispatch: job stays `composed`; resumes after restart.

### Step 8.3: Security pass

- Run `npm audit` and `pip-audit`; resolve highs.
- Confirm no secrets in repo or logs (grep for `gsk_`, `app_password`, token fields).
- Replace wildcard CORS with the explicit allow-list; services reject non-Gateway callers.
- Confirm raw resume and JD text never appear in `events` or application logs.
- Add basic rate limit on the Gateway's mutating routes.

### Step 8.4: Observability

- Structured JSON logs with `request_id` and `job_id` across services.
- `/healthz` on every service; Gateway aggregates into `/api/health`.
- Alert events surfaced on the Timeline screen (`pipeline.run_aborted`, repeated `auth_error`).

**Acceptance:** all 14 scenarios pass in CI; contract drift check green; no high-severity audit findings; coverage on guards, validators and the transition table at 90% or higher.

---

## Phase 9: Deployment & First Real Send (Days 25-26)

### Step 9.1: Hosting

| Component | Target | Notes |
|---|---|---|
| Web + Gateway | Vercel | Root dir `apps/web`; env: `NEXT_PUBLIC_GATEWAY_URL`, service URLs, `SERVICE_TOKEN` (server-side only) |
| Tailoring | Vercel Pro (`maxDuration=60`) or the persistent host | Async tasks keep each request short; prefer the persistent host if Pro is not available |
| Discovery | Persistent host (Render/Railway/VPS) or the user's machine | Needs Chrome for Naukri; if unavailable, Naukri reports `degraded` |
| Outreach | Persistent host | Needs durable disk or DB for state and OAuth token |
| Database | Neon/Supabase PostgreSQL | Run migrations in release step |

Build/start commands:

```bash
# Python services
pip install -r requirements.txt
uvicorn src.api:app --host 0.0.0.0 --port $PORT
# Tailoring (if standalone)
npm ci && npx prisma generate && npm run build && npm start
```

Remove unused heavy dependencies (`streamlit`) from Python requirements; make sure `fastapi`, `uvicorn`, `pydantic`, `python-multipart` are listed (the current Closer `requirements.txt` omits them).

### Step 9.2: Configuration checklist

- [ ] All variables from `architecture.md` Section 11 set per service.
- [ ] `DRY_RUN=true`, `MAX_SENDS_PER_SESSION=5`, `MAX_SENDS_PER_DAY=10`.
- [ ] `CORS_ALLOWED_ORIGINS` contains the Vercel production URL.
- [ ] Google OAuth consent screen published (or the 7-day token expiry documented); `SMTP_USER` equals the OAuth account.
- [ ] Gmail account warmed up per the schedule before any outreach beyond the test.

### Step 9.3: Smoke tests after deploy

1. `GET /api/health` shows all three services up.
2. Run the master workflow in dry run; confirm inbox populated.
3. Complete the review gate for one job; confirm ledger and PDFs.
4. Compose; confirm validation checklist all pass.
5. Dispatch in dry run; confirm `dry_run` event and zero provider connections.
6. Export Timeline CSV; confirm columns include `job_id`, `run_id`, `draft_id`.

### Step 9.4: First real send (controlled)

1. Set `DRY_RUN=false` on Outreach only; redeploy.
2. Use a recipient that is **your own second address**; origin `user_provided`.
3. Choose **Draft** first; open Gmail Drafts and inspect headers (`Reply-To`, `List-Unsubscribe`, correct `From`).
4. Send it; check Inbox vs Spam; view "Show original" and confirm SPF/DKIM/DMARC pass.
5. Capture screenshots of the Timeline entry and the received email as proof.
6. Set `DRY_RUN=true` again until real outreach is intended.

### Step 9.5: Rollback

- Vercel: promote the previous deployment.
- Persistent services: keep the previous image/release tagged; redeploy it.
- Database: migrations are additive in v1; take a backup before each `migrate deploy`; fix forward for schema issues.
- Emergency stop: setting `MAX_SENDS_PER_DAY=0` blocks all sends without a redeploy of other services.

**Acceptance:** one real email, to yourself, travels the whole path with a complete audit trail and passes authentication checks.

---

## Cross-Phase Dependencies

```mermaid
flowchart LR
    P0["P0 Contracts"] --> P1["P1 DB + events"]
    P0 --> P2["P2 Discovery"]
    P0 --> P3["P3 Tailoring"]
    P0 --> P4["P4 Outreach"]
    P1 --> P2
    P1 --> P3
    P1 --> P4
    P3 -->|ledger| P4
    P2 --> P5["P5 Gateway"]
    P3 --> P5
    P4 --> P5
    P5 --> P6["P6 UI"]
    P5 --> P7["P7 Master runner"]
    P6 --> P8["P8 Test + harden"]
    P7 --> P8
    P8 --> P9["P9 Deploy + send"]
```

Phases 2, 3 and 4 can run in parallel once Phases 0 and 1 are done; Phase 4's compose work needs the ledger schema (Phase 0) but not the Phase 3 implementation, so it can use a fixture ledger until Phase 3 lands.

---

## Risk Register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Naukri markup or anti-bot changes break scraping | High | Medium | Fallback selectors, `degraded` status, other sources keep working |
| Groq free-tier rate limits during batch matching/tailoring | High | Medium | Pre-score with small prompts, concurrency 2, backoff, caching, template fallback |
| Emails land in spam | Medium | High | Phase 4.5 patches, warm-up, caps, alignment check, plain text, no links |
| Ledger check too weak (misses a hallucinated claim) | Medium | High | Skills lexicon from ledger + curated list, phrase blocklist, mandatory human preview |
| Ledger check too strict (blocks legitimate emails) | Medium | Low | Show specific `unsupported_claims`; allow user edit and re-validate |
| Contract drift between TS and Python | Medium | Medium | Generated models, CI drift check |
| User supplies guessed or scraped personal recipient | Medium | High | Required `origin` field, UI copy, no discovery code, listing-only suggestions |
| OAuth tokens expire weekly in Testing status | High | Low | Publish consent screen; clear `auth_error` guidance |
| Scope creep (reply tracking, multi-user, follow-ups) | High | Medium | Deferred to a post-v1 backlog (below) |
| Credentials previously committed | Low | High | Step 0.3 secrets check, rotate and purge |

---

## Definition of Done (v1)

- [ ] A single query leads, with no pasted job text, to a ranked shortlist from at least two sources.
- [ ] The master workflow auto-tailors the top matches and presents a review inbox.
- [ ] Review gate enforced server-side; PDFs reflect confirmed bullets only.
- [ ] Emails are composed only from the evidence ledger and rejected if they contain forbidden or unsupported claims, both at compose and dispatch.
- [ ] No email is drafted or sent without an explicit user click; `DRY_RUN` defaults to true.
- [ ] Opt-out, duplicate window, session cap and daily cap enforced and tested.
- [ ] Every action appears in one `events` timeline, exportable as CSV with `job_id`.
- [ ] All 14 mandatory scenarios pass in CI; contract drift check green.
- [ ] One real test email delivered to the user's own address with SPF/DKIM/DMARC passing and proof captured.

---

## Post-v1 Backlog

- Reply and bounce tracking (Gmail label or API watch) feeding `replied` and `opted_out` automatically.
- Follow-up email generator with a mandatory cooling-off delay and the same ledger checks.
- Embedding-based matching (`sentence-transformers`) in Discovery for pre-ranking before LLM scoring.
- Multi-profile support for coaches and cohorts.
- Scheduled unattended discovery and tailoring (never sending).
- Additional sources behind the same `Job` contract.
- Deliverability dashboard (bounce rate, spam placement, daily volume vs warm-up plan).
