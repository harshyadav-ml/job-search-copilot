"""services/outreach/src/closer/guards/optout.py

Opt-out guard checking the persistent optouts database table.
Implements Step 4.4 of Phase 4.
"""
from __future__ import annotations

from packages.contracts.pydantic.models import Optout
from src.closer.storage.db import is_email_opted_out


def check_optout(email: str) -> Optout:
    """Return Optout.blocked if recipient email is opted out, else Optout.clear."""
    if is_email_opted_out(email):
        return Optout.blocked
    return Optout.clear
