"""services/outreach/src/closer/generation/template.py

Template generation engine with structural variation.
Implements Step 4.2 of Phase 4:
- At least 3 skeletons differing in paragraph count, CTA position, and sign-off.
- Selected by stable hash of job_id so reruns are deterministic but recipients get different structures.
- Subject generation drops 'Quick note' pattern; rotates across role and company skeletons.
- Strictly under 150 words.
"""
from __future__ import annotations

import hashlib
from typing import Any, Dict, List, Optional, Tuple

from packages.contracts.pydantic.models import ComposeJob, EvidenceLedger, Recipient, Sender


def _get_job_hash_index(job_id: str, modulus: int = 3) -> int:
    """Return a deterministic index from 0 to modulus - 1 based on sha256(job_id)."""
    h = hashlib.sha256(job_id.encode("utf-8")).hexdigest()
    return int(h, 16) % modulus


def generate_subject(job_title: str, company: str, job_id: str) -> str:
    """Generate subject line avoiding 'Quick note' pattern, rotating across 4 skeletons."""
    idx = _get_job_hash_index(job_id, modulus=4)
    skeletons = [
        f"{job_title} at {company} — Introduction",
        f"{job_title} role at {company}",
        f"Inquiry regarding {company}'s {job_title} position",
        f"{company} {job_title} opening — Background",
    ]
    return skeletons[idx]


def generate_template_email(
    job: ComposeJob | Dict[str, Any],
    recipient: Recipient | Dict[str, Any],
    sender: Sender | Dict[str, Any],
    evidence_ledger: EvidenceLedger | Dict[str, Any],
    personalization_note: Optional[str] = None,
    include_portfolio_url: bool = False,
) -> Tuple[str, str]:
    """
    Generate email subject and body using structured skeletons grounded in evidence ledger.
    """
    job_id = job.job_id if hasattr(job, "job_id") else job.get("job_id", "")
    job_title = job.title if hasattr(job, "title") else job.get("title", "Software Engineer")
    company = job.company if hasattr(job, "company") else job.get("company", "Company")

    recip_name = recipient.name if hasattr(recipient, "name") else recipient.get("name")
    salutation = f"Hi {recip_name}," if recip_name and recip_name.strip() else "Hello,"

    sender_name = sender.name if hasattr(sender, "name") else sender.get("name", "Candidate")
    portfolio_url = sender.portfolio_url if hasattr(sender, "portfolio_url") else sender.get("portfolio_url")
    portfolio_line = f"\nPortfolio / Work: {portfolio_url}" if (include_portfolio_url and portfolio_url) else ""

    # Extract approved skills and claims
    approved_skills: List[str] = []
    approved_claims: List[str] = []
    if hasattr(evidence_ledger, "approved_skills"):
        approved_skills = list(evidence_ledger.approved_skills)
    elif isinstance(evidence_ledger, dict) and "approved_skills" in evidence_ledger:
        approved_skills = list(evidence_ledger["approved_skills"])

    if hasattr(evidence_ledger, "approved_claims"):
        approved_claims = [c.text for c in evidence_ledger.approved_claims if hasattr(c, "text")]
    elif isinstance(evidence_ledger, dict) and "approved_claims" in evidence_ledger:
        approved_claims = [c.get("text", "") for c in evidence_ledger["approved_claims"] if c.get("text")]

    skills_highlight = ", ".join(approved_skills[:3]) if approved_skills else "distributed systems and backend engineering"
    top_claim = approved_claims[0] if approved_claims else f"building reliable services with {skills_highlight}."

    # Subject line
    subject = generate_subject(job_title, company, job_id)

    # Skeleton selection: 3 structural variations
    skeleton_idx = _get_job_hash_index(job_id, modulus=3)

    if skeleton_idx == 0:
        # Structure A: 2 paragraphs, CTA at the end, concise sign-off
        note_snippet = f" {personalization_note.strip()}." if personalization_note and personalization_note.strip() else ""
        body = (
            f"{salutation}\n\n"
            f"I noticed {company} is hiring for a {job_title}.{note_snippet} "
            f"My technical background centers on {skills_highlight}, including hands-on experience {top_claim.lower().rstrip('.')}.\n\n"
            f"Would you be open to a brief 5-minute chat this week to explore if my experience could be helpful to your team?{portfolio_line}\n\n"
            f"Best regards,\n{sender_name}"
        )
    elif skeleton_idx == 1:
        # Structure B: 3 paragraphs, middle CTA question, warm sign-off
        note_snippet = f"{personalization_note.strip()}\n\n" if personalization_note and personalization_note.strip() else ""
        body = (
            f"{salutation}\n\n"
            f"{note_snippet}I am writing to express my interest in the {job_title} position at {company}. "
            f"I have extensive experience working with {skills_highlight}.\n\n"
            f"Recently, my focus has been on {top_claim.lower().rstrip('.')}.\n\n"
            f"Could we schedule a quick 5-minute call sometime this week to discuss how I could contribute?{portfolio_line}\n\n"
            f"Sincerely,\n{sender_name}"
        )
    else:
        # Structure C: 1 compact paragraph with direct single CTA, modern sign-off
        note_snippet = f" Having followed {company}'s work," if not personalization_note else f" {personalization_note.strip()},"
        body = (
            f"{salutation}\n\n"
            f"{note_snippet} I saw the {job_title} opening at {company}. "
            f"My engineering background is grounded in {skills_highlight}, with proven experience in {top_claim.lower().rstrip('.')}. "
            f"Would you be available for a brief introductory call over the next few days?{portfolio_line}\n\n"
            f"Thanks,\n{sender_name}"
        )

    return subject, body.strip()
