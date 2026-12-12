"""
services/discovery/src/api.py

FastAPI layer for Discovery Service.
Implements Step 2.3 of Phase 2.

Endpoints:
- POST /v1/searches      -> 202 SearchResponse
- GET  /v1/searches/{id} -> 200 SearchResult
- GET  /v1/jobs/{job_id} -> 200 Job
- GET  /healthz          -> 200 {status: ok, ...}
"""

from __future__ import annotations

import asyncio
import concurrent.futures
import hmac
import json
import logging
import os
import secrets
import sys
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

# Add repo root to sys.path
repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
if repo_root not in sys.path:
    sys.path.insert(0, repo_root)

# Add services/discovery to sys.path so `from src.xxx import` works regardless
# of how this module is imported (e.g. as services.discovery.src.api in tests,
# or as a top-level uvicorn entrypoint).
_discovery_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if _discovery_root not in sys.path:
    sys.path.insert(0, _discovery_root)

from packages.contracts.pydantic.models import (
    ErrorDetail,
    ErrorEnvelope,
    Job as PydanticJob,
    SearchRequest,
    SearchResponse,
    SearchResult,
    Status,
    Status2,
)
# Use relative imports so this module works both when run as a top-level uvicorn
# entrypoint (src.api) and when imported as services.discovery.src.api in tests.
try:
    from src.config import settings, setup_logging, get_logger
    from src.events import emit
    from src.pipeline import SearchOutcome, mint_search_id, parse_search_query, run_search
    from src.storage.db import get_job_by_id, get_search_by_id
except ModuleNotFoundError:
    # Fallback: relative imports (used when imported as services.discovery.src.api)
    from .config import settings, setup_logging, get_logger  # type: ignore[no-redef]
    from .events import emit  # type: ignore[no-redef]
    from .pipeline import SearchOutcome, mint_search_id, parse_search_query, run_search  # type: ignore[no-redef]
    from .storage.db import get_job_by_id, get_search_by_id  # type: ignore[no-redef]

# Setup logging
setup_logging()
logger = get_logger("discovery.api")

app = FastAPI(
    title="Job Search Copilot — Discovery Service",
    version="1.0.0",
    docs_url="/docs",
    redoc_url=None,
)

# CORS configuration (explicit allow-list; never accept "*")
allowed_origins_raw = os.environ.get("CORS_ALLOWED_ORIGINS", "")
allowed_origins = [o.strip() for o in allowed_origins_raw.split(",") if o.strip() and o.strip() != "*"]
if not allowed_origins and not any(
    os.environ.get(v, "").strip().lower() == "production" for v in ("ENV", "ENVIRONMENT", "NODE_ENV")
):
    allowed_origins = ["http://localhost:3000"]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

# In-memory storage for active searches (backed by DB when DATABASE_URL is set)
# Bounded by MAX_CACHED_SEARCHES and SEARCH_CACHE_TTL_SECONDS to prevent unbounded memory growth.
MAX_CACHED_SEARCHES = 500
SEARCH_CACHE_TTL_SECONDS = 3600
_SEARCH_CACHE_LOCK = threading.RLock()
_SEARCH_OUTCOMES: "OrderedDict[str, SearchOutcome]" = OrderedDict()
_ACTIVE_SEARCHES: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
_SEARCH_CACHE_TIMESTAMPS: Dict[str, float] = {}
_SEARCH_TASKS: Dict[str, asyncio.Task] = {}


def _prune_search_caches(now: Optional[float] = None) -> None:
    """Evict expired (TTL) and oldest excess (> MAX_CACHED_SEARCHES) in-memory search entries."""
    current = time.monotonic() if now is None else now
    with _SEARCH_CACHE_LOCK:
        # 1. TTL eviction
        expired_ids = [
            sid
            for sid, ts in list(_SEARCH_CACHE_TIMESTAMPS.items())
            if (current - ts) > SEARCH_CACHE_TTL_SECONDS
        ]
        for sid in expired_ids:
            _SEARCH_OUTCOMES.pop(sid, None)
            _ACTIVE_SEARCHES.pop(sid, None)
            _SEARCH_CACHE_TIMESTAMPS.pop(sid, None)

        # 2. Enforce max size on each cache independently (oldest-first)
        while len(_SEARCH_OUTCOMES) > MAX_CACHED_SEARCHES:
            evicted_id, _ = _SEARCH_OUTCOMES.popitem(last=False)
            if evicted_id not in _ACTIVE_SEARCHES:
                _SEARCH_CACHE_TIMESTAMPS.pop(evicted_id, None)

        while len(_ACTIVE_SEARCHES) > MAX_CACHED_SEARCHES:
            evicted_id, _ = _ACTIVE_SEARCHES.popitem(last=False)
            if evicted_id not in _SEARCH_OUTCOMES:
                _SEARCH_CACHE_TIMESTAMPS.pop(evicted_id, None)


def _record_active_search(search_id: str, entry: Dict[str, Any]) -> None:
    with _SEARCH_CACHE_LOCK:
        _ACTIVE_SEARCHES[search_id] = entry
        _ACTIVE_SEARCHES.move_to_end(search_id)
        _SEARCH_CACHE_TIMESTAMPS[search_id] = time.monotonic()
        _prune_search_caches()


def _record_search_outcome(search_id: str, outcome: SearchOutcome) -> None:
    with _SEARCH_CACHE_LOCK:
        _SEARCH_OUTCOMES[search_id] = outcome
        _SEARCH_OUTCOMES.move_to_end(search_id)
        _SEARCH_CACHE_TIMESTAMPS[search_id] = time.monotonic()
        _prune_search_caches()

# Thread pool for non-blocking scraping tasks
_THREAD_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=4)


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
    """Returns the expected service token from environment, failing closed in production."""
    token = os.environ.get("SERVICE_TOKEN", "").strip()
    if _is_production_env():
        if not token or token in _INSECURE_PLACEHOLDER_TOKENS:
            return None
        return token
    if "SERVICE_TOKEN" in os.environ:
        return token or None
    return "dev_service_token"


def verify_auth(authorization: Optional[str] = Header(None)) -> str:
    """Verifies Authorization: Bearer $SERVICE_TOKEN using constant-time comparison."""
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


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    """Enforce standard ErrorEnvelope on all HTTP errors."""
    req_id = request.headers.get("x-request-id", f"req_{secrets.token_hex(8)}")
    detail = exc.detail
    if isinstance(detail, dict):
        code = detail.get("code", "error")
        message = detail.get("message", str(detail))
        details = detail.get("details")
    else:
        code = "error"
        message = str(detail)
        details = None

    envelope = ErrorEnvelope(
        schema_version="1.0",
        request_id=req_id,
        error=ErrorDetail(
            code=code,
            message=message,
            retryable=exc.status_code >= 500,
            details=details,
        ),
    )
    return JSONResponse(status_code=exc.status_code, content=envelope.model_dump(mode="json"))


def _execute_search_in_thread(
    search_id: str,
    query: str,
    sources: Optional[list],
    limit: int,
    max_age_days: int,
):
    """Executes the search pipeline in a worker thread with incremental progress updates."""
    try:
        with _SEARCH_CACHE_LOCK:
            entry = _ACTIVE_SEARCHES.setdefault(
                search_id,
                {"search_id": search_id, "jobs": [], "source_status": {}},
            )
            entry["status"] = "running"
            entry.setdefault("jobs", [])
            entry.setdefault("source_status", {})
            entry["progress_text"] = "Initializing scrapers..."

            # Mark all requested sources as "queued" so the UI can show pending state
            requested_sources = [s.lower().strip() for s in (sources or ["naukri", "remoteok", "wellfound"])]
            for src in requested_sources:
                entry["source_status"][src] = {
                    "status": "queued",
                    "count": 0,
                    "error": None,
                }
            _SEARCH_CACHE_TIMESTAMPS[search_id] = time.monotonic()

        def on_progress(source_name: str, new_jobs: list, source_status: dict):
            """Called by pipeline after each scraper completes — updates live state."""
            with _SEARCH_CACHE_LOCK:
                active = _ACTIVE_SEARCHES.setdefault(
                    search_id,
                    {"search_id": search_id, "jobs": [], "source_status": {}},
                )
                active["source_status"] = dict(source_status)
                active["jobs"].extend(new_jobs)
                completed = [s for s, v in source_status.items() if v.get("status") in ("ok", "degraded", "failed")]
                pending = [s for s in requested_sources if s not in completed]
                parts = []
                for src in requested_sources:
                    st = source_status.get(src, {})
                    status_val = st.get("status", "queued")
                    count = st.get("count", 0)
                    if status_val == "ok":
                        parts.append(f"{src}: {count} found")
                    elif status_val in ("degraded", "failed"):
                        parts.append(f"{src}: unavailable")
                    elif src in pending:
                        parts.append(f"{src}: scraping...")
                    else:
                        parts.append(f"{src}: queued")
                active["progress_text"] = " · ".join(parts)
                _SEARCH_CACHE_TIMESTAMPS[search_id] = time.monotonic()
                logger.info("Search [%s] progress: %s", search_id, active["progress_text"])

        outcome = run_search(
            query=query,
            sources=sources,
            limit=limit,
            max_age_days=max_age_days,
            search_id=search_id,
            on_progress=on_progress,
        )
        with _SEARCH_CACHE_LOCK:
            _record_search_outcome(search_id, outcome)
            active = _ACTIVE_SEARCHES.setdefault(
                search_id,
                {"search_id": search_id, "jobs": [], "source_status": {}},
            )
            active["status"] = "completed"
            active["outcome"] = outcome
            active["progress_text"] = f"Done — {len(outcome.jobs)} jobs found"
            _ACTIVE_SEARCHES.move_to_end(search_id)
            _prune_search_caches()
        logger.info("Search [%s] finished successfully with %d jobs", search_id, len(outcome.jobs))
    except Exception as exc:
        logger.exception("Search [%s] failed: %s", search_id, exc)
        with _SEARCH_CACHE_LOCK:
            active = _ACTIVE_SEARCHES.setdefault(
                search_id,
                {"search_id": search_id, "jobs": [], "source_status": {}},
            )
            active["status"] = "failed"
            active["error"] = str(exc)
            _SEARCH_CACHE_TIMESTAMPS[search_id] = time.monotonic()


@app.post(
    "/v1/searches",
    response_model=SearchResponse,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Create a new async job search",
)
async def create_search(
    request: SearchRequest,
    background_tasks: BackgroundTasks,
    auth_token: str = Depends(verify_auth),
):
    """
    POST /v1/searches -> 202 {search_id, status: queued, parsed_query}
    Enqueues an asynchronous search across requested sources.
    """
    search_id = mint_search_id()
    parsed_query = parse_search_query(request.query)

    _record_active_search(
        search_id,
        {
            "search_id": search_id,
            "status": "queued",
            "parsed_query": parsed_query,
            "query": request.query,
            "jobs": [],
            "source_status": {},
            "progress_text": "Queued — waiting for worker...",
        },
    )

    # Search queued — audit event logged on completion via pipeline.py

    # Run search asynchronously in thread pool so scrapers do not block the event loop
    loop = asyncio.get_event_loop()
    loop.run_in_executor(
        _THREAD_POOL,
        _execute_search_in_thread,
        search_id,
        request.query,
        request.sources,
        request.limit_per_source or 25,
        request.max_age_days or 14,
    )

    return SearchResponse(
        search_id=search_id,
        status=Status.queued,
        parsed_query=parsed_query,
    )


_JOB_ALLOWED = {
    "job_id", "search_id", "title", "company", "location", "description",
    "description_html_removed", "salary", "url", "apply_url", "posted_date",
    "job_type", "tags", "source", "also_found_on", "listing_contacts", "scraped_at",
}
_CONTACT_ALLOWED = {"kind", "value", "origin"}


def _sanitize_job(raw: dict) -> dict:
    """Strip extra fields and sanitize listing_contacts before PydanticJob(**raw)."""
    d = {k: v for k, v in raw.items() if k in _JOB_ALLOWED}
    contacts = d.get("listing_contacts") or []
    if isinstance(contacts, str):
        try:
            contacts = json.loads(contacts)
        except Exception:
            contacts = []
    d["listing_contacts"] = [
        {k: v for k, v in c.items() if k in _CONTACT_ALLOWED}
        for c in contacts if isinstance(c, dict)
    ]
    return d


@app.get(
    "/v1/searches/{search_id}",
    response_model=SearchResult,
    summary="Get search status and results",
)
async def get_search(
    search_id: str,
    auth_token: str = Depends(verify_auth),
):
    """
    GET /v1/searches/{search_id} -> status + jobs + source_status + attribution
    Returns completed SearchResult or current progress status.
    """
    _prune_search_caches()

    with _SEARCH_CACHE_LOCK:
        if search_id in _SEARCH_OUTCOMES:
            return _SEARCH_OUTCOMES[search_id].to_pydantic()

        active = _ACTIVE_SEARCHES.get(search_id)
        if active is not None:
            active_snapshot = dict(active)
            active_snapshot["source_status"] = dict(active.get("source_status", {}))
            active_snapshot["jobs"] = list(active.get("jobs", []))
        else:
            active_snapshot = None

    if active_snapshot is not None:
        current_status = active_snapshot.get("status", "running")
        if current_status == "completed" and "outcome" in active_snapshot:
            return active_snapshot["outcome"].to_pydantic()

        # Build partial source_status (may include "queued" sentinels for not-yet-started sources)
        partial_source_status = active_snapshot.get("source_status", {})
        partial_jobs = active_snapshot.get("jobs", [])

        # Build attribution dynamically for active/discovered sources
        has_remoteok = "remoteok" in partial_source_status or any(
            (j.get("source") if isinstance(j, dict) else getattr(j, "source", None)) == "remoteok"
            for j in partial_jobs
        )
        partial_attribution = (
            [{"source": "remoteok", "text": "Jobs via Remote OK", "url": "https://remoteok.com"}]
            if has_remoteok
            else []
        )

        # Return partial results even while still running so the UI can show them immediately
        partial_outcome = SearchOutcome(
            search_id=search_id,
            status=current_status,
            parsed_query=active_snapshot.get("parsed_query", {}),
            source_status=partial_source_status,
            jobs=partial_jobs,
            attribution=partial_attribution,
        )
        # Add progress_text and error fields to JSON response
        progress_text = active_snapshot.get("progress_text", "")
        result = partial_outcome.to_pydantic()

        result_dict = result.model_dump(mode="json")
        result_dict["progress_text"] = progress_text
        if active_snapshot.get("error"):
            result_dict["error"] = active_snapshot["error"]
        from fastapi.responses import JSONResponse
        return JSONResponse(content=result_dict)

    # Check DB if search exists there
    db_search = get_search_by_id(search_id)
    if db_search:
        sanitized_jobs = [_sanitize_job(j) for j in db_search.get("jobs", [])]
        db_source_status = db_search.get("source_status") or {}
        has_remoteok = "remoteok" in db_source_status or any(
            j.get("source") == "remoteok" for j in sanitized_jobs
        )
        db_attribution = (
            [
                {
                    "source": "remoteok",
                    "text": "Jobs via Remote OK",
                    "url": "https://remoteok.com",
                }
            ]
            if has_remoteok
            else []
        )
        db_all_failed = bool(db_source_status) and all(
            st.get("status") == "failed" for st in db_source_status.values()
        )
        db_outcome = SearchOutcome(
            search_id=search_id,
            status="failed" if (db_all_failed and not sanitized_jobs) else "completed",
            parsed_query=db_search.get("parsed_query") or {},
            source_status=db_source_status,
            jobs=sanitized_jobs,
            attribution=db_attribution,
        )
        return db_outcome.to_pydantic()

    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail={"code": "not_found", "message": f"Search '{search_id}' not found"},
    )


@app.get(
    "/v1/jobs/{job_id}",
    response_model=PydanticJob,
    summary="Get canonical Job by job_id",
)
async def get_job(
    job_id: str,
    auth_token: str = Depends(verify_auth),
):
    """
    GET /v1/jobs/{job_id} -> canonical Job
    """

    _prune_search_caches()

    # 1. Check in-memory search outcomes
    with _SEARCH_CACHE_LOCK:
        outcomes_snapshot = list(_SEARCH_OUTCOMES.values())
    for outcome in outcomes_snapshot:
        for job_dict in outcome.jobs:
            if job_dict.get("job_id") == job_id:
                return PydanticJob(**_sanitize_job(job_dict))

    # 2. Check database
    db_job = get_job_by_id(job_id)
    if db_job:
        return PydanticJob(**_sanitize_job(db_job))

    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail={"code": "not_found", "message": f"Job '{job_id}' not found"},
    )


@app.post(
    "/v1/jobs/{job_id}/enrich",
    summary="Enrich a job's full description and skills from its live listing page",
)
async def enrich_job_detail(
    job_id: str,
    request: Request,
    auth_token: str = Depends(verify_auth),
):
    """
    Fetches the full listing page for Naukri / Wellfound jobs whose stored description
    was a search-card snippet, returning cleaned full JD, extracted skills, and contacts.
    """
    payload: Dict[str, Any] = {}
    try:
        payload = await request.json()
    except Exception:
        payload = {}

    url = str(payload.get("url") or "").strip()
    source = str(payload.get("source") or "").strip().lower()
    current_desc = str(payload.get("description") or "").strip()

    if not url or not source:
        existing = get_job_by_id(job_id)
        if existing:
            url = url or str(existing.get("url") or "")
            source = source or str(existing.get("source") or "").lower()
            current_desc = current_desc or str(existing.get("description") or "")

    if not url or not url.startswith(("http://", "https://")):
        return {"job_id": job_id, "enriched": False}

    def _run_fetch() -> Optional[Dict[str, Any]]:
        if __package__:
            from .scrapers import NaukriScraper, WellfoundScraper
            from .processors.data_normalizer import DataNormalizer
            from .processors.contacts import extract_listing_contacts
        else:
            from src.scrapers import NaukriScraper, WellfoundScraper
            from src.processors.data_normalizer import DataNormalizer
            from src.processors.contacts import extract_listing_contacts

        detail = None
        if source == "naukri" or "naukri.com" in url.lower():
            detail = NaukriScraper().fetch_job_detail(url)
        elif source == "wellfound" or "wellfound.com" in url.lower():
            detail = WellfoundScraper().fetch_job_detail(url)

        if not detail or not detail.get("description"):
            return None

        cleaned_desc, _ = DataNormalizer().clean_description(detail["description"])
        if len(cleaned_desc) < 180:
            return None
        current_low = current_desc.lower()
        current_is_low_quality = (
            "..." in current_desc
            or "collaborate with engineering and product teams" in current_low
            or "work on startup engineering initiatives and core products" in current_low
            or "requirements & card details:" in current_low
            or "requirements & skills:\n- key skills:" in current_low
        )
        if not current_is_low_quality and len(cleaned_desc) <= len(current_desc):
            return None

        contacts = extract_listing_contacts(cleaned_desc)
        return {
            "job_id": job_id,
            "enriched": True,
            "description": cleaned_desc,
            "tags": detail.get("skills") or [],
            "company": detail.get("company") or "",
            "listing_contacts": contacts,
        }

    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(_THREAD_POOL, _run_fetch)
    return result or {"job_id": job_id, "enriched": False}


@app.get("/healthz", summary="Health check endpoint")
async def health_check():
    """
    GET /healthz -> Service health and source availability
    """
    has_firecrawl_key = bool(os.environ.get("FIRECRAWL_API_KEY") or getattr(settings, "FIRECRAWL_API_KEY", ""))
    try:
        if __package__:
            from .scrapers import naukri_scraper as _ns_mod
        else:
            from src.scrapers import naukri_scraper as _ns_mod
        has_uc = bool(getattr(_ns_mod, "_UC_AVAILABLE", False))
    except Exception:
        has_uc = False
    sources_health = {
        "remoteok": "ok",
        "naukri": "ok" if (has_uc or has_firecrawl_key) else "degraded",
        "wellfound": "ok" if has_firecrawl_key else "degraded",
    }
    return {
        "status": "ok",
        "service": "discovery",
        "version": "1.0.0",
        "sources": sources_health,
    }
