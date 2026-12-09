"""services/outreach/src/closer/generation/validate.py

Validation checks for outreach email content.
Implements Step 4.3 of Phase 4.
Runs identically at compose time and dispatch time.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Set

from packages.contracts.pydantic.models import (
    EvidenceLedger,
    RecipientOrigin,
    UnsupportedClaim,
    Validation,
    ValidationChecks,
    ValidationCheckStatus,
)

# Curated Technical Lexicon for claims detection
TECH_LEXICON: Set[str] = {
    "python", "typescript", "javascript", "react", "vue", "angular", "node.js", "nodejs",
    "postgresql", "postgres", "mysql", "sqlite", "redis", "mongodb", "cassandra", "dynamodb",
    "docker", "kubernetes", "k8s", "aws", "gcp", "azure", "rust", "golang", "c++", "c#",
    "java", "scala", "kafka", "rabbitmq", "graphql", "fastapi", "django", "flask",
    "pytorch", "tensorflow", "keras", "pandas", "numpy", "scikit-learn", "spark", "hadoop",
    "terraform", "ansible", "jenkins", "ci/cd", "linux", "snowflake", "databricks",
    "elasticsearch", "solr", "opensearch", "grpc", "protobuf", "celery", "airflow",
    "next.js", "nextjs", "express.js", "expressjs", "spring", "ruby", "rails", "php", "laravel",
    "swift", "kotlin", "android", "ios", "react native", "flutter",
}

RELATIONSHIP_BLOCKLIST: List[str] = [
    "referred me",
    "referred by",
    "referral from",
    "recommended that i reach out",
    "suggested that i reach out",
    "suggested that i contact",
    "suggested i contact",
    "suggested i reach out",
    "we spoke earlier",
    "as we discussed",
    "per our conversation",
    "mutual connection",
    "mutual friend",
    "our mutual friend",
    "spoke with",
    "your colleague",
    "our conversation",
    "reaching back out",
    "following up on our chat",
    "met you at",
    "we met at",
    "introduced by",
    "told me to reach out",
    "suggested i connect with you",
    "you mentioned that",
]

PLACEHOLDER_PATTERNS: List[str] = [
    r"\[.*?\]",                   # [Name], [Company], [Role], etc.
    r"\{.*?\}",                   # {name}, {company}, etc.
    r"\bNone\b",                  # Literal "None"
    r"\bnull\b",                  # Literal "null"
    r"\bundefined\b",             # Literal "undefined"
    r"^(hi|hello|dear)\s+,",      # Dangling salutation like "Hi ," (missing name substitution)
]


def validate_email_content(
    body: str,
    subject: str = "",
    evidence_ledger: Optional[EvidenceLedger | Dict[str, Any]] = None,
    jd_text: str = "",
    max_words: int = 150,
    include_portfolio_url: bool = False,
    recipient_origin: Optional[str | RecipientOrigin] = None,
    personalization_note: Optional[str] = None,
) -> Validation:
    """
    Validate an outreach email body against all Step 4.3 rules.
    Returns a Pydantic Validation model.
    """
    unsupported_claims: List[UnsupportedClaim] = []
    checks_dict: Dict[str, ValidationCheckStatus] = {}

    cleaned_body = body.strip()

    # 1. word_limit
    words = cleaned_body.split()
    word_count = len(words)
    if word_count <= max_words and word_count > 0:
        checks_dict["word_limit"] = ValidationCheckStatus.pass_
    else:
        checks_dict["word_limit"] = ValidationCheckStatus.fail
        unsupported_claims.append(
            UnsupportedClaim(
                text=f"{word_count} words",
                reason=f"Body length ({word_count} words) exceeds max limit of {max_words} words.",
            )
        )

    # 2. single_cta
    # Heuristic: count question marks and explicit CTA sentences
    question_count = cleaned_body.count("?")
    cta_patterns = [
        r"\b(would you be open|could we set up|would you have time|let me know if|are you free|open to connecting|could i send over)\b"
    ]
    cta_phrase_count = sum(len(re.findall(p, cleaned_body, re.IGNORECASE)) for p in cta_patterns)

    # If there are 2 or more distinct question marks, or multiple separate ask phrases
    if question_count <= 1 and cta_phrase_count <= 1:
        checks_dict["single_cta"] = ValidationCheckStatus.pass_
    elif question_count == 1 and cta_phrase_count == 1:
        # 1 question mark matching the 1 CTA phrase is standard single CTA
        checks_dict["single_cta"] = ValidationCheckStatus.pass_
    else:
        checks_dict["single_cta"] = ValidationCheckStatus.fail
        unsupported_claims.append(
            UnsupportedClaim(
                text=f"{max(question_count, cta_phrase_count)} asks detected",
                reason="Outreach emails must contain at most one single low-friction call-to-action.",
            )
        )

    # 3. no_placeholder_text
    found_placeholders = []
    for pat in PLACEHOLDER_PATTERNS:
        matches = re.findall(pat, cleaned_body, re.IGNORECASE | re.MULTILINE)
        if matches:
            found_placeholders.extend(matches if isinstance(matches[0], str) else [m[0] for m in matches])
    
    if not found_placeholders:
        checks_dict["no_placeholder_text"] = ValidationCheckStatus.pass_
    else:
        checks_dict["no_placeholder_text"] = ValidationCheckStatus.fail
        for ph in found_placeholders[:3]:
            unsupported_claims.append(
                UnsupportedClaim(
                    text=str(ph),
                    reason=f"Unsubstituted placeholder '{ph}' detected in email body.",
                )
            )

    # Normalize ledger data
    approved_skills: Set[str] = set()
    approved_claims_text_parts: List[str] = []
    forbidden_terms: List[Dict[str, str]] = []
    if evidence_ledger:
        if hasattr(evidence_ledger, "approved_skills"):
            approved_skills = {s.lower().strip() for s in evidence_ledger.approved_skills if s}
        elif isinstance(evidence_ledger, dict) and "approved_skills" in evidence_ledger:
            approved_skills = {s.lower().strip() for s in evidence_ledger["approved_skills"] if s}

        if hasattr(evidence_ledger, "approved_claims"):
            for ac in evidence_ledger.approved_claims:
                txt = ac.text if hasattr(ac, "text") else (ac.get("text", "") if isinstance(ac, dict) else "")
                if txt:
                    approved_claims_text_parts.append(txt.lower())
        elif isinstance(evidence_ledger, dict) and "approved_claims" in evidence_ledger:
            for ac in evidence_ledger["approved_claims"]:
                txt = ac.get("text", "") if isinstance(ac, dict) else ""
                if txt:
                    approved_claims_text_parts.append(txt.lower())

        if hasattr(evidence_ledger, "forbidden_claims"):
            for fc in evidence_ledger.forbidden_claims:
                term = fc.term if hasattr(fc, "term") else fc.get("term", "")
                reason = fc.reason if hasattr(fc, "reason") else fc.get("reason", "Forbidden term")
                if term:
                    forbidden_terms.append({"term": term, "reason": reason})
        elif isinstance(evidence_ledger, dict) and "forbidden_claims" in evidence_ledger:
            for fc in evidence_ledger["forbidden_claims"]:
                term = fc.get("term", "")
                reason = fc.get("reason", "Forbidden term")
                if term:
                    forbidden_terms.append({"term": term, "reason": reason})

    jd_lower = (jd_text or "").lower()
    claims_lower = " ".join(approved_claims_text_parts)

    # 4. claims_in_ledger
    # Extract technical tokens in body
    body_tokens = set(re.findall(r"\b[a-zA-Z0-9.+/_-]+\b", cleaned_body.lower()))
    unsupported_tech = []
    for tech in TECH_LEXICON:
        if tech in body_tokens or re.search(rf"\b{re.escape(tech)}\b", cleaned_body, re.IGNORECASE):
            # Must appear in approved_skills, approved_claims text, OR JD text
            if tech not in approved_skills and tech not in claims_lower and tech not in jd_lower:
                unsupported_tech.append(tech)

    if not unsupported_tech:
        checks_dict["claims_in_ledger"] = ValidationCheckStatus.pass_
    else:
        checks_dict["claims_in_ledger"] = ValidationCheckStatus.fail
        for ut in unsupported_tech:
            unsupported_claims.append(
                UnsupportedClaim(
                    text=ut,
                    reason=f"Technical skill '{ut}' in body is not in the evidence ledger approved skills or job description.",
                )
            )

    # 5. no_forbidden_terms
    found_forbidden = []
    for ft in forbidden_terms:
        term = ft["term"]
        pattern = rf"\b{re.escape(term)}\b"
        if re.search(pattern, cleaned_body, re.IGNORECASE):
            found_forbidden.append(ft)

    if not found_forbidden:
        checks_dict["no_forbidden_terms"] = ValidationCheckStatus.pass_
    else:
        checks_dict["no_forbidden_terms"] = ValidationCheckStatus.fail
        for ft in found_forbidden:
            unsupported_claims.append(
                UnsupportedClaim(
                    text=ft["term"],
                    reason=f"Forbidden claim '{ft['term']}' used: {ft['reason']}",
                )
            )

    # 6. no_fabricated_relationship
    origin_val = recipient_origin.value if hasattr(recipient_origin, "value") else str(recipient_origin or "")
    user_research_allowed = origin_val == "user_research" and bool(personalization_note and personalization_note.strip())

    found_fabricated = []
    if not user_research_allowed:
        for phrase in RELATIONSHIP_BLOCKLIST:
            if re.search(rf"\b{re.escape(phrase)}\b", cleaned_body, re.IGNORECASE):
                found_fabricated.append(phrase)

    if not found_fabricated:
        checks_dict["no_fabricated_relationship"] = ValidationCheckStatus.pass_
    else:
        checks_dict["no_fabricated_relationship"] = ValidationCheckStatus.fail
        for phrase in found_fabricated:
            unsupported_claims.append(
                UnsupportedClaim(
                    text=phrase,
                    reason=f"Fabricated relationship phrase '{phrase}' is prohibited without verified user research.",
                )
            )

    # 7. link_density
    urls = re.findall(r"https?://[^\s)\]]+", cleaned_body)
    max_urls = 1 if include_portfolio_url else 0
    if len(urls) <= max_urls:
        checks_dict["link_density"] = ValidationCheckStatus.pass_
    else:
        checks_dict["link_density"] = ValidationCheckStatus.fail
        unsupported_claims.append(
            UnsupportedClaim(
                text=f"{len(urls)} URLs",
                reason=f"Found {len(urls)} URLs; max allowed is {max_urls}.",
            )
        )

    # Overall passed
    all_passed = all(st == ValidationCheckStatus.pass_ for st in checks_dict.values())

    return Validation(
        passed=all_passed,
        checks=ValidationChecks(**checks_dict),
        unsupported_claims=unsupported_claims,
    )
