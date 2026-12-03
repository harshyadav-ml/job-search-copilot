"""services/outreach/src/closer/guards/dedupe.py

Deduplication guard checking for recent contact attempts within a 30-day window.
Implements Step 4.4 of Phase 4.
"""
from __future__ import annotations

from packages.contracts.pydantic.models import Duplicate
from src.closer.storage.db import has_recent_attempt


def check_duplicate(email: str, window_days: int = 30) -> Duplicate:
    """Return Duplicate.duplicate if email had a sent/drafted attempt within window_days."""
    if has_recent_attempt(email, days=window_days):
        return Duplicate.duplicate
    return Duplicate.clear
