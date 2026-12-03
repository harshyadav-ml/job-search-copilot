"""
services/discovery/src/processors/contacts.py

Extracts contact information verbatim from job listing descriptions.
Implements Step 2.2 of Phase 2.

Rules:
- Regex emails from description text only.
- Never infer, guess, or construct email addresses.
- Drop noreply@, no-reply@, donotreply@, example@, placeholder addresses.
- Standardize emails to lowercase and deduplicate.
"""

from __future__ import annotations

import re
from typing import Any, Dict, List

# Standard RFC-compliant email pattern for text extraction
EMAIL_PATTERN = re.compile(
    r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b"
)

# Blocklist of unwanted/automated/placeholder email prefixes or domains
BLOCKED_PREFIXES = {
    "noreply",
    "no-reply",
    "no_reply",
    "donotreply",
    "do-not-reply",
    "do_not_reply",
    "autoreply",
    "auto-reply",
    "auto_reply",
    "mailer-daemon",
    "postmaster",
    "support",
    "help",
    "abuse",
    "spam",
    "notification",
    "notifications",
}

BLOCKED_DOMAINS = {
    "example.com",
    "example.org",
    "domain.com",
    "company.com",
    "yourcompany.com",
    "email.com",
    "test.com",
}


def is_valid_contact_email(email: str) -> bool:
    """Checks if an email is a legitimate listing contact and not an automated/placeholder address."""
    if not email or "@" not in email:
        return False

    email_clean = email.strip().lower()

    # Reject if ends with common punctuation attached by regex
    email_clean = email_clean.rstrip(".,;:!?'\"")

    parts = email_clean.split("@")
    if len(parts) != 2:
        return False

    local_part, domain = parts[0], parts[1]

    # Check local part for blocked prefixes
    if any(local_part == prefix or local_part.startswith(f"{prefix}+") for prefix in BLOCKED_PREFIXES):
        return False

    # Check for blocked placeholder domains
    if (
        domain in BLOCKED_DOMAINS
        or domain.endswith(".invalid")
        or domain.endswith(".example")
        or domain.endswith(".test")
        or domain.endswith(".localhost")
        or "placeholder" in domain
        or "yourcompany" in domain
    ):
        return False

    # Ensure domain has valid TLD
    if "." not in domain or len(domain.split(".")[-1]) < 2:
        return False

    return True


def extract_listing_contacts(description: str) -> List[Dict[str, Any]]:
    """
    Extracts verbatim email contacts from description text.
    Never constructs or infers addresses.

    Returns:
        List of dicts matching ListingContact schema:
        [{"kind": "email", "value": "careers@example.com", "origin": "listing_text"}]
    """
    if not description or not isinstance(description, str):
        return []

    found_matches = EMAIL_PATTERN.findall(description)
    seen_emails = set()
    contacts: List[Dict[str, Any]] = []

    for raw_email in found_matches:
        cleaned = raw_email.strip().lower().rstrip(".,;:!?'\"")
        if is_valid_contact_email(cleaned) and cleaned not in seen_emails:
            seen_emails.add(cleaned)
            contacts.append({
                "kind": "email",
                "value": cleaned,
                # "email" is kept for raw-dict access in tests/app code;
                # it is stripped before PydanticJob/ListingContact instantiation
                # in pipeline.to_pydantic() and api.get_job() (extra='forbid').
                "email": cleaned,
                "origin": "listing_text",
            })

    return contacts


# Aliases
clean_contact_candidate = is_valid_contact_email
extract_contacts_from_text = extract_listing_contacts


def is_disallowed_contact(email: str) -> bool:
    """Returns True if the email should be disallowed/dropped."""
    return not is_valid_contact_email(email)


__all__ = [
    "extract_listing_contacts",
    "extract_contacts_from_text",
    "is_valid_contact_email",
    "clean_contact_candidate",
    "is_disallowed_contact",
]
