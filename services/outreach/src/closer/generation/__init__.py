"""services/outreach/src/closer/generation/__init__.py"""
from __future__ import annotations

from typing import Any, Dict, Optional, Tuple

from src.closer.config import settings
from src.closer.generation.cleaner import clean_email_body
from src.closer.generation.quality import check_spam_risk, score_email
from src.closer.generation.template import generate_template_email, generate_subject
from src.closer.generation.llm import generate_email_with_llm, generate_with_llm, build_prompt
from src.closer.generation.validate import validate_email_content, TECH_LEXICON


def generate_email(
    contact: Dict[str, Any],
    variant: int = 0,
    mode: str = "standard",
    regen_count: int = 1,
    temperature: float = 0.9,
    previous_subject: str = "",
    previous_body: str = "",
) -> Tuple[str, str]:
    """Backward-compatible generation wrapper for legacy CLI / test suite."""
    if getattr(settings, "LLM_ENABLED", False) and not getattr(settings, "LLM_SESSION_DISABLED", False):
        return generate_with_llm(
            contact=contact,
            mode=mode,
            temperature=temperature,
            previous_subject=previous_subject,
            previous_body=previous_body,
            regen_count=regen_count,
        )
    job = {
        "job_id": contact.get("job_id", "job_0123456789abcdef"),
        "title": contact.get("role", "Software Engineer"),
        "company": contact.get("company", "Company"),
        "description_excerpt": contact.get("candidate_background", ""),
    }
    recipient = {
        "name": contact.get("recipient_name", ""),
        "email": contact.get("recipient_email", ""),
        "origin": "listing_text",
    }
    sender = {
        "name": contact.get("candidate_name", "Candidate"),
        "email": contact.get("candidate_email", "sender@example.com"),
        "portfolio_url": contact.get("portfolio_url"),
    }
    skills = [s.strip() for s in contact.get("candidate_background", "Python, Distributed Systems").split(",") if s.strip()]
    evidence_ledger = {
        "approved_skills": skills,
        "approved_claims": [{"text": contact.get("candidate_background", "Experience building software systems.")}],
    }
    subj, body = generate_template_email(
        job=job,
        recipient=recipient,
        sender=sender,
        evidence_ledger=evidence_ledger,
        personalization_note=contact.get("personalization_note"),
        include_portfolio_url=bool(contact.get("portfolio_url")),
    )
    return subj, clean_email_body(body)


FABRICATED_CLAIM_TRIGGERS: list[str] = [
    "referred me",
    "recommended that i reach out",
    "suggested that i reach out",
    "suggested that i contact",
    "suggested i contact",
    "suggested i reach out",
    "we spoke earlier",
    "as we discussed",
    "per our conversation",
    "our mutual friend",
    "we met at",
    "you mentioned that",
]


def generate_followup(
    contact: Dict[str, Any],
    previous_subject: str = "",
    previous_body: str = "",
) -> Tuple[str, str]:
    """Backward-compatible follow-up generator."""
    recip = contact.get("recipient_name", "there")
    company = contact.get("company", "the team")
    role = contact.get("role", "the role")
    candidate = contact.get("candidate_name", "Candidate")
    subj = f"Re: {previous_subject}" if previous_subject else f"Following up: {role} at {company}"
    body = (
        f"Hi {recip},\n\n"
        f"Following up briefly on my earlier note regarding the {role} position at {company}.\n\n"
        f"I know you're busy, so I'll keep this short — just wanted to see if you had a moment to consider my background, or if there is someone else on the team I should connect with?\n\n"
        f"Thank you for your time.\n\n"
        f"Best,\n{candidate}"
    )
    return subj, body


def validate_email(body: str) -> bool:
    """Return True if body passes quality gates (<=150 words, no hallucinated claims)."""
    if not body or not body.strip():
        print("  [validation] Empty email body")
        return False

    word_count = len(body.split())
    if word_count > 150:
        print(f"  [validation] Too long: {word_count} words (max 150)")
        return False

    body_lower = body.lower()
    for trigger in FABRICATED_CLAIM_TRIGGERS:
        if trigger in body_lower:
            print(f"  [validation] Fabricated claim trigger phrase detected: '{trigger}' (EC-2.5)")
            return False

    return True


__all__ = [
    "clean_email_body",
    "check_spam_risk",
    "score_email",
    "generate_template_email",
    "generate_subject",
    "generate_email_with_llm",
    "validate_email_content",
    "generate_email",
    "generate_followup",
    "validate_email",
    "TECH_LEXICON",
]
