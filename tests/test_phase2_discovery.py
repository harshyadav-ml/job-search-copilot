"""
tests/test_phase2_discovery.py

Phase 2 Acceptance & Contract Test Suite: Discovery Service.

Acceptance Criteria:
1. Unit dedupe test verifies:
   - Two jobs with matching title/company/location merge.
   - also_found_on contains the second source.
   - Higher-quality payload wins.
   - Stable job_id matches across runs (consistent sha256 via mint_job_id).
2. Contacts unit test verifies:
   - Extracted emails match verbatim occurrences in listing text.
   - Generic / placeholder / noreply@ are dropped.
   - Listing with 0 emails produces empty list, does not fail.
3. Description normalization unit test verifies:
   - HTML tags stripped: <p>Hello <b>world</b></p> -> Hello world.
   - Bullet glyphs (•, ·, ⁃, etc.) -> - .
   - HTML entities decoded: &amp; -> &.
   - Whitespace and excessive blank lines collapsed.
4. RemoteOK scraper produces required attribution when returned via API.
5. Scraper error isolation test:
   - Killing / degrading one source marks it degraded or failed in response.
   - Remaining sources still return results.
   - Wellfound quota error maps to firecrawl_quota_exceeded.
6. FastAPI layer tests:
   - Rejects unauthenticated requests with 401 ErrorEnvelope.
   - Validates request body using generated Pydantic schema.
   - POST /v1/searches returns 202 with SearchResponse.
   - GET /v1/searches/{id} returns completed SearchResult or 404 ErrorEnvelope.
   - GET /v1/jobs/{job_id} returns Job with canonical schema or 404 ErrorEnvelope.
   - GET /healthz returns 200.
"""

import os
import sys
from typing import Any, Dict, List
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

# Ensure repo root and services/discovery are on sys.path
REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DISCOVERY_ROOT = os.path.join(REPO_ROOT, "services", "discovery")
for p in (REPO_ROOT, DISCOVERY_ROOT):
    if p not in sys.path:
        sys.path.insert(0, p)

from packages.contracts.pydantic.id import mint_job_id
from packages.contracts.pydantic.models import (
    ErrorEnvelope,
    Job as PydanticJob,
    JobType,
    SearchRequest,
    SearchResponse,
    SearchResult,
    Status,
    Status1,
    Status2,
)
from services.discovery.src.api import app, _ACTIVE_SEARCHES, _SEARCH_OUTCOMES
from services.discovery.src.models.job import Job
from services.discovery.src.pipeline import SearchOutcome, run_search
from services.discovery.src.processors.contacts import (
    clean_contact_candidate,
    extract_contacts_from_text,
    is_disallowed_contact,
)
from services.discovery.src.processors.data_normalizer import DataNormalizer
from services.discovery.src.processors.deduplicator import Deduplicator
from services.discovery.src.scrapers.wellfound_scraper import WellfoundScraper


# ============================================================================
# 1. Deduplication & Stable ID Tests
# ============================================================================

def test_deduplicator_merges_cross_platform_jobs_and_preserves_also_found_on():
    """Verify cross-source duplicate merge and also_found_on preservation."""
    deduplicator = Deduplicator()

    # Job 1: Lower quality (missing salary, shorter description) from wellfound
    job_wellfound = {
        "title": "Senior Backend Engineer",
        "company": "Acme Corp",
        "location": "Bangalore",
        "description": "Short summary",
        "salary": "Not specified",
        "url": "https://wellfound.com/jobs/123",
        "apply_url": None,
        "source": "wellfound",
        "scraped_at": "2026-10-25T10:00:00Z",
        "tags": ["python"],
        "listing_contacts": [],
    }

    # Job 2: Higher quality (has salary, detailed description, apply_url) from remoteok
    job_remoteok = {
        "title": "senior backend engineer",
        "company": "Acme Corp.",
        "location": "Bangalore",
        "description": "Comprehensive job description with full technical requirements.",
        "salary": "$120,000 - $140,000",
        "url": "https://remoteok.com/jobs/456",
        "apply_url": "https://acme.com/apply/456",
        "source": "remoteok",
        "scraped_at": "2026-10-25T11:00:00Z",
        "tags": ["python", "django", "aws"],
        "listing_contacts": [{"email": "lead@acme.com", "kind": "email"}],
    }

    unique_jobs = deduplicator.deduplicate_jobs([job_wellfound, job_remoteok])

    assert len(unique_jobs) == 1
    merged = unique_jobs[0]

    # Merged payload should keep highest-quality fields
    assert "Comprehensive job description" in merged["description"]
    assert merged["salary"] == "$120,000 - $140,000"
    assert merged["apply_url"] == "https://acme.com/apply/456"

    # Cross-source provenance
    assert "wellfound" in merged["also_found_on"] or "remoteok" in merged["also_found_on"]
    assert len(merged["also_found_on"]) >= 1

    # Tags merged
    assert "django" in merged["tags"]
    assert "python" in merged["tags"]

    # Contacts merged
    assert any(c["email"] == "lead@acme.com" for c in merged["listing_contacts"])


def test_deduplicator_mint_stable_job_id_matches_across_runs():
    """Verify that stable job_id matches deterministic mint_job_id across separate executions."""
    deduplicator = Deduplicator()

    job_data_run1 = [{
        "title": "Machine Learning Engineer",
        "company": "Anthropic AI",
        "location": "San Francisco, CA",
        "description": "Building next-generation models.",
        "url": "https://remoteok.com/jobs/ml-999",
        "source": "remoteok",
    }]

    job_data_run2 = [{
        "title": "Machine Learning Engineer",
        "company": "Anthropic AI",
        "location": "San Francisco, CA",
        "description": "Building next-generation models.",
        "url": "https://remoteok.com/jobs/ml-999",
        "source": "remoteok",
    }]

    result1 = deduplicator.deduplicate_jobs(job_data_run1)
    result2 = deduplicator.deduplicate_jobs(job_data_run2)

    assert result1[0]["job_id"] == result2[0]["job_id"]

    # Must match the canonical SDK mint_job_id function
    expected_id = mint_job_id(
        url="https://remoteok.com/jobs/ml-999",
        company="Anthropic AI",
        title="Machine Learning Engineer",
        source="remoteok",
        fallback={"company": "Anthropic AI", "title": "Machine Learning Engineer", "source": "remoteok"},
    )
    assert result1[0]["job_id"] == expected_id


# ============================================================================
# 2. Contacts Extraction Unit Tests
# ============================================================================

def test_contacts_extracted_emails_match_verbatim_occurrences():
    """Verify extracted emails match verbatim occurrences in listing text."""
    text = (
        "We are looking for a Senior Go Engineer. Please send your resume to "
        "careers@acme.tech or contact hiring-lead@startup.io directly."
    )
    contacts = extract_contacts_from_text(text)
    emails = [c["email"] for c in contacts]

    assert "careers@acme.tech" in emails
    assert "hiring-lead@startup.io" in emails
    for c in contacts:
        assert c["kind"] == "email"


def test_contacts_drops_generic_placeholder_and_noreply():
    """Verify generic/placeholder/noreply emails are dropped per contract rule."""
    disallowed = [
        "noreply@company.com",
        "no-reply@domain.org",
        "donotreply@mail.com",
        "test@example.com",
        "someone@yourcompany.com",
        "admin@placeholder.test",
        "hiring@invalid",
    ]
    for email in disallowed:
        assert is_disallowed_contact(email) is True

    text = (
        "Do NOT reply to noreply@acme.com or auto-reply@service.com. "
        "Instead, reach out to talent.partner@ventures.co."
    )
    contacts = extract_contacts_from_text(text)
    emails = [c["email"] for c in contacts]

    assert "talent.partner@ventures.co" in emails
    assert "noreply@acme.com" not in emails
    assert "auto-reply@service.com" not in emails


def test_contacts_zero_emails_produces_empty_list_and_does_not_fail():
    """Verify listing with 0 emails produces an empty list without error."""
    text = "This is a great engineering job with competitive salary. Apply via our portal."
    contacts = extract_contacts_from_text(text)
    assert contacts == []

    # None and empty strings should also safely produce empty lists
    assert extract_contacts_from_text("") == []
    assert extract_contacts_from_text(None) == []


# ============================================================================
# 3. Description Normalization Unit Tests
# ============================================================================

def test_description_normalization_strips_html_tags():
    """Verify <p>Hello <b>world</b></p> -> Hello world."""
    normalizer = DataNormalizer()
    raw_html = "<p>Hello <b>world</b> and <em>welcome</em> to the <a href='#'>team</a>!</p>"
    cleaned, _ = normalizer.clean_description(raw_html)

    assert "<p>" not in cleaned
    assert "<b>" not in cleaned
    assert "Hello world and welcome to the team!" in cleaned


def test_description_normalization_bullet_glyphs():
    """Verify bullet glyphs (•, ·, ⁃, etc.) -> '- '."""
    normalizer = DataNormalizer()
    raw_text = (
        "Key requirements:\n"
        "• 5+ years with Python\n"
        "· Experience with distributed systems\n"
        "⁃ Solid SQL and data modeling skills\n"
        "▪ Clear communication\n"
    )
    cleaned, _ = normalizer.clean_description(raw_text)

    assert "- 5+ years with Python" in cleaned
    assert "- Experience with distributed systems" in cleaned
    assert "- Solid SQL and data modeling skills" in cleaned
    assert "- Clear communication" in cleaned
    assert "•" not in cleaned
    assert "·" not in cleaned
    assert "⁃" not in cleaned
    assert "▪" not in cleaned


def test_description_normalization_decodes_html_entities():
    """Verify &amp; -> &, &lt; -> <, &gt; -> >."""
    normalizer = DataNormalizer()
    raw_text = "Proficiency in C&amp;C++ &gt; 3 years &lt;required&gt;, &quot;senior&quot; mindset."
    cleaned, _ = normalizer.clean_description(raw_text)

    assert "C&C++" in cleaned
    assert "> 3 years" in cleaned
    assert "<required>" in cleaned
    assert '"senior"' in cleaned
    assert "&amp;" not in cleaned


def test_description_normalization_collapses_whitespace_and_excessive_newlines():
    """Verify whitespace and consecutive blank lines (>2) collapsed to \\n\\n."""
    normalizer = DataNormalizer()
    raw_text = "Paragraph 1\n\n\n\n\n\nParagraph 2    with    wide   spaces."
    cleaned, _ = normalizer.clean_description(raw_text)

    assert "Paragraph 1\n\nParagraph 2 with wide spaces." == cleaned


# ============================================================================
# 4. RemoteOK Attribution & Model Validation
# ============================================================================

def test_remoteok_attribution_present_in_search_outcome():
    """Verify RemoteOK terms attribution is present in search response."""
    normalizer = DataNormalizer()
    deduplicator = Deduplicator()

    raw_jobs = [{
        "title": "Platform Engineer",
        "company": "CloudTech",
        "location": "Remote",
        "description": "Help us scale Kubernetes clusters.",
        "salary": "$150,000",
        "url": "https://remoteok.com/jobs/cloud-1",
        "source": "remoteok",
        "scraped_at": "2026-10-25T12:00:00Z",
    }]

    normalized = normalizer.normalize_jobs(raw_jobs)
    unique = deduplicator.deduplicate_jobs(normalized)

    outcome = SearchOutcome(
        search_id="srch_test123",
        status="completed",
        source_status={"remoteok": {"status": "ok", "count": 1, "error": None}},
        jobs=unique,
        attribution=[
            {
                "source": "remoteok",
                "text": "Jobs via Remote OK",
                "url": "https://remoteok.com",
            }
        ],
        export_csv=None,
        parsed_query={"role": "Platform Engineer", "role_aliases": [], "location": "Remote", "urls": {}},
    )

    pydantic_res = outcome.to_pydantic()
    assert isinstance(pydantic_res, SearchResult)
    assert len(pydantic_res.attribution) >= 1
    attr = pydantic_res.attribution[0]
    assert attr.source == "remoteok"
    assert "Remote OK" in attr.text
    assert attr.url == "https://remoteok.com"


# ============================================================================
# 5. Scraper Error Isolation Tests
# ============================================================================

def test_scraper_error_isolation_wellfound_quota_exceeded():
    """Killing/degrading Wellfound with quota exceeded marks it degraded, others still return."""
    with patch("services.discovery.src.pipeline.RemoteOKScraper") as mock_remoteok_cls, \
         patch("services.discovery.src.pipeline.WellfoundScraper") as mock_wellfound_cls, \
         patch("services.discovery.src.pipeline.NaukriScraper") as mock_naukri_cls:

        # RemoteOK succeeds
        mock_remoteok = MagicMock()
        mock_remoteok.scrape_jobs.return_value = [
            Job(
                title="Fullstack Developer",
                company="DevCo",
                location="Remote",
                description="Python and React.",
                salary="$100k",
                url="https://remoteok.com/job/1",
                source="remoteok",
                scraped_at="2026-10-26T00:00:00Z",
            )
        ]
        mock_remoteok_cls.return_value = mock_remoteok

        # Wellfound encounters Firecrawl quota exceeded
        mock_wellfound = MagicMock()
        mock_wellfound.scrape_jobs.return_value = []
        mock_wellfound.last_error = "firecrawl_quota_exceeded"
        mock_wellfound_cls.return_value = mock_wellfound

        # Naukri degraded (no browser)
        mock_naukri = MagicMock()
        mock_naukri.scrape_jobs.return_value = []
        mock_naukri_cls.return_value = mock_naukri

        outcome = run_search(
            query="Fullstack Developer Remote",
            sources=["remoteok", "wellfound"],
            limit=10,
        )

        assert outcome.status == "completed"
        assert len(outcome.jobs) == 1
        assert outcome.jobs[0]["source"] == "remoteok"

        # Wellfound should be marked degraded with firecrawl_quota_exceeded
        assert outcome.source_status["wellfound"]["status"] == "degraded"
        assert outcome.source_status["wellfound"]["error"] == "firecrawl_quota_exceeded"

        # RemoteOK is ok
        assert outcome.source_status["remoteok"]["status"] == "ok"
        assert outcome.source_status["remoteok"]["count"] == 1


# ============================================================================
# 6. FastAPI Layer Integration & Auth Tests
# ============================================================================

client = TestClient(app)
TEST_AUTH_HEADERS = {"Authorization": f"Bearer {os.environ.get('SERVICE_TOKEN', 'dev_service_token')}"}


def test_api_rejects_unauthenticated_requests():
    """Verify 401 ErrorEnvelope when Authorization header is missing or malformed."""
    # 1. Missing header
    res_no_auth = client.post("/v1/searches", json={"query": "python developer"})
    assert res_no_auth.status_code == 401
    envelope = res_no_auth.json()
    assert envelope["error"]["code"] == "unauthorized"
    assert "Authorization" in envelope["error"]["message"]

    # 2. Invalid Bearer token
    res_bad_token = client.post(
        "/v1/searches",
        headers={"Authorization": "Bearer wrong_token_secret"},
        json={"query": "python developer"},
    )
    assert res_bad_token.status_code == 401
    envelope = res_bad_token.json()
    assert envelope["error"]["code"] == "unauthorized"

    # 3. Malformed header
    res_malformed = client.get(
        "/v1/searches/srch_123",
        headers={"Authorization": "Basic dXNlcjpwYXNz"},
    )
    assert res_malformed.status_code == 401


def test_api_fail_closed_in_production_without_service_token(monkeypatch):
    """Verify Discovery fails closed with 401 in production if SERVICE_TOKEN is missing or placeholder, while /healthz stays open."""
    monkeypatch.setenv("ENV", "production")
    monkeypatch.delenv("SERVICE_TOKEN", raising=False)
    res_missing = client.post(
        "/v1/searches",
        headers={"Authorization": "Bearer dev_service_token"},
        json={"query": "python developer"},
    )
    assert res_missing.status_code == 401

    monkeypatch.setenv("SERVICE_TOKEN", "dev_service_token")
    res_placeholder = client.post(
        "/v1/searches",
        headers={"Authorization": "Bearer dev_service_token"},
        json={"query": "python developer"},
    )
    assert res_placeholder.status_code == 401

    health = client.get("/healthz")
    assert health.status_code == 200


def test_get_search_falls_back_to_database_when_not_in_memory(tmp_path, monkeypatch):
    """Verify GET /v1/searches/{id} retrieves persisted searches from DB after memory eviction."""
    from services.discovery.src.api import _ACTIVE_SEARCHES, _SEARCH_OUTCOMES
    from services.discovery.src.storage.db import persist_search_and_jobs

    db_file = tmp_path / "discovery_lookup.db"
    monkeypatch.setenv("DATABASE_URL", str(db_file))
    search_id = "srch_db_fallback_1"
    test_job = {
        "job_id": "job_0123456789abcdef",
        "search_id": search_id,
        "title": "ML Engineer",
        "company": "DataCorp",
        "location": "Remote",
        "description": "Python and SQL systems.",
        "description_html_removed": True,
        "salary": "Competitive",
        "url": "https://remoteok.com/jobs/123",
        "apply_url": "https://remoteok.com/jobs/123",
        "posted_date": "2026-12-10",
        "job_type": "full-time",
        "tags": ["python"],
        "source": "remoteok",
        "also_found_on": [],
        "listing_contacts": [],
        "scraped_at": "2026-12-10T10:00:00Z",
    }
    persist_search_and_jobs(
        search_id=search_id,
        query="ml engineer",
        parsed_query={"role": "ml engineer"},
        source_status={"remoteok": {"status": "ok", "count": 1, "error": None}},
        jobs=[test_job],
    )
    _SEARCH_OUTCOMES.pop(search_id, None)
    _ACTIVE_SEARCHES.pop(search_id, None)

    res = client.get(f"/v1/searches/{search_id}", headers=TEST_AUTH_HEADERS)
    assert res.status_code == 200
    body = res.json()
    assert body["search_id"] == search_id
    assert len(body["jobs"]) == 1
    assert body["jobs"][0]["job_id"] == "job_0123456789abcdef"


def test_api_validates_request_body_with_pydantic():
    """Verify request validation using generated Pydantic schema."""
    # Empty payload
    res_empty = client.post("/v1/searches", headers=TEST_AUTH_HEADERS, json={})
    assert res_empty.status_code == 422

    # Query with empty string
    res_empty_str = client.post("/v1/searches", headers=TEST_AUTH_HEADERS, json={"query": ""})
    assert res_empty_str.status_code == 422


def test_api_create_and_get_search_lifecycle():
    """Verify POST /v1/searches (202) -> GET /v1/searches/{id} (200) -> GET /v1/jobs/{job_id}."""
    with patch("services.discovery.src.api.run_search") as mock_run_search:
        test_job = {
            "job_id": "job_0123456789abcdef",
            "search_id": "srch_test_lifecycle",
            "title": "Backend Architect",
            "company": "Acme Global",
            "location": "Remote",
            "description": "Architect cloud distributed systems.",
            "description_html_removed": True,
            "salary": "$180,000",
            "url": "https://remoteok.com/job/arch-1",
            "apply_url": "https://remoteok.com/job/arch-1",
            "posted_date": "2026-10-26",
            "job_type": "full-time",
            "tags": ["cloud", "architecture"],
            "source": "remoteok",
            "also_found_on": [],
            "listing_contacts": [],
            "scraped_at": "2026-10-26T12:00:00Z",
        }

        def fake_run_search(*args, **kwargs):
            assigned_sid = kwargs.get("search_id", "srch_test_lifecycle")
            return SearchOutcome(
                search_id=assigned_sid,
                status="completed",
                source_status={"remoteok": {"status": "ok", "count": 1, "error": None}},
                jobs=[test_job],
                attribution=[{"source": "remoteok", "text": "Jobs via Remote OK", "url": "https://remoteok.com"}],
                export_csv=None,
                parsed_query={"role": "Backend Architect", "location": "Remote"},
            )
        mock_run_search.side_effect = fake_run_search

        # 1. POST /v1/searches -> 202
        post_res = client.post(
            "/v1/searches",
            headers=TEST_AUTH_HEADERS,
            json={
                "request_id": "req_lifecycle_001",
                "query": "Backend Architect Remote",
                "sources": ["remoteok"],
                "limit_per_source": 10,
            },
        )
        assert post_res.status_code == 202
        body = post_res.json()
        assert "search_id" in body
        assert body["status"] == "queued"
        sid = body["search_id"]

        # Register outcome with the assigned sid
        outcome = fake_run_search(search_id=sid)
        _SEARCH_OUTCOMES[sid] = outcome
        _ACTIVE_SEARCHES[sid] = {"status": "completed", "outcome": outcome}

        # 2. GET /v1/searches/{search_id} -> 200
        get_res = client.get(f"/v1/searches/{sid}", headers=TEST_AUTH_HEADERS)
        assert get_res.status_code == 200
        search_result = get_res.json()
        assert search_result["search_id"] == sid
        assert search_result["status"] == "completed"
        assert len(search_result["jobs"]) == 1
        assert search_result["jobs"][0]["job_id"] == "job_0123456789abcdef"
        assert search_result["jobs"][0]["title"] == "Backend Architect"

        # 3. GET /v1/jobs/{job_id} -> 200
        job_res = client.get("/v1/jobs/job_0123456789abcdef", headers=TEST_AUTH_HEADERS)
        assert job_res.status_code == 200
        job_obj = job_res.json()
        assert job_obj["job_id"] == "job_0123456789abcdef"
        assert job_obj["company"] == "Acme Global"
        assert job_obj["job_type"] == "full-time"

        # 4. GET non-existent search -> 404 ErrorEnvelope
        res_404 = client.get("/v1/searches/srch_non_existent", headers=TEST_AUTH_HEADERS)
        assert res_404.status_code == 404
        assert res_404.json()["error"]["code"] == "not_found"

        # 5. GET non-existent job -> 404 ErrorEnvelope
        job_404 = client.get("/v1/jobs/job_non_existent", headers=TEST_AUTH_HEADERS)
        assert job_404.status_code == 404
        assert job_404.json()["error"]["code"] == "not_found"


def test_api_healthz_endpoint():
    """Verify GET /healthz endpoint returns 200 and reports sources health."""
    res = client.get("/healthz")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["service"] == "discovery"
    assert "sources" in data
    assert "remoteok" in data["sources"]


def test_api_get_active_search_polling_with_partial_results():
    """Verify GET /v1/searches/{id} serializes active running search without Status2 serialization errors."""
    sid = "srch_test_active_polling"
    _ACTIVE_SEARCHES[sid] = {
        "status": "running",
        "parsed_query": {"role": "Python Dev", "location": "Remote"},
        "source_status": {"remoteok": {"status": "ok", "count": 1}},
        "jobs": [
            {
                "job_id": "job_0123456789abcdef",
                "search_id": sid,
                "title": "Python Dev",
                "company": "Acme",
                "location": "Remote",
                "description": "Building Python applications.",
                "url": "https://remoteok.com/job/py-1",
                "source": "remoteok",
                "job_type": "full-time",
                "tags": ["python"],
                "listing_contacts": [],
                "scraped_at": "2026-11-24T12:00:00Z",
            }
        ],
        "progress_text": "remoteok: 1 found · wellfound: scraping...",
    }

    res = client.get(f"/v1/searches/{sid}", headers=TEST_AUTH_HEADERS)
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "running"
    assert data["search_id"] == sid
    assert data["progress_text"] == "remoteok: 1 found · wellfound: scraping..."
    assert len(data["jobs"]) == 1
    assert data["jobs"][0]["job_id"] == "job_0123456789abcdef"


def test_discovery_in_memory_cache_bounded_eviction():
    """PERF-01: _SEARCH_OUTCOMES and _ACTIVE_SEARCHES enforce MAX_CACHED_SEARCHES and TTL eviction."""
    import time
    from services.discovery.src import api as discovery_api
    from services.discovery.src.pipeline import SearchOutcome

    discovery_api._SEARCH_OUTCOMES.clear()
    discovery_api._ACTIVE_SEARCHES.clear()
    discovery_api._SEARCH_CACHE_TIMESTAMPS.clear()

    try:
        # 1. Capacity eviction above MAX_CACHED_SEARCHES (500)
        total_inserted = discovery_api.MAX_CACHED_SEARCHES + 5
        for idx in range(total_inserted):
            sid = f"src_cap_{idx:04d}"
            discovery_api._record_active_search(sid, {"search_id": sid, "status": "queued", "jobs": []})
            discovery_api._record_search_outcome(
                sid,
                SearchOutcome(search_id=sid, status="completed", parsed_query={}, source_status={}, jobs=[]),
            )

        assert len(discovery_api._ACTIVE_SEARCHES) == discovery_api.MAX_CACHED_SEARCHES
        assert len(discovery_api._SEARCH_OUTCOMES) == discovery_api.MAX_CACHED_SEARCHES
        for idx in range(5):
            evicted_sid = f"src_cap_{idx:04d}"
            assert evicted_sid not in discovery_api._ACTIVE_SEARCHES
            assert evicted_sid not in discovery_api._SEARCH_OUTCOMES
        assert f"src_cap_{total_inserted - 1:04d}" in discovery_api._SEARCH_OUTCOMES

        # 2. TTL expiration cleanup
        stale_sid = "src_ttl_expired"
        fresh_sid = "src_ttl_fresh"
        discovery_api._record_active_search(stale_sid, {"search_id": stale_sid, "status": "completed", "jobs": []})
        discovery_api._record_search_outcome(
            stale_sid,
            SearchOutcome(search_id=stale_sid, status="completed", parsed_query={}, source_status={}, jobs=[]),
        )
        discovery_api._record_active_search(fresh_sid, {"search_id": fresh_sid, "status": "completed", "jobs": []})

        now = time.monotonic()
        discovery_api._SEARCH_CACHE_TIMESTAMPS[stale_sid] = now - (discovery_api.SEARCH_CACHE_TTL_SECONDS + 30)
        discovery_api._SEARCH_CACHE_TIMESTAMPS[fresh_sid] = now
        discovery_api._prune_search_caches(now=now)

        assert stale_sid not in discovery_api._SEARCH_OUTCOMES
        assert stale_sid not in discovery_api._ACTIVE_SEARCHES
        assert fresh_sid in discovery_api._ACTIVE_SEARCHES
    finally:
        discovery_api._SEARCH_OUTCOMES.clear()
        discovery_api._ACTIVE_SEARCHES.clear()
        discovery_api._SEARCH_CACHE_TIMESTAMPS.clear()


def test_pipeline_reports_naukri_and_wellfound_errors_as_degraded_and_preserves_tags(tmp_path, monkeypatch):
    """Verify run_search marks degraded scrapers honestly and preserves canonical job tags."""
    monkeypatch.setenv("DATABASE_URL", str(tmp_path / "phase2_tags.db"))
    with patch("services.discovery.src.pipeline.RemoteOKScraper") as mock_ro_cls, \
         patch("services.discovery.src.pipeline.NaukriScraper") as mock_naukri_cls, \
         patch("services.discovery.src.pipeline.WellfoundScraper") as mock_wf_cls:
        mock_ro = MagicMock()
        mock_ro.scrape_jobs.return_value = [
            Job(
                title="ML Intern",
                company="ScaleAI",
                location="Remote",
                description="Build ML models with Python.",
                url="https://remoteok.com/job/ml-1",
                source="remoteok",
                tags=["python", "ml"],
                job_type="Internship",
            )
        ]
        mock_ro_cls.return_value = mock_ro

        mock_naukri = MagicMock()
        mock_naukri.scrape_jobs.return_value = []
        mock_naukri.last_error = "naukri_api_blocked"
        mock_naukri_cls.return_value = mock_naukri

        mock_wf = MagicMock()
        mock_wf.scrape_jobs.return_value = []
        mock_wf.last_error = "wellfound_bot_challenge"
        mock_wf_cls.return_value = mock_wf

        outcome = run_search(
            query="find machine learning intern roles in bangalore",
            sources=["remoteok", "naukri", "wellfound"],
            limit=5,
        )
        assert outcome.source_status["remoteok"]["status"] == "ok"
        assert outcome.source_status["naukri"]["status"] == "degraded"
        assert outcome.source_status["naukri"]["error"] == "naukri_api_blocked"
        assert outcome.source_status["wellfound"]["status"] == "degraded"
        assert outcome.source_status["wellfound"]["error"] == "wellfound_bot_challenge"
        assert len(outcome.jobs) == 1
        assert "python" in outcome.jobs[0]["tags"]
        assert "ml" in outcome.jobs[0]["tags"]


def test_api_enrich_job_endpoint_returns_enriched_description():
    """Verify POST /v1/jobs/{job_id}/enrich enriches Naukri snippets and skips invalid URLs."""
    with patch("services.discovery.src.scrapers.NaukriScraper.fetch_job_detail") as mock_fetch:
        mock_fetch.return_value = {
            "description": (
                "Responsibilities:\n"
                "- Build SQL queries and automated Power BI dashboards for business teams.\n"
                "- Partner with product and engineering on data exploration and predictive models.\n"
                "Requirements:\n"
                "- 1 to 3 years experience in Python, SQL, and visualization tools.\n\n"
                "Key Skills: SQL, Python, Power BI"
            ),
            "skills": ["sql", "python", "power bi"],
        }
        res = client.post(
            "/v1/jobs/job_be149e44a062cd6a/enrich",
            headers=TEST_AUTH_HEADERS,
            json={
                "source": "naukri",
                "url": "https://www.naukri.com/job-listings-data-analyst-thyrocare-bengaluru-100926013955",
                "description": "1 to 3 years of work experience...",
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["enriched"] is True
        assert "automated Power BI dashboards" in body["description"]
        assert "power bi" in body["tags"]

    bad_res = client.post(
        "/v1/jobs/job_bad_url/enrich",
        headers=TEST_AUTH_HEADERS,
        json={"source": "naukri", "url": "", "description": "short"},
    )
    assert bad_res.status_code == 200
    assert bad_res.json()["enriched"] is False


def test_data_normalizer_nested_html_and_fallback_description():
    """Verify clean_description preserves paragraph boundaries inside nested tags and builds factual fallbacks."""
    from services.discovery.src.processors.data_normalizer import DataNormalizer

    normalizer = DataNormalizer()
    html_desc = "<div><p>Lead paragraph.</p><ul><li>Bullet A</li><li>Bullet B</li></ul></div>"
    cleaned, removed = normalizer.clean_description(html_desc)
    assert removed is True
    assert "Lead paragraph." in cleaned
    assert "- Bullet A" in cleaned
    assert "- Bullet B" in cleaned
    assert "Lead paragraph.Bullet" not in cleaned

    normalized = normalizer.normalize_single_job(
        {
            "title": "ML Intern",
            "company": "Acme AI",
            "location": "Bengaluru",
            "source": "naukri",
            "description": "",
            "url": "https://www.naukri.com/job-listings-ml-intern-1",
        }
    )
    fallback = normalized["description"]
    assert "Source: Naukri" in fallback
    assert "Acme AI is hiring for ML Intern (Bengaluru)." in fallback
    assert "AI/ML" not in fallback
