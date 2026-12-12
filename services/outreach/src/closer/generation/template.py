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
    """Generate natural human-sounding subject line rotating across 4 skeletons."""
    idx = _get_job_hash_index(job_id, modulus=4)
    skeletons = [
        f"{job_title} at {company}",
        f"{job_title} role — {company}",
        f"Reaching out about {job_title} at {company}",
        f"{company} / {job_title}",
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

    # Rank approved skills and claims by relevance to the specific target job
    job_title_str = str(job_title or "")
    jd_excerpt = str(job.description_excerpt if hasattr(job, "description_excerpt") else job.get("description_excerpt", "") or "")
    job_haystack = f"{job_title_str} {jd_excerpt}".lower()

    matched_skills = [s for s in approved_skills if s and s.lower() in job_haystack]
    ranked_skills = matched_skills + [s for s in approved_skills if s not in matched_skills]
    skills_highlight = ", ".join(ranked_skills[:4]) if ranked_skills else "software and ML engineering"

    def _claim_relevance(text: str) -> int:
        low = text.lower()
        return sum(1 for sk in ranked_skills[:8] if sk.lower() in low) + (
            1 if any(tok in low for tok in job_title_str.lower().split() if len(tok) > 3) else 0
        )

    ranked_claims = sorted(approved_claims, key=_claim_relevance, reverse=True)
    top_claim = ranked_claims[0] if ranked_claims else f"building reliable services with {skills_highlight}."

    # Subject line
    subject = generate_subject(job_title, company, job_id)

    # Skeleton selection: 3 structural variations
    skeleton_idx = _get_job_hash_index(job_id, modulus=3)

    if skeleton_idx == 0:
        # Structure A: 2 short conversational paragraphs, CTA at the end
        note_snippet = f" {personalization_note.strip()}." if personalization_note and personalization_note.strip() else ""
        body = (
            f"{salutation}\n\n"
            f"I came across the {job_title} opening at {company}.{note_snippet} "
            f"Most of my recent work has centered on {skills_highlight}, including {top_claim.lower().rstrip('.')}.\n\n"
            f"Would you have 10 minutes this week for a quick chat about how I could help the team?{portfolio_line}\n\n"
            f"Best,\n{sender_name}"
        )
    elif skeleton_idx == 1:
        # Structure B: 3 warm human paragraphs, smooth personalization hook
        note_snippet = f"{personalization_note.strip()}\n\n" if personalization_note and personalization_note.strip() else ""
        body = (
            f"{salutation}\n\n"
            f"{note_snippet}Saw the {job_title} role at {company} and wanted to reach out directly. "
            f"I work primarily with {skills_highlight}.\n\n"
            f"One relevant highlight from my recent projects: {top_claim.lower().rstrip('.')}.\n\n"
            f"Open to a brief intro call sometime this week?{portfolio_line}\n\n"
            f"Thanks,\n{sender_name}"
        )
    else:
        # Structure C: 1 punchy direct paragraph, modern casual sign-off
        note_snippet = f"{personalization_note.strip()} " if personalization_note and personalization_note.strip() else ""
        body = (
            f"{salutation}\n\n"
            f"{note_snippet}I saw you're hiring for a {job_title} at {company}. "
            f"With hands-on experience in {skills_highlight} — especially {top_claim.lower().rstrip('.')} — I'd love to see if there's a fit. "
            f"Could we grab a brief chat over the next few days?{portfolio_line}\n\n"
            f"Cheers,\n{sender_name}"
        )

    return subject, body.strip()
