-- 001_init.sql: Unified Job Search & Outreach Pipeline Schema
-- Implements Phase 1: Shared Database & Audit Events

-- 0. Schema Version Tracker
CREATE TABLE IF NOT EXISTS schema_version (
    version INT PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 1. Discovery Service Tables
CREATE TABLE IF NOT EXISTS searches (
    search_id TEXT PRIMARY KEY,
    query TEXT NOT NULL,
    parsed_query JSONB,
    source_status JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY,
    search_id TEXT REFERENCES searches(search_id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    company TEXT NOT NULL,
    location TEXT NOT NULL,
    description TEXT NOT NULL,
    description_html_removed BOOLEAN NOT NULL DEFAULT true,
    salary TEXT NOT NULL DEFAULT 'Not specified',
    url TEXT NOT NULL,
    apply_url TEXT,
    posted_date TEXT,
    job_type TEXT NOT NULL DEFAULT 'unknown',
    tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    source TEXT NOT NULL,
    also_found_on JSONB NOT NULL DEFAULT '[]'::jsonb,
    listing_contacts JSONB NOT NULL DEFAULT '[]'::jsonb,
    scraped_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. Tailoring Service Tables
CREATE TABLE IF NOT EXISTS candidate_profiles (
    profile_id TEXT PRIMARY KEY,
    candidate JSONB NOT NULL,
    resume_raw TEXT NOT NULL,
    resume_format TEXT NOT NULL DEFAULT 'text',
    resume_profile JSONB,
    target_roles JSONB NOT NULL DEFAULT '[]'::jsonb,
    target_locations JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tailoring_runs (
    run_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    profile_id TEXT NOT NULL REFERENCES candidate_profiles(profile_id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'success', 'partial', 'failed')),
    steps JSONB,
    jd_profile JSONB,
    original_score JSONB,
    tailored_resume JSONB,
    tailored_score JSONB,
    gaps JSONB NOT NULL DEFAULT '[]'::jsonb,
    artifacts JSONB NOT NULL DEFAULT '{"tailored_pdf_url": null, "comparison_pdf_url": null}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bullet_decisions (
    id BIGSERIAL PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES tailoring_runs(run_id) ON DELETE CASCADE,
    bullet_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('accept', 'revert', 'edit')),
    final_text TEXT,
    decided_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_bullet_decisions UNIQUE (run_id, bullet_id)
);

CREATE TABLE IF NOT EXISTS evidence_ledgers (
    run_id TEXT PRIMARY KEY REFERENCES tailoring_runs(run_id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    ledger JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. Outreach Service Tables
CREATE TABLE IF NOT EXISTS outreach_drafts (
    draft_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    run_id TEXT NOT NULL REFERENCES evidence_ledgers(run_id) ON DELETE CASCADE,
    recipient_email TEXT NOT NULL,
    recipient_name TEXT,
    recipient_origin TEXT NOT NULL CHECK (recipient_origin IN ('listing_text', 'user_provided', 'user_research')),
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    word_count INT NOT NULL DEFAULT 0,
    generation_mode TEXT NOT NULL DEFAULT 'llm' CHECK (generation_mode IN ('llm', 'template')),
    fallback_used BOOLEAN NOT NULL DEFAULT false,
    validation JSONB NOT NULL,
    guards JSONB,
    generation_count INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS outreach_attempts (
    attempt_id TEXT PRIMARY KEY,
    draft_id TEXT NOT NULL REFERENCES outreach_drafts(draft_id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'dry_run', 'drafted', 'sent', 'skipped', 'failed', 'opted_out', 'skipped_duplicate', 'skipped_limit')),
    provider TEXT CHECK (provider IN ('gmail_api', 'smtp') OR provider IS NULL),
    provider_message_id TEXT,
    provider_draft_id TEXT,
    dry_run BOOLEAN NOT NULL DEFAULT true,
    sender_alignment JSONB,
    error JSONB,
    idempotency_key TEXT,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS optouts (
    email TEXT PRIMARY KEY,
    reason TEXT,
    added_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 4. Audit Timeline Table (Append-only)
CREATE TABLE IF NOT EXISTS events (
    event_id TEXT PRIMARY KEY,
    ts TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    job_id TEXT REFERENCES jobs(job_id) ON DELETE SET NULL,
    profile_id TEXT REFERENCES candidate_profiles(profile_id) ON DELETE SET NULL,
    service TEXT NOT NULL CHECK (service IN ('gateway', 'discovery', 'tailoring', 'outreach')),
    type TEXT NOT NULL,
    ref JSONB,
    actor TEXT NOT NULL CHECK (actor IN ('user', 'system', 'worker')),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    error JSONB
);

-- 5. Async Worker Tasks (No Redis needed)
CREATE TABLE IF NOT EXISTS tasks (
    task_id TEXT PRIMARY KEY,
    service TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
    payload JSONB,
    result JSONB,
    error JSONB,
    attempts INT NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    locked_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 6. Gateway Orchestrator Pipeline State
CREATE TABLE IF NOT EXISTS pipeline_jobs (
    job_id TEXT PRIMARY KEY REFERENCES jobs(job_id) ON DELETE CASCADE,
    profile_id TEXT REFERENCES candidate_profiles(profile_id) ON DELETE SET NULL,
    state TEXT NOT NULL,
    run_id TEXT REFERENCES tailoring_runs(run_id) ON DELETE SET NULL,
    draft_id TEXT REFERENCES outreach_drafts(draft_id) ON DELETE SET NULL,
    match_score INT,
    last_error JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 7. Constraints & Indexes
-- Unique send constraint: at most one 'sent' attempt per draft
CREATE UNIQUE INDEX IF NOT EXISTS one_send_per_draft ON outreach_attempts(draft_id) WHERE status = 'sent';

-- Helpful query indexes
CREATE INDEX IF NOT EXISTS idx_jobs_search_id ON jobs(search_id);
CREATE INDEX IF NOT EXISTS idx_tailoring_runs_job_id ON tailoring_runs(job_id);
CREATE INDEX IF NOT EXISTS idx_tailoring_runs_profile_id ON tailoring_runs(profile_id);
CREATE INDEX IF NOT EXISTS idx_bullet_decisions_run_id ON bullet_decisions(run_id);
CREATE INDEX IF NOT EXISTS idx_outreach_drafts_job_id ON outreach_drafts(job_id);
CREATE INDEX IF NOT EXISTS idx_outreach_drafts_run_id ON outreach_drafts(run_id);
CREATE INDEX IF NOT EXISTS idx_outreach_attempts_draft_id ON outreach_attempts(draft_id);
CREATE INDEX IF NOT EXISTS idx_outreach_attempts_status_ts ON outreach_attempts(status, timestamp);
CREATE INDEX IF NOT EXISTS idx_events_job_id ON events(job_id);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_tasks_status_service ON tasks(status, service);
CREATE INDEX IF NOT EXISTS idx_tasks_lease ON tasks(status, locked_until);

-- 8. Security Safeguards & Privileges
DO $$
DECLARE
    v_app_password TEXT := current_setting('app.role_password', true);
BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'app_role') THEN
        IF v_app_password IS NOT NULL AND length(trim(v_app_password)) > 0 THEN
            EXECUTE format('CREATE ROLE app_role WITH LOGIN PASSWORD %L', v_app_password);
        ELSE
            -- Fail safe when APP_DB_PASSWORD is not provided at migration time;
            -- configure login credentials explicitly before connecting as app_role.
            CREATE ROLE app_role NOLOGIN;
        END IF;
    END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_role;

-- Enforce append-only on events table for app_role
REVOKE UPDATE, DELETE, TRUNCATE ON events FROM app_role;

-- Record migration version
INSERT INTO schema_version (version, name)
VALUES (1, '001_init')
ON CONFLICT (version) DO NOTHING;
