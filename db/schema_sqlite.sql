-- db/schema_sqlite.sql
-- SQLite dialect of schema for fast local unit testing without PostgreSQL dependency.
-- Mirrors db/migrations/001_init.sql.

PRAGMA foreign_keys = ON;

-- 0. Schema Version
CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 1. Searches & Jobs
CREATE TABLE IF NOT EXISTS searches (
    search_id TEXT PRIMARY KEY,
    query TEXT NOT NULL,
    parsed_query TEXT,
    source_status TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY,
    search_id TEXT REFERENCES searches(search_id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    company TEXT NOT NULL,
    location TEXT NOT NULL,
    description TEXT NOT NULL,
    description_html_removed BOOLEAN NOT NULL DEFAULT 1,
    salary TEXT NOT NULL DEFAULT 'Not specified',
    url TEXT NOT NULL,
    apply_url TEXT,
    posted_date TEXT,
    job_type TEXT NOT NULL DEFAULT 'unknown',
    tags TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL,
    also_found_on TEXT NOT NULL DEFAULT '[]',
    listing_contacts TEXT NOT NULL DEFAULT '[]',
    scraped_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. Tailoring
CREATE TABLE IF NOT EXISTS candidate_profiles (
    profile_id TEXT PRIMARY KEY,
    candidate TEXT NOT NULL,
    resume_raw TEXT NOT NULL,
    resume_format TEXT NOT NULL DEFAULT 'text',
    resume_profile TEXT,
    target_roles TEXT NOT NULL DEFAULT '[]',
    target_locations TEXT NOT NULL DEFAULT '[]',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tailoring_runs (
    run_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    profile_id TEXT NOT NULL REFERENCES candidate_profiles(profile_id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'success', 'partial', 'failed')),
    steps TEXT,
    jd_profile TEXT,
    original_score TEXT,
    tailored_resume TEXT,
    tailored_score TEXT,
    gaps TEXT NOT NULL DEFAULT '[]',
    artifacts TEXT NOT NULL DEFAULT '{"tailored_pdf_url": null, "comparison_pdf_url": null}',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bullet_decisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES tailoring_runs(run_id) ON DELETE CASCADE,
    bullet_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('accept', 'revert', 'edit')),
    final_text TEXT,
    decided_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_bullet_decisions UNIQUE (run_id, bullet_id)
);

CREATE TABLE IF NOT EXISTS evidence_ledgers (
    run_id TEXT PRIMARY KEY REFERENCES tailoring_runs(run_id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    ledger TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. Outreach
CREATE TABLE IF NOT EXISTS outreach_drafts (
    draft_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES evidence_ledgers(run_id) ON DELETE CASCADE,
    recipient_email TEXT NOT NULL,
    recipient_name TEXT,
    recipient_origin TEXT NOT NULL CHECK (recipient_origin IN ('listing_text', 'user_provided', 'user_research')),
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    word_count INTEGER NOT NULL DEFAULT 0,
    generation_mode TEXT NOT NULL DEFAULT 'llm' CHECK (generation_mode IN ('llm', 'template')),
    fallback_used BOOLEAN NOT NULL DEFAULT 0,
    validation TEXT NOT NULL,
    guards TEXT,
    generation_count INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS outreach_attempts (
    attempt_id TEXT PRIMARY KEY,
    draft_id TEXT NOT NULL REFERENCES outreach_drafts(draft_id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'dry_run', 'drafted', 'sent', 'skipped', 'failed', 'opted_out', 'skipped_duplicate', 'skipped_limit')),
    provider TEXT CHECK (provider IN ('gmail_api', 'smtp') OR provider IS NULL),
    provider_message_id TEXT,
    provider_draft_id TEXT,
    dry_run BOOLEAN NOT NULL DEFAULT 1,
    sender_alignment TEXT,
    error TEXT,
    idempotency_key TEXT,
    timestamp TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS optouts (
    email TEXT PRIMARY KEY,
    reason TEXT,
    added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 4. Events (Append-only timeline)
CREATE TABLE IF NOT EXISTS events (
    event_id TEXT PRIMARY KEY,
    ts TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    job_id TEXT REFERENCES jobs(job_id) ON DELETE SET NULL,
    profile_id TEXT REFERENCES candidate_profiles(profile_id) ON DELETE SET NULL,
    service TEXT NOT NULL CHECK (service IN ('gateway', 'discovery', 'tailoring', 'outreach')),
    type TEXT NOT NULL,
    ref TEXT,
    actor TEXT NOT NULL CHECK (actor IN ('user', 'system', 'worker')),
    payload TEXT NOT NULL DEFAULT '{}',
    error TEXT
);

-- 5. Tasks
CREATE TABLE IF NOT EXISTS tasks (
    task_id TEXT PRIMARY KEY,
    service TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
    payload TEXT,
    result TEXT,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMP,
    locked_by TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 6. Pipeline Jobs
CREATE TABLE IF NOT EXISTS pipeline_jobs (
    job_id TEXT PRIMARY KEY REFERENCES jobs(job_id) ON DELETE CASCADE,
    profile_id TEXT REFERENCES candidate_profiles(profile_id) ON DELETE SET NULL,
    state TEXT NOT NULL,
    run_id TEXT REFERENCES tailoring_runs(run_id) ON DELETE SET NULL,
    draft_id TEXT REFERENCES outreach_drafts(draft_id) ON DELETE SET NULL,
    match_score INTEGER,
    last_error TEXT,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 7. Constraints & Partial Index
CREATE UNIQUE INDEX IF NOT EXISTS one_send_per_draft ON outreach_attempts(draft_id) WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS idx_outreach_attempts_draft_id ON outreach_attempts(draft_id);
CREATE INDEX IF NOT EXISTS idx_outreach_attempts_status_ts ON outreach_attempts(status, timestamp);

-- 8. SQLite Safeguards for Append-Only Events (simulates REVOKE UPDATE, DELETE)
CREATE TRIGGER IF NOT EXISTS prevent_events_update
BEFORE UPDATE ON events
BEGIN
    SELECT RAISE(FAIL, 'permission denied: cannot UPDATE events (append-only timeline)');
END;

CREATE TRIGGER IF NOT EXISTS prevent_events_delete
BEFORE DELETE ON events
BEGIN
    SELECT RAISE(FAIL, 'permission denied: cannot DELETE events (append-only timeline)');
END;

-- Record migration version
INSERT INTO schema_version (version, name)
VALUES (1, '001_init')
ON CONFLICT (version) DO NOTHING;
