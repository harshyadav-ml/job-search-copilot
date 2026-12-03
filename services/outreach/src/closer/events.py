"""
services/outreach/src/closer/events.py

Audit Event Emitter for Outreach Service (The Closer).
Exposes emit(type, job_id=None, ref=None, payload=None, actor="system", error=None)
"""

from __future__ import annotations

import os
import sys
from typing import Any, Dict, Optional, Union

# Ensure packages is on sys.path if running within service directory
repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))
if repo_root not in sys.path:
    sys.path.insert(0, repo_root)

from packages.contracts.pydantic.events import EventEmitter, sanitize_payload, mint_event_id
from packages.contracts.pydantic.models import AuditEvent, AuditEventRef, ErrorDetail, EventType

_emitter = EventEmitter("outreach")


def emit(
    type: Union[str, EventType],
    job_id: Optional[str] = None,
    ref: Optional[Union[dict, AuditEventRef]] = None,
    payload: Optional[Dict[str, Any]] = None,
    actor: str = "system",
    error: Optional[Union[dict, ErrorDetail]] = None,
    profile_id: Optional[str] = None,
) -> AuditEvent:
    """
    Emits an audit event for the Outreach service.
    Rule: payloads contain lengths and hashes, NEVER raw resume or JD text.
    """
    return _emitter.emit(
        type=type,
        job_id=job_id,
        ref=ref,
        payload=payload,
        actor=actor,
        error=error,
        profile_id=profile_id,
    )


__all__ = ["emit", "sanitize_payload", "mint_event_id"]
