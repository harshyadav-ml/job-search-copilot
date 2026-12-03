"""services/outreach/src/closer/storage/__init__.py"""
from .db import (
    init_db,
    is_email_opted_out,
    add_optout,
    list_optouts,
    save_draft,
    get_draft,
    get_attempt_by_idempotency_key,
    record_attempt,
    has_recent_attempt,
    count_sent_today,
    export_attempts_csv,
)

__all__ = [
    "init_db",
    "is_email_opted_out",
    "add_optout",
    "list_optouts",
    "save_draft",
    "get_draft",
    "get_attempt_by_idempotency_key",
    "record_attempt",
    "has_recent_attempt",
    "count_sent_today",
    "export_attempts_csv",
]
