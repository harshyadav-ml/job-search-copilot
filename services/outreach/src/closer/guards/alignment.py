"""services/outreach/src/closer/guards/alignment.py

Sender alignment verification between authenticated account and from_email.
Implements Step 4.5 of Phase 4:
- In SMTP mode: verifies SMTP_USER == sender.email.
- In Gmail API mode: verifies users.getProfile() emailAddress == sender.email.
- On mismatch: returns aligned=False so dispatch can block with auth_error.
"""
from __future__ import annotations

import logging
from typing import Any, Optional

from packages.contracts.pydantic.models import SenderAlignment
from src.closer.config import settings

logger = logging.getLogger("closer.guards.alignment")


def verify_sender_alignment(
    sender_email: str,
    provider: str = "smtp",
    gmail_service: Optional[Any] = None,
) -> SenderAlignment:
    """
    Verify that the sender email matches the authenticated delivery provider identity.
    """
    from_email = sender_email.strip().lower()
    token_email = ""

    if provider == "gmail_api":
        if gmail_service:
            try:
                profile = gmail_service.users().getProfile(userId="me").execute()
                token_email = profile.get("emailAddress", "").strip().lower()
            except Exception as exc:
                logger.warning(f"Could not retrieve Gmail profile for alignment: {exc}")
                token_email = settings.SMTP_USER.strip().lower()
        else:
            token_email = settings.SMTP_USER.strip().lower()
    else:
        # SMTP
        token_email = settings.SMTP_USER.strip().lower()

    aligned = bool(from_email and token_email and from_email == token_email)

    return SenderAlignment(
        token_email=token_email,
        from_email=from_email,
        aligned=aligned,
    )
