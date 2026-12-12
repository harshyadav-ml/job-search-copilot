"""
packages/contracts/pydantic/events.py

Audit Event Emitter for Python services (Discovery and Outreach).
Implements Step 1.3 of Unified Job Search & Outreach Pipeline.

Rule: Payloads contain lengths and hashes, NEVER raw resume or JD text.
"""

from __future__ import annotations

import datetime
import hashlib
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from typing import Any, Dict, Optional, Union

from .models import Actor, AuditEvent, AuditEventRef, ErrorDetail, EventType, Service

logger = logging.getLogger("copilot.events")

# Circuit-breaker & persistent PG connection for fast non-blocking event writes
_pg_disabled_until = 0.0
_pg_conn = None
_pg_lock = threading.Lock()

SENSITIVE_KEY_PATTERN = re.compile(
    r"(resume|jd_text|jd_raw|raw_resume|job_description|^description$|^resume_raw$|^jd$)",
    re.IGNORECASE,
)


def sha256_text(content: str) -> str:
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def sanitize_payload(payload: Any) -> Any:
    """
    Recursively sanitizes payload so that raw resume and JD texts are never stored.
    Sensitive keys or strings > 500 characters are replaced with length and sha256 hash.
    """
    if payload is None:
        return None

    if isinstance(payload, str):
        if len(payload) > 500:
            return {
                "length": len(payload),
                "sha256": sha256_text(payload),
                "note": "sanitized_for_audit",
            }
        return payload

    if isinstance(payload, list):
        return [sanitize_payload(item) for item in payload]

    if isinstance(payload, dict):
        sanitized: Dict[str, Any] = {}
        for k, v in payload.items():
            if SENSITIVE_KEY_PATTERN.search(k):
                if isinstance(v, str):
                    sanitized[k] = {
                        "length": len(v),
                        "sha256": sha256_text(v),
                    }
                elif v is not None:
                    str_v = json.dumps(v) if isinstance(v, (dict, list)) else str(v)
                    sanitized[k] = {
                        "length": len(str_v),
                        "sha256": sha256_text(str_v),
                    }
                else:
                    sanitized[k] = v
            else:
                sanitized[k] = sanitize_payload(v)
        return sanitized

    return payload


def mint_event_id() -> str:
    """Generates canonical event_id matching ^[a-zA-Z0-9_-]+$"""
    ts_hex = hex(int(time.time() * 1000))[2:]
    rand_hex = secrets.token_hex(6)
    return f"evt_{ts_hex}_{rand_hex}"


def _persist_event(event: AuditEvent) -> None:
    global _pg_disabled_until, _pg_conn
    db_url = os.environ.get("DATABASE_URL")
    if not db_url:
        return

    try:
        ref_json = json.dumps(event.ref.model_dump()) if event.ref else None
        payload_json = json.dumps(event.payload or {})
        error_json = json.dumps(event.error.model_dump()) if event.error else None
        service_val = event.service.value if hasattr(event.service, "value") else str(event.service)
        type_val = event.type.value if hasattr(event.type, "value") else str(event.type)
        actor_val = event.actor.value if hasattr(event.actor, "value") else str(event.actor)

        if (db_url.startswith("postgres://") or db_url.startswith("postgresql://")) and time.time() >= _pg_disabled_until:
            try:
                import psycopg

                with _pg_lock:
                    if _pg_conn is None or getattr(_pg_conn, "closed", True):
                        _pg_conn = psycopg.connect(
                            db_url,
                            autocommit=True,
                            connect_timeout=2,
                            options="-c statement_timeout=5000",
                        )
                    with _pg_conn.cursor() as cur:
                        cur.execute(
                            """
                            INSERT INTO events (event_id, ts, job_id, profile_id, service, type, ref, actor, payload, error)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                            """,
                            (
                                event.event_id,
                                event.ts,
                                event.job_id,
                                event.profile_id,
                                service_val,
                                type_val,
                                ref_json,
                                actor_val,
                                payload_json,
                                error_json,
                            ),
                        )
            except Exception as pg_exc:
                with _pg_lock:
                    if _pg_conn is not None:
                        try:
                            _pg_conn.close()
                        except Exception:
                            pass
                        _pg_conn = None
                _pg_disabled_until = time.time() + 120.0
                logger.warning(
                    "PostgreSQL unreachable (%s); routing audit events to SQLite for 120s.",
                    pg_exc,
                )
                # Fall through to SQLite below
                _persist_event_to_sqlite(event, db_url, ref_json, payload_json, error_json,
                                         service_val, type_val, actor_val)
                return
        elif db_url.startswith("postgres://") or db_url.startswith("postgresql://"):
            # pg_disabled — silently route to SQLite fallback
            _persist_event_to_sqlite(event, db_url, ref_json, payload_json, error_json,
                                     service_val, type_val, actor_val)
            return
        else:
            # SQLite connection
            _persist_event_to_sqlite(event, db_url, ref_json, payload_json, error_json,
                                     service_val, type_val, actor_val)
            return
    except Exception as exc:
        # Non-fatal per architecture §9.3 (audit is best-effort but alerted)
        logger.warning("Failed to record event %s to database: %s", event.event_id, exc)


def _persist_event_to_sqlite(
    event: AuditEvent,
    db_url: str,
    ref_json: Optional[str],
    payload_json: str,
    error_json: Optional[str],
    service_val: str,
    type_val: str,
    actor_val: str,
) -> None:
    """Persist an audit event to the local SQLite database."""
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
    raw_path = db_url.replace("file:", "").replace("sqlite:///", "").replace("sqlite://", "")
    if raw_path.startswith("postgres://") or raw_path.startswith("postgresql://") or not raw_path:
        raw_path = os.path.join(repo_root, "db", "dev.db")
    elif not os.path.isabs(raw_path):
        cand = os.path.join(repo_root, raw_path)
        raw_path = cand if os.path.exists(os.path.dirname(cand)) else os.path.abspath(raw_path)

    os.makedirs(os.path.dirname(raw_path), exist_ok=True)

    conn = sqlite3.connect(raw_path)
    try:
        with conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS events (
                    event_id TEXT PRIMARY KEY,
                    ts TEXT NOT NULL,
                    job_id TEXT,
                    profile_id TEXT,
                    service TEXT NOT NULL,
                    type TEXT NOT NULL,
                    ref TEXT,
                    actor TEXT NOT NULL,
                    payload TEXT NOT NULL,
                    error TEXT,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                """
            )
            conn.execute(
                """
                INSERT OR IGNORE INTO events (event_id, ts, job_id, profile_id, service, type, ref, actor, payload, error)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    event.event_id,
                    event.ts,
                    event.job_id,
                    event.profile_id,
                    service_val,
                    type_val,
                    ref_json,
                    actor_val,
                    payload_json,
                    error_json,
                ),
            )
    finally:
        conn.close()


class EventEmitter:
    """Service-scoped event emitter"""

    def __init__(self, service: Union[str, Service]):
        if isinstance(service, str):
            self.service = Service(service)
        else:
            self.service = service

    def emit(
        self,
        type: Union[str, EventType],
        job_id: Optional[str] = None,
        ref: Optional[Union[dict, AuditEventRef]] = None,
        payload: Optional[Dict[str, Any]] = None,
        actor: Union[str, Actor] = "system",
        error: Optional[Union[dict, ErrorDetail]] = None,
        profile_id: Optional[str] = None,
    ) -> AuditEvent:
        """
        Emits an audit event for this service.
        Signature matches: emit(type, job_id, ref, payload, actor, error=None)
        """
        evt_type = EventType(type) if isinstance(type, str) else type
        evt_actor = Actor(actor) if isinstance(actor, str) else actor

        parsed_ref: Optional[AuditEventRef] = None
        if ref is not None:
            if isinstance(ref, AuditEventRef):
                parsed_ref = ref
            elif isinstance(ref, dict):
                parsed_ref = AuditEventRef(**ref)

        parsed_error: Optional[ErrorDetail] = None
        if error is not None:
            if isinstance(error, ErrorDetail):
                parsed_error = error
            elif isinstance(error, dict):
                parsed_error = ErrorDetail(**error)

        sanitized_payload = sanitize_payload(payload or {})

        now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        event = AuditEvent(
            event_id=mint_event_id(),
            ts=now_iso,
            job_id=job_id,
            profile_id=profile_id,
            service=self.service,
            type=evt_type,
            ref=parsed_ref,
            actor=evt_actor,
            payload=sanitized_payload,
            error=parsed_error,
        )

        _persist_event(event)
        return event
