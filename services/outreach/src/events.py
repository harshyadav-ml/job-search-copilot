"""
services/outreach/src/events.py

Audit Event Emitter for Outreach Service.
"""

from .closer.events import emit, sanitize_payload, mint_event_id

__all__ = ["emit", "sanitize_payload", "mint_event_id"]
