"""
services/discovery/src/processors/deduplicator.py

Deduplicator for removing duplicate job listings and merging cross-platform sources.
Implements Step 2.2 of Phase 2.

Features:
- Mint canonical job_id using packages.contracts.pydantic.id.mint_job_id.
- Cross-platform deduplication based on canonical job_id and normalized title/company.
- When duplicates are merged, keep the highest quality record and populate also_found_on.
"""

from __future__ import annotations

import logging
import re
from typing import Any, Dict, List, Optional, Set

from packages.contracts.pydantic.id import mint_job_id
from ..config import get_logger

logger = get_logger(__name__)


def _compute_record_quality(job: Dict[str, Any]) -> int:
    """Computes a quality score to select the best record when merging cross-platform duplicates."""
    score = 0
    desc = job.get("description") or ""
    score += min(len(desc) // 100, 15)  # Longer description up to 15 pts

    if job.get("apply_url") and job.get("apply_url") != job.get("url"):
        score += 5
    if job.get("listing_contacts"):
        score += 5
    if job.get("tags"):
        score += min(len(job.get("tags")), 5)
    if job.get("salary") and job.get("salary") != "Not specified":
        score += 3
    if job.get("posted_date"):
        score += 2

    return score


class Deduplicator:
    """Removes duplicate job listings from aggregated data and populates canonical fields."""

    def __init__(self):
        """Initialize the deduplicator."""
        self.logger = get_logger(__name__)
        self.seen_job_ids: Set[str] = set()

    def mint_id_for_job(self, job: Dict[str, Any]) -> str:
        """Mints canonical job_id for a job dictionary."""
        url = job.get("url") or job.get("apply_url")
        fallback = {
            "company": job.get("company", ""),
            "title": job.get("title", ""),
            "source": job.get("source", ""),
        }
        return mint_job_id(
            url=url,
            company=fallback["company"],
            title=fallback["title"],
            source=fallback["source"],
            fallback=fallback,
        )

    def _fuzzy_signature(self, job: Dict[str, Any]) -> str:
        """Normalized title and company signature for matching across sources."""
        title = re.sub(r"[^a-z0-9]+", "", (job.get("title") or "").lower())
        company = re.sub(r"[^a-z0-9]+", "", (job.get("company") or "").lower())
        return f"{company}|{title}"

    def deduplicate_jobs(self, jobs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """
        Deduplicates jobs, merging duplicates across platforms.
        Sets job_id and also_found_on on each returned record.
        """
        self.logger.info(f"Deduplicating {len(jobs)} jobs")

        # Map by canonical job_id and by fuzzy signature
        by_id: Dict[str, Dict[str, Any]] = {}
        by_sig: Dict[str, str] = {}  # signature -> canonical job_id

        for job in jobs:
            job_copy = dict(job)

            # Ensure job_id exists
            if not job_copy.get("job_id"):
                job_copy["job_id"] = self.mint_id_for_job(job_copy)

            jid = job_copy["job_id"]
            sig = self._fuzzy_signature(job_copy)

            # Check if we have seen this job either by id or by fuzzy signature
            existing_id = None
            if jid in by_id:
                existing_id = jid
            elif sig and sig in by_sig:
                existing_id = by_sig[sig]

            if existing_id is None:
                # New unique job
                job_copy.setdefault("also_found_on", [])
                by_id[jid] = job_copy
                if sig:
                    by_sig[sig] = jid
                self.seen_job_ids.add(jid)
            else:
                # Merge duplicate with existing record
                existing = by_id[existing_id]
                new_source = job_copy.get("source")
                existing_source = existing.get("source")

                existing_also = set(existing.get("also_found_on") or [])
                new_also = set(job_copy.get("also_found_on") or [])

                # Compare record quality
                existing_quality = _compute_record_quality(existing)
                new_quality = _compute_record_quality(job_copy)

                if new_quality > existing_quality:
                    # Upgrade to higher quality record but keep stable existing_id if already established
                    merged = dict(job_copy)
                    merged["job_id"] = existing_id
                    if existing_source and existing_source != merged.get("source"):
                        existing_also.add(existing_source)
                    merged["also_found_on"] = sorted(list(existing_also.union(new_also) - {merged.get("source")}))

                    # Merge contacts and tags
                    existing_contacts = {c.get("value"): c for c in (existing.get("listing_contacts") or [])}
                    for c in (job_copy.get("listing_contacts") or []):
                        if c.get("value") not in existing_contacts:
                            existing_contacts[c.get("value")] = c
                    merged["listing_contacts"] = list(existing_contacts.values())

                    merged_tags = sorted(list(set(existing.get("tags") or []).union(set(job_copy.get("tags") or []))))
                    merged["tags"] = merged_tags

                    by_id[existing_id] = merged
                else:
                    # Keep existing record and append new source
                    if new_source and new_source != existing_source:
                        existing_also.add(new_source)
                    existing_also.update(new_also)
                    existing["also_found_on"] = sorted(list(existing_also - {existing_source}))

                    # Merge any additional contacts
                    existing_contacts = {c.get("value"): c for c in (existing.get("listing_contacts") or [])}
                    for c in (job_copy.get("listing_contacts") or []):
                        if c.get("value") not in existing_contacts:
                            existing_contacts[c.get("value")] = c
                    existing["listing_contacts"] = list(existing_contacts.values())

                    # Merge tags
                    existing["tags"] = sorted(list(set(existing.get("tags") or []).union(set(job_copy.get("tags") or []))))

        unique_jobs = list(by_id.values())
        duplicates_count = len(jobs) - len(unique_jobs)
        self.logger.info(f"Removed {duplicates_count} duplicates, {len(unique_jobs)} unique jobs remain")
        return unique_jobs

    def reset(self):
        """Reset the seen job IDs."""
        self.seen_job_ids.clear()
        self.logger.info("Deduplicator reset")


__all__ = ["Deduplicator"]