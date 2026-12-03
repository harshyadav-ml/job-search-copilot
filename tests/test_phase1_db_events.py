"""
tests/test_phase1_db_events.py

Phase 1 Acceptance Tests: Shared Database & Audit Events.
Tests:
1. Migrations apply cleanly on an empty DB.
2. Safeguard: inserting an outreach_drafts row without an evidence_ledger fails.
3. Safeguard: unique index one_send_per_draft prevents multiple 'sent' attempts per draft.
4. Safeguard: attempting to UPDATE or DELETE events fails (append-only timeline).
5. Event emitter sanitizes sensitive payloads (lengths and hashes, never raw text).
6. Event emitter persists events to database and handles DB failures gracefully.
"""

import hashlib
import json
import os
import sqlite3
import pytest

from packages.contracts.pydantic.events import (
    EventEmitter,
    sanitize_payload,
    mint_event_id,
)
from packages.contracts.pydantic.models import AuditEvent, EventType, Service


REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SQLITE_SCHEMA_PATH = os.path.join(REPO_ROOT, "db", "schema_sqlite.sql")
MIGRATION_001_PATH = os.path.join(REPO_ROOT, "db", "migrations", "001_init.sql")


@pytest.fixture
def test_db_path(tmp_path):
    """Provides a fresh, empty SQLite database with schema initialized."""
    db_file = tmp_path / "test_pipeline.db"
    conn = sqlite3.connect(str(db_file))
    with open(SQLITE_SCHEMA_PATH, "r", encoding="utf-8") as f:
        schema_sql = f.read()
    with conn:
        conn.executescript(schema_sql)
    conn.close()
    return str(db_file)


def test_migrations_file_exists_and_contains_required_tables():
    """Verify 001_init.sql exists and contains all required tables and constraints."""
    assert os.path.exists(MIGRATION_001_PATH)
    with open(MIGRATION_001_PATH, "r", encoding="utf-8") as f:
        content = f.read()

    required_tables = [
        "searches",
        "jobs",
        "candidate_profiles",
        "tailoring_runs",
        "bullet_decisions",
        "evidence_ledgers",
        "outreach_drafts",
        "outreach_attempts",
        "optouts",
        "events",
        "tasks",
        "pipeline_jobs",
        "schema_version",
    ]
    for table in required_tables:
        assert f"CREATE TABLE IF NOT EXISTS {table}" in content or f"CREATE TABLE {table}" in content

    # Verify constraints
    assert "one_send_per_draft" in content
    assert "REFERENCES evidence_ledgers(run_id)" in content
    assert "REVOKE UPDATE, DELETE, TRUNCATE ON events FROM app_role" in content
    assert "locked_until" in content
    assert "locked_by" in content


def test_migrations_apply_cleanly_on_empty_sqlite(test_db_path):
    """Verify migrations apply cleanly on an empty DB without syntax or constraint errors."""
    conn = sqlite3.connect(test_db_path)
    cur = conn.cursor()

    cur.execute("SELECT name FROM sqlite_master WHERE type='table';")
    tables = {row[0] for row in cur.fetchall()}

    expected_tables = {
        "schema_version",
        "searches",
        "jobs",
        "candidate_profiles",
        "tailoring_runs",
        "bullet_decisions",
        "evidence_ledgers",
        "outreach_drafts",
        "outreach_attempts",
        "optouts",
        "events",
        "tasks",
        "pipeline_jobs",
    }
    assert expected_tables.issubset(tables)

    # Check schema_version recorded
    cur.execute("SELECT version, name FROM schema_version;")
    versions = cur.fetchall()
    assert len(versions) == 1
    assert versions[0][0] == 1
    conn.close()


def test_safeguard_outreach_draft_requires_evidence_ledger(test_db_path):
    """Acceptance check: inserting an outreach_drafts row without a ledger fails."""
    conn = sqlite3.connect(test_db_path)
    conn.execute("PRAGMA foreign_keys = ON;")
    cur = conn.cursor()

    # Create job prerequisite
    cur.execute(
        """
        INSERT INTO jobs (job_id, title, company, location, description, url, source)
        VALUES ('job_0123456789abcdef', 'ML Engineer', 'Acme', 'Remote', 'JD text', 'https://example.com/job', 'remoteok')
        """
    )
    conn.commit()

    # Attempt to insert outreach_draft without evidence_ledger row
    with pytest.raises(sqlite3.IntegrityError) as exc_info:
        cur.execute(
            """
            INSERT INTO outreach_drafts (
                draft_id, job_id, run_id, recipient_email, recipient_origin,
                subject, body, validation
            ) VALUES (
                'drf_test01', 'job_0123456789abcdef', 'run_nonexistent',
                'recruiter@acme.com', 'listing_text', 'Subject', 'Body', '{}'
            )
            """
        )
        conn.commit()

    assert "FOREIGN KEY constraint failed" in str(exc_info.value)
    conn.close()


def test_safeguard_outreach_draft_with_valid_ledger_succeeds(test_db_path):
    """Verify that when a valid evidence_ledger exists, inserting outreach_draft succeeds."""
    conn = sqlite3.connect(test_db_path)
    conn.execute("PRAGMA foreign_keys = ON;")
    cur = conn.cursor()

    # Prerequisites
    cur.execute(
        """
        INSERT INTO jobs (job_id, title, company, location, description, url, source)
        VALUES ('job_0123456789abcdef', 'ML Engineer', 'Acme', 'Remote', 'JD text', 'https://example.com/job', 'remoteok')
        """
    )
    cur.execute(
        """
        INSERT INTO candidate_profiles (profile_id, candidate, resume_raw)
        VALUES ('prof_test01', '{"name": "Alex"}', 'Resume text')
        """
    )
    cur.execute(
        """
        INSERT INTO tailoring_runs (run_id, job_id, profile_id, status)
        VALUES ('run_test01', 'job_0123456789abcdef', 'prof_test01', 'success')
        """
    )
    cur.execute(
        """
        INSERT INTO evidence_ledgers (run_id, job_id, ledger)
        VALUES ('run_test01', 'job_0123456789abcdef', '{"approved_skills": ["Python"]}')
        """
    )
    conn.commit()

    # Now insert outreach_drafts
    cur.execute(
        """
        INSERT INTO outreach_drafts (
            draft_id, job_id, run_id, recipient_email, recipient_origin,
            subject, body, validation
        ) VALUES (
            'drf_test01', 'job_0123456789abcdef', 'run_test01',
            'recruiter@acme.com', 'listing_text', 'Subject', 'Body', '{}'
        )
        """
    )
    conn.commit()

    cur.execute("SELECT draft_id, run_id FROM outreach_drafts WHERE draft_id = 'drf_test01';")
    row = cur.fetchone()
    assert row == ("drf_test01", "run_test01")
    conn.close()


def test_safeguard_one_send_per_draft_unique_index(test_db_path):
    """Verify CREATE UNIQUE INDEX one_send_per_draft prevents duplicate 'sent' rows."""
    conn = sqlite3.connect(test_db_path)
    conn.execute("PRAGMA foreign_keys = ON;")
    cur = conn.cursor()

    # Prerequisites
    cur.execute("INSERT INTO jobs (job_id, title, company, location, description, url, source) VALUES ('job_0123456789abcdef', 'Role', 'Company', 'Loc', 'Desc', 'http://a', 'source')")
    cur.execute("INSERT INTO candidate_profiles (profile_id, candidate, resume_raw) VALUES ('prof_01', '{}', 'raw')")
    cur.execute("INSERT INTO tailoring_runs (run_id, job_id, profile_id, status) VALUES ('run_01', 'job_0123456789abcdef', 'prof_01', 'success')")
    cur.execute("INSERT INTO evidence_ledgers (run_id, job_id, ledger) VALUES ('run_01', 'job_0123456789abcdef', '{}')")
    cur.execute("INSERT INTO outreach_drafts (draft_id, job_id, run_id, recipient_email, recipient_origin, subject, body, validation) VALUES ('drf_01', 'job_0123456789abcdef', 'run_01', 'a@b.com', 'listing_text', 's', 'b', '{}')")
    conn.commit()

    # Insert first 'sent' attempt
    cur.execute("INSERT INTO outreach_attempts (attempt_id, draft_id, status) VALUES ('att_01', 'drf_01', 'sent')")
    conn.commit()

    # Second 'sent' attempt for the same draft must fail
    with pytest.raises(sqlite3.IntegrityError) as exc_info:
        cur.execute("INSERT INTO outreach_attempts (attempt_id, draft_id, status) VALUES ('att_02', 'drf_01', 'sent')")
        conn.commit()

    assert "UNIQUE constraint failed" in str(exc_info.value)

    # However, other statuses (drafted, dry_run, failed) for the same draft are permitted
    cur.execute("INSERT INTO outreach_attempts (attempt_id, draft_id, status) VALUES ('att_03', 'drf_01', 'drafted')")
    cur.execute("INSERT INTO outreach_attempts (attempt_id, draft_id, status) VALUES ('att_04', 'drf_01', 'dry_run')")
    conn.commit()

    cur.execute("SELECT count(*) FROM outreach_attempts WHERE draft_id = 'drf_01';")
    assert cur.fetchone()[0] == 3
    conn.close()


def test_safeguard_events_append_only(test_db_path):
    """Acceptance check: an attempt to UPDATE or DELETE events fails."""
    conn = sqlite3.connect(test_db_path)
    cur = conn.cursor()

    cur.execute(
        """
        INSERT INTO events (event_id, service, type, actor, payload)
        VALUES ('evt_01', 'discovery', 'search.completed', 'system', '{"count": 5}')
        """
    )
    conn.commit()

    # Attempt UPDATE
    with pytest.raises(sqlite3.IntegrityError) as exc_info:
        cur.execute("UPDATE events SET type = 'job.matched' WHERE event_id = 'evt_01';")
        conn.commit()
    assert "permission denied: cannot UPDATE events" in str(exc_info.value)

    # Attempt DELETE
    with pytest.raises(sqlite3.IntegrityError) as exc_info:
        cur.execute("DELETE FROM events WHERE event_id = 'evt_01';")
        conn.commit()
    assert "permission denied: cannot DELETE events" in str(exc_info.value)
    conn.close()


def test_event_emitter_sanitizes_sensitive_payloads():
    """Verify that raw resume and JD text are never included in event payload."""
    raw_resume = "Alex Chen\nSenior Software Engineer\nExperience at Google..."
    raw_jd = "We are seeking a Machine Learning Engineer with 5+ years of Python..."

    payload = {
        "job_title": "ML Engineer",
        "company": "Acme",
        "resume_raw": raw_resume,
        "description": raw_jd,
        "nested": {
            "job_description": raw_jd,
            "count": 10,
        },
    }

    sanitized = sanitize_payload(payload)

    # resume_raw should be transformed into length and sha256
    assert isinstance(sanitized["resume_raw"], dict)
    assert sanitized["resume_raw"]["length"] == len(raw_resume)
    assert sanitized["resume_raw"]["sha256"] == hashlib.sha256(raw_resume.encode()).hexdigest()

    # description should be transformed into length and sha256
    assert isinstance(sanitized["description"], dict)
    assert sanitized["description"]["length"] == len(raw_jd)
    assert sanitized["description"]["sha256"] == hashlib.sha256(raw_jd.encode()).hexdigest()

    # nested sensitive key sanitized
    assert sanitized["nested"]["job_description"]["length"] == len(raw_jd)
    assert sanitized["nested"]["count"] == 10

    # Non-sensitive scalar preserved
    assert sanitized["job_title"] == "ML Engineer"
    assert sanitized["company"] == "Acme"


def test_event_emitter_emits_and_persists_event(test_db_path, monkeypatch):
    """Verify EventEmitter successfully validates and persists events to the database."""
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{test_db_path}")

    emitter = EventEmitter("discovery")
    event = emitter.emit(
        type="search.completed",
        job_id="job_0123456789abcdef",
        ref={"search_id": "srch_12345"},
        payload={"query": "ml engineer", "count": 15, "description": "some long jd"},
        actor="worker",
    )

    assert isinstance(event, AuditEvent)
    assert event.service == Service.discovery
    assert event.type == EventType.search_completed
    assert event.actor.value == "worker"
    assert event.job_id == "job_0123456789abcdef"
    assert event.ref.search_id == "srch_12345"

    # Verify sanitized in event
    assert "length" in event.payload["description"]
    assert "sha256" in event.payload["description"]

    # Verify stored in SQLite
    conn = sqlite3.connect(test_db_path)
    cur = conn.cursor()
    cur.execute("SELECT event_id, service, type, payload FROM events WHERE event_id = ?;", (event.event_id,))
    row = cur.fetchone()
    assert row is not None
    assert row[0] == event.event_id
    assert row[1] == "discovery"
    assert row[2] == "search.completed"
    stored_payload = json.loads(row[3])
    assert stored_payload["query"] == "ml engineer"
    assert "sha256" in stored_payload["description"]
    conn.close()


def test_event_emitter_handles_database_write_failure_gracefully(monkeypatch):
    """Verify EventEmitter does not throw when database write fails (non-fatal per §9.3)."""
    # Point to invalid unreachable database path
    monkeypatch.setenv("DATABASE_URL", "sqlite:////unwritable_directory/nonexistent.db")

    emitter = EventEmitter("outreach")
    # Must not raise an exception
    event = emitter.emit(
        type="email.drafted",
        job_id="job_0123456789abcdef",
        ref={"draft_id": "drf_12345"},
        payload={"word_count": 95},
    )

    assert isinstance(event, AuditEvent)
    assert event.service == Service.outreach
    assert event.type == EventType.email_drafted
