"""
services/discovery/src/models/job.py

Unified data model for job information across all platforms.
Implements Contract ② of Architecture / Phase 2.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Dict, List, Optional

from packages.contracts.pydantic.id import mint_job_id
from packages.contracts.pydantic.models import Job as PydanticJob, JobType, ListingContact


@dataclass
class Job:
    """Unified opportunity record for Job Search Copilot."""

    # Core job information
    title: str
    company: str
    location: str
    description: str
    url: str
    source: str

    # Canonical identification and provenance
    job_id: Optional[str] = None
    search_id: Optional[str] = None
    apply_url: Optional[str] = None
    posted_date: Optional[str] = None
    job_type: str = "unknown"
    salary: str = "Not specified"
    description_html_removed: bool = True
    tags: List[str] = field(default_factory=list)
    also_found_on: List[str] = field(default_factory=list)
    listing_contacts: List[Dict[str, Any]] = field(default_factory=list)
    scraped_at: Optional[str] = None

    # Legacy fields preserved for backward compatibility
    salary_min: Optional[int] = None
    salary_max: Optional[int] = None
    company_logo: str = ""

    def __post_init__(self):
        """Validate and clean data after initialization."""
        self.title = self.title.strip() if self.title else ""
        self.company = self.company.strip() if self.company else ""
        self.location = self.location.strip() if self.location else ""
        self.description = self.description.strip() if self.description else ""
        self.url = self.url.strip() if self.url else ""
        self.source = str(self.source).lower().strip() if self.source else "unknown"

        if not self.salary:
            self.salary = "Not specified"
        else:
            self.salary = self.salary.strip()

        if self.posted_date:
            self.posted_date = self.posted_date.strip()

        if not self.job_type:
            self.job_type = "unknown"
        else:
            self.job_type = self.job_type.strip().lower()

        if not self.scraped_at:
            self.scraped_at = datetime.utcnow().isoformat() + "Z"

        if not self.apply_url:
            self.apply_url = self.url or None

        # Mint canonical job_id if not provided
        if not self.job_id:
            self.job_id = mint_job_id(
                url=self.url or self.apply_url,
                company=self.company,
                title=self.title,
                source=self.source,
                fallback={"company": self.company, "title": self.title, "source": self.source},
            )

    def to_canonical_dict(self) -> Dict[str, Any]:
        """Convert Job object to dictionary matching canonical Contract ②."""
        return {
            "job_id": self.job_id,
            "search_id": self.search_id,
            "title": self.title,
            "company": self.company,
            "location": self.location,
            "description": self.description,
            "description_html_removed": self.description_html_removed,
            "salary": self.salary,
            "url": self.url,
            "apply_url": self.apply_url,
            "posted_date": self.posted_date,
            "job_type": self.job_type,
            "tags": list(self.tags),
            "source": self.source,
            "also_found_on": list(self.also_found_on),
            "scraped_at": self.scraped_at,
            "listing_contacts": list(self.listing_contacts),
        }

    def to_dict(self, canonical: bool = False) -> Dict[str, Any]:
        """Convert Job object to dictionary. If canonical=False (default), returns legacy 10 keys for backward compatibility."""
        if canonical:
            return self.to_canonical_dict()
        return {
            "title": self.title,
            "company": self.company,
            "location": self.location,
            "description": self.description,
            "salary": self.salary,
            "url": self.url,
            "posted_date": self.posted_date,
            "job_type": self.job_type,
            "source": self.source,
            "scraped_at": self.scraped_at,
        }

    def to_pydantic(self) -> PydanticJob:
        """Converts this Job instance into the authoritative Pydantic Job model."""
        data = self.to_canonical_dict()
        try:
            jt = JobType(str(self.job_type).replace("_", "-"))
        except Exception:
            jt = JobType.unknown
        data["job_type"] = jt

        contacts = []
        for c in self.listing_contacts:
            contacts.append(ListingContact(**c))
        data["listing_contacts"] = contacts

        return PydanticJob(**data)


__all__ = ["Job"]