"""services/outreach/src/closer/generation/llm.py

Ledger-grounded LLM email generation using Groq API.
Implements Step 4.2 of Phase 4:
- Context strictly restricted to: job title, company, JD excerpt, approved_claims, approved_skills, forbidden_claims, personalization_note.
- Persona stripped of spam-leakage buzzwords (no 'elite copywriter').
- Strict rules: under 150 words, single CTA ask, no URLs (unless opted in), no forbidden terms, plain text.
- Output format: strict JSON {"subject": str, "body": str}.
- Strips markdown code fences before JSON parsing.
- Automatic fallback to structural template generation when Groq is unavailable or fails.
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
from typing import Any, Dict, List, Optional, Tuple
from pydantic import BaseModel, Field

from packages.contracts.pydantic.models import ComposeJob, EvidenceLedger, Recipient, Sender
from src.closer.config import settings
from src.closer.generation.template import generate_template_email

logger = logging.getLogger("closer.generation.llm")

# LLM in-process cooldown tracker with TTL
_COOLDOWN_UNTIL: float = 0.0
_COOLDOWN_TTL_SECONDS: float = 300.0  # 5 minutes
_DEFAULT_GROQ_MODEL: str = "openai/gpt-oss-120b"
_FALLBACK_GROQ_MODELS: Tuple[str, ...] = (
    "openai/gpt-oss-120b",
    "qwen/qwen3.8-27b",
    "openai/gpt-oss-20b",
)


def _is_model_not_found_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return (
        "model_not_found" in msg
        or "does not exist" in msg
        or "do not have access to it" in msg
        or "model_decommissioned" in msg
    )


def _candidate_models(primary: Optional[str]) -> List[str]:
    ordered = [primary or _DEFAULT_GROQ_MODEL, *_FALLBACK_GROQ_MODELS]
    seen: set[str] = set()
    result: List[str] = []
    for m in ordered:
        if m and m not in seen:
            seen.add(m)
            result.append(m)
    return result


class LLMEmailOutput(BaseModel):
    subject: str = Field(description="Email subject line")
    body: str = Field(description="Email body text, strictly under 150 words")


def build_ledger_prompt(
    job: ComposeJob | Dict[str, Any],
    recipient: Recipient | Dict[str, Any],
    sender: Sender | Dict[str, Any],
    evidence_ledger: EvidenceLedger | Dict[str, Any],
    personalization_note: Optional[str] = None,
    include_portfolio_url: bool = False,
    max_words: int = 150,
) -> Tuple[str, str]:
    """Build system and user prompts adhering strictly to Step 4.2 specifications."""
    job_title = job.title if hasattr(job, "title") else job.get("title", "")
    company = job.company if hasattr(job, "company") else job.get("company", "")
    jd_excerpt = job.description_excerpt if hasattr(job, "description_excerpt") else job.get("description_excerpt", "")

    recip_name = recipient.name if hasattr(recipient, "name") else recipient.get("name")
    sender_name = sender.name if hasattr(sender, "name") else sender.get("name", "")
    portfolio_url = sender.portfolio_url if hasattr(sender, "portfolio_url") else sender.get("portfolio_url")

    # Extract claims & skills from ledger
    approved_skills: List[str] = []
    approved_claims: List[str] = []
    forbidden_terms: List[str] = []

    if hasattr(evidence_ledger, "approved_skills"):
        approved_skills = list(evidence_ledger.approved_skills)
    elif isinstance(evidence_ledger, dict) and "approved_skills" in evidence_ledger:
        approved_skills = list(evidence_ledger.get("approved_skills", []))

    if hasattr(evidence_ledger, "approved_claims"):
        approved_claims = [c.text for c in evidence_ledger.approved_claims if hasattr(c, "text")]
    elif isinstance(evidence_ledger, dict) and "approved_claims" in evidence_ledger:
        approved_claims = [c.get("text", "") for c in evidence_ledger.get("approved_claims", []) if c.get("text")]

    if hasattr(evidence_ledger, "forbidden_claims"):
        forbidden_terms = [fc.term for fc in evidence_ledger.forbidden_claims if hasattr(fc, "term")]
    elif isinstance(evidence_ledger, dict) and "forbidden_claims" in evidence_ledger:
        forbidden_terms = [fc.get("term", "") for fc in evidence_ledger.get("forbidden_claims", []) if fc.get("term")]

    url_instruction = "Do NOT include any URLs or web links."
    if include_portfolio_url and portfolio_url:
        url_instruction = f"You may include at most this single portfolio URL: {portfolio_url}"

    system_prompt = (
        "You write short, warm, genuinely human outreach notes for engineers reaching out directly to hiring teams.\n"
        "STRICT CONSTRAINTS:\n"
        f"1. Length: Keep it crisp and scannable — ideally 75 to 120 words, and strictly under {max_words} words total.\n"
        "2. Call-to-action: Exactly ONE natural, low-pressure ask (e.g. asking for a quick 10-minute chat or whether they're open to connecting). Never include multiple questions.\n"
        f"3. Links: {url_instruction}\n"
        "4. Skills: Mention ONLY technical skills listed in APPROVED SKILLS. Never mention or invent skills absent from this list.\n"
        "5. Forbidden Terms: Never use any terms from FORBIDDEN TERMS.\n"
        "6. Honesty: Never claim or imply a prior relationship, referral, mutual connection, or previous conversation.\n"
        "7. Salutation: If recipient name is unknown, start warmly with 'Hi there,' or 'Hello,' (never 'Hi ,' or placeholders).\n"
        "8. Humanized Tone: Sound like a real builder writing a personal note — natural rhythm, short clear sentences, zero corporate stiffness. "
        "NEVER use stiff phrases like 'I am writing to express my interest', 'I am eager to apply my expertise', 'demonstrating rigorous practice', 'proven track record', or 'Dear Hiring Manager'. "
        "If Personalization Note is provided, open naturally with it right after the greeting before connecting 1-2 concrete results from APPROVED CLAIMS. Always end with a brief sign-off (e.g. 'Thanks,' or 'Best,') and the candidate's name.\n"
        "9. Output format: Respond ONLY with a valid JSON object matching: {\"subject\": \"...\", \"body\": \"...\"}. No markdown formatting, no code fences."
    )

    job_haystack = f"{job_title} {jd_excerpt}".lower()
    matched_skills = [s for s in approved_skills if s and s.lower() in job_haystack]
    ranked_skills = matched_skills + [s for s in approved_skills if s not in matched_skills]

    def _claim_score(claim_txt: str) -> int:
        low = claim_txt.lower()
        return sum(1 for s in ranked_skills[:10] if s.lower() in low) + sum(
            1 for w in str(job_title).lower().split() if len(w) > 3 and w in low
        )

    ranked_claims = sorted(approved_claims, key=_claim_score, reverse=True)
    claims_text = "\n".join(f"- {c}" for c in ranked_claims[:6]) if ranked_claims else "- Proven engineering experience"
    skills_text = ", ".join(ranked_skills) if ranked_skills else "Software Engineering"
    forbidden_text = ", ".join(forbidden_terms) if forbidden_terms else "None"

    salutation_target = recip_name if recip_name and recip_name.strip() else "the hiring manager"

    user_prompt = f"""Write an outreach email from candidate '{sender_name}' to {salutation_target} at '{company}'.

ROLE CONTEXT:
Job Title: {job_title}
Company: {company}
Job Description Excerpt: {jd_excerpt}

CANDIDATE EVIDENCE LEDGER (ONLY use these details):
Approved Skills: {skills_text}
Approved Claims:
{claims_text}
Forbidden Terms to Avoid: {forbidden_text}
Personalization Note: {personalization_note or 'None'}

Return ONLY a JSON object with 'subject' and 'body' keys."""

    return system_prompt, user_prompt


def _strip_markdown_code_fences(text: str) -> str:
    """Clean markdown code fences from LLM output."""
    clean = text.strip()
    if clean.startswith("```json"):
        clean = re.sub(r"^```json\s*", "", clean)
        clean = re.sub(r"\s*```$", "", clean)
    elif clean.startswith("```"):
        clean = re.sub(r"^```\s*", "", clean)
        clean = re.sub(r"\s*```$", "", clean)
    return clean.strip()


def _extract_json_object(text: str) -> str:
    """Extract clean JSON object from raw LLM response (strips fences and leading/trailing text)."""
    clean = _strip_markdown_code_fences(text)
    first = clean.find("{")
    last = clean.rfind("}")
    if first != -1 and last > first:
        return clean[first : last + 1]
    return clean


def generate_email_with_llm(
    job: ComposeJob | Dict[str, Any],
    recipient: Recipient | Dict[str, Any],
    sender: Sender | Dict[str, Any],
    evidence_ledger: EvidenceLedger | Dict[str, Any],
    personalization_note: Optional[str] = None,
    include_portfolio_url: bool = False,
    max_words: int = 150,
) -> Tuple[str, str, bool]:
    """
    Generate email using Groq LLM grounded in evidence ledger.
    Returns: (subject, body, fallback_used).
    """
    global _COOLDOWN_UNTIL

    now = time.time()
    if settings.LLM_SESSION_DISABLED or now < _COOLDOWN_UNTIL:
        logger.info("LLM in cooldown or disabled; using template generation")
        subj, body = generate_template_email(
            job, recipient, sender, evidence_ledger, personalization_note, include_portfolio_url
        )
        return subj, body, True

    api_key = os.environ.get("GROQ_API_KEY", "") or getattr(settings, "GROQ_API_KEY", "")
    if not api_key or api_key == "your_groq_api_key_here":
        subj, body = generate_template_email(
            job, recipient, sender, evidence_ledger, personalization_note, include_portfolio_url
        )
        return subj, body, True

    system_prompt, user_prompt = build_ledger_prompt(
        job=job,
        recipient=recipient,
        sender=sender,
        evidence_ledger=evidence_ledger,
        personalization_note=personalization_note,
        include_portfolio_url=include_portfolio_url,
        max_words=max_words,
    )

    try:
        from groq import Groq

        client = Groq(api_key=api_key)
        configured_model = (
            getattr(settings, "LLM_MODEL", None)
            or os.getenv("GROQ_MODEL")
            or _DEFAULT_GROQ_MODEL
        )
        last_exc: Optional[Exception] = None
        for model in _candidate_models(configured_model):
            try:
                try:
                    response = client.chat.completions.create(
                        model=model,
                        messages=[
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ],
                        response_format={"type": "json_object"},
                        temperature=0.7,
                        max_tokens=2048,
                    )
                except Exception as fmt_exc:
                    if "json_validate_failed" in str(fmt_exc).lower():
                        response = client.chat.completions.create(
                            model=model,
                            messages=[
                                {"role": "system", "content": system_prompt},
                                {"role": "user", "content": user_prompt},
                            ],
                            temperature=0.7,
                            max_tokens=2048,
                        )
                    else:
                        raise
                raw_content = response.choices[0].message.content or ""
                cleaned_json_str = _extract_json_object(raw_content)
                parsed = json.loads(cleaned_json_str)

                output = LLMEmailOutput.model_validate(parsed)
                return output.subject.strip(), output.body.strip(), False
            except Exception as model_exc:
                last_exc = model_exc
                err_lower = str(model_exc).lower()
                if _is_model_not_found_error(model_exc) or "429" in err_lower or "rate_limit" in err_lower or "rate limit" in err_lower:
                    logger.warning(f"Groq model '{model}' unavailable or rate-limited; trying fallback model")
                    continue
                raise

        if last_exc is not None:
            raise last_exc
        raise RuntimeError("No Groq models available")

    except Exception as exc:
        logger.warning(f"Groq generation failed ({exc}); falling back to template")
        if "429" in str(exc) or "rate limit" in str(exc).lower():
            # Trigger in-process cooldown
            _COOLDOWN_UNTIL = time.time() + _COOLDOWN_TTL_SECONDS
            logger.warning(f"Groq 429 rate limit hit. Cooldown enabled for {_COOLDOWN_TTL_SECONDS}s.")

        subj, body = generate_template_email(
            job, recipient, sender, evidence_ledger, personalization_note, include_portfolio_url
        )
        return subj, body, True


# ---------------------------------------------------------------------------
# Backward-compatibility wrappers for legacy CLI and tests (test_phase5.py)
# ---------------------------------------------------------------------------

def _legacy_template_fallback(contact: Any) -> Tuple[str, str]:
    from typing import Mapping
    c = dict(contact) if isinstance(contact, Mapping) else (vars(contact) if hasattr(contact, "__dict__") else {})
    job = {
        "job_id": c.get("job_id", "job_fallback"),
        "title": c.get("role", "Software Engineer"),
        "company": c.get("company", "Company"),
    }
    recipient = {"name": c.get("recipient_name", ""), "email": c.get("recipient_email", ""), "origin": "listing_text"}
    sender = {
        "name": c.get("candidate_name", "Candidate"),
        "email": c.get("candidate_email", "sender@example.com"),
        "portfolio_url": c.get("portfolio_url"),
    }
    skills = [s.strip() for s in c.get("candidate_background", "Python").split(",") if s.strip()]
    ledger = {
        "approved_skills": skills,
        "approved_claims": [{"text": c.get("candidate_background", "Software engineer")}],
    }
    return generate_template_email(
        job, recipient, sender, ledger, personalization_note=c.get("personalization_note"), include_portfolio_url=bool(c.get("portfolio_url"))
    )


def build_prompt(
    contact: Any,
    mode: str = "standard",
    regen_count: int = 1,
    previous_subject: str = "",
    previous_body: str = "",
    timestamp_seed: int = 0,
) -> str:
    """Build a prompt tailored to the requested generation mode for legacy CLI / tests."""
    from typing import Mapping
    if hasattr(contact, "__dict__") and not isinstance(contact, Mapping):
        c = vars(contact)
    elif isinstance(contact, Mapping):
        c = dict(contact)
    else:
        c = {}

    company = c.get("company", "your company")
    role = c.get("role", "open role")
    recipient = c.get("recipient_name", "the hiring manager")
    note = c.get("personalization_note", "N/A")
    candidate = c.get("candidate_name", "Harsh Yadav")
    background = c.get("candidate_background", "Python developer and AI engineer")
    portfolio = c.get("portfolio_url", "")

    mode_lower = (mode or "standard").lower().strip()

    if mode_lower == "concise":
        mode_instruction = (
            "MODE: ULTRA-CONCISE & CONVERSATIONAL.\n"
            "- Length: Strictly under 75 words.\n"
            "- 2 punchy, natural paragraphs maximum.\n"
            "- Natural hook in the first sentence.\n"
            "- 1-sentence low-friction call to action."
        )
    elif mode_lower == "technical":
        mode_instruction = (
            "MODE: TECHNICAL DEPTH & PEER-TO-PEER CONVERSATION.\n"
            "- Length: Around 90-120 words.\n"
            "- Write naturally like one software engineer speaking to another, avoiding sales buzzwords.\n"
            "- Focus on backend infrastructure, distributed data pipelines, performance, and practical engineering trade-offs.\n"
            "- Mention technical challenges directly relevant to the role."
        )
    elif mode_lower == "followup":
        ref_subj = previous_subject or f"Quick note on the {role} role at {company}"
        mode_instruction = (
            f"MODE: POLITE & LOW-FRICTION FOLLOW-UP.\n"
            f"- Length: Strictly under 60 words.\n"
            f"- Reference the earlier outreach (Previous subject: '{ref_subj}').\n"
            f"- Respectfully acknowledge their time, and ask if there is an engineering lead or hiring manager to connect with."
        )
    else:
        mode_instruction = (
            "MODE: STANDARD OUTREACH (NATURAL & CONVERSATIONAL).\n"
            "- Length: Under 120 words.\n"
            "- Open with a smooth, natural hook.\n"
            "- Highlight relevant candidate engineering background and projects naturally without sales hype.\n"
            "- End with one polite, low-friction ask."
        )

    avoid_block = ""
    if previous_subject or previous_body:
        avoid_block = f"""
PREVIOUS VARIATION CURRENTLY DISPLAYED (DO NOT REPEAT):
Previous Subject: {previous_subject or 'N/A'}
Previous Body:
{previous_body or 'N/A'}

CRITICAL REQUIREMENT: Do NOT repeat the above opening sentence, phrasing, or tone. The new draft must be strictly and visibly different.
"""

    ts_label = f"(Entropy seed: {timestamp_seed})" if timestamp_seed else ""

    return f"""You are an elite cold outreach copywriter for technical software roles.
Write a personalized cold email for a job application with the following parameters:

Target Company: {company}
Role: {role}
Recipient Name: {recipient}
Personalization Context: {note}
Candidate Name: {candidate}
Candidate Background: {background}
Candidate Portfolio / Code: {portfolio or "Not provided; do not invent or add a link"}

{mode_instruction}

Generation attempt #{regen_count}. You must write a completely unique subject line, opening hook, sentence structure, and value proposition. Do not repeat any prior patterns. {ts_label}
{avoid_block}

STRICT WRITING RULES:
1. Under 150 words total.
2. Hook in the very first sentence. Use natural phrasing (e.g., 'I saw that [Company] is hiring for...' or 'I noticed you are expanding your team for...').
3. Sound conversational, human, and genuine: write peer-to-peer and avoid salesy buzzwords ('synergy', 'leverage', 'spearhead', 'thrilled to apply').
4. No fabricated or exaggerated claims (never invent referrals, prior calls, or mutual acquaintances).
5. Do not imply that the sender has followed the company, reviewed its work, or knows the recipient unless the provided personalization context explicitly supports that claim. Do not invent a portfolio URL.
6. Output MUST follow this exact format with NO markdown wrapping around the Subject line:
Subject: [Compelling subject line here]

[Email body here]"""


def generate_with_llm(
    contact: Any,
    mode: str = "standard",
    temperature: float = 0.95,
    previous_subject: str = "",
    previous_body: str = "",
    regen_count: int = 1,
    timestamp_seed: int = 0,
) -> Tuple[str, str]:
    """Generate a personalized email using Groq LLM with robust error fallbacks (legacy)."""
    from src.closer.generation.cleaner import clean_email_body

    if getattr(settings, "LLM_SESSION_DISABLED", False):
        print("  [WARNING] LLM disabled for this session due to prior rate limit. Using template.")
        return _legacy_template_fallback(contact)

    api_key = os.getenv("GROQ_API_KEY", "").strip() or getattr(settings, "GROQ_API_KEY", "").strip()
    if not api_key:
        print("  [WARNING] GROQ_API_KEY missing. Falling back to template generation.")
        return _legacy_template_fallback(contact)

    try:
        import groq
    except ImportError:
        print("  [WARNING] 'groq' package not installed. Falling back to template generation.")
        return _legacy_template_fallback(contact)

    model_name = getattr(settings, "LLM_MODEL", _DEFAULT_GROQ_MODEL)
    timeout = getattr(settings, "LLM_TIMEOUT", 30.0)

    prompt = build_prompt(
        contact,
        mode=mode,
        regen_count=regen_count,
        previous_subject=previous_subject,
        previous_body=previous_body,
        timestamp_seed=timestamp_seed,
    )
    system_prompt = (
        "You are an elite cold outreach copywriter for technical software roles. "
        f"Generation attempt #{regen_count}. You must write a completely unique subject line, "
        "opening hook, sentence structure, and value proposition. Do not repeat any prior patterns."
    )
    llm_messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": prompt},
    ]

    try:
        client = groq.Groq(api_key=api_key, timeout=timeout)
        chat_completion = client.chat.completions.create(
            model=model_name,
            messages=llm_messages,
            max_tokens=1500,
            temperature=temperature,
        )
        raw_response = chat_completion.choices[0].message.content or ""
    except groq.RateLimitError as exc:
        print(f"  [ERROR] Groq RateLimitError encountered: {exc}")
        settings.LLM_SESSION_DISABLED = True
        return _legacy_template_fallback(contact)
    except Exception as exc:
        print(f"  [ERROR] Groq API call failed (timeout / error) with model '{model_name}': {exc}")
        return _legacy_template_fallback(contact)

    cleaned = raw_response.strip()
    if not cleaned:
        print("  [WARNING] LLM returned empty response. Falling back to template.")
        return _legacy_template_fallback(contact)

    lines = cleaned.split("\n", 1)
    first_line = lines[0].strip().replace("**", "").replace("*", "").strip()
    if first_line.lower().startswith("subject:"):
        subject = first_line[8:].strip()
        body = lines[1].strip() if len(lines) > 1 else ""
    elif len(lines) > 1 and len(first_line.split()) <= 15:
        subject = first_line
        body = lines[1].strip()
    else:
        subject = "Quick note on the role"
        body = cleaned

    body = clean_email_body(body)
    return subject, body
