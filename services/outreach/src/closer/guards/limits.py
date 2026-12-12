"""services/outreach/src/closer/guards/limits.py

Rate limit guard enforcing session (default 5) and daily (default 10) send caps.
Implements Step 4.4 of Phase 4.
"""
from __future__ import annotations

import os
import random
import time
from typing import Tuple

from src.closer.config import settings
from src.closer.storage.db import count_sent_today

# In-process session send counter
_SESSION_SENDS: int = 0


def record_session_send() -> None:
    """Increment in-process session send counter."""
    global _SESSION_SENDS
    _SESSION_SENDS += 1


def reset_session_sends() -> None:
    """Reset session send counter for testing or new session."""
    global _SESSION_SENDS
    _SESSION_SENDS = 0


def get_remaining_sends() -> Tuple[int, int]:
    """
    Return (session_sends_remaining, daily_sends_remaining).
    """
    raw_session_cap = getattr(settings, "MAX_SENDS_PER_SESSION", None)
    raw_daily_cap = getattr(settings, "MAX_SENDS_PER_DAY", None)
    session_cap = 5 if raw_session_cap is None else int(raw_session_cap)
    daily_cap = 10 if raw_daily_cap is None else int(raw_daily_cap)

    sent_today = count_sent_today()

    daily_remaining = max(0, daily_cap - sent_today)
    session_remaining = max(0, session_cap - _SESSION_SENDS)

    return session_remaining, daily_remaining


def sleep_jitter(dry_run: bool = True) -> float:
    """
    Optional delay before each real send (default 0.0s for low-latency interactive dispatch).
    Configure OUTREACH_SEND_DELAY_SECONDS > 0 for batch pacing if desired.
    """
    if dry_run or os.environ.get("TEST_MODE") == "1" or os.environ.get("PYTEST_CURRENT_TEST"):
        return 0.0

    duration = float(os.environ.get("OUTREACH_SEND_DELAY_SECONDS", "0.0") or 0.0)
    if duration > 0:
        time.sleep(duration)
    return duration
