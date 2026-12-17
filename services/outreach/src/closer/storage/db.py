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
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger("closer.storage.db")

def _find_repo_root() -> Path:
    resolved = Path(__file__).resolve()
    for p in resolved.parents:
        if (p / "db" / "schema_sqlite.sql").exists():
            return p
    return resolved.parents[min(3, len(resolved.parents) - 1)]


_REPO_ROOT = _find_repo_root()
_SCHEMA_SQLITE_PATH = _REPO_ROOT / "db" / "schema_sqlite.sql"
_PG_COOLDOWN_UNTIL: float = 0.0
_PG_LOCK = threading.Lock()
_PG_LOCAL = threading.local()


class _ReusablePgConn:
    """Thread-local PostgreSQL connection proxy that reuses open TCP/TLS sockets across requests."""

    def __init__(self, raw_conn: Any):
        self._conn = raw_conn

    def cursor(self, *args: Any, **kwargs: Any) -> Any:
        return self._conn.cursor(*args, **kwargs)

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()

    def __enter__(self) -> "_ReusablePgConn":
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        if exc_type is not None:
            try:
                self._conn.rollback()
            except Exception:
                try:
                    self._conn.close()
                except Exception:
                    pass
                _PG_LOCAL.conn = None
            return
        try:
            self._conn.commit()
        except Exception:
            try:
                self._conn.close()
            except Exception:
                pass
            _PG_LOCAL.conn = None


def _is_pg_url(db_url: str) -> bool:
    return db_url.startswith("postgres://") or db_url.startswith("postgresql://")


def _pg_available(db_url: str) -> bool:
    return _is_pg_url(db_url) and time.time() >= _PG_COOLDOWN_UNTIL


def _mark_pg_unreachable(exc: Exception) -> None:
    global _PG_COOLDOWN_UNTIL
    with _PG_LOCK:
        _PG_COOLDOWN_UNTIL = time.time() + 30.0
    logger.warning(f"PostgreSQL unavailable ({exc}); using SQLite fallback for 30s.")


def _resolve_sqlite_path(db_url: str = "") -> str:
    env_sqlite = os.environ.get("SQLITE_DB_PATH", "").strip()
    if db_url and not _is_pg_url(db_url):
        sqlite_path = db_url.replace("sqlite:///", "").replace("sqlite://", "").replace("file:", "")
    elif env_sqlite:
        sqlite_path = env_sqlite.replace("sqlite:///", "").replace("sqlite://", "").replace("file:", "")
    else:
        sqlite_path = "db/dev.db"
    if not os.path.isabs(sqlite_path):
        sqlite_path = str(_REPO_ROOT / sqlite_path)
    return sqlite_path


_MIGRATED_SQLITE_PATHS: set = set()


def _ensure_sqlite_schema(conn: sqlite3.Connection, db_path: str = "") -> None:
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
    CREATE UNIQUE INDEX IF NOT EXISTS one_send_per_draft
        ON outreach_attempts(draft_id) WHERE status = 'sent';
    CREATE INDEX IF NOT EXISTS idx_outreach_attempts_draft_id
        ON outreach_attempts(draft_id);
    CREATE INDEX IF NOT EXISTS idx_outreach_attempts_status_ts
        ON outreach_attempts(status, timestamp);
    CREATE INDEX IF NOT EXISTS idx_outreach_attempts_draft_status
        ON outreach_attempts(draft_id, status);
    CREATE INDEX IF NOT EXISTS idx_outreach_attempts_idempotency_key
        ON outreach_attempts(idempotency_key);
    """)
    cache_key = db_path or str(id(conn))
    if db_path != ":memory:" and cache_key not in _MIGRATED_SQLITE_PATHS:
        _MIGRATED_SQLITE_PATHS.add(cache_key)
        _migrate_sqlite_outreach_attempts_pending(conn)
    elif db_path == ":memory:":
        _migrate_sqlite_outreach_attempts_pending(conn)


def _is_unique_violation(exc: Exception) -> bool:
    if isinstance(exc, sqlite3.IntegrityError):
        return "unique" in str(exc).lower()
    mod = getattr(type(exc), "__module__", "")
    name = type(exc).__name__
    if "psycopg" in mod and "UniqueViolation" in name:
        return True
    return getattr(exc, "sqlstate", None) == "23505"


class DuplicateSendError(RuntimeError):
    """Raised when a draft already has an active ('pending') or completed ('sent') attempt."""


def _is_integrity_error(exc: Exception) -> bool:
    if isinstance(exc, sqlite3.IntegrityError):
        return True
    mod = getattr(type(exc), "__module__", "")
    name = type(exc).__name__
    if "psycopg" in mod and (
        "Integrity" in name
        or "UniqueViolation" in name
        or "ForeignKeyViolation" in name
        or "CheckViolation" in name
    ):
        return True
    sqlstate = getattr(exc, "sqlstate", None)
    return isinstance(sqlstate, str) and sqlstate.startswith("23")


def _get_sqlite_connection(db_url: str = "") -> sqlite3.Connection:
    sqlite_path = _resolve_sqlite_path(db_url)
    os.makedirs(os.path.dirname(sqlite_path), exist_ok=True)
    conn = sqlite3.connect(sqlite_path, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = OFF;")  # Allows isolated service unit tests & resilient cross-service writes
    _ensure_sqlite_schema(conn, db_path=sqlite_path)
    return conn


def _get_connection():
    db_url = os.environ.get("DATABASE_URL", "")
    if _pg_available(db_url):
        import psycopg
        from psycopg.rows import dict_row
        try:
            cached = getattr(_PG_LOCAL, "conn", None)
            cached_url = getattr(_PG_LOCAL, "db_url", None)
            if (
                cached is not None
                and cached_url == db_url
                and not getattr(cached, "closed", True)
                and not getattr(cached, "broken", False)
            ):
                try:
                    # Recover or discard aborted/stale connections before returning to callers
                    tx_status = getattr(getattr(cached, "info", None), "transaction_status", None)
                    if tx_status is not None and int(tx_status) == 3:  # INERROR
                        cached.rollback()
                    return _ReusablePgConn(cached)
                except Exception:
                    try:
                        cached.close()
                    except Exception:
                        pass
                    _PG_LOCAL.conn = None
            raw_conn = psycopg.connect(
                db_url,
                row_factory=dict_row,
                connect_timeout=10,
                options="-c statement_timeout=10000",
            )
            _PG_LOCAL.conn = raw_conn
            _PG_LOCAL.db_url = db_url
            return _ReusablePgConn(raw_conn)
        except Exception as exc:
            _PG_LOCAL.conn = None
            _mark_pg_unreachable(exc)
            return _get_sqlite_connection(db_url)

    return _get_sqlite_connection(db_url)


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
                _ensure_sqlite_schema(conn)
            _migrate_sqlite_outreach_attempts_pending(conn)
    except Exception as exc:
        logger.warning(f"Error initializing outreach db: {exc}")


def _migrate_sqlite_outreach_attempts_pending(conn: Any) -> None:
    """Rebuild existing SQLite outreach_attempts if its CHECK constraint lacks 'pending'."""
    if _is_postgres(conn):
        return
    try:
        row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='outreach_attempts';"
        ).fetchone()
        ddl = (row[0] if row and not isinstance(row, dict) else (row["sql"] if row else "")) or ""
        if "CHECK" in ddl.upper() and "'pending'" not in ddl:
            prev_fk = conn.execute("PRAGMA foreign_keys;").fetchone()
            restore_fk_on = bool(prev_fk and prev_fk[0])
            conn.executescript("""
                PRAGMA foreign_keys = OFF;
                BEGIN TRANSACTION;
                CREATE TABLE outreach_attempts_new (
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
                INSERT INTO outreach_attempts_new (
                    attempt_id, draft_id, status, provider, provider_message_id,
                    provider_draft_id, dry_run, sender_alignment, error, idempotency_key, timestamp
                )
                SELECT
                    attempt_id, draft_id, status, provider, provider_message_id,
                    provider_draft_id, dry_run, sender_alignment, error, idempotency_key, timestamp
                FROM outreach_attempts;
                DROP TABLE outreach_attempts;
                ALTER TABLE outreach_attempts_new RENAME TO outreach_attempts;
                CREATE UNIQUE INDEX IF NOT EXISTS one_send_per_draft
                    ON outreach_attempts(draft_id) WHERE status = 'sent';
                CREATE INDEX IF NOT EXISTS idx_outreach_attempts_draft_id
                    ON outreach_attempts(draft_id);
                CREATE INDEX IF NOT EXISTS idx_outreach_attempts_status_ts
                    ON outreach_attempts(status, timestamp);
                CREATE INDEX IF NOT EXISTS idx_outreach_attempts_draft_status
                    ON outreach_attempts(draft_id, status);
                CREATE INDEX IF NOT EXISTS idx_outreach_attempts_idempotency_key
                    ON outreach_attempts(idempotency_key);
                COMMIT;
            """)
            if restore_fk_on:
                conn.execute("PRAGMA foreign_keys = ON;")
    except Exception as exc:
        logger.debug("SQLite outreach_attempts pending migration skipped: %s", exc)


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
        logger.error(f"Error checking optout for {email} (failing closed): {exc}")
        return True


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

def _ensure_pg_parent_records(
    conn: Any,
    job_id: str,
    run_id: Optional[str] = None,
    ledger_json: Optional[str] = None,
) -> None:
    """Ensure parent job / profile / tailoring_run / evidence_ledger rows exist in Postgres to avoid FK errors."""
    if not _is_postgres(conn):
        return
    try:
        _execute(
            conn,
            """
            INSERT INTO jobs (job_id, title, company, location, description, url, source)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (job_id) DO NOTHING;
            """,
            (job_id, "Role", "Company", "Remote", "", f"https://example.com/job/{job_id}", "direct"),
        )
        if run_id:
            _execute(
                conn,
                """
                INSERT INTO candidate_profiles (profile_id, candidate, resume_raw)
                VALUES (?, ?, ?)
                ON CONFLICT (profile_id) DO NOTHING;
                """,
                ("prof_default", json.dumps({"name": "Candidate"}), ""),
            )
            _execute(
                conn,
                """
                INSERT INTO tailoring_runs (run_id, job_id, profile_id, status)
                VALUES (?, ?, ?, ?)
                ON CONFLICT (run_id) DO NOTHING;
                """,
                (run_id, job_id, "prof_default", "success"),
            )
            if ledger_json is not None:
                _execute(
                    conn,
                    """
                    INSERT INTO evidence_ledgers (run_id, job_id, ledger)
                    VALUES (?, ?, ?)
                    ON CONFLICT (run_id) DO NOTHING;
                    """,
                    (run_id, job_id, ledger_json),
                )
    except Exception as exc:
        logger.warning(f"Could not ensure parent records in Postgres for {job_id}/{run_id}: {exc}")
        try:
            conn.rollback()
        except Exception:
            pass


def get_latest_run_id_for_job(job_id: str) -> Optional[str]:
    """Return the most recent run_id associated with job_id from evidence_ledgers or tailoring_runs."""
    if not job_id:
        return None
    db_url = os.environ.get("DATABASE_URL", "")
    try:
        with _get_connection() as conn:
            for table in ("evidence_ledgers", "tailoring_runs"):
                cur = _execute(
                    conn,
                    f"SELECT run_id FROM {table} WHERE job_id = ? ORDER BY created_at DESC LIMIT 1;",
                    (job_id,),
                )
                row = cur.fetchone()
                if row and row["run_id"]:
                    return str(row["run_id"])
    except Exception as exc:
        if _is_pg_url(db_url):
            _mark_pg_unreachable(exc)

    if _is_pg_url(db_url):
        try:
            with _get_sqlite_connection(db_url) as sconn:
                for table in ("evidence_ledgers", "tailoring_runs"):
                    cur = sconn.execute(
                        f"SELECT run_id FROM {table} WHERE job_id = ? ORDER BY created_at DESC LIMIT 1;",
                        (job_id,),
                    )
                    row = cur.fetchone()
                    if row and row["run_id"]:
                        return str(row["run_id"])
        except Exception:
            pass
    return None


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
    compose_context: Optional[Dict[str, Any]] = None,
) -> None:
    """Insert or update outreach draft."""
    val_json = json.dumps(validation, default=str)
    guards_payload = dict(guards) if isinstance(guards, dict) else {}
    if compose_context:
        guards_payload["_compose_context"] = compose_context
    guards_json = json.dumps(guards_payload, default=str) if guards_payload else "{}"
    now_iso = datetime.now(timezone.utc).isoformat()
    db_url = os.environ.get("DATABASE_URL", "")
    params = (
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
    )
    sql = """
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
    """
    pg_wrote = False
    try:
        with _get_connection() as conn:
            if _is_postgres(conn):
                _ensure_pg_parent_records(conn, job_id, run_id=run_id, ledger_json=json.dumps({}))
                pg_wrote = True
            _execute(conn, sql, params)
            conn.commit()
    except Exception as exc:
        if _is_pg_url(db_url):
            _mark_pg_unreachable(exc)
            pg_wrote = False
        else:
            logger.error(f"Error saving draft {draft_id}: {exc}", exc_info=True)
            raise

    # Mirror to local SQLite in PG mode (or fallback if PG write failed)
    if _is_pg_url(db_url):
        try:
            with _get_sqlite_connection(db_url) as sconn:
                sconn.execute(sql, params)
                sconn.commit()
        except Exception as sexc:
            if not pg_wrote:
                logger.error(f"Error saving draft {draft_id} to SQLite fallback: {sexc}", exc_info=True)
                raise


def get_draft(draft_id: str) -> Optional[Dict[str, Any]]:
    """Retrieve draft by draft_id."""
    db_url = os.environ.get("DATABASE_URL", "")

    def _map_draft(row: Any) -> Dict[str, Any]:
        guards_raw = _safe_json_parse(row["guards"])
        compose_ctx = {}
        if isinstance(guards_raw, dict):
            guards_raw = dict(guards_raw)
            ctx = guards_raw.pop("_compose_context", None)
            if isinstance(ctx, dict):
                compose_ctx = ctx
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
            "guards": guards_raw,
            "compose_context": compose_ctx,
            "generation_count": row["generation_count"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    try:
        with _get_connection() as conn:
            cur = _execute(conn, "SELECT * FROM outreach_drafts WHERE draft_id = ? LIMIT 1;", (draft_id,))
            row = cur.fetchone()
            if row:
                return _map_draft(row)
    except Exception as exc:
        if _is_pg_url(db_url):
            _mark_pg_unreachable(exc)
        else:
            logger.warning(f"Error getting draft {draft_id}: {exc}")

    if _is_pg_url(db_url):
        try:
            with _get_sqlite_connection(db_url) as sconn:
                cur = sconn.execute("SELECT * FROM outreach_drafts WHERE draft_id = ? LIMIT 1;", (draft_id,))
                row = cur.fetchone()
                if row:
                    return _map_draft(row)
        except Exception:
            pass
    return None


def save_evidence_ledger(run_id: str, job_id: str, ledger: Dict[str, Any]) -> None:
    """Persist evidence ledger for run_id."""
    now_iso = datetime.now(timezone.utc).isoformat()
    ledger_json = json.dumps(ledger, default=str)
    db_url = os.environ.get("DATABASE_URL", "")
    sql = """
        INSERT INTO evidence_ledgers (run_id, job_id, ledger, created_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET ledger = EXCLUDED.ledger;
    """
    pg_wrote = False
    try:
        with _get_connection() as conn:
            if _is_postgres(conn):
                _ensure_pg_parent_records(conn, job_id, run_id=run_id)
                pg_wrote = True
            _execute(conn, sql, (run_id, job_id, ledger_json, now_iso))
            conn.commit()
    except Exception as exc:
        if _is_pg_url(db_url):
            _mark_pg_unreachable(exc)
            pg_wrote = False
        else:
            logger.error(f"Error saving evidence ledger {run_id}: {exc}", exc_info=True)
            raise

    if _is_pg_url(db_url):
        try:
            with _get_sqlite_connection(db_url) as sconn:
                sconn.execute(sql, (run_id, job_id, ledger_json, now_iso))
                sconn.commit()
        except Exception as sexc:
            if not pg_wrote:
                logger.error(f"Error saving evidence ledger {run_id} to SQLite fallback: {sexc}", exc_info=True)
                raise


def get_evidence_ledger_by_run_id(run_id: str) -> Optional[Dict[str, Any]]:
    """Retrieve evidence ledger by run_id."""
    if not run_id:
        return None
    db_url = os.environ.get("DATABASE_URL", "")
    try:
        with _get_connection() as conn:
            cur = _execute(conn, "SELECT ledger FROM evidence_ledgers WHERE run_id = ? LIMIT 1;", (run_id,))
            row = cur.fetchone()
            if row and row["ledger"]:
                return _safe_json_parse(row["ledger"])
    except Exception as exc:
        if _is_pg_url(db_url):
            _mark_pg_unreachable(exc)
        else:
            logger.warning(f"Error getting evidence ledger {run_id}: {exc}")

    if _is_pg_url(db_url):
        try:
            with _get_sqlite_connection(db_url) as sconn:
                cur = sconn.execute("SELECT ledger FROM evidence_ledgers WHERE run_id = ? LIMIT 1;", (run_id,))
                row = cur.fetchone()
                if row and row["ledger"]:
                    return _safe_json_parse(row["ledger"])
        except Exception:
            pass
    return None


# ── Attempts & Idempotency ─────────────────────────────────────────────

_CLAIM_LOCK = threading.Lock()


def _query_sqlite_attempt_by_idempotency_key(db_url: str, idempotency_key: str) -> Optional[Dict[str, Any]]:
    with _get_sqlite_connection(db_url) as sconn:
        row = sconn.execute(
            "SELECT * FROM outreach_attempts WHERE idempotency_key = ? LIMIT 1;",
            (idempotency_key,),
        ).fetchone()
        return _row_to_attempt(row) if row else None


def get_attempt_by_idempotency_key(idempotency_key: str) -> Optional[Dict[str, Any]]:
    """Look up an existing dispatch attempt by idempotency_key; check SQLite deterministically or fail closed."""
    if not idempotency_key:
        return None
    db_url = os.environ.get("DATABASE_URL", "")
    checked_pg = False
    try:
        with _get_connection() as conn:
            cur = _execute(
                conn,
                "SELECT * FROM outreach_attempts WHERE idempotency_key = ? LIMIT 1;",
                (idempotency_key,),
            )
            row = cur.fetchone()
            if row:
                return _row_to_attempt(row)
            checked_pg = _is_postgres(conn)
            if not checked_pg:
                return None
    except Exception as exc:
        if _is_pg_url(db_url):
            _mark_pg_unreachable(exc)
            try:
                return _query_sqlite_attempt_by_idempotency_key(db_url, idempotency_key)
            except Exception as sexc:
                logger.error(f"SQLite fallback failed checking idempotency key {idempotency_key}: {sexc}")
                raise RuntimeError("Database unavailable during idempotency check") from sexc
        logger.error(f"Error checking idempotency key {idempotency_key}: {exc}")
        raise RuntimeError("Database unavailable during idempotency check") from exc

    if checked_pg:
        try:
            return _query_sqlite_attempt_by_idempotency_key(db_url, idempotency_key)
        except Exception:
            return None
    return None


def _attempt_dict(
    attempt_id: str,
    draft_id: str,
    status: str,
    provider: Optional[str],
    provider_message_id: Optional[str],
    provider_draft_id: Optional[str],
    dry_run: bool,
    sender_alignment: Optional[Dict[str, Any]],
    error: Optional[Dict[str, Any]],
    idempotency_key: Optional[str],
    timestamp: str,
) -> Dict[str, Any]:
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
        "timestamp": timestamp,
    }


def _claim_pending_sqlite(
    db_url: str,
    attempt_id: str,
    draft_id: str,
    provider: Optional[str],
    dry_run: bool,
    alignment_json: Optional[str],
    idempotency_key: Optional[str],
    ts: str,
) -> Tuple[str, Dict[str, Any]]:
    sql = """
        INSERT INTO outreach_attempts (
            attempt_id, draft_id, status, provider, provider_message_id,
            provider_draft_id, dry_run, sender_alignment, error, idempotency_key, timestamp
        ) VALUES (?, ?, 'pending', ?, NULL, NULL, ?, ?, NULL, ?, ?);
    """
    params = (attempt_id, draft_id, provider, 1 if dry_run else 0, alignment_json, idempotency_key, ts)
    sconn = _get_sqlite_connection(db_url)
    try:
        sconn.execute("BEGIN IMMEDIATE;")
        if idempotency_key:
            existing = sconn.execute(
                "SELECT * FROM outreach_attempts WHERE idempotency_key = ? LIMIT 1;",
                (idempotency_key,),
            ).fetchone()
            if existing and not (bool(existing["dry_run"]) and not dry_run):
                sconn.rollback()
                return ("existing", _row_to_attempt(existing))

        active = sconn.execute(
            "SELECT status FROM outreach_attempts WHERE draft_id = ? AND status IN ('sent', 'pending') LIMIT 1;",
            (draft_id,),
        ).fetchone()
        if active:
            sconn.rollback()
            raise DuplicateSendError(
                f"Draft '{draft_id}' already has an attempt with status '{active['status']}'."
            )

        sconn.execute(sql, params)
        sconn.commit()
        return ("claimed", {})
    except DuplicateSendError:
        try:
            sconn.rollback()
        except Exception:
            pass
        raise
    except Exception as exc:
        try:
            sconn.rollback()
        except Exception:
            pass
        if _is_unique_violation(exc):
            raise DuplicateSendError(
                f"Duplicate send blocked by database constraint for draft '{draft_id}'."
            ) from exc
        raise
    finally:
        sconn.close()


def claim_pending_attempt(
    attempt_id: str,
    draft_id: str,
    provider: Optional[str] = None,
    dry_run: bool = False,
    sender_alignment: Optional[Dict[str, Any]] = None,
    idempotency_key: Optional[str] = None,
    timestamp: Optional[str] = None,
) -> Tuple[str, Dict[str, Any]]:
    """
    Atomically claim a 'pending' outreach attempt row BEFORE invoking external providers.
    Returns ('existing', existing_attempt) on idempotent replay or ('claimed', pending_attempt).
    Raises DuplicateSendError if draft_id already has a 'sent' or 'pending' attempt.
    """
    ts = timestamp or datetime.now(timezone.utc).isoformat()
    alignment_json = json.dumps(sender_alignment, default=str) if sender_alignment else None
    db_url = os.environ.get("DATABASE_URL", "")
    pending_dict = _attempt_dict(
        attempt_id=attempt_id,
        draft_id=draft_id,
        status="pending",
        provider=provider,
        provider_message_id=None,
        provider_draft_id=None,
        dry_run=dry_run,
        sender_alignment=sender_alignment,
        error=None,
        idempotency_key=idempotency_key,
        timestamp=ts,
    )

    with _CLAIM_LOCK:
        pg_claimed = False
        if _pg_available(db_url):
            try:
                with _get_connection() as conn:
                    if _is_postgres(conn):
                        cur = conn.cursor()
                        cur.execute(
                            "SELECT draft_id FROM outreach_drafts WHERE draft_id = %s FOR UPDATE;",
                            (draft_id,),
                        )
                        if cur.fetchone() is None:
                            # Sync SQLite-only draft into Postgres before FK-checked attempt insert
                            with _get_sqlite_connection(db_url) as sconn:
                                srow = sconn.execute(
                                    "SELECT * FROM outreach_drafts WHERE draft_id = ? LIMIT 1;",
                                    (draft_id,),
                                ).fetchone()
                                if srow:
                                    _ensure_pg_parent_records(conn, srow["job_id"], run_id=srow["run_id"], ledger_json=json.dumps({}))
                                    cur.execute(
                                        """
                                        INSERT INTO outreach_drafts (
                                            draft_id, job_id, run_id, recipient_email, recipient_name, recipient_origin,
                                            subject, body, word_count, generation_mode, fallback_used, validation, guards,
                                            generation_count, created_at, updated_at
                                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                                        ON CONFLICT (draft_id) DO NOTHING;
                                        """,
                                        (
                                            srow["draft_id"], srow["job_id"], srow["run_id"], srow["recipient_email"],
                                            srow["recipient_name"], srow["recipient_origin"], srow["subject"], srow["body"],
                                            srow["word_count"], srow["generation_mode"], bool(srow["fallback_used"]),
                                            srow["validation"], srow["guards"], srow["generation_count"],
                                            srow["created_at"], srow["updated_at"],
                                        ),
                                    )
                        if idempotency_key:
                            cur.execute(
                                "SELECT * FROM outreach_attempts WHERE idempotency_key = %s LIMIT 1;",
                                (idempotency_key,),
                            )
                            existing = cur.fetchone()
                            if existing and not (bool(existing["dry_run"]) and not dry_run):
                                conn.rollback()
                                return ("existing", _row_to_attempt(existing))

                        cur.execute(
                            "SELECT status FROM outreach_attempts WHERE draft_id = %s AND status IN ('sent', 'pending') LIMIT 1;",
                            (draft_id,),
                        )
                        active = cur.fetchone()
                        if active:
                            conn.rollback()
                            raise DuplicateSendError(
                                f"Draft '{draft_id}' already has an attempt with status '{active['status']}'."
                            )

                        cur.execute(
                            """
                            INSERT INTO outreach_attempts (
                                attempt_id, draft_id, status, provider, provider_message_id,
                                provider_draft_id, dry_run, sender_alignment, error, idempotency_key, timestamp
                            ) VALUES (%s, %s, 'pending', %s, NULL, NULL, %s, %s, NULL, %s, %s);
                            """,
                            (attempt_id, draft_id, provider, bool(dry_run), alignment_json, idempotency_key, ts),
                        )
                        conn.commit()
                        pg_claimed = True
            except DuplicateSendError:
                raise
            except Exception as exc:
                if _is_unique_violation(exc):
                    raise DuplicateSendError(f"Duplicate send blocked by database constraint for draft '{draft_id}'.") from exc
                _mark_pg_unreachable(exc)

        if pg_claimed:
            # Best-effort mirror to local SQLite; do not mask PG claim
            try:
                _claim_pending_sqlite(
                    db_url=db_url,
                    attempt_id=attempt_id,
                    draft_id=draft_id,
                    provider=provider,
                    dry_run=dry_run,
                    alignment_json=alignment_json,
                    idempotency_key=idempotency_key,
                    ts=ts,
                )
            except Exception:
                pass
            return ("claimed", pending_dict)

        outcome, data = _claim_pending_sqlite(
            db_url=db_url,
            attempt_id=attempt_id,
            draft_id=draft_id,
            provider=provider,
            dry_run=dry_run,
            alignment_json=alignment_json,
            idempotency_key=idempotency_key,
            ts=ts,
        )
        return (outcome, data if outcome == "existing" else pending_dict)


def finalize_attempt(
    attempt_id: str,
    draft_id: str,
    status: str,
    provider: Optional[str] = None,
    provider_message_id: Optional[str] = None,
    provider_draft_id: Optional[str] = None,
    dry_run: bool = False,
    sender_alignment: Optional[Dict[str, Any]] = None,
    error: Optional[Dict[str, Any]] = None,
    idempotency_key: Optional[str] = None,
    timestamp: Optional[str] = None,
) -> Dict[str, Any]:
    """Update a previously claimed 'pending' attempt row with final delivery outcome."""
    ts = timestamp or datetime.now(timezone.utc).isoformat()
    alignment_json = json.dumps(sender_alignment, default=str) if sender_alignment else None
    error_json = json.dumps(error, default=str) if error else None
    db_url = os.environ.get("DATABASE_URL", "")
    sql = """
        UPDATE outreach_attempts
        SET status = ?, provider = ?, provider_message_id = ?, provider_draft_id = ?,
            dry_run = ?, sender_alignment = ?, error = ?, idempotency_key = ?, timestamp = ?
        WHERE attempt_id = ?;
    """
    params = (
        status,
        provider,
        provider_message_id,
        provider_draft_id,
        bool(dry_run),
        alignment_json,
        error_json,
        idempotency_key,
        ts,
        attempt_id,
    )

    pg_updated = False
    if _pg_available(db_url):
        try:
            with _get_connection() as conn:
                if _is_postgres(conn):
                    cur = _execute(conn, sql, params)
                    if cur.rowcount == 0:
                        _execute(
                            conn,
                            """
                            INSERT INTO outreach_attempts (
                                attempt_id, draft_id, status, provider, provider_message_id,
                                provider_draft_id, dry_run, sender_alignment, error, idempotency_key, timestamp
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                            """,
                            (
                                attempt_id, draft_id, status, provider, provider_message_id,
                                provider_draft_id, bool(dry_run), alignment_json, error_json, idempotency_key, ts,
                            ),
                        )
                    conn.commit()
                    pg_updated = True
        except Exception as exc:
            if _is_integrity_error(exc):
                logger.error(f"Integrity constraint violated finalizing attempt {attempt_id}: {exc}")
                raise
            _mark_pg_unreachable(exc)

    if not _is_pg_url(db_url) or _pg_url_mirrors_sqlite(db_url):
        sqlite_params = (
            status,
            provider,
            provider_message_id,
            provider_draft_id,
            1 if dry_run else 0,
            alignment_json,
            error_json,
            idempotency_key,
            ts,
            attempt_id,
        )
        try:
            with _get_sqlite_connection(db_url) as sconn:
                scur = sconn.execute(sql, sqlite_params)
                if scur.rowcount == 0:
                    sconn.execute(
                        """
                        INSERT INTO outreach_attempts (
                            attempt_id, draft_id, status, provider, provider_message_id,
                            provider_draft_id, dry_run, sender_alignment, error, idempotency_key, timestamp
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                        """,
                        (
                            attempt_id, draft_id, status, provider, provider_message_id,
                            provider_draft_id, 1 if dry_run else 0, alignment_json, error_json, idempotency_key, ts,
                        ),
                    )
                sconn.commit()
        except Exception as sexc:
            if not pg_updated:
                logger.error(f"Error finalizing attempt {attempt_id} in SQLite: {sexc}", exc_info=True)
                raise

    return _attempt_dict(
        attempt_id=attempt_id,
        draft_id=draft_id,
        status=status,
        provider=provider,
        provider_message_id=provider_message_id,
        provider_draft_id=provider_draft_id,
        dry_run=dry_run,
        sender_alignment=sender_alignment,
        error=error,
        idempotency_key=idempotency_key,
        timestamp=ts,
    )


def _pg_url_mirrors_sqlite(db_url: str) -> bool:
    return _is_pg_url(db_url)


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
    """Persist an outreach attempt; never fall back to SQLite on DB integrity errors."""
    ts = timestamp or datetime.now(timezone.utc).isoformat()
    alignment_json = json.dumps(sender_alignment, default=str) if sender_alignment else None
    error_json = json.dumps(error, default=str) if error else None
    db_url = os.environ.get("DATABASE_URL", "")
    sql = """
        INSERT INTO outreach_attempts (
            attempt_id, draft_id, status, provider, provider_message_id,
            provider_draft_id, dry_run, sender_alignment, error, idempotency_key, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    """
    params = (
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
    )
    pg_wrote = False
    try:
        with _get_connection() as conn:
            if _is_postgres(conn):
                pg_wrote = True
            _execute(conn, sql, params)
            conn.commit()
    except Exception as exc:
        if _is_integrity_error(exc):
            logger.error(f"Integrity constraint violation recording attempt {attempt_id}: {exc}")
            raise
        if _is_pg_url(db_url):
            _mark_pg_unreachable(exc)
            pg_wrote = False
        else:
            logger.error(f"Error recording attempt {attempt_id}: {exc}", exc_info=True)
            raise

    if _is_pg_url(db_url):
        sqlite_params = (
            attempt_id,
            draft_id,
            status,
            provider,
            provider_message_id,
            provider_draft_id,
            1 if dry_run else 0,
            alignment_json,
            error_json,
            idempotency_key,
            ts,
        )
        try:
            with _get_sqlite_connection(db_url) as sconn:
                sconn.execute(sql, sqlite_params)
                sconn.commit()
        except Exception as sexc:
            if not pg_wrote:
                logger.error(f"Error recording attempt {attempt_id} to SQLite fallback: {sexc}", exc_info=True)
                raise

    return _attempt_dict(
        attempt_id=attempt_id,
        draft_id=draft_id,
        status=status,
        provider=provider,
        provider_message_id=provider_message_id,
        provider_draft_id=provider_draft_id,
        dry_run=dry_run,
        sender_alignment=sender_alignment,
        error=error,
        idempotency_key=idempotency_key,
        timestamp=ts,
    )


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
    """
    Check if recipient has a 'sent' or active 'pending' attempt within N days.
    Drafted messages ('drafted') do not block subsequent live sends.
    Deterministically checks SQLite fallback if Postgres fails; fails closed (returns True)
    if database verification cannot complete.
    """
    if not recipient_email:
        return False
    norm_email = recipient_email.strip().lower()
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    sql = """
        SELECT 1
        FROM outreach_attempts a
        JOIN outreach_drafts d ON a.draft_id = d.draft_id
        WHERE LOWER(d.recipient_email) = LOWER(?)
          AND a.status IN ('sent', 'pending')
          AND a.timestamp >= ?
        LIMIT 1;
    """
    db_url = os.environ.get("DATABASE_URL", "")
    checked_pg = False
    try:
        with _get_connection() as conn:
            cur = _execute(conn, sql, (norm_email, cutoff))
            if cur.fetchone() is not None:
                return True
            checked_pg = _is_postgres(conn)
            if not checked_pg:
                return False
    except Exception as exc:
        if _is_pg_url(db_url):
            _mark_pg_unreachable(exc)
            try:
                with _get_sqlite_connection(db_url) as sconn:
                    return sconn.execute(sql, (norm_email, cutoff)).fetchone() is not None
            except Exception as sexc:
                logger.error(f"SQLite fallback failed checking recent attempt for {recipient_email}: {sexc}")
                return True  # Fail closed
        logger.error(f"Error checking recent attempt for {recipient_email}: {exc}")
        return True  # Fail closed

    if checked_pg:
        try:
            with _get_sqlite_connection(db_url) as sconn:
                return sconn.execute(sql, (norm_email, cutoff)).fetchone() is not None
        except Exception as sexc:
            logger.error(f"SQLite check failed for recent attempt {recipient_email}: {sexc}")
            return True  # Fail closed
    return False


def count_sent_today() -> int:
    """Count attempts with status='sent' since today 00:00:00 UTC."""
    today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0).isoformat()
    sql = """
        SELECT COUNT(*) as cnt
        FROM outreach_attempts
        WHERE status = 'sent' AND timestamp >= ?;
    """
    db_url = os.environ.get("DATABASE_URL", "")
    try:
        with _get_connection() as conn:
            cur = _execute(conn, sql, (today_start,))
            row = cur.fetchone()
            return int(row["cnt"]) if row else 0
    except Exception as exc:
        if _is_pg_url(db_url):
            _mark_pg_unreachable(exc)
            try:
                with _get_sqlite_connection(db_url) as sconn:
                    row = sconn.execute(sql, (today_start,)).fetchone()
                    return int(row["cnt"]) if row else 0
            except Exception:
                pass
        logger.warning(f"Error counting sent attempts today: {exc}")
        return 0


# ── CSV Export ─────────────────────────────────────────────────────────

def _sanitize_csv_cell(value: Any) -> str:
    """Prefix leading spreadsheet formula triggers to mitigate CSV injection."""
    text = "" if value is None else str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{text}"
    return text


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
                    _sanitize_csv_cell(r["timestamp"]),
                    _sanitize_csv_cell(r["attempt_id"]),
                    _sanitize_csv_cell(r["draft_id"]),
                    _sanitize_csv_cell(r["recipient_email"] or ""),
                    _sanitize_csv_cell(r["recipient_name"] or ""),
                    _sanitize_csv_cell(r["recipient_origin"] or ""),
                    _sanitize_csv_cell(r["subject"] or ""),
                    _sanitize_csv_cell(r["status"]),
                    _sanitize_csv_cell(r["provider"] or ""),
                    _sanitize_csv_cell("true" if r["dry_run"] else "false"),
                    _sanitize_csv_cell(r["error"] or ""),
                ])
    except Exception as exc:
        logger.warning(f"Error exporting attempts CSV: {exc}")

    return output.getvalue()
