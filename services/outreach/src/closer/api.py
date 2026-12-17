"""src.closer.api — FastAPI server for Outreach Service (The Closer).

Implements Phase 4 of Unified Job Search & Outreach Pipeline:
- Step 4.1: Removed in-memory & file-based state (no sender_profile global, no _generation_counters, no active_source_file).
- Step 4.2: Ledger-grounded email generation with structural variation.
- Step 4.3: Strict validation against truthfulness, single CTA, word limits, and forbidden claims.
- Step 4.4: Guards for opt-out, deduplication, rate limits, and recipient origins.
- Step 4.5: Deliverability headers and sender alignment verification.
- Step 4.6: Idempotent dispatch with coded error mapping.
"""
from __future__ import annotations

import asyncio
import hmac
import logging
import os
import secrets
import smtplib
import sys
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from dotenv import load_dotenv

# Add repo root to sys.path so packages.contracts resolves in local dev and containers
repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))
if repo_root not in sys.path:
    sys.path.insert(0, repo_root)

load_dotenv()

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, EmailStr

from packages.contracts.pydantic.models import (
    AuditEventRef,
    ComposeRequest,
    DispatchAction,
    DispatchRequest,
    DispatchResult,
    DispatchStatus,
    Draft,
    Duplicate,
    ErrorDetail,
    GenerationMode,
    GuardsStatus,
    Mode,
    Optout,
    Provider,
    SenderAlignment,
    Validation,
)
from src.closer.config import settings
from src.closer.events import emit
from src.closer.generation import (
    generate_email_with_llm,
    generate_template_email,
    validate_email_content,
)
from src.closer.guards import (
    check_duplicate,
    get_remaining_sends,
    record_session_send,
    verify_sender_alignment,
)
from src.closer.delivery.gmail import create_gmail_draft, get_gmail_service, send_gmail_message
from src.closer.delivery.smtp import create_draft as smtp_create_draft, send_email as smtp_send_email
from src.closer.storage.db import (
    DuplicateSendError,
    add_optout,
    claim_pending_attempt,
    export_attempts_csv,
    finalize_attempt,
    get_attempt_by_idempotency_key,
    get_draft,
    get_evidence_ledger_by_run_id,
    get_latest_run_id_for_job,
    init_db,
    is_email_opted_out,
    list_optouts,
    record_attempt,
    save_draft,
    save_evidence_ledger,
)

logger = logging.getLogger("closer.api")

# Initialize DB tables on startup
init_db()

app = FastAPI(
    title="The Closer API — Outreach Service",
    description="Ledger-grounded cold outreach composition and delivery engine",
    version="2.0.0",
)


@app.exception_handler(Exception)
async def _unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    request_id = request.headers.get("X-Request-Id") or f"req_{secrets.token_hex(6)}"
    logger.error("Unhandled outreach API error (%s %s): %s", request.method, request.url.path, exc, exc_info=True)
    detail_msg = f"{type(exc).__name__}: {str(exc)}" if str(exc) else type(exc).__name__
    return JSONResponse(
        status_code=500,
        content={
            "schema_version": "1.0",
            "request_id": request_id,
            "error": {
                "code": "internal_error",
                "message": detail_msg[:280],
                "retryable": False,
            },
        },
    )

_INSECURE_PLACEHOLDER_TOKENS = {
    "dev_service_token",
    "dev_service_token_change_in_production",
    "copilot_secret_token_2026",
}


def _is_production_env() -> bool:
    return any(
        os.environ.get(var, "").strip().lower() == "production"
        for var in ("ENV", "ENVIRONMENT", "NODE_ENV")
    )


def get_service_token() -> Optional[str]:
    """Return configured SERVICE_TOKEN, failing closed in production."""
    token = os.environ.get("SERVICE_TOKEN", "").strip()
    if _is_production_env():
        if not token or token in _INSECURE_PLACEHOLDER_TOKENS:
            return None
        return token
    if "SERVICE_TOKEN" in os.environ:
        return token or None
    return "dev_service_token"


def verify_auth(authorization: Optional[str] = Header(None)) -> str:
    """Verify Authorization: Bearer $SERVICE_TOKEN using hmac.compare_digest."""
    expected_token = get_service_token()
    if not expected_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "unauthorized", "message": "Service authentication is not configured"},
        )

    if not authorization:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "unauthorized", "message": "Missing Authorization header"},
        )

    parts = authorization.split()
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "unauthorized", "message": "Malformed Authorization header; expected Bearer token"},
        )

    token = parts[1].strip()
    if not token or not hmac.compare_digest(token.encode("utf-8"), expected_token.encode("utf-8")):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "unauthorized", "message": "Invalid service token"},
        )

    return token


# Enable CORS (explicit allow-list only; no wildcard regex)
_raw_origins = os.getenv("CORS_ALLOWED_ORIGINS", "")
_allowed_origins = [o.strip() for o in _raw_origins.split(",") if o.strip() and o.strip() != "*"]
if not _allowed_origins and not _is_production_env():
    _allowed_origins = [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


class OptoutRequest(BaseModel):
    email: EmailStr
    reason: Optional[str] = "User requested unsubscribe"


# ── Canonical Contract ② Endpoints (/v1/...) ───────────────────────────

@app.post("/v1/emails/compose", response_model=Draft)
def compose_email(req: ComposeRequest, _token: str = Depends(verify_auth)) -> Draft:
    """
    Step 4.2 & 4.3: Compose outreach email grounded in Evidence Ledger.
    Validates origin, runs validation, checks guards, persists draft, and emits audit event.
    """
    # 1. Check Opt-out Guard
    if is_email_opted_out(req.recipient.email):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "recipient_opted_out",
                "message": f"Recipient '{req.recipient.email}' is on the opt-out list.",
            },
        )

    # 2. Check Generation Mode
    mode = req.options.mode if req.options else Mode.llm
    include_portfolio = req.options.include_portfolio_url if req.options else False
    max_words = req.options.max_words if req.options else 150

    fallback_used = False
    if mode == Mode.template:
        subject, body = generate_template_email(
            job=req.job,
            recipient=req.recipient,
            sender=req.sender,
            evidence_ledger=req.evidence_ledger,
            personalization_note=req.personalization_note,
            include_portfolio_url=include_portfolio,
        )
        gen_mode = GenerationMode.template
    else:
        subject, body, fallback_used = generate_email_with_llm(
            job=req.job,
            recipient=req.recipient,
            sender=req.sender,
            evidence_ledger=req.evidence_ledger,
            personalization_note=req.personalization_note,
            include_portfolio_url=include_portfolio,
            max_words=max_words,
        )
        gen_mode = GenerationMode.template if fallback_used else GenerationMode.llm

    word_count = len(body.split())

    # 3. Validation (Step 4.3)
    val = validate_email_content(
        body=body,
        subject=subject,
        evidence_ledger=req.evidence_ledger,
        jd_text=req.job.description_excerpt,
        max_words=max_words,
        include_portfolio_url=include_portfolio,
        recipient_origin=req.recipient.origin,
        personalization_note=req.personalization_note,
    )

    # 4. Guards status
    session_rem, daily_rem = get_remaining_sends()
    dup_status = check_duplicate(req.recipient.email, window_days=30)
    guards = GuardsStatus(
        optout=Optout.clear,
        duplicate=dup_status,
        session_sends_remaining=session_rem,
        daily_sends_remaining=daily_rem,
        dry_run=settings.DRY_RUN,
    )

    # 5. Mint Draft and persist
    draft_id = f"drf_{secrets.token_hex(8)}"
    run_id = (
        getattr(req.evidence_ledger, "run_id", None)
        or get_latest_run_id_for_job(req.job.job_id)
        or f"run_{secrets.token_hex(8)}"
    )

    save_evidence_ledger(run_id, req.job.job_id, req.evidence_ledger.model_dump(mode="json"))

    save_draft(
        draft_id=draft_id,
        job_id=req.job.job_id,
        run_id=run_id,
        recipient_email=req.recipient.email,
        recipient_name=req.recipient.name,
        recipient_origin=req.recipient.origin.value,
        subject=subject,
        body=body,
        word_count=word_count,
        generation_mode=gen_mode.value,
        fallback_used=fallback_used,
        validation=val.model_dump(mode="json"),
        guards=guards.model_dump(mode="json"),
        generation_count=1,
        compose_context={
            "jd_text": (req.job.description_excerpt or "")[:2000],
            "max_words": max_words,
            "include_portfolio_url": include_portfolio,
            "personalization_note": req.personalization_note,
            "sender_name": req.sender.name,
            "sender_email": req.sender.email,
        },
    )

    # 6. Emit audit event
    if val.passed:
        emit(
            "email.composed",
            job_id=req.job.job_id,
            ref=AuditEventRef(draft_id=draft_id, run_id=run_id),
            payload={
                "word_count": word_count,
                "generation_mode": gen_mode.value,
                "fallback_used": fallback_used,
            },
        )
    else:
        emit(
            "email.validation_failed",
            job_id=req.job.job_id,
            ref=AuditEventRef(draft_id=draft_id, run_id=run_id),
            payload={
                "word_count": word_count,
                "unsupported_claims": [u.model_dump() for u in val.unsupported_claims],
            },
        )

    return Draft(
        draft_id=draft_id,
        job_id=req.job.job_id,
        subject=subject,
        body=body,
        word_count=word_count,
        generation_mode=gen_mode,
        fallback_used=fallback_used,
        validation=val,
        guards=guards,
    )


@app.get("/v1/emails/{draft_id}", response_model=Draft)
def get_email_draft(draft_id: str, _token: str = Depends(verify_auth)) -> Draft:
    """Retrieve an existing outreach draft by draft_id."""
    row = get_draft(draft_id)
    if not row:
        raise HTTPException(
            status_code=404,
            detail={"code": "draft_not_found", "message": f"Draft '{draft_id}' not found."},
        )

    val = Validation.model_validate(row["validation"])
    raw_guards = row.get("guards")
    if isinstance(raw_guards, dict) and {"optout", "duplicate", "session_sends_remaining", "daily_sends_remaining"}.issubset(raw_guards.keys()):
        guards = GuardsStatus.model_validate(raw_guards)
    else:
        session_rem, daily_rem = get_remaining_sends()
        guards = GuardsStatus(
            optout=Optout.opted_out if is_email_opted_out(row["recipient_email"]) else Optout.clear,
            duplicate=check_duplicate(row["recipient_email"], window_days=30),
            session_sends_remaining=session_rem,
            daily_sends_remaining=daily_rem,
            dry_run=settings.DRY_RUN,
        )
    gen_mode = GenerationMode(row["generation_mode"])

    return Draft(
        draft_id=row["draft_id"],
        job_id=row["job_id"],
        subject=row["subject"],
        body=row["body"],
        word_count=row["word_count"],
        generation_mode=gen_mode,
        fallback_used=row["fallback_used"],
        validation=val,
        guards=guards,
    )


def _make_dispatch_result(res_data: Dict[str, Any], job_id: str) -> DispatchResult:
    status_val = res_data["status"]
    if hasattr(status_val, "value"):
        status_val = status_val.value
    provider_val = res_data.get("provider")
    if hasattr(provider_val, "value"):
        provider_val = provider_val.value
    elif provider_val:
        provider_val = str(provider_val).lower()
        if provider_val not in ["gmail_api", "smtp"]:
            provider_val = None

    return DispatchResult(
        draft_id=res_data["draft_id"],
        job_id=job_id,
        status=DispatchStatus(status_val),
        provider=Provider(provider_val) if provider_val else None,
        provider_message_id=res_data.get("provider_message_id"),
        provider_draft_id=res_data.get("provider_draft_id"),
        dry_run=bool(res_data.get("dry_run", True)),
        sender_alignment=SenderAlignment.model_validate(res_data["sender_alignment"]) if res_data.get("sender_alignment") else None,
        error=ErrorDetail.model_validate(res_data["error"]) if res_data.get("error") else None,
        timestamp=res_data["timestamp"],
    )


@app.post("/v1/emails/{draft_id}/dispatch", response_model=DispatchResult)
async def dispatch_email(draft_id: str, req: DispatchRequest, _token: str = Depends(verify_auth)) -> DispatchResult:
    """
    Step 4.6: Idempotent email dispatch with validation, guards, alignment check, and coded error handling.
    """
    draft = get_draft(draft_id)
    if not draft:
        raise HTTPException(
            status_code=404,
            detail={"code": "draft_not_found", "message": f"Draft '{draft_id}' not found."},
        )

    now_iso = datetime.now(timezone.utc).isoformat()
    job_id = draft["job_id"]
    recipient_email = draft["recipient_email"]

    # 7. DRY_RUN Execution
    # Safety Check: Server defaults to DRY_RUN=true unless ALLOW_LIVE_DISPATCH=true AND request explicitly sets dry_run=false.
    allow_live = os.getenv("ALLOW_LIVE_DISPATCH", "false").strip().lower() == "true"
    if not allow_live:
        is_dry_run = True
    elif "dry_run" in req.model_fields_set:
        is_dry_run = bool(req.dry_run)
    else:
        is_dry_run = bool(settings.DRY_RUN)

    # 1. Idempotency Check (never let a prior dry_run or failed attempt block an explicit live retry)
    if req.idempotency_key:
        existing = get_attempt_by_idempotency_key(req.idempotency_key)
        if existing and not (existing.get("dry_run") and not is_dry_run) and existing.get("status") != "failed":
            return _make_dispatch_result(existing, job_id=job_id)

    # 2. User Approval Requirement
    if req.action in [DispatchAction.send, DispatchAction.draft] and not req.user_approved:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "user_approval_required",
                "message": f"Action '{req.action.value}' requires user_approved=True.",
            },
        )

    # 3. Action = 'skip'
    if req.action == DispatchAction.skip:
        attempt_id = f"att_{secrets.token_hex(8)}"
        res_data = record_attempt(
            attempt_id=attempt_id,
            draft_id=draft_id,
            status="skipped",
            dry_run=is_dry_run,
            idempotency_key=req.idempotency_key,
            timestamp=now_iso,
        )
        emit("email.skipped", job_id=job_id, ref=AuditEventRef(draft_id=draft_id), payload={"action": "skip"})
        return _make_dispatch_result(res_data, job_id=job_id)

    # 4. Re-run Validation on final_body using persisted compose context (Step 4.3)
    compose_ctx = draft.get("compose_context") or {}
    ledger = get_evidence_ledger_by_run_id(draft.get("run_id"))
    val = validate_email_content(
        body=req.final_body,
        subject=req.final_subject,
        evidence_ledger=ledger or draft.get("validation", {}),
        jd_text=compose_ctx.get("jd_text", ""),
        max_words=int(compose_ctx.get("max_words") or 150),
        include_portfolio_url=bool(compose_ctx.get("include_portfolio_url", False)),
        recipient_origin=draft.get("recipient_origin"),
        personalization_note=compose_ctx.get("personalization_note"),
    )
    if not val.passed:
        emit(
            "email.validation_failed",
            job_id=job_id,
            ref=AuditEventRef(draft_id=draft_id),
            payload={"errors": [u.model_dump() for u in val.unsupported_claims]},
        )
        raise HTTPException(
            status_code=422,
            detail={
                "code": "validation_failed",
                "message": "Final email content failed truthfulness or validation checks.",
                "details": {"unsupported_claims": [u.model_dump() for u in val.unsupported_claims]},
            },
        )

    # 5. Guards Checks
    # A. Opt-out
    if is_email_opted_out(recipient_email):
        attempt_id = f"att_{secrets.token_hex(8)}"
        record_attempt(
            attempt_id=attempt_id,
            draft_id=draft_id,
            status="opted_out",
            dry_run=is_dry_run,
            idempotency_key=req.idempotency_key,
            timestamp=now_iso,
        )
        emit("contact.opted_out", job_id=job_id, ref=AuditEventRef(draft_id=draft_id))
        raise HTTPException(
            status_code=403,
            detail={
                "code": "recipient_opted_out",
                "message": f"Recipient '{recipient_email}' is on the opt-out list.",
            },
        )

    # B. Deduplication (30-day window)
    if check_duplicate(recipient_email, window_days=30) == Duplicate.duplicate:
        attempt_id = f"att_{secrets.token_hex(8)}"
        res_data = record_attempt(
            attempt_id=attempt_id,
            draft_id=draft_id,
            status="skipped_duplicate",
            dry_run=is_dry_run,
            idempotency_key=req.idempotency_key,
            timestamp=now_iso,
        )
        emit("email.skipped", job_id=job_id, ref=AuditEventRef(draft_id=draft_id), payload={"reason": "duplicate_window"})
        return _make_dispatch_result(res_data, job_id=job_id)

    # C. Rate Limits (Session and Daily — check against effective is_dry_run)
    session_rem, daily_rem = get_remaining_sends()
    if req.action == DispatchAction.send and not is_dry_run:
        if session_rem <= 0 or daily_rem <= 0:
            attempt_id = f"att_{secrets.token_hex(8)}"
            res_data = record_attempt(
                attempt_id=attempt_id,
                draft_id=draft_id,
                status="skipped_limit",
                dry_run=is_dry_run,
                idempotency_key=req.idempotency_key,
                timestamp=now_iso,
            )
            emit("email.skipped", job_id=job_id, ref=AuditEventRef(draft_id=draft_id), payload={"reason": "send_limit_reached"})
            return _make_dispatch_result(res_data, job_id=job_id)

    # 6. Sender Alignment Verification (Step 4.5)
    provider_name = settings.SEND_METHOD.lower()
    sender_name = compose_ctx.get("sender_name") or settings.SENDER_NAME
    sender_email = (settings.SMTP_USER if is_dry_run and settings.SMTP_USER else (compose_ctx.get("sender_email") or settings.SMTP_USER))
    gmail_srv = None
    if provider_name == "gmail_api" and not is_dry_run:
        try:
            gmail_srv = get_gmail_service(interactive=False)
        except Exception:
            gmail_srv = None
    alignment = verify_sender_alignment(sender_email, provider=provider_name, gmail_service=gmail_srv)
    if not alignment.aligned and (not is_dry_run or bool(settings.SMTP_USER)):
        attempt_id = f"att_{secrets.token_hex(8)}"
        err_dict = {
            "code": "auth_error",
            "message": f"Sender alignment mismatch: token='{alignment.token_email}' != from='{alignment.from_email}'",
            "retryable": False,
        }
        res_data = record_attempt(
            attempt_id=attempt_id,
            draft_id=draft_id,
            status="failed",
            provider=provider_name,
            dry_run=is_dry_run,
            sender_alignment=alignment.model_dump(),
            error=err_dict,
            idempotency_key=req.idempotency_key,
            timestamp=now_iso,
        )
        emit("email.failed", job_id=job_id, ref=AuditEventRef(draft_id=draft_id), error=err_dict)
        return _make_dispatch_result(res_data, job_id=job_id)

    # 7. DRY_RUN Execution
    if is_dry_run:
        logger.info(f"[SIMULATION] Dry run dispatch for draft {draft_id} to {recipient_email}")
        attempt_id = f"att_{secrets.token_hex(8)}"
        res_data = record_attempt(
            attempt_id=attempt_id,
            draft_id=draft_id,
            status="dry_run",
            provider=provider_name,
            dry_run=True,
            sender_alignment=alignment.model_dump(),
            idempotency_key=req.idempotency_key,
            timestamp=now_iso,
        )
        if req.action == DispatchAction.send:
            emit("email.sent", job_id=job_id, ref=AuditEventRef(draft_id=draft_id), payload={"dry_run": True})
        else:
            emit("email.drafted", job_id=job_id, ref=AuditEventRef(draft_id=draft_id), payload={"dry_run": True})
        return _make_dispatch_result(res_data, job_id=job_id)

    # 8. Real Delivery Provider Dispatch (claim 'pending' attempt BEFORE provider call)
    attempt_id = f"att_{secrets.token_hex(8)}"
    try:
        claim_outcome, claim_data = claim_pending_attempt(
            attempt_id=attempt_id,
            draft_id=draft_id,
            provider=provider_name,
            dry_run=False,
            sender_alignment=alignment.model_dump(),
            idempotency_key=req.idempotency_key,
            timestamp=now_iso,
        )
        if claim_outcome == "existing":
            return _make_dispatch_result(claim_data, job_id=job_id)
    except DuplicateSendError as dup_exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "duplicate_send_blocked",
                "message": str(dup_exc),
            },
        )

    delay = float(os.getenv("OUTREACH_SEND_DELAY_SECONDS", "0.0") or 0.0)
    if delay > 0:
        logger.info(f"Live send: waiting {delay:.2f}s delay before dispatching draft {draft_id} to {recipient_email}...")
        await asyncio.sleep(delay)

    try:
        if provider_name == "gmail_api":
            try:
                if req.action == DispatchAction.send:
                    send_res = send_gmail_message(
                        to=recipient_email,
                        subject=req.final_subject,
                        body=req.final_body,
                        service=gmail_srv,
                        dry_run=is_dry_run,
                        sender_name=sender_name,
                        sender_email=sender_email,
                        interactive=False,
                    )
                else:
                    send_res = create_gmail_draft(
                        to=recipient_email,
                        subject=req.final_subject,
                        body=req.final_body,
                        service=gmail_srv,
                        dry_run=is_dry_run,
                        sender_name=sender_name,
                        sender_email=sender_email,
                        interactive=False,
                    )
            except EnvironmentError as gmail_env_err:
                send_res = {
                    "status": "failed",
                    "error_message": f"Gmail API token unavailable: {gmail_env_err}",
                }

            # If Gmail API OAuth token is unavailable and SMTP credentials are configured, fall back to SMTP
            err_low = str(send_res.get("error_message", "")).lower()
            if (
                send_res.get("status") in ("failed", "drafted_locally")
                and ("unavailable" in err_low or "not available" in err_low)
                and settings.SMTP_USER
                and settings.SMTP_PASSWORD
            ):
                logger.info("Gmail OAuth token unavailable; falling back to configured SMTP delivery")
                provider_name = "smtp"
                if req.action == DispatchAction.send:
                    send_res = smtp_send_email(
                        to=recipient_email,
                        subject=req.final_subject,
                        body=req.final_body,
                        dry_run=is_dry_run,
                        sender_name=sender_name,
                        sender_email=sender_email,
                    )
                else:
                    send_res = smtp_create_draft(
                        to=recipient_email,
                        subject=req.final_subject,
                        body=req.final_body,
                        dry_run=is_dry_run,
                        force_smtp=True,
                        sender_name=sender_name,
                        sender_email=sender_email,
                    )
        else:
            if req.action == DispatchAction.send:
                send_res = smtp_send_email(
                    to=recipient_email,
                    subject=req.final_subject,
                    body=req.final_body,
                    dry_run=is_dry_run,
                    sender_name=sender_name,
                    sender_email=sender_email,
                )
            else:
                send_res = smtp_create_draft(
                    to=recipient_email,
                    subject=req.final_subject,
                    body=req.final_body,
                    dry_run=is_dry_run,
                    force_smtp=True,
                    sender_name=sender_name,
                    sender_email=sender_email,
                )

        status_str = send_res.get("status", "failed")
        msg_id = send_res.get("message_id")
        p_draft_id = send_res.get("draft_id")
        err_msg = send_res.get("error_message", "")

        if status_str in ["sent", "drafted"]:
            if status_str == "sent":
                record_session_send()
            res_data = finalize_attempt(
                attempt_id=attempt_id,
                draft_id=draft_id,
                status=status_str,
                provider=provider_name,
                provider_message_id=msg_id,
                provider_draft_id=p_draft_id,
                dry_run=False,
                sender_alignment=alignment.model_dump(),
                idempotency_key=req.idempotency_key,
                timestamp=now_iso,
            )
            event_type = "email.sent" if status_str == "sent" else "email.drafted"
            emit(event_type, job_id=job_id, ref=AuditEventRef(draft_id=draft_id), payload={"provider": provider_name})
            return _make_dispatch_result(res_data, job_id=job_id)

        # Provider reported failure
        err_code = "auth_error" if ("auth" in err_msg.lower() or "535" in err_msg or "credential" in err_msg.lower()) else "provider_error"
        err_dict = {"code": err_code, "message": err_msg or "Provider send failed", "retryable": True}
        res_data = finalize_attempt(
            attempt_id=attempt_id,
            draft_id=draft_id,
            status="failed",
            provider=provider_name,
            dry_run=False,
            sender_alignment=alignment.model_dump(),
            error=err_dict,
            idempotency_key=req.idempotency_key,
            timestamp=now_iso,
        )
        emit("email.failed", job_id=job_id, ref=AuditEventRef(draft_id=draft_id), error=err_dict)
        return _make_dispatch_result(res_data, job_id=job_id)

    except (
        smtplib.SMTPAuthenticationError,
        smtplib.SMTPRecipientsRefused,
        smtplib.SMTPServerDisconnected,
        OSError,
        Exception,
    ) as exc:
        logger.error(f"Dispatch exception caught: {exc}")
        err_code = "smtp_error" if "smtp" in provider_name else "provider_error"
        if isinstance(exc, smtplib.SMTPAuthenticationError):
            err_code = "auth_error"
        err_dict = {"code": err_code, "message": str(exc), "retryable": True}
        res_data = finalize_attempt(
            attempt_id=attempt_id,
            draft_id=draft_id,
            status="failed",
            provider=provider_name,
            dry_run=False,
            sender_alignment=alignment.model_dump(),
            error=err_dict,
            idempotency_key=req.idempotency_key,
            timestamp=now_iso,
        )
        emit("email.failed", job_id=job_id, ref=AuditEventRef(draft_id=draft_id), error=err_dict)
        return _make_dispatch_result(res_data, job_id=job_id)


# ── Opt-out Management Endpoints ──────────────────────────────────────

@app.post("/v1/optouts")
def add_optout_endpoint(req: OptoutRequest, _token: str = Depends(verify_auth)) -> Dict[str, str]:
    """Add recipient email to optouts table."""
    add_optout(req.email, reason=req.reason)
    emit("contact.opted_out", payload={"email": req.email, "reason": req.reason})
    return {"email": req.email, "status": "opted_out"}


@app.get("/v1/optouts")
def get_optouts_endpoint(_token: str = Depends(verify_auth)) -> List[Dict[str, Any]]:
    """List all opt-out records."""
    return list_optouts()


# ── Audit Log & Telemetry Endpoints ────────────────────────────────────

@app.get("/v1/logs/export")
def export_logs_endpoint(_token: str = Depends(verify_auth)):
    """Export dispatch attempts as a CSV attachment."""
    csv_data = export_attempts_csv()
    return Response(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=outreach_log.csv"},
    )


@app.get("/healthz", summary="Health check endpoint")
def healthz() -> Dict[str, Any]:
    return {
        "status": "ok",
        "service": "outreach",
    }


@app.get("/v1/status")
@app.get("/api/status")
def get_service_status(_token: str = Depends(verify_auth)) -> Dict[str, Any]:
    """Service telemetry and limits status."""
    session_rem, daily_rem = get_remaining_sends()
    return {
        "status": "online",
        "service": "outreach",
        "version": "2.0.0",
        "dry_run": settings.DRY_RUN,
        "allow_live_dispatch": os.getenv("ALLOW_LIVE_DISPATCH", "false").strip().lower() == "true",
        "send_method": settings.SEND_METHOD,
        "session_sends_remaining": session_rem,
        "daily_sends_remaining": daily_rem,
        "max_session_sends": settings.MAX_SENDS_PER_SESSION,
        "max_daily_sends": settings.MAX_SENDS_PER_DAY,
        "llm_enabled": settings.LLM_ENABLED,
    }


@app.get("/")
def read_root():
    return {
        "service": "outreach",
        "name": "The Closer API",
        "status": "online",
        "version": "2.0.0",
        "endpoints": {
            "compose": "POST /v1/emails/compose",
            "dispatch": "POST /v1/emails/{draft_id}/dispatch",
            "optouts": "POST /v1/optouts",
            "status": "GET /v1/status",
        },
    }
