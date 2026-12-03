"""services/outreach/src/closer/storage/db.py

Database persistence layer for Outreach Service (The Closer).
Supports both PostgreSQL (via psycopg) and SQLite (via sqlite3).
Persists outreach_drafts, outreach_attempts, and optouts.
"""
from __future__ import annotations

import csv
import io
import json
import logging
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

logger = logging.getLogger("closer.storage.db")

_REPO_ROOT = Path(__file__).resolve().parents[5]
_SCHEMA_SQLITE_PATH = _REPO_ROOT / "db" / "schema_sqlite.sql"


def _get_connection():
    db_url = os.environ.get("DATABASE_URL", "")
    if db_url.startswith("postgres://") or db_url.startswith("postgresql://"):
        import psycopg
        from psycopg.rows import dict_row
        return psycopg.connect(db_url, row_factory=dict_row)
    
    # SQLite
    sqlite_path = db_url.replace("file:", "") if db_url else str(_REPO_ROOT / "db" / "dev.db")
    if not os.path.isabs(sqlite_path):
        sqlite_path = str(_REPO_ROOT / sqlite_path)
    os.makedirs(os.path.dirname(sqlite_path), exist_ok=True)
    conn = sqlite3.connect(sqlite_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = OFF;")  # Allows isolated service unit tests
    return conn


def _is_postgres(conn: Any) -> bool:
    return not isinstance(conn, sqlite3.Connection)


def _execute(conn: Any, sql: str, params: tuple = ()) -> Any:
    """Executes SQL statements adapting SQLite (?) and PostgreSQL (%s) placeholders."""
    cur = conn.cursor()
    if _is_postgres(conn):
        adapted_sql = sql.replace("?", "%s")
        cur.execute(adapted_sql, params)
    else:
        cur.execute(sql, params)
    return cur


def _safe_json_parse(val: Any) -> Any:
    """Safely extracts JSON or dictionary from column data across DB engines."""
    if val is None:
        return {}
    if isinstance(val, (dict, list)):
        return val
    if isinstance(val, str) and val.strip():
        try:
            return json.loads(val)
        except Exception:
            return {}
    return {}


def init_db() -> None:
    """Initialize database tables if they do not exist."""
    db_url = os.environ.get("DATABASE_URL", "")
    if db_url.startswith("postgres://") or db_url.startswith("postgresql://"):
        return  # Managed via migrations in PostgreSQL
    
    try:
        with _get_connection() as conn:
            if _SCHEMA_SQLITE_PATH.exists():
                schema_sql = _SCHEMA_SQLITE_PATH.read_text(encoding="utf-8")
                conn.executescript(schema_sql)
            else:
                conn.executescript("""
                CREATE TABLE IF NOT EXISTS optouts (
                    email TEXT PRIMARY KEY,
                    reason TEXT,
                    added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE IF NOT EXISTS outreach_drafts (
                    draft_id TEXT PRIMARY KEY,
                    job_id TEXT NOT NULL,
                    run_id TEXT NOT NULL,
                    recipient_email TEXT NOT NULL,
                    recipient_name TEXT,
                    recipient_origin TEXT NOT NULL,
                    subject TEXT NOT NULL,
                    body TEXT NOT NULL,
                    word_count INTEGER NOT NULL DEFAULT 0,
                    generation_mode TEXT NOT NULL DEFAULT 'llm',
                    fallback_used BOOLEAN NOT NULL DEFAULT 0,
                    validation TEXT NOT NULL,
                    guards TEXT,
                    generation_count INTEGER NOT NULL DEFAULT 1,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE IF NOT EXISTS outreach_attempts (
                    attempt_id TEXT PRIMARY KEY,
                    draft_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    provider TEXT,
                    provider_message_id TEXT,
                    provider_draft_id TEXT,
                    dry_run BOOLEAN NOT NULL DEFAULT 1,
                    sender_alignment TEXT,
                    error TEXT,
                    idempotency_key TEXT,
                    timestamp TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                """)
    except Exception as exc:
        logger.warning(f"Error initializing outreach db: {exc}")


# ── Optouts ────────────────────────────────────────────────────────────

def is_email_opted_out(email: str) -> bool:
    """Check if recipient email is on the optout list."""
    if not email:
        return False
    norm_email = email.strip().lower()
    try:
        with _get_connection() as conn:
            cur = _execute(conn, "SELECT 1 FROM optouts WHERE LOWER(email) = LOWER(?) LIMIT 1;", (norm_email,))
            return cur.fetchone() is not None
    except Exception as exc:
        logger.warning(f"Error checking optout for {email}: {exc}")
        return False


def add_optout(email: str, reason: Optional[str] = None) -> bool:
    """Add recipient email to optouts table."""
    if not email:
        return False
    norm_email = email.strip().lower()
    now_iso = datetime.now(timezone.utc).isoformat()
    try:
        with _get_connection() as conn:
            _execute(
                conn,
                """
                INSERT INTO optouts (email, reason, added_at)
                VALUES (?, ?, ?)
                ON CONFLICT(email) DO UPDATE SET reason = EXCLUDED.reason, added_at = EXCLUDED.added_at;
                """,
                (norm_email, reason or "User requested unsubscribe", now_iso),
            )
            conn.commit()
            return True
    except Exception as exc:
        logger.error(f"Error adding optout {email}: {exc}", exc_info=True)
        raise


def list_optouts() -> List[Dict[str, Any]]:
    """List all opted out emails."""
    try:
        with _get_connection() as conn:
            cur = _execute(conn, "SELECT email, reason, added_at FROM optouts ORDER BY added_at DESC;")
            rows = cur.fetchall()
            return [{"email": r["email"], "reason": r["reason"], "added_at": r["added_at"]} for r in rows]
    except Exception as exc:
        logger.warning(f"Error listing optouts: {exc}")
        return []


# ── Drafts ─────────────────────────────────────────────────────────────

def save_draft(
    draft_id: str,
    job_id: str,
    run_id: str,
    recipient_email: str,
    recipient_name: Optional[str],
    recipient_origin: str,
    subject: str,
    body: str,
    word_count: int,
    generation_mode: str,
    fallback_used: bool = False,
    validation: Dict[str, Any] = None,
    guards: Optional[Dict[str, Any]] = None,
    generation_count: int = 1,
) -> None:
    """Insert or update outreach draft."""
    val_json = json.dumps(validation, default=str)
    guards_json = json.dumps(guards, default=str) if guards else "{}"
    now_iso = datetime.now(timezone.utc).isoformat()
    try:
        with _get_connection() as conn:
            _execute(
                conn,
                """
                INSERT INTO outreach_drafts (
                    draft_id, job_id, run_id, recipient_email, recipient_name, recipient_origin,
                    subject, body, word_count, generation_mode, fallback_used, validation, guards,
                    generation_count, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(draft_id) DO UPDATE SET
                    subject = EXCLUDED.subject,
                    body = EXCLUDED.body,
                    word_count = EXCLUDED.word_count,
                    generation_mode = EXCLUDED.generation_mode,
                    fallback_used = EXCLUDED.fallback_used,
                    validation = EXCLUDED.validation,
                    guards = EXCLUDED.guards,
                    generation_count = outreach_drafts.generation_count + 1,
                    updated_at = EXCLUDED.updated_at;
                """,
                (
                    draft_id,
                    job_id,
                    run_id,
                    recipient_email.strip().lower(),
                    recipient_name,
                    recipient_origin,
                    subject,
                    body,
                    word_count,
                    generation_mode,
                    bool(fallback_used),
                    val_json,
                    guards_json,
                    generation_count,
                    now_iso,
                    now_iso,
                ),
            )
            conn.commit()
    except Exception as exc:
        logger.error(f"Error saving draft {draft_id}: {exc}", exc_info=True)
        raise


def get_draft(draft_id: str) -> Optional[Dict[str, Any]]:
    """Retrieve draft by draft_id."""
    try:
        with _get_connection() as conn:
            cur = _execute(conn, "SELECT * FROM outreach_drafts WHERE draft_id = ? LIMIT 1;", (draft_id,))
            row = cur.fetchone()
            if not row:
                return None
            return {
                "draft_id": row["draft_id"],
                "job_id": row["job_id"],
                "run_id": row["run_id"],
                "recipient_email": row["recipient_email"],
                "recipient_name": row["recipient_name"],
                "recipient_origin": row["recipient_origin"],
                "subject": row["subject"],
                "body": row["body"],
                "word_count": row["word_count"],
                "generation_mode": row["generation_mode"],
                "fallback_used": bool(row["fallback_used"]),
                "validation": _safe_json_parse(row["validation"]),
                "guards": _safe_json_parse(row["guards"]),
                "generation_count": row["generation_count"],
                "created_at": row["created_at"],
                "updated_at": row["updated_at"],
            }
    except Exception as exc:
        logger.warning(f"Error getting draft {draft_id}: {exc}")
        return None


def save_evidence_ledger(run_id: str, job_id: str, ledger: Dict[str, Any]) -> None:
    """Persist evidence ledger for run_id."""
    now_iso = datetime.now(timezone.utc).isoformat()
    ledger_json = json.dumps(ledger, default=str)
    try:
        with _get_connection() as conn:
            _execute(
                conn,
                """
                INSERT INTO evidence_ledgers (run_id, job_id, ledger, created_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(run_id) DO UPDATE SET ledger = EXCLUDED.ledger;
                """,
                (run_id, job_id, ledger_json, now_iso),
            )
            conn.commit()
    except Exception as exc:
        logger.error(f"Error saving evidence ledger {run_id}: {exc}", exc_info=True)
        raise


def get_evidence_ledger_by_run_id(run_id: str) -> Optional[Dict[str, Any]]:
    """Retrieve evidence ledger by run_id."""
    if not run_id:
        return None
    try:
        with _get_connection() as conn:
            cur = _execute(conn, "SELECT ledger FROM evidence_ledgers WHERE run_id = ? LIMIT 1;", (run_id,))
            row = cur.fetchone()
            if row and row["ledger"]:
                return _safe_json_parse(row["ledger"])
    except Exception as exc:
        logger.warning(f"Error getting evidence ledger {run_id}: {exc}")
    return None


# ── Attempts & Idempotency ─────────────────────────────────────────────

def get_attempt_by_idempotency_key(idempotency_key: str) -> Optional[Dict[str, Any]]:
    """Look up an existing dispatch attempt by idempotency_key."""
    if not idempotency_key:
        return None
    try:
        with _get_connection() as conn:
            cur = _execute(
                conn,
                "SELECT * FROM outreach_attempts WHERE idempotency_key = ? LIMIT 1;",
                (idempotency_key,),
            )
            row = cur.fetchone()
            if not row:
                return None
            return _row_to_attempt(row)
    except Exception as exc:
        logger.warning(f"Error checking idempotency key {idempotency_key}: {exc}")
        return None


def record_attempt(
    attempt_id: str,
    draft_id: str,
    status: str,
    provider: Optional[str] = None,
    provider_message_id: Optional[str] = None,
    provider_draft_id: Optional[str] = None,
    dry_run: bool = True,
    sender_alignment: Optional[Dict[str, Any]] = None,
    error: Optional[Dict[str, Any]] = None,
    idempotency_key: Optional[str] = None,
    timestamp: Optional[str] = None,
) -> Dict[str, Any]:
    """Persist an outreach attempt."""
    ts = timestamp or datetime.now(timezone.utc).isoformat()
    alignment_json = json.dumps(sender_alignment, default=str) if sender_alignment else None
    error_json = json.dumps(error, default=str) if error else None

    try:
        with _get_connection() as conn:
            _execute(
                conn,
                """
                INSERT INTO outreach_attempts (
                    attempt_id, draft_id, status, provider, provider_message_id,
                    provider_draft_id, dry_run, sender_alignment, error, idempotency_key, timestamp
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                """,
                (
                    attempt_id,
                    draft_id,
                    status,
                    provider,
                    provider_message_id,
                    provider_draft_id,
                    bool(dry_run),
                    alignment_json,
                    error_json,
                    idempotency_key,
                    ts,
                ),
            )
            conn.commit()
    except Exception as exc:
        logger.error(f"Error recording attempt {attempt_id}: {exc}", exc_info=True)
        raise

    return {
        "attempt_id": attempt_id,
        "draft_id": draft_id,
        "status": status,
        "provider": provider,
        "provider_message_id": provider_message_id,
        "provider_draft_id": provider_draft_id,
        "dry_run": dry_run,
        "sender_alignment": sender_alignment,
        "error": error,
        "idempotency_key": idempotency_key,
        "timestamp": ts,
    }


def _row_to_attempt(row: Any) -> Dict[str, Any]:
    return {
        "attempt_id": row["attempt_id"],
        "draft_id": row["draft_id"],
        "status": row["status"],
        "provider": row["provider"],
        "provider_message_id": row["provider_message_id"],
        "provider_draft_id": row["provider_draft_id"],
        "dry_run": bool(row["dry_run"]),
        "sender_alignment": _safe_json_parse(row["sender_alignment"]),
        "error": _safe_json_parse(row["error"]),
        "idempotency_key": row["idempotency_key"],
        "timestamp": row["timestamp"],
    }


# ── Guards: Dedupe and Daily/Session Limits ────────────────────────────

def has_recent_attempt(recipient_email: str, days: int = 30) -> bool:
    """Check if recipient has a 'sent' or 'drafted' attempt within the last N days."""
    if not recipient_email:
        return False
    norm_email = recipient_email.strip().lower()
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    try:
        with _get_connection() as conn:
            cur = _execute(
                conn,
                """
                SELECT 1
                FROM outreach_attempts a
                JOIN outreach_drafts d ON a.draft_id = d.draft_id
                WHERE LOWER(d.recipient_email) = LOWER(?)
                  AND a.status IN ('sent', 'drafted')
                  AND a.timestamp >= ?
                LIMIT 1;
                """,
                (norm_email, cutoff),
            )
            return cur.fetchone() is not None
    except Exception as exc:
        logger.warning(f"Error checking recent attempt for {recipient_email}: {exc}")
        return False


def count_sent_today() -> int:
    """Count attempts with status='sent' since today 00:00:00 UTC."""
    today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0).isoformat()
    try:
        with _get_connection() as conn:
            cur = _execute(
                conn,
                """
                SELECT COUNT(*) as cnt
                FROM outreach_attempts
                WHERE status = 'sent' AND timestamp >= ?;
                """,
                (today_start,),
            )
            row = cur.fetchone()
            return int(row["cnt"]) if row else 0
    except Exception as exc:
        logger.warning(f"Error counting sent attempts today: {exc}")
        return 0


# ── CSV Export ─────────────────────────────────────────────────────────

def export_attempts_csv() -> str:
    """Export attempts joined with drafts as CSV string."""
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow([
        "timestamp",
        "attempt_id",
        "draft_id",
        "recipient_email",
        "recipient_name",
        "recipient_origin",
        "subject",
        "status",
        "provider",
        "dry_run",
        "error",
    ])
    try:
        with _get_connection() as conn:
            cur = _execute(
                conn,
                """
                SELECT a.timestamp, a.attempt_id, a.draft_id, d.recipient_email,
                       d.recipient_name, d.recipient_origin, d.subject, a.status,
                       a.provider, a.dry_run, a.error
                FROM outreach_attempts a
                LEFT JOIN outreach_drafts d ON a.draft_id = d.draft_id
                ORDER BY a.timestamp DESC;
                """
            )
            for r in cur.fetchall():
                writer.writerow([
                    r["timestamp"],
                    r["attempt_id"],
                    r["draft_id"],
                    r["recipient_email"] or "",
                    r["recipient_name"] or "",
                    r["recipient_origin"] or "",
                    r["subject"] or "",
                    r["status"],
                    r["provider"] or "",
                    "true" if r["dry_run"] else "false",
                    r["error"] or "",
                ])
    except Exception as exc:
        logger.warning(f"Error exporting attempts CSV: {exc}")

    return output.getvalue()
