"""
services/discovery/src/pipeline.py

Pipeline runner for job discovery.
Implements Step 2.1 and Step 2.2 of Phase 2.
"""

from __future__ import annotations

import concurrent.futures
import logging
import secrets
import threading
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from packages.contracts.pydantic.models import (
    Attribution,
    Job as PydanticJob,
    JobType,
    ParsedQuery as PydanticParsedQuery,
    SearchResult,
    SourceStatusDetail,
    Status1,
    Status2,
)
try:
    from src.config import get_logger, settings
    from src.events import emit
    from src.processors.data_normalizer import DataNormalizer
    from src.processors.deduplicator import Deduplicator
    from src.processors.query_parser import ParsedQuery, QueryParser
    from src.scrapers import NaukriScraper, RemoteOKScraper, WellfoundScraper
    from src.scrapers.wellfound_scraper import FirecrawlQuotaExceeded
    from src.scrapers.naukri_scraper import NaukriDegradedError
    from src.storage.csv_writer import CSVWriter
    from src.storage.db import persist_search_and_jobs
except ModuleNotFoundError:
    # Relative imports when loaded as services.discovery.src.pipeline in tests
    from .config import get_logger, settings  # type: ignore[no-redef]
    from .events import emit  # type: ignore[no-redef]
    from .processors.data_normalizer import DataNormalizer  # type: ignore[no-redef]
    from .processors.deduplicator import Deduplicator  # type: ignore[no-redef]
    from .processors.query_parser import ParsedQuery, QueryParser  # type: ignore[no-redef]
    from .scrapers import NaukriScraper, RemoteOKScraper, WellfoundScraper  # type: ignore[no-redef]
    from .scrapers.wellfound_scraper import FirecrawlQuotaExceeded  # type: ignore[no-redef]
    from .scrapers.naukri_scraper import NaukriDegradedError  # type: ignore[no-redef]
    from .storage.csv_writer import CSVWriter  # type: ignore[no-redef]
    from .storage.db import persist_search_and_jobs  # type: ignore[no-redef]

logger = get_logger(__name__)


@dataclass
class SearchOutcome:
    """Canonical outcome of a job search execution."""

    search_id: str
    status: str
    parsed_query: Dict[str, Any]
    source_status: Dict[str, Dict[str, Any]]
    jobs: List[Dict[str, Any]]
    attribution: List[Dict[str, str]] = field(default_factory=list)
    export_csv: Optional[str] = None
    progress_text: Optional[str] = None
    error: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "search_id": self.search_id,
            "status": self.status,
            "parsed_query": self.parsed_query,
            "source_status": self.source_status,
            "jobs": self.jobs,
            "attribution": self.attribution,
            "export_csv": self.export_csv,
            "progress_text": self.progress_text,
            "error": self.error,
        }

    def to_pydantic(self) -> SearchResult:
        """Converts into authoritative Pydantic SearchResult model."""
        source_status_models = {}
        for src, status_data in self.source_status.items():
            raw_status = status_data.get("status", "failed")
            # "queued" and "running" are intermediate states not in Status1; map to degraded for schema compat
            if raw_status not in ("ok", "degraded", "failed"):
                raw_status = "degraded"
            source_status_models[src] = SourceStatusDetail(
                status=Status1(raw_status),
                count=status_data.get("count", 0),
                error=status_data.get("error"),
            )

        attr_models = [Attribution(**a) for a in self.attribution]
        job_models = []
        # Fields allowed by the Job Pydantic model (extra='forbid')
        _JOB_ALLOWED_FIELDS = {
            "job_id", "search_id", "title", "company", "location", "description",
            "description_html_removed", "salary", "url", "apply_url", "posted_date",
            "job_type", "tags", "source", "also_found_on", "listing_contacts", "scraped_at",
        }
        # Fields allowed by ListingContact model (extra='forbid')
        _CONTACT_ALLOWED_FIELDS = {"kind", "value", "origin"}

        for j in self.jobs:
            if hasattr(j, "to_pydantic"):
                job_models.append(j.to_pydantic())
            elif isinstance(j, dict):
                # Strip any extra fields not in the Job schema
                job_data = {k: v for k, v in j.items() if k in _JOB_ALLOWED_FIELDS}

                # Normalize job_type enum
                jt = job_data.get("job_type", "unknown")
                if isinstance(jt, str):
                    try:
                        job_data["job_type"] = JobType(jt.replace("_", "-"))
                    except Exception:
                        job_data["job_type"] = JobType.unknown

                # Sanitize listing_contacts: strip extra keys (e.g. 'email') each contact dict may carry
                raw_contacts = job_data.get("listing_contacts") or []
                if isinstance(raw_contacts, str):
                    import json as _json
                    try:
                        raw_contacts = _json.loads(raw_contacts)
                    except Exception:
                        raw_contacts = []
                sanitized_contacts = []
                for c in raw_contacts:
                    if isinstance(c, dict):
                        sanitized_contacts.append({k: v for k, v in c.items() if k in _CONTACT_ALLOWED_FIELDS})
                job_data["listing_contacts"] = sanitized_contacts

                # Ensure required string fields are never None
                for field in ("title", "company", "location", "description", "url", "source", "scraped_at"):
                    if not job_data.get(field):
                        job_data[field] = job_data.get(field) or ""

                try:
                    job_models.append(PydanticJob(**job_data))
                except Exception as exc:
                    logger.warning("Skipping malformed job during to_pydantic: %s — %s", job_data.get("job_id"), exc)
            else:
                try:
                    job_models.append(PydanticJob(**j))
                except Exception as exc:
                    logger.warning("Skipping non-dict job during to_pydantic: %s", exc)

        progress_text = self.progress_text
        if progress_text is None:
            if self.status == "completed":
                role_label = "role" if len(job_models) == 1 else "roles"
                progress_text = f"Completed: {len(job_models)} {role_label} found"
            elif self.status == "failed":
                progress_text = "Search failed across job sources"

        return SearchResult(
            search_id=self.search_id,
            status=Status2(self.status),
            source_status=source_status_models,
            jobs=job_models,
            attribution=attr_models,
            export_csv=self.export_csv,
            progress_text=progress_text,
            error=self.error,
        )


def mint_search_id() -> str:
    """Generates canonical search_id: srch_ + random hex."""
    return f"srch_{secrets.token_hex(8)}"


def parse_search_query(query_str: str) -> Dict[str, Any]:
    """Parses natural-language query and builds URLs matching ParsedQuery schema."""
    parser = QueryParser()
    parsed = parser.parse(query_str)

    role = parsed.keywords or query_str
    role_slug = parser.role_slug(role)
    locations = parsed.locations or ["remote"]
    primary_location = locations[0]
    loc_slug = parser.location_slug(primary_location)

    naukri_urls = parser.build_naukri_urls(parsed)
    naukri_url = naukri_urls[0] if naukri_urls else f"https://www.naukri.com/{role_slug}-jobs"
    wellfound_url = f"https://wellfound.com/role/l/{role_slug}/{loc_slug}"

    aliases = []
    if "intern" in role.lower():
        clean_role = role.lower().replace("intern", "").strip()
        aliases = [f"{clean_role} intern", f"{clean_role} engineer intern"]

    return {
        "role": role,
        "role_aliases": aliases,
        "location": primary_location,
        "urls": {
            "naukri": naukri_url,
            "wellfound": wellfound_url,
        },
    }


def run_search(
    query: str,
    sources: Optional[List[str]] = None,
    limit: int = 25,
    max_age_days: int = 14,
    search_id: Optional[str] = None,
    on_progress=None,  # Callable[[str, List, Dict], None] — called after each source completes
) -> SearchOutcome:
    """
    Executes a complete job search across requested sources.
    Handles per-source failures gracefully (reporting degraded/failed per source).
    Deduplicates and assigns stable job_ids.
    Persists to DB incrementally (after each source) and writes CSV export.

    Args:
        on_progress: Optional callback invoked after each source completes:
            on_progress(source_name: str, new_jobs: List[Dict], source_status: Dict)
            Used by the API layer to push partial results to _ACTIVE_SEARCHES immediately.
    """
    sid = search_id or mint_search_id()
    requested_sources = [s.lower().strip() for s in (sources or ["naukri", "remoteok", "wellfound"])]

    logger.info("Starting run_search [%s] query: '%s', sources: %s", sid, query, requested_sources)

    parsed_query = parse_search_query(query)
    parsed_locations = QueryParser().parse(query).locations
    role = parsed_query["role"]
    locations = parsed_locations or ([parsed_query["location"]] if parsed_query["location"] else ["remote"])

    all_raw_jobs = []
    all_unique_jobs: List[Dict[str, Any]] = []  # Accumulates deduplicated jobs across sources
    source_status: Dict[str, Dict[str, Any]] = {}

    def _persist_source_batch(source_name: str, raw_jobs_batch: list) -> List[Dict[str, Any]]:
        """Normalize, deduplicate, and immediately persist a source's batch to DB."""
        if not raw_jobs_batch:
            return []
        raw_dicts = []
        for item in raw_jobs_batch:
            if hasattr(item, "to_canonical_dict"):
                raw_dicts.append(item.to_canonical_dict())
            elif hasattr(item, "to_dict"):
                try:
                    raw_dicts.append(item.to_dict(canonical=True))
                except TypeError:
                    raw_dicts.append(item.to_dict())
            elif isinstance(item, dict):
                raw_dicts.append(item)

        normalizer = DataNormalizer()
        normalized = normalizer.normalize_jobs(raw_dicts)

        deduplicator = Deduplicator()
        # Deduplicate within batch AND against already-accumulated jobs
        combined = all_unique_jobs + normalized
        combined_unique = deduplicator.deduplicate_jobs(combined)
        # Preserve merged metadata (also_found_on, combined tags, upgraded quality) on all_unique_jobs
        existing_by_key = {(j.get("job_id") or j.get("url")): j for j in all_unique_jobs}
        new_jobs = [j for j in combined_unique if (j.get("job_id") or j.get("url")) not in existing_by_key]
        updated_existing = [
            j for j in combined_unique
            if (j.get("job_id") or j.get("url")) in existing_by_key
            and j != existing_by_key[j.get("job_id") or j.get("url")]
        ]
        all_unique_jobs[:] = combined_unique

        for job in combined_unique:
            if not job.get("search_id"):
                job["search_id"] = sid

        # Persist net-new and merged/upgraded jobs immediately so UI sees them while other scrapers run
        jobs_to_persist = new_jobs + updated_existing
        try:
            persist_search_and_jobs(
                search_id=sid,
                query=query,
                parsed_query=parsed_query,
                source_status=source_status,  # partial — only completed sources so far
                jobs=jobs_to_persist,
            )
            logger.info("Persisted %d new (%d merged) jobs from source '%s' to DB", len(new_jobs), len(updated_existing), source_name)
        except Exception as persist_exc:
            logger.warning("Failed to persist batch from source '%s': %s", source_name, persist_exc)

        return new_jobs

    state_lock = threading.Lock()

    def _run_remoteok() -> None:
        try:
            remoteok = RemoteOKScraper()
            jobs = remoteok.scrape_jobs(keywords=[role], locations=locations)
            ro_err = getattr(remoteok, "last_error", None)
            capped_jobs = jobs[:limit] if limit > 0 else jobs
            with state_lock:
                if not capped_jobs and ro_err:
                    source_status["remoteok"] = {
                        "status": "degraded",
                        "count": 0,
                        "error": ro_err,
                    }
                    if on_progress:
                        on_progress("remoteok", [], source_status)
                else:
                    source_status["remoteok"] = {
                        "status": "ok",
                        "count": len(capped_jobs),
                        "error": None,
                    }
                    new_from_remoteok = _persist_source_batch("remoteok", capped_jobs)
                    if on_progress:
                        on_progress("remoteok", new_from_remoteok, source_status)
        except Exception as exc:
            logger.warning("RemoteOK scraping failed: %s", exc)
            with state_lock:
                source_status["remoteok"] = {
                    "status": "failed",
                    "count": 0,
                    "error": str(exc),
                }
                if on_progress:
                    on_progress("remoteok", [], source_status)

    def _run_naukri() -> None:
        try:
            naukri = NaukriScraper()
            jobs = naukri.scrape_jobs(keywords=[role], locations=locations)
            capped_jobs = jobs[:limit] if limit > 0 else jobs
            naukri_err = getattr(naukri, "last_error", None)
            with state_lock:
                if not capped_jobs and naukri_err:
                    source_status["naukri"] = {
                        "status": "degraded",
                        "count": 0,
                        "error": naukri_err,
                    }
                    if on_progress:
                        on_progress("naukri", [], source_status)
                else:
                    source_status["naukri"] = {
                        "status": "ok",
                        "count": len(capped_jobs),
                        "error": None,
                    }
                    new_from_naukri = _persist_source_batch("naukri", capped_jobs)
                    if on_progress:
                        on_progress("naukri", new_from_naukri, source_status)
        except (NaukriDegradedError, RuntimeError) as exc:
            logger.warning("Naukri degraded: %s", exc)
            with state_lock:
                source_status["naukri"] = {
                    "status": "degraded",
                    "count": 0,
                    "error": "chrome_not_available",
                }
                if on_progress:
                    on_progress("naukri", [], source_status)
        except Exception as exc:
            logger.warning("Naukri scraping error: %s", exc)
            with state_lock:
                source_status["naukri"] = {
                    "status": "degraded",
                    "count": 0,
                    "error": str(exc),
                }
                if on_progress:
                    on_progress("naukri", [], source_status)

    def _run_wellfound() -> None:
        try:
            wellfound = WellfoundScraper()
            jobs = wellfound.scrape_jobs(keywords=[role], locations=locations)
            wf_err = getattr(wellfound, "last_error", None)
            capped_jobs = jobs[:limit] if limit > 0 else jobs
            if not capped_jobs and wf_err:
                with state_lock:
                    source_status["wellfound"] = {
                        "status": "degraded",
                        "count": 0,
                        "error": wf_err,
                    }
                    if on_progress:
                        on_progress("wellfound", [], source_status)
            else:
                with state_lock:
                    source_status["wellfound"] = {
                        "status": "ok",
                        "count": len(capped_jobs),
                        "error": None,
                    }
                    new_from_wellfound = _persist_source_batch("wellfound", capped_jobs)
                    if on_progress:
                        on_progress("wellfound", new_from_wellfound, source_status)
        except FirecrawlQuotaExceeded as exc:
            logger.warning("Wellfound Firecrawl quota exceeded: %s", exc)
            with state_lock:
                source_status["wellfound"] = {
                    "status": "degraded",
                    "count": 0,
                    "error": "firecrawl_quota_exceeded",
                }
                if on_progress:
                    on_progress("wellfound", [], source_status)
        except Exception as exc:
            logger.warning("Wellfound scraping error: %s", exc)
            err_str = str(exc).lower()
            mapped_error = "firecrawl_quota_exceeded" if "quota" in err_str or "credit" in err_str or "429" in err_str else str(exc)
            with state_lock:
                source_status["wellfound"] = {
                    "status": "degraded",
                    "count": 0,
                    "error": mapped_error,
                }
                if on_progress:
                    on_progress("wellfound", [], source_status)

    source_runners = []
    if "remoteok" in requested_sources:
        source_runners.append(_run_remoteok)
    if "naukri" in requested_sources:
        source_runners.append(_run_naukri)
    if "wellfound" in requested_sources:
        source_runners.append(_run_wellfound)

    if len(source_runners) == 1:
        source_runners[0]()
    elif source_runners:
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(source_runners)) as executor:
            futures = [executor.submit(fn) for fn in source_runners]
            concurrent.futures.wait(futures)

    # all_unique_jobs already deduplicated and persisted per-source above
    unique_jobs = all_unique_jobs

    attribution = (
        [
            {
                "source": "remoteok",
                "text": "Jobs via Remote OK",
                "url": "https://remoteok.com",
            }
        ]
        if "remoteok" in requested_sources or any(j.get("source") == "remoteok" for j in unique_jobs)
        else []
    )

    # Write CSV export
    export_csv = None
    try:
        csv_writer = CSVWriter()
        export_csv = csv_writer.write_jobs(
            unique_jobs,
            keywords=[role],
            locations=locations,
            query=query,
        )
    except Exception as exc:
        logger.warning("CSV export failed for search %s: %s", sid, exc)

    # Final upsert: update source_status to final state for all sources.
    # Individual job rows were already written per-source; this call only updates
    # the searches row with the final consolidated source_status (no duplicate job inserts
    # due to ON CONFLICT DO UPDATE in persist_search_and_jobs).
    try:
        persist_search_and_jobs(
            search_id=sid,
            query=query,
            parsed_query=parsed_query,
            source_status=source_status,
            jobs=[],  # Jobs already persisted per-source; skip re-inserting
        )
    except Exception as exc:
        logger.warning("Final search record update failed for %s: %s", sid, exc)

    # Audit Events: emit job.discovered for each job and search.completed asynchronously
    # so search completion is not delayed by remote database round-trips
    def _emit_events_bg() -> None:
        for j in unique_jobs:
            try:
                emit(
                    type="job.discovered",
                    job_id=j["job_id"],
                    ref={"search_id": sid},
                    payload={
                        "title": j["title"],
                        "company": j["company"],
                        "source": j["source"],
                        "location": j["location"],
                    },
                    actor="worker",
                )
            except Exception:
                pass

        try:
            emit(
                type="search.completed",
                ref={"search_id": sid},
                payload={
                    "query": query,
                    "total_jobs": len(unique_jobs),
                    "source_status": source_status,
                },
                actor="worker",
            )
        except Exception:
            pass

    threading.Thread(target=_emit_events_bg, daemon=True).start()

    all_failed = bool(source_status) and all(
        st.get("status") == "failed" for st in source_status.values()
    )
    final_status = "failed" if (all_failed and len(unique_jobs) == 0) else "completed"
    error_msg: Optional[str] = None
    if final_status == "failed":
        failed_details = [
            f"{src}: {st['error']}"
            for src, st in source_status.items()
            if st.get("error")
        ]
        error_msg = "; ".join(failed_details) or "All job sources failed to return results"

    outcome = SearchOutcome(
        search_id=sid,
        status=final_status,
        parsed_query=parsed_query,
        source_status=source_status,
        jobs=unique_jobs,
        attribution=attribution,
        export_csv=export_csv,
        progress_text=(
            f"Completed: {len(unique_jobs)} {'role' if len(unique_jobs) == 1 else 'roles'} found"
            if final_status == "completed"
            else "Search failed across job sources"
        ),
        error=error_msg,
    )

    logger.info("run_search [%s] completed with %d jobs", sid, len(unique_jobs))
    return outcome


__all__ = ["run_search", "SearchOutcome", "parse_search_query", "mint_search_id"]
