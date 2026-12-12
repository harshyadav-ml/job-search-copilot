"""
Contract validation tests for Pydantic models.
Validates the canonical payloads from architecture.md Section 6.
"""

import pytest
from packages.contracts.pydantic.models import (
    Job,
    SearchRequest,
    SearchResult,
    CandidateProfile,
    MatchRequest,
    MatchResult,
    TailorRunRequest,
    TailoringRun,
    DecisionsRequest,
    DecisionsResponse,
    ComposeRequest,
    Draft,
    DispatchRequest,
    DispatchResult,
    AuditEvent,
)


def test_job_payload_contract():
    payload = {
        "job_id": "job_a1b2c3d4e5f60718",
        "search_id": "srch_01JB8Q2X7K",
        "title": "Machine Learning Intern",
        "company": "Acme AI",
        "location": "Bangalore",
        "description": "Plain-text JD, HTML stripped, bullet glyphs normalized...",
        "description_html_removed": True,
        "salary": "Not specified",
        "url": "https://www.naukri.com/job-listings-machine-learning-intern-acme-ai-bangalore-0-to-1-years-123456",
        "apply_url": "https://acmeai.com/careers/ml-intern",
        "posted_date": "2026-10-22",
        "job_type": "internship",
        "tags": ["python", "pytorch", "nlp"],
        "source": "naukri",
        "also_found_on": ["wellfound"],
        "scraped_at": "2026-10-26T05:45:12Z",
        "listing_contacts": [
            {"kind": "email", "value": "careers@acmeai.com", "origin": "listing_text"}
        ],
    }
    job = Job.model_validate(payload)
    assert job.job_id == "job_a1b2c3d4e5f60718"
    assert job.title == "Machine Learning Intern"
    assert len(job.listing_contacts) == 1
    assert job.listing_contacts[0].value == "careers@acmeai.com"


def test_search_request_and_result_contract():
    req_payload = {
        "schema_version": "1.0",
        "request_id": "req_01JB8Q2X0A",
        "query": "find machine learning intern roles in bangalore",
        "sources": ["naukri", "remoteok", "wellfound"],
        "limit_per_source": 25,
        "max_age_days": 14,
    }
    req = SearchRequest.model_validate(req_payload)
    assert req.query == "find machine learning intern roles in bangalore"
    assert len(req.sources) == 3

    res_payload = {
        "search_id": "srch_01JB8Q2X7K",
        "status": "completed",
        "source_status": {
            "naukri": {"status": "ok", "count": 21, "error": None},
            "remoteok": {"status": "ok", "count": 9, "error": None},
            "wellfound": {"status": "degraded", "count": 0, "error": "firecrawl_quota_exceeded"},
        },
        "jobs": [],
        "attribution": [
            {"source": "remoteok", "text": "Jobs via Remote OK", "url": "https://remoteok.com"}
        ],
        "export_csv": "data/jobs_20261026.csv",
    }
    res = SearchResult.model_validate(res_payload)
    assert res.status.value == "completed"
    assert res.source_status["naukri"].count == 21


def test_candidate_profile_contract():
    payload = {
        "profile_id": "prof_ck9x2a",
        "candidate": {
            "name": "Alex Chen",
            "email": "alex@gmail.com",
            "portfolio_url": "https://github.com/alexchen",
            "linkedin_url": None,
        },
        "resume_raw": "ALEX CHEN\nPython developer...",
        "resume_format": "text",
        "target_roles": ["machine learning intern", "backend intern"],
        "target_locations": ["bangalore", "remote"],
    }
    profile = CandidateProfile.model_validate(payload)
    assert profile.profile_id == "prof_ck9x2a"
    assert profile.candidate.name == "Alex Chen"


def test_match_contracts():
    req_payload = {
        "schema_version": "1.0",
        "profile_id": "prof_ck9x2a",
        "jobs": [
            {
                "job_id": "job_a1b2c3d4e5f60718",
                "title": "Machine Learning Intern",
                "company": "Acme AI",
                "description": "...",
            }
        ],
    }
    req = MatchRequest.model_validate(req_payload)
    assert len(req.jobs) == 1

    res_payload = {
        "results": [
            {
                "job_id": "job_a1b2c3d4e5f60718",
                "match_score": 71,
                "score_range": [61, 81],
                "top_matches": ["python", "nlp"],
                "top_gaps": ["pytorch"],
                "explanation": "Strong Python and NLP overlap; PyTorch not evidenced in resume.",
            }
        ],
        "failed": [{"job_id": "job_77aa10c2be9d4455", "error": "llm_rate_limited"}],
    }
    res = MatchResult.model_validate(res_payload)
    assert len(res.results) == 1
    assert res.results[0].match_score == 71


def test_tailor_run_contracts():
    req_payload = {
        "schema_version": "1.0",
        "idempotency_key": "job_a1b2c3d4e5f60718:tailor:1",
        "profile_id": "prof_ck9x2a",
        "job": {
            "job_id": "job_a1b2c3d4e5f60718",
            "title": "Machine Learning Intern",
            "company": "Acme AI",
            "description": "Plain-text JD...",
        },
    }
    req = TailorRunRequest.model_validate(req_payload)
    assert req.job.job_id == "job_a1b2c3d4e5f60718"

    run_payload = {
        "run_id": "run_ck9y1b",
        "job_id": "job_a1b2c3d4e5f60718",
        "profile_id": "prof_ck9x2a",
        "status": "success",
        "steps": {
            "parse_resume": "cached",
            "parse_jd": "ok",
            "score_original": "ok",
            "rewrite_bullets": "ok",
            "gap_analysis": "ok",
            "score_tailored": "ok",
        },
        "gaps": [
            {
                "name": "PyTorch",
                "importance": "high",
                "jdEvidence": "Required: hands-on PyTorch experience",
                "resumeEvidence": "",
                "suggestedAction": "Add only if you have used it",
                "canSafelyAdd": False,
            }
        ],
        "artifacts": {
            "tailored_pdf_url": None,
            "comparison_pdf_url": None,
        },
    }
    run = TailoringRun.model_validate(run_payload)
    assert run.status.value == "success"
    assert run.gaps[0].canSafelyAdd is False


def test_decisions_and_ledger_contract():
    req_payload = {
        "schema_version": "1.0",
        "decisions": [
            {"bullet_id": "b_0001", "action": "accept"},
            {"bullet_id": "b_0002", "action": "edit", "final_text": "Edited text"},
        ],
        "acknowledged_risk_flags": ["verify-nlp-framing"],
        "acknowledged_at": "2026-10-26T06:10:44Z",
    }
    req = DecisionsRequest.model_validate(req_payload)
    assert len(req.decisions) == 2

    res_payload = {
        "run_id": "run_ck9y1b",
        "job_id": "job_a1b2c3d4e5f60718",
        "review_status": "complete",
        "evidence_ledger": {
            "ledger_version": "1.0",
            "candidate_name": "Alex Chen",
            "approved_claims": [
                {
                    "claim_id": "c_01",
                    "text": "Built automation pipelines",
                    "source": "bullet:b_0001",
                    "skills": ["Python", "automation"],
                    "origin": "resume_accepted",
                }
            ],
            "approved_skills": ["Python", "NLP", "automation", "Docker"],
            "forbidden_claims": [{"term": "PyTorch", "reason": "gap_cannot_safely_add"}],
            "match_summary": {
                "tailored_score": 74,
                "top_matches": ["Python", "NLP"],
                "top_gaps": ["PyTorch"],
            },
        },
        "artifacts": {
            "tailored_pdf_url": "/v1/tailor-runs/run_ck9y1b/files/tailored.pdf",
            "comparison_pdf_url": "/v1/tailor-runs/run_ck9y1b/files/comparison.pdf",
        },
    }
    res = DecisionsResponse.model_validate(res_payload)
    assert res.review_status.value == "complete"
    assert res.evidence_ledger.candidate_name == "Alex Chen"


def test_compose_and_dispatch_contracts():
    compose_payload = {
        "schema_version": "1.0",
        "idempotency_key": "job_a1b2c3d4e5f60718:compose:1",
        "job": {
            "job_id": "job_a1b2c3d4e5f60718",
            "title": "Machine Learning Intern",
            "company": "Acme AI",
            "url": "https://acmeai.com/careers/ml-intern",
            "description_excerpt": "Acme AI...",
        },
        "recipient": {
            "email": "careers@acmeai.com",
            "name": None,
            "origin": "listing_text",
        },
        "sender": {
            "name": "Alex Chen",
            "email": "alex@gmail.com",
            "portfolio_url": "https://github.com/alexchen",
        },
        "evidence_ledger": {
            "ledger_version": "1.0",
            "candidate_name": "Alex Chen",
            "approved_claims": [],
            "approved_skills": ["Python"],
            "forbidden_claims": [],
            "match_summary": {
                "tailored_score": 80,
                "top_matches": ["Python"],
                "top_gaps": [],
            },
        },
        "personalization_note": "Acme AI note",
        "options": {
            "mode": "llm",
            "include_portfolio_url": False,
            "max_words": 150,
        },
    }
    comp = ComposeRequest.model_validate(compose_payload)
    assert comp.recipient.origin.value == "listing_text"

    draft_payload = {
        "draft_id": "drf_ck9z3c",
        "job_id": "job_a1b2c3d4e5f60718",
        "subject": "Intro",
        "body": "Hi there...",
        "word_count": 96,
        "generation_mode": "llm",
        "fallback_used": False,
        "validation": {
            "passed": True,
            "checks": {
                "word_limit": "pass",
                "single_cta": "pass",
                "no_placeholder_text": "pass",
                "claims_in_ledger": "pass",
                "no_forbidden_terms": "pass",
                "no_fabricated_relationship": "pass",
                "link_density": "pass",
            },
            "unsupported_claims": [],
        },
        "guards": {
            "optout": "clear",
            "duplicate": "clear",
            "session_sends_remaining": 4,
            "daily_sends_remaining": 9,
            "dry_run": True,
        },
    }
    draft = Draft.model_validate(draft_payload)
    assert draft.validation.passed is True

    disp_req = {
        "schema_version": "1.0",
        "idempotency_key": "drf_ck9z3c:dispatch:1",
        "action": "draft",
        "final_subject": "Intro",
        "final_body": "Hi...",
        "user_approved": True,
        "approved_at": "2026-10-26T06:20:03Z",
    }
    disp = DispatchRequest.model_validate(disp_req)
    assert disp.user_approved is True

    disp_res = {
        "draft_id": "drf_ck9z3c",
        "job_id": "job_a1b2c3d4e5f60718",
        "status": "drafted",
        "provider": "gmail_api",
        "provider_message_id": None,
        "provider_draft_id": "r-8472910475",
        "dry_run": False,
        "sender_alignment": {
            "token_email": "alex@gmail.com",
            "from_email": "alex@gmail.com",
            "aligned": True,
        },
        "error": None,
        "timestamp": "2026-10-26T06:20:05Z",
    }
    res = DispatchResult.model_validate(disp_res)
    assert res.status.value == "drafted"

    disp_res_null_alignment = {
        **disp_res,
        "status": "skipped_duplicate",
        "provider": None,
        "provider_draft_id": None,
        "sender_alignment": None,
    }
    res_null = DispatchResult.model_validate(disp_res_null_alignment)
    assert res_null.sender_alignment is None


def test_audit_event_contract():
    event_payload = {
        "event_id": "01JB8R3M0Z123456",
        "ts": "2026-10-26T06:20:05Z",
        "job_id": "job_a1b2c3d4e5f60718",
        "profile_id": "prof_ck9x2a",
        "service": "outreach",
        "type": "email.drafted",
        "ref": {"run_id": "run_ck9y1b", "draft_id": "drf_ck9z3c"},
        "actor": "user",
        "payload": {"recipient_email": "careers@acmeai.com", "word_count": 96},
        "error": None,
    }
    event = AuditEvent.model_validate(event_payload)
    assert event.service.value == "outreach"
    assert event.type.value == "email.drafted"
