"""
tests/test_phase4_outreach.py

Phase 4 Acceptance & Contract Test Suite: Outreach Service (The Closer).

Acceptance Criteria:
1. Step 4.3 Validation Checks:
   - word_limit: pass (<150 words) and fail (>150 words).
   - single_cta: pass (1 question/ask) and fail (multiple asks).
   - no_placeholder_text: pass and fail ([Name], {company}, None, dangling 'Hi ,').
   - claims_in_ledger: pass (approved skills/claims) and fail (unapproved skill like 'Vue').
   - no_forbidden_terms: pass and fail ('PyTorch' in forbidden_claims).
   - no_fabricated_relationship: pass and fail (hallucinated referrals blocked unless user_research).
   - link_density: pass (0 links default, 1 when allowed) and fail (>0 when disabled, >1 when allowed).
2. Step 4.4 Guards:
   - check_optout: blocks opted-out recipient.
   - check_duplicate: blocks email within 30-day window, allows after 30 days.
   - limits: session (5) and daily (10) caps.
   - recipient.origin: schema validation enforcement.
3. Step 4.5 Deliverability:
   - MIME headers: Reply-To, List-Unsubscribe, List-Unsubscribe-Post, X-Mailer.
   - Plain-text only, no HTML part.
   - Sender alignment mismatch aborts dispatch with auth_error.
4. Step 4.6 Idempotent Dispatch:
   - Dry-run mode: status=dry_run, opens no socket.
   - Idempotency key: duplicate calls return identical result without re-invoking provider.
   - user_approved guard: user_approved=false returns 400.
   - Provider exception mapping: SMTPAuthenticationError mapped to coded error.
5. Step 4.7 End-to-End API Integration:
   - Compose -> Review -> Approve -> Dispatch (dry-run) -> Export CSV.
   - Opt-out CRUD flow.
"""

from __future__ import annotations

import base64
import csv
from datetime import datetime, timedelta, timezone
from email import policy
from email.parser import BytesParser
import io
import os
import smtplib
import sqlite3
import sys
from typing import Any, Dict, List
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUTREACH_ROOT = os.path.join(REPO_ROOT, "services", "outreach")
OUTREACH_SRC = os.path.join(OUTREACH_ROOT, "src")
for p in (REPO_ROOT, OUTREACH_ROOT, OUTREACH_SRC):
    if p not in sys.path:
        sys.path.insert(0, p)

from packages.contracts.pydantic.models import (
    ApprovedClaim,
    ClaimOrigin,
    ComposeJob,
    ComposeOptions,
    ComposeRequest,
    DispatchAction,
    DispatchRequest,
    DispatchResult,
    DispatchStatus,
    Draft,
    Duplicate,
    EvidenceLedger,
    ForbiddenClaim,
    MatchSummary,
    Mode,
    Optout,
    Recipient,
    RecipientOrigin,
    Sender,
    ValidationCheckStatus,
)
# pyrefly: ignore[missing-import]
from src.closer.delivery.gmail import _build_raw_message
from src.closer.delivery.smtp import _build_message
from src.closer.generation.validate import validate_email_content
from src.closer.guards import (
    check_duplicate,
    check_optout,
    get_remaining_sends,
    record_session_send,
    verify_sender_alignment,
)
from src.closer.storage.db import (
    add_optout,
    get_attempt_by_idempotency_key,
    get_draft,
    init_db,
    is_email_opted_out,
    record_attempt,
    save_draft,
)
from src.closer.config import settings
from src.closer.api import app


TEST_AUTH_HEADERS = {"Authorization": f"Bearer {os.environ.get('SERVICE_TOKEN', 'dev_service_token')}"}


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture(autouse=True)
def setup_isolated_test_db(tmp_path, monkeypatch):
    """Provide an isolated SQLite database and reset state for every test."""
    db_file = tmp_path / "test_outreach.db"
    monkeypatch.setenv("DATABASE_URL", str(db_file))
    monkeypatch.setattr(settings, "DRY_RUN", True)
    monkeypatch.setattr(settings, "SMTP_USER", "sender@example.com")
    monkeypatch.setattr(settings, "SENDER_NAME", "Alex Candidate")
    monkeypatch.setattr(settings, "SEND_METHOD", "smtp")
    monkeypatch.setattr("src.closer.guards.limits._SESSION_SENDS", 0)

    # Initialize schema
    init_db()
    yield str(db_file)


@pytest.fixture
def sample_compose_request() -> ComposeRequest:
    return ComposeRequest(
        job=ComposeJob(
            job_id="job_0123456789abcdef",
            title="Backend Engineer",
            company="Acme AI",
            url="https://acmeai.com/jobs/backend",
            description_excerpt="Building distributed Python and PostgreSQL systems.",
        ),
        recipient=Recipient(
            name="Priya Sharma",
            email="priya@acmeai.com",
            origin=RecipientOrigin.listing_text,
        ),
        sender=Sender(
            name="Alex Candidate",
            email="sender@example.com",
            portfolio_url="https://github.com/alexchen",
        ),
        evidence_ledger=EvidenceLedger(
            candidate_name="Alex Candidate",
            approved_skills=["Python", "PostgreSQL", "FastAPI"],
            approved_claims=[
                ApprovedClaim(
                    claim_id="c_1",
                    text="Built asynchronous data pipelines handling 10k events/sec.",
                    source="experience[0].bullet[0]",
                    origin=ClaimOrigin.resume_accepted,
                    skills=["Python", "FastAPI"],
                )
            ],
            forbidden_claims=[
                ForbiddenClaim(
                    term="PyTorch",
                    reason="Candidate has no production PyTorch experience",
                )
            ],
            match_summary=MatchSummary(
                tailored_score=85.0,
                top_matches=["Python", "FastAPI"],
                top_gaps=[],
            ),
        ),
        personalization_note="Saw Acme AI's recent blog on distributed workflow agents.",
        options=ComposeOptions(
            mode=Mode.template,
            max_words=150,
            include_portfolio_url=False,
        ),
    )


# ---------------------------------------------------------------------------
# 1. Step 4.3 Validation Tests
# ---------------------------------------------------------------------------

class TestStep43Validation:
    """Pass/Fail unit tests for all Step 4.3 validation checks."""

    def test_word_limit_check(self, sample_compose_request):
        short_body = "Hi Priya, I saw the Backend Engineer role and wanted to reach out. Best, Alex"
        val_pass = validate_email_content(
            body=short_body,
            subject="Backend Engineer at Acme AI",
            evidence_ledger=sample_compose_request.evidence_ledger,
            max_words=150,
        )
        assert val_pass.checks.word_limit == ValidationCheckStatus.pass_

        long_body = "word " * 160
        val_fail = validate_email_content(
            body=long_body,
            subject="Backend Engineer at Acme AI",
            evidence_ledger=sample_compose_request.evidence_ledger,
            max_words=150,
        )
        assert val_fail.checks.word_limit == ValidationCheckStatus.fail
        assert val_fail.passed is False

    def test_single_cta_check(self, sample_compose_request):
        one_cta = "Would you be open to a 5-minute conversation next week? Best, Alex"
        val_pass = validate_email_content(
            body=one_cta,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
        )
        assert val_pass.checks.single_cta == ValidationCheckStatus.pass_

        multi_cta = "Could we chat? Also, can you review my resume? Are you free tomorrow?"
        val_fail = validate_email_content(
            body=multi_cta,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
        )
        assert val_fail.checks.single_cta == ValidationCheckStatus.fail
        assert val_fail.passed is False

    def test_no_placeholder_text_check(self, sample_compose_request):
        clean_text = "Hi Priya, I am reaching out regarding the engineering role. Best, Alex"
        val_pass = validate_email_content(
            body=clean_text,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
        )
        assert val_pass.checks.no_placeholder_text == ValidationCheckStatus.pass_

        placeholders = [
            "Hi [Recipient Name], I want to work at Acme AI.",
            "Hello, I love {{company}}'s product.",
            "Hi Priya, None is my experience.",
            "Hi ,\n\nI saw the open role.",
        ]
        for ph in placeholders:
            val_fail = validate_email_content(
                body=ph,
                subject="Intro",
                evidence_ledger=sample_compose_request.evidence_ledger,
            )
            assert val_fail.checks.no_placeholder_text == ValidationCheckStatus.fail
            assert val_fail.passed is False

    def test_claims_in_ledger_approved_skills(self, sample_compose_request):
        """Ledger with approved skill Python and FastAPI passes draft mentioning them."""
        approved_text = "I have built production services in Python and FastAPI. Best, Alex"
        val = validate_email_content(
            body=approved_text,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
        )
        assert val.checks.claims_in_ledger == ValidationCheckStatus.pass_

    def test_claims_in_ledger_unapproved_skill_fails(self, sample_compose_request):
        """Draft claiming Vue when Vue is not in approved claims or skills fails."""
        unapproved_text = "I am an expert frontend architect specializing in Vue.js applications."
        val = validate_email_content(
            body=unapproved_text,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
            jd_text="Backend Engineer Python PostgreSQL",
        )
        assert val.checks.claims_in_ledger == ValidationCheckStatus.fail
        assert val.passed is False
        assert any("vue" in u.text.lower() for u in val.unsupported_claims)

    def test_no_forbidden_terms_check(self, sample_compose_request):
        """Ledger with forbidden term PyTorch blocks draft containing PyTorch."""
        forbidden_text = "I build deep learning models with PyTorch in production. Best, Alex"
        val_fail = validate_email_content(
            body=forbidden_text,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
        )
        assert val_fail.checks.no_forbidden_terms == ValidationCheckStatus.fail
        assert val_fail.passed is False
        assert any("pytorch" in u.text.lower() for u in val_fail.unsupported_claims)

        clean_text = "I build backend services with Python in production. Best, Alex"
        val_pass = validate_email_content(
            body=clean_text,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
        )
        assert val_pass.checks.no_forbidden_terms == ValidationCheckStatus.pass_

    def test_no_fabricated_relationship_check(self, sample_compose_request):
        """Hallucinated referral blocked when origin is listing_text."""
        fabricated_text = "Hi Priya, John referred me to your team. Best, Alex"
        val_fail = validate_email_content(
            body=fabricated_text,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
            recipient_origin=RecipientOrigin.listing_text,
        )
        assert val_fail.checks.no_fabricated_relationship == ValidationCheckStatus.fail
        assert val_fail.passed is False

        # If origin is user_research and personalization note supports it, passes
        val_pass = validate_email_content(
            body=fabricated_text,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
            recipient_origin=RecipientOrigin.user_research,
            personalization_note="John referred me after our meetup",
        )
        assert val_pass.checks.no_fabricated_relationship == ValidationCheckStatus.pass_

    def test_link_density_check(self, sample_compose_request):
        body_with_url = "Check my work at https://github.com/alexchen for details."
        # Not allowed when include_portfolio_url=False
        val_fail = validate_email_content(
            body=body_with_url,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
            include_portfolio_url=False,
        )
        assert val_fail.checks.link_density == ValidationCheckStatus.fail

        # Allowed when include_portfolio_url=True
        val_pass = validate_email_content(
            body=body_with_url,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
            include_portfolio_url=True,
        )
        assert val_pass.checks.link_density == ValidationCheckStatus.pass_

        # 2 URLs fails even if include_portfolio_url=True
        multi_url = "Links: https://github.com/alexchen and https://alexchen.dev"
        val_multi = validate_email_content(
            body=multi_url,
            subject="Intro",
            evidence_ledger=sample_compose_request.evidence_ledger,
            include_portfolio_url=True,
        )
        assert val_multi.checks.link_density == ValidationCheckStatus.fail


# ---------------------------------------------------------------------------
# 2. Step 4.4 Guards Tests
# ---------------------------------------------------------------------------

class TestStep44Guards:
    """Unit tests for optout, dedupe, limits, and origin guards."""

    def test_optout_guard(self):
        add_optout("optout@example.com", reason="Unsubscribe")
        assert is_email_opted_out("optout@example.com") is True
        assert is_email_opted_out("clean@example.com") is False

        assert check_optout("optout@example.com") == Optout.blocked
        assert check_optout("clean@example.com") == Optout.clear

    def test_deduplication_30_day_window(self):
        email = "candidate_target@example.com"
        # Seed draft
        save_draft(
            draft_id="drf_test_dedupe_1",
            job_id="job_0123456789abcdef",
            run_id="run_1",
            recipient_email=email,
            recipient_name="Target",
            recipient_origin="listing_text",
            subject="Intro",
            body="Body",
            word_count=10,
            generation_mode="template",
            validation={"passed": True, "checks": {}},
        )

        # Record attempt 5 days ago (within 30-day window)
        record_attempt(
            attempt_id="att_dedupe_recent",
            draft_id="drf_test_dedupe_1",
            status="sent",
            dry_run=False,
            timestamp=(datetime.now(timezone.utc) - timedelta(days=5)).isoformat(),
        )
        assert check_duplicate(email, window_days=30) == Duplicate.duplicate

        # For another email with attempt 35 days ago (outside 30-day window)
        old_email = "old_target@example.com"
        save_draft(
            draft_id="drf_test_dedupe_2",
            job_id="job_0123456789abcdef",
            run_id="run_2",
            recipient_email=old_email,
            recipient_name="Target",
            recipient_origin="listing_text",
            subject="Intro",
            body="Body",
            word_count=10,
            generation_mode="template",
            validation={"passed": True, "checks": {}},
        )
        record_attempt(
            attempt_id="att_dedupe_old",
            draft_id="drf_test_dedupe_2",
            status="sent",
            dry_run=False,
            timestamp=(datetime.now(timezone.utc) - timedelta(days=35)).isoformat(),
        )
        assert check_duplicate(old_email, window_days=30) == Duplicate.clear

    def test_send_limits_session_and_daily(self):
        session_rem, daily_rem = get_remaining_sends()
        assert session_rem == 5
        assert daily_rem == 10

        # Simulate 5 session sends
        for _ in range(5):
            record_session_send()

        session_rem, _ = get_remaining_sends()
        assert session_rem == 0

    def test_recipient_origin_schema_validation(self):
        # Valid origins pass
        r_valid = Recipient(
            name="Alice",
            email="alice@company.com",
            origin=RecipientOrigin.listing_text,
        )
        assert r_valid.origin == RecipientOrigin.listing_text

        # Invalid origin fails Pydantic validation
        with pytest.raises(ValidationError):
            Recipient(
                name="Alice",
                email="alice@company.com",
                origin="random_scraped_source",  # type: ignore
            )


# ---------------------------------------------------------------------------
# 3. Step 4.5 Deliverability Tests
# ---------------------------------------------------------------------------

class TestStep45Deliverability:
    """MIME headers, plain-text assertion, and sender alignment tests."""

    def test_smtp_mime_deliverability_headers(self):
        msg = _build_message(
            to="priya@example.com",
            subject="Engineering Inquiry",
            body="Hello Priya,\n\nI am writing to connect.\n\nBest, Alex",
            sender_name="Alex Candidate",
            sender_email="alex@sender.com",
        )
        assert msg["Reply-To"] == "alex@sender.com"
        assert msg["List-Unsubscribe"] == "<mailto:alex@sender.com?subject=unsubscribe>"
        assert msg["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click"
        assert msg["X-Mailer"] == "The Closer / Job-Search-Copilot"
        assert msg.get_content_type() == "text/plain"
        assert msg.get_content_charset() == "utf-8"

    def test_gmail_raw_mime_deliverability_headers(self):
        raw = _build_raw_message(
            to="priya@example.com",
            subject="Engineering Inquiry",
            body="Hello Priya,\n\nI am writing to connect.\n\nBest, Alex",
            sender_name="Alex Candidate",
            sender_email="alex@sender.com",
        )
        parsed = BytesParser(policy=policy.default).parsebytes(base64.urlsafe_b64decode(raw))
        assert parsed["Reply-To"] == "alex@sender.com"
        assert parsed["List-Unsubscribe"] == "<mailto:alex@sender.com?subject=unsubscribe>"
        assert parsed["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click"
        assert parsed["X-Mailer"] == "The Closer / Job-Search-Copilot"
        assert parsed.get_content_type() == "text/plain"

    def test_verify_sender_alignment_mismatch(self, monkeypatch):
        monkeypatch.setattr(settings, "SMTP_USER", "configured@company.com")
        alignment = verify_sender_alignment(sender_email="configured@company.com", provider="smtp")
        assert alignment.aligned is True

        alignment_mismatch = verify_sender_alignment(sender_email="mismatch@other.com", provider="smtp")
        assert alignment_mismatch.aligned is False


# ---------------------------------------------------------------------------
# 4. Step 4.6 Dispatch Integration Tests
# ---------------------------------------------------------------------------

class TestStep46Dispatch:
    """Dispatch tests: dry-run, idempotency, user approval, provider error mapping."""

    @pytest.fixture
    def created_draft_id(self, sample_compose_request) -> str:
        client = TestClient(app)
        res = client.post(
            "/v1/emails/compose",
            headers=TEST_AUTH_HEADERS,
            json=sample_compose_request.model_dump(mode="json"),
        )
        assert res.status_code == 200
        return res.json()["draft_id"]

    def test_dispatch_dry_run_simulation_opens_no_socket(self, created_draft_id, monkeypatch):
        """dry_run=true returns simulated result and never touches smtplib network socket."""
        monkeypatch.setattr(settings, "DRY_RUN", True)

        with patch("smtplib.SMTP", side_effect=AssertionError("Socket should not be opened")):
            client = TestClient(app)
            payload = {
                "action": "send",
                "final_subject": "Backend Engineer at Acme AI",
                "final_body": "Hi Priya,\n\nI saw the Backend Engineer role and wanted to reach out.\n\nBest,\nAlex",
                "user_approved": True,
            }
            res = client.post(
                f"/v1/emails/{created_draft_id}/dispatch",
                headers=TEST_AUTH_HEADERS,
                json=payload,
            )
            assert res.status_code == 200
            data = res.json()
            assert data["status"] == "dry_run"
            assert data["dry_run"] is True

    def test_dispatch_idempotency(self, created_draft_id):
        """Same idempotency_key returns identical attempt without duplicate send."""
        client = TestClient(app)
        payload = {
            "idempotency_key": "idemp_test_key_999",
            "action": "send",
            "final_subject": "Backend Engineer at Acme AI",
            "final_body": "Hi Priya,\n\nI saw the Backend Engineer role and wanted to reach out.\n\nBest,\nAlex",
            "user_approved": True,
        }
        res1 = client.post(
            f"/v1/emails/{created_draft_id}/dispatch",
            headers=TEST_AUTH_HEADERS,
            json=payload,
        )
        assert res1.status_code == 200
        data1 = res1.json()

        res2 = client.post(
            f"/v1/emails/{created_draft_id}/dispatch",
            headers=TEST_AUTH_HEADERS,
            json=payload,
        )
        assert res2.status_code == 200
        data2 = res2.json()

        assert data1 == data2

    def test_dispatch_user_approved_guard(self, created_draft_id):
        """Dispatch with user_approved=false returns 400 Bad Request."""
        client = TestClient(app)
        payload = {
            "action": "send",
            "final_subject": "Backend Engineer at Acme AI",
            "final_body": "Hi Priya,\n\nI saw the Backend Engineer role and wanted to reach out.\n\nBest,\nAlex",
            "user_approved": False,
        }
        res = client.post(
            f"/v1/emails/{created_draft_id}/dispatch",
            headers=TEST_AUTH_HEADERS,
            json=payload,
        )
        assert res.status_code == 400
        assert res.json()["detail"]["code"] == "user_approval_required"

    def test_dispatch_provider_error_mapping(self, created_draft_id, monkeypatch):
        """Provider exception maps to coded error and records failed attempt without unhandled 500."""
        monkeypatch.setattr(settings, "DRY_RUN", False)
        monkeypatch.setattr(settings, "SEND_METHOD", "smtp")
        monkeypatch.setattr(settings, "SMTP_PASSWORD", "testpass")

        # Simulate SMTPAuthenticationError
        with patch("src.closer.delivery.smtp.smtplib.SMTP") as mock_smtp:
            mock_smtp.side_effect = smtplib.SMTPAuthenticationError(535, b"5.7.8 Authentication credentials invalid")
            client = TestClient(app)
            payload = {
                "action": "send",
                "final_subject": "Backend Engineer at Acme AI",
                "final_body": "Hi Priya,\n\nI saw the Backend Engineer role and wanted to reach out.\n\nBest,\nAlex",
                "user_approved": True,
            }
            res = client.post(
                f"/v1/emails/{created_draft_id}/dispatch",
                headers=TEST_AUTH_HEADERS,
                json=payload,
            )
            assert res.status_code == 200
            data = res.json()
            assert data["status"] == "failed"
            assert data["error"]["code"] == "auth_error"
            assert "Authentication credentials invalid" in data["error"]["message"]


# ---------------------------------------------------------------------------
# 5. Step 4.7 End-to-End API Integration Tests
# ---------------------------------------------------------------------------

class TestStep47EndToEndAPI:
    """Full API lifecycle: compose -> retrieve -> dispatch -> export -> status."""

    def test_full_lifecycle(self, sample_compose_request):
        client = TestClient(app)

        # 1. Compose Draft
        compose_res = client.post(
            "/v1/emails/compose",
            headers=TEST_AUTH_HEADERS,
            json=sample_compose_request.model_dump(mode="json"),
        )
        assert compose_res.status_code == 200
        draft = compose_res.json()
        draft_id = draft["draft_id"]
        assert draft_id.startswith("drf_")
        assert draft["validation"]["passed"] is True
        assert draft["guards"]["optout"] == "clear"

        # 2. Get Draft
        get_res = client.get(f"/v1/emails/{draft_id}", headers=TEST_AUTH_HEADERS)
        assert get_res.status_code == 200
        assert get_res.json()["draft_id"] == draft_id

        # 3. Dispatch (dry_run)
        dispatch_payload = {
            "idempotency_key": f"idemp_{draft_id}",
            "action": "send",
            "final_subject": draft["subject"],
            "final_body": draft["body"],
            "user_approved": True,
        }
        dispatch_res = client.post(
            f"/v1/emails/{draft_id}/dispatch",
            headers=TEST_AUTH_HEADERS,
            json=dispatch_payload,
        )
        assert dispatch_res.status_code == 200
        result = dispatch_res.json()
        assert result["status"] == "dry_run"

        # 4. Export CSV Logs
        export_res = client.get("/v1/logs/export", headers=TEST_AUTH_HEADERS)
        assert export_res.status_code == 200
        csv_text = export_res.text
        assert "attempt_id" in csv_text
        assert "draft_id" in csv_text
        assert "status" in csv_text
        assert draft_id in csv_text

        # 5. Service Status
        status_res = client.get("/v1/status", headers=TEST_AUTH_HEADERS)
        assert status_res.status_code == 200
        status_data = status_res.json()
        assert status_data["service"] == "outreach"
        assert status_data["dry_run"] is True

    def test_optout_api_flow(self, sample_compose_request):
        client = TestClient(app)
        target_email = "optout_target@acmeai.com"
        sample_compose_request.recipient.email = target_email

        # 1. Add Opt-out
        opt_res = client.post(
            "/v1/optouts",
            headers=TEST_AUTH_HEADERS,
            json={"email": target_email, "reason": "No unsolicited mail"},
        )
        assert opt_res.status_code == 200
        assert opt_res.json()["status"] == "opted_out"

        # 2. List Opt-outs
        list_res = client.get("/v1/optouts", headers=TEST_AUTH_HEADERS)
        assert list_res.status_code == 200
        optouts = list_res.json()
        assert any(o["email"] == target_email for o in optouts)

        # 3. Compose attempt to opted-out recipient raises 403
        blocked_compose = client.post(
            "/v1/emails/compose",
            headers=TEST_AUTH_HEADERS,
            json=sample_compose_request.model_dump(mode="json"),
        )
        assert blocked_compose.status_code == 403
        assert blocked_compose.json()["detail"]["code"] == "recipient_opted_out"


class TestOutreachServiceAuth:
    """Verify fail-closed SERVICE_TOKEN auth on Outreach /v1/* and /api/* routes while keeping /healthz open."""

    def test_missing_or_invalid_token_returns_401(self, sample_compose_request):
        client = TestClient(app)
        compose_body = sample_compose_request.model_dump(mode="json")

        for method, path, kwargs in [
            ("post", "/v1/emails/compose", {"json": compose_body}),
            ("get", "/v1/emails/drf_123", {}),
            ("post", "/v1/emails/drf_123/dispatch", {"json": {"action": "draft", "user_approved": True}}),
            ("post", "/v1/optouts", {"json": {"email": "a@b.com"}}),
            ("get", "/v1/optouts", {}),
            ("get", "/v1/logs/export", {}),
            ("get", "/v1/status", {}),
            ("get", "/api/status", {}),
        ]:
            # Missing header
            res_missing = getattr(client, method)(path, **kwargs)
            assert res_missing.status_code == 401, f"{method.upper()} {path} should require auth"

            # Wrong bearer token
            res_bad = getattr(client, method)(
                path, headers={"Authorization": "Bearer wrong_secret_token"}, **kwargs
            )
            assert res_bad.status_code == 401, f"{method.upper()} {path} should reject invalid token"

        # /healthz remains unauthenticated
        assert client.get("/healthz").status_code == 200

    def test_production_fails_closed_without_service_token(self, monkeypatch):
        client = TestClient(app)
        monkeypatch.setenv("ENV", "production")
        monkeypatch.delenv("SERVICE_TOKEN", raising=False)
        res = client.get("/v1/status", headers={"Authorization": "Bearer dev_service_token"})
        assert res.status_code == 401

        monkeypatch.setenv("SERVICE_TOKEN", "dev_service_token")
        res_placeholder = client.get("/v1/status", headers={"Authorization": "Bearer dev_service_token"})
        assert res_placeholder.status_code == 401


class TestCsvFormulaInjection:
    """Verify CSV log export neutralizes spreadsheet formula triggers."""

    def test_export_attempts_csv_prefixes_formula_triggers(self, sample_compose_request):
        from src.closer.storage.db import _sanitize_csv_cell, export_attempts_csv

        for payload in ("=cmd|' /C calc'!A0", "+SUM(A1:A2)", "-1+1", "@SUM(1+1)", "\t=1", "\r=1"):
            assert _sanitize_csv_cell(payload) == f"'{payload}"
        assert _sanitize_csv_cell("2026-12-10T10:00:00Z") == "2026-12-10T10:00:00Z"

        client = TestClient(app)
        sample_compose_request.recipient.name = "=cmd|' /C calc'!A0"
        compose_res = client.post(
            "/v1/emails/compose",
            headers=TEST_AUTH_HEADERS,
            json=sample_compose_request.model_dump(mode="json"),
        )
        assert compose_res.status_code == 200
        draft_id = compose_res.json()["draft_id"]

        dispatch_res = client.post(
            f"/v1/emails/{draft_id}/dispatch",
            headers=TEST_AUTH_HEADERS,
            json={
                "action": "send",
                "final_subject": "Safe subject",
                "final_body": "Hi there,\n\nQuick question about Python work?\n\nBest,\nAlex",
                "user_approved": True,
            },
        )
        assert dispatch_res.status_code == 200

        export_res = client.get("/v1/logs/export", headers=TEST_AUTH_HEADERS)
        assert export_res.status_code == 200
        rows = list(csv.reader(io.StringIO(export_res.text)))
        assert len(rows) >= 2
        row = rows[1]
        assert row[4].startswith("'=cmd")
        assert not row[0].startswith("'")

        csv_direct = export_attempts_csv()
        assert "'=cmd" in csv_direct


class TestWave3OutreachSafety:
    """Verify pending-claim dedupe, one_send_per_draft SQLite index, integrity error propagation, and live limit enforcement."""

    def test_sqlite_has_one_send_per_draft_index_and_blocks_duplicate_claim(self, sample_compose_request, monkeypatch):
        from src.closer.storage.db import (
            DuplicateSendError,
            _resolve_sqlite_path,
            claim_pending_attempt,
            has_recent_attempt,
            record_attempt,
        )

        # Verify inline/initialized SQLite schema creates one_send_per_draft index
        db_path = _resolve_sqlite_path(os.environ.get("DATABASE_URL", ""))
        conn = sqlite3.connect(db_path)
        idx_names = {
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='index';").fetchall()
        }
        conn.close()
        assert "one_send_per_draft" in idx_names

        # Live claim 'pending' before provider send prevents duplicate live sends for the same draft
        client = TestClient(app)
        compose_res = client.post(
            "/v1/emails/compose",
            headers=TEST_AUTH_HEADERS,
            json=sample_compose_request.model_dump(mode="json"),
        )
        assert compose_res.status_code == 200
        draft_id = compose_res.json()["draft_id"]

        monkeypatch.setattr(settings, "DRY_RUN", False)
        monkeypatch.setattr(settings, "SEND_METHOD", "smtp")
        monkeypatch.setattr(settings, "SMTP_PASSWORD", "testpass")

        # Claim attempt 1 as pending -> attempt 2 must be blocked before calling provider
        outcome, _ = claim_pending_attempt(attempt_id="att_claim_1", draft_id=draft_id, dry_run=False)
        assert outcome == "claimed"
        with pytest.raises(DuplicateSendError):
            claim_pending_attempt(attempt_id="att_claim_2", draft_id=draft_id, dry_run=False)

        # Dispatch endpoint rejects second attempt with 409 without invoking SMTP
        with patch("src.closer.delivery.smtp.smtplib.SMTP", side_effect=AssertionError("Provider should not be called")):
            # Clear recipient duplicate window briefly so draft-level claim is what blocks it
            with patch("src.closer.api.check_duplicate", return_value=Duplicate.clear):
                dup_res = client.post(
                    f"/v1/emails/{draft_id}/dispatch",
                    headers=TEST_AUTH_HEADERS,
                    json={
                        "action": "send",
                        "final_subject": "Safe subject",
                        "final_body": "Hi there,\n\nQuick question about Python work?\n\nBest,\nAlex",
                        "user_approved": True,
                        "dry_run": False,
                    },
                )
        assert dup_res.status_code == 409
        assert dup_res.json()["detail"]["code"] == "duplicate_send_blocked"

        # Recording a second 'sent' row directly raises sqlite3.IntegrityError (never bypassed)
        record_attempt(attempt_id="att_sent_1", draft_id="drf_unique_test", status="sent", dry_run=False)
        with pytest.raises(sqlite3.IntegrityError):
            record_attempt(attempt_id="att_sent_2", draft_id="drf_unique_test", status="sent", dry_run=False)

        assert has_recent_attempt(sample_compose_request.recipient.email) is True

    def test_live_rate_limit_enforced_when_is_dry_run_overridden(self, sample_compose_request, monkeypatch):
        """When settings.DRY_RUN=True but request sets dry_run=false with ALLOW_LIVE_DISPATCH=true, caps must still apply."""
        client = TestClient(app)
        compose_res = client.post(
            "/v1/emails/compose",
            headers=TEST_AUTH_HEADERS,
            json=sample_compose_request.model_dump(mode="json"),
        )
        assert compose_res.status_code == 200
        draft_id = compose_res.json()["draft_id"]

        monkeypatch.setattr(settings, "DRY_RUN", True)
        monkeypatch.setenv("ALLOW_LIVE_DISPATCH", "true")
        monkeypatch.setattr("src.closer.guards.limits._SESSION_SENDS", settings.MAX_SENDS_PER_SESSION)

        with patch("src.closer.delivery.smtp.smtplib.SMTP", side_effect=AssertionError("Should skip on limit")):
            res = client.post(
                f"/v1/emails/{draft_id}/dispatch",
                headers=TEST_AUTH_HEADERS,
                json={
                    "action": "send",
                    "final_subject": "Safe subject",
                    "final_body": "Hi there,\n\nQuick question about Python work?\n\nBest,\nAlex",
                    "user_approved": True,
                    "dry_run": False,
                },
            )
        assert res.status_code == 200
        assert res.json()["status"] == "skipped_limit"


def test_sqlite_outreach_attempts_indexes_exist(tmp_path):
    """PERF-01: SQLite schema ensures indexes on outreach_attempts(status, timestamp) and outreach_attempts(draft_id)."""
    from src.closer.storage import db as db_mod

    db_file = tmp_path / "outreach_idx.db"
    conn = db_mod._get_sqlite_connection(str(db_file))
    try:
        rows = conn.execute("PRAGMA index_list('outreach_attempts')").fetchall()
        index_cols = {}
        for row in rows:
            idx_name = row["name"] if hasattr(row, "keys") else row[1]
            info = conn.execute(f"PRAGMA index_info('{idx_name}')").fetchall()
            cols = tuple(c["name"] if hasattr(c, "keys") else c[2] for c in info)
            index_cols[idx_name] = cols

        assert ("draft_id",) in index_cols.values()
        assert ("status", "timestamp") in index_cols.values()
    finally:
        conn.close()


def test_outreach_status_exposes_allow_live_dispatch(monkeypatch):
    """#12: GET /v1/status reports allow_live_dispatch reflecting ALLOW_LIVE_DISPATCH."""
    from fastapi.testclient import TestClient
    from src.closer.api import app

    client = TestClient(app)

    monkeypatch.delenv("ALLOW_LIVE_DISPATCH", raising=False)
    res_false = client.get("/v1/status", headers=TEST_AUTH_HEADERS)
    assert res_false.status_code == 200
    assert res_false.json()["allow_live_dispatch"] is False

    monkeypatch.setenv("ALLOW_LIVE_DISPATCH", "true")
    res_true = client.get("/v1/status", headers=TEST_AUTH_HEADERS)
    assert res_true.status_code == 200
    assert res_true.json()["allow_live_dispatch"] is True


def test_drafted_does_not_block_send_and_zero_cap_killswitch(sample_compose_request, monkeypatch):
    """Saved drafts must not trigger 30-day duplicate block; MAX_SENDS_PER_DAY=0 must enforce 0 remaining."""
    from src.closer.storage.db import has_recent_attempt, record_attempt, save_draft

    email = "draft_then_send@example.com"
    save_draft(
        draft_id="drf_draft_then_send",
        job_id="job_0123456789abcdef",
        run_id="run_dts_1",
        recipient_email=email,
        recipient_name="Founder",
        recipient_origin="listing_text",
        subject="Intro",
        body="Body",
        word_count=10,
        generation_mode="template",
        validation={"passed": True, "checks": {}},
    )
    record_attempt(
        attempt_id="att_draft_only",
        draft_id="drf_draft_then_send",
        status="drafted",
        dry_run=False,
    )
    assert has_recent_attempt(email) is False

    monkeypatch.setattr(settings, "MAX_SENDS_PER_DAY", 0)
    monkeypatch.setattr(settings, "MAX_SENDS_PER_SESSION", 0)
    session_rem, daily_rem = get_remaining_sends()
    assert session_rem == 0
    assert daily_rem == 0


def test_sqlite_auto_migrates_legacy_attempts_pending_and_returns_structured_500(tmp_path, monkeypatch):
    """Legacy SQLite outreach_attempts without 'pending' auto-migrates cleanly, and unexpected errors return JSON ErrorEnvelope."""
    import sqlite3
    from fastapi.testclient import TestClient
    from src.closer.api import app
    from src.closer.storage import db as storage_db

    legacy_db = tmp_path / "legacy_outreach.db"
    raw = sqlite3.connect(legacy_db)
    raw.executescript("""
        CREATE TABLE outreach_drafts (
            draft_id TEXT PRIMARY KEY,
            job_id TEXT NOT NULL,
            run_id TEXT NOT NULL,
            recipient_email TEXT NOT NULL,
            recipient_name TEXT,
            recipient_origin TEXT NOT NULL,
            subject TEXT NOT NULL,
            body TEXT NOT NULL,
            word_count INTEGER NOT NULL DEFAULT 0,
            generation_mode TEXT NOT NULL DEFAULT 'llm',
            fallback_used BOOLEAN NOT NULL DEFAULT 0,
            validation TEXT NOT NULL,
            guards TEXT,
            generation_count INTEGER NOT NULL DEFAULT 1,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE outreach_attempts (
            attempt_id TEXT PRIMARY KEY,
            draft_id TEXT NOT NULL REFERENCES outreach_drafts(draft_id) ON DELETE CASCADE,
            status TEXT NOT NULL CHECK (status IN ('dry_run', 'drafted', 'sent', 'skipped', 'failed', 'opted_out', 'skipped_duplicate', 'skipped_limit')),
            provider TEXT,
            provider_message_id TEXT,
            provider_draft_id TEXT,
            dry_run BOOLEAN NOT NULL DEFAULT 1,
            sender_alignment TEXT,
            error TEXT,
            idempotency_key TEXT,
            timestamp TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO outreach_drafts (draft_id, job_id, run_id, recipient_email, recipient_origin, subject, body, validation)
        VALUES ('drf_legacy_1', 'job_leg_1', 'run_leg_1', 'founder@acme.test', 'user_provided', 'Subj', 'Body', '{"passed":true}');
    """)
    raw.commit()
    raw.close()

    monkeypatch.setenv("SQLITE_DB_PATH", str(legacy_db))
    monkeypatch.setenv("DATABASE_URL", "postgresql://user:pass@localhost:5432/nonexistent_db")
    storage_db._MIGRATED_SQLITE_PATHS.clear()

    # Auto-migration enables 'pending' claim without raising CHECK sqlite3.IntegrityError
    sconn = storage_db._get_sqlite_connection(str(legacy_db))
    sconn.close()
    outcome, _ = storage_db._claim_pending_sqlite(
        db_url=str(legacy_db),
        attempt_id="att_pending_leg_1",
        draft_id="drf_legacy_1",
        provider="smtp",
        dry_run=False,
        alignment_json=None,
        idempotency_key="leg_key_1",
        ts="2026-12-12T00:00:00+00:00",
    )
    assert outcome == "claimed"

    # Unhandled backend errors emit structured JSON ErrorEnvelope instead of bare plain text
    client = TestClient(app, raise_server_exceptions=False)
    monkeypatch.setattr("src.closer.api.get_draft", lambda _id: (_ for _ in ()).throw(RuntimeError("boom diag")))
    res = client.post(
        "/v1/emails/drf_legacy_1/dispatch",
        headers=TEST_AUTH_HEADERS,
        json={"action": "send", "final_subject": "S", "final_body": "B", "user_approved": True, "dry_run": False},
    )
    assert res.status_code == 500
    body = res.json()
    assert body["error"]["code"] == "internal_error"
    assert "boom diag" in body["error"]["message"]


def test_outreach_worker_imports_and_processes_pending():
    """Verify services/outreach/src/closer/worker.py imports cleanly with fixed guards import."""
    import src.closer.worker as worker_mod
    worker_mod._process_pending()


