"""
services/discovery/src/processors/data_normalizer.py

Data normalizer for standardizing job data across different platforms.
Implements Step 2.2 of Phase 2.
"""

from __future__ import annotations

import html
import logging
import re
from datetime import datetime
from typing import Any, Dict, List, Optional
from bs4 import BeautifulSoup

from ..config import get_logger
from .contacts import extract_listing_contacts

logger = get_logger(__name__)

BULLET_GLYPH_PATTERN = re.compile(r"[\u2022\u2023\u25e6\u2043\u2219\u22c5\u00b7\u25aa\u25ab\u25cf\u25c6\u25fe\u27a2\u2794\u27a4•·⁃●▪■◆]")


class DataNormalizer:
    """Normalizes job data from different platforms to a standard format."""

    def __init__(self):
        """Initialize the data normalizer."""
        self.logger = get_logger(__name__)

    def normalize_jobs(self, jobs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """
        Normalize a list of job dictionaries.

        Args:
            jobs: List of job dictionaries from various sources

        Returns:
            List of normalized job dictionaries
        """
        self.logger.info(f"Normalizing {len(jobs)} jobs")

        normalized_jobs = []
        for job in jobs:
            try:
                normalized_job = self.normalize_single_job(job)
                normalized_jobs.append(normalized_job)
            except Exception as e:
                self.logger.error(f"Error normalizing job: {e}")
                continue

        self.logger.info(f"Successfully normalized {len(normalized_jobs)} jobs")
        return normalized_jobs

    def normalize_single_job(self, job: Dict[str, Any]) -> Dict[str, Any]:
        """
        Normalize a single job dictionary into the canonical contract format.
        """
        raw_description = job.get("description", "")
        clean_desc, html_removed = self.clean_description(raw_description)

        # Normalize tags
        raw_tags = job.get("tags") or []
        if isinstance(raw_tags, str):
            tags = [t.strip().lower() for t in raw_tags.split(",") if t.strip()]
        else:
            tags = [str(t).strip().lower() for t in raw_tags if str(t).strip()]

        # Ensure description is never empty (strictly from real job fields without inventing cities/companies)
        if not clean_desc or len(clean_desc.strip()) < 15:
            norm_title = self._normalize_title(job.get("title", "")) or "Open Role"
            norm_company = self._normalize_company(job.get("company", ""))
            norm_location = self._normalize_location(job.get("location", "")) or "Location Not Specified"
            norm_salary = self._normalize_salary(job.get("salary", "")) or "Not specified"
            norm_source = str(job.get("source", "job platform")).title()
            tags_snippet = ", ".join(tags) if tags else ""
            header_line = (
                f"{norm_company} is hiring for {norm_title} ({norm_location})."
                if norm_company
                else f"Hiring for {norm_title} ({norm_location})."
            )
            detail_lines = [
                header_line,
                f"- Role: {norm_title}",
                *( [f"- Company: {norm_company}"] if norm_company else [] ),
                f"- Location: {norm_location}",
                *( [f"- Skills: {tags_snippet}"] if tags_snippet else [] ),
                f"- Compensation: {norm_salary}",
                f"- Source: {norm_source}",
            ]
            clean_desc = "\n".join(detail_lines)

        # Listing contacts extracted strictly from verbatim description text
        contacts = job.get("listing_contacts")
        if contacts is None:
            contacts = extract_listing_contacts(raw_description or clean_desc)

        norm_source = str(job.get("source", "unknown")).lower().strip()
        norm_title = self._normalize_title(job.get("title", ""))
        norm_company = self._normalize_company(job.get("company", ""))
        norm_url = self._normalize_job_url(job.get("url", ""), norm_source, norm_title, norm_company)
        raw_apply = (job.get("apply_url") or "").strip()
        norm_apply = self._normalize_job_url(raw_apply, norm_source, norm_title, norm_company) if raw_apply else norm_url

        normalized = {
            "title": norm_title,
            "company": norm_company,
            "location": self._normalize_location(job.get("location", "")),
            "description": clean_desc,
            "description_html_removed": html_removed,
            "salary": self._normalize_salary(job.get("salary", "")),
            "url": norm_url,
            "apply_url": norm_apply or None,
            "posted_date": self._normalize_date(job.get("posted_date", job.get("posting_date", ""))),
            "job_type": self._normalize_job_type(job.get("job_type", "")),
            "tags": tags,
            "source": norm_source,
            "also_found_on": list(job.get("also_found_on") or []),
            "listing_contacts": contacts,
            "scraped_at": job.get("scraped_at") or datetime.utcnow().isoformat() + "Z",
        }

        # Preserve job_id and search_id if already present
        if "job_id" in job:
            normalized["job_id"] = job["job_id"]
        if "search_id" in job:
            normalized["search_id"] = job["search_id"]

        return normalized

    def clean_description(self, text: str) -> tuple[str, bool]:
        """
        Strips HTML tags, decodes entities, normalizes bullet glyphs, and collapses whitespace.
        Returns: (cleaned_text, html_was_removed)
        """
        if not text:
            return "", True

        had_html = False
        raw = text

        # Only invoke HTML parser when actual HTML/XML markup tags are present (never on plain math `<`/`>` bounds)
        if re.search(r"<\/?[a-zA-Z][^>]*>", raw):
            try:
                soup = BeautifulSoup(raw, "html.parser")
                for br in list(soup.find_all("br")):
                    br.replace_with("\n")
                for li in list(soup.find_all("li")):
                    li.insert_before("\n- ")
                    li.insert_after("\n")
                for blk in list(soup.find_all(["p", "div", "h1", "h2", "h3", "h4", "tr", "ul", "ol"])):
                    blk.insert_before("\n")
                    blk.insert_after("\n")
                raw = soup.get_text()
                had_html = True
            except Exception:
                # Regex fallback for HTML tag removal
                raw = re.sub(r"<[^>]+>", " ", raw)
                had_html = True

        # Unescape HTML entities e.g. &amp;, &nbsp;, &gt;
        raw = html.unescape(raw)

        # Normalize bullet glyphs to standard hyphen bullets
        raw = BULLET_GLYPH_PATTERN.sub("-", raw)

        # Normalize lines
        lines = []
        for line in raw.splitlines():
            line_clean = re.sub(r"[ \t]+", " ", line).strip()
            if line_clean:
                # If bullet without leading space or dash
                if line_clean.startswith("-") and not line_clean.startswith("- "):
                    line_clean = "- " + line_clean[1:].strip()
                lines.append(line_clean)
            else:
                if lines and lines[-1] != "":
                    lines.append("")

        # Recombine lines with clean paragraph breaks (max 2 consecutive newlines)
        result = "\n".join(lines).strip()
        return result, had_html

    def _normalize_title(self, title: str) -> str:
        """Normalize job title."""
        if not title:
            return ""
        # Strip excessive whitespace
        clean = re.sub(r"\s+", " ", title).strip()
        return clean

    def _normalize_company(self, company: str) -> str:
        """Normalize company name."""
        if not company:
            return ""
        return re.sub(r"\s+", " ", company).strip()

    def _normalize_location(self, location: str) -> str:
        """Normalize location information."""
        if not location:
            return ""

        clean = re.sub(r"\s+", " ", location).strip()
        remote_patterns = ["remote", "work from home", "wfh", "telecommute", "anywhere"]
        if any(pattern in clean.lower() for pattern in remote_patterns):
            return "Remote"

        return clean.title() if len(clean) > 3 and clean.islower() else clean

    def _normalize_description(self, description: str) -> str:
        """Normalize job description."""
        cleaned, _ = self.clean_description(description)
        return cleaned

    def _normalize_salary(self, salary: str) -> str:
        """Normalize salary information."""
        if not salary:
            return "Not specified"
        clean = re.sub(r"\s+", " ", salary).strip()
        if not clean or clean.lower() in ("none", "null", "not specified", "n/a", "-"):
            return "Not specified"
        return clean

    def _normalize_date(self, date_str: str) -> Optional[str]:
        """Normalize date string to ISO format (YYYY-MM-DD) if possible."""
        if not date_str:
            return None
        clean = date_str.strip()
        if not clean:
            return None
        # If already ISO date (e.g. 2026-10-22)
        match = re.match(r"^(\d{4}-\d{2}-\d{2})", clean)
        if match:
            return match.group(1)
        return clean

    def _normalize_job_type(self, job_type: str) -> str:
        """
        Normalize job type to canonical contract enum:
        'full-time', 'internship', 'contract', 'part-time', 'unknown'
        """
        if not job_type:
            return "unknown"

        jt = job_type.strip().lower()
        if "intern" in jt:
            return "internship"
        if "contract" in jt or "freelance" in jt or "temp" in jt:
            return "contract"
        if "part" in jt:
            return "part-time"
        if "full" in jt or "permanent" in jt:
            return "full-time"

        return "unknown"

    def _normalize_job_url(self, raw_url: str, source: str, title: str, company: str) -> str:
        """Ensure job URL is an absolute, navigable HTTPS URL to the actual job or platform search."""
        import urllib.parse
        raw = (raw_url or "").strip()
        src = (source or "").lower().strip()
        t = (title or "").strip()
        c = (company or "").strip()

        # Handle placeholders, unsafe schemes, or empty values
        lower_raw = raw.lower()
        if (
            not raw
            or raw in ("#", "/", "null", "undefined")
            or lower_raw.startswith(("javascript:", "data:", "vbscript:"))
            or "example.com" in lower_raw
            or "placeholder" in lower_raw
        ):
            return self._build_platform_fallback_url(src, t, c)

        # Handle protocol-relative URL
        if raw.startswith("//"):
            raw = f"https:{raw}"

        # Handle missing protocol or relative paths
        if not raw.startswith("http://") and not raw.startswith("https://"):
            if raw.startswith("www.") or any(raw.startswith(d) for d in ("naukri.com", "wellfound.com", "remoteok.com", "remoteok.io")):
                raw = f"https://{raw}"
            else:
                clean_path = raw if raw.startswith("/") else f"/{raw}"
                if src == "naukri" or "job-listings" in raw:
                    raw = f"https://www.naukri.com{clean_path}"
                elif src == "wellfound" or "/jobs/" in raw or "/role/" in raw:
                    raw = f"https://wellfound.com{clean_path}"
                elif src == "remoteok" or "remote-jobs" in raw:
                    raw = f"https://remoteok.com{clean_path}"
                else:
                    raw = f"https://{raw.lstrip('/')}"

        # If URL is only the bare homepage of a platform, fallback to search URL
        bare_domains = {
            "https://www.naukri.com", "https://www.naukri.com/", "https://naukri.com", "https://naukri.com/",
            "http://www.naukri.com", "http://www.naukri.com/", "https://wellfound.com", "https://wellfound.com/",
            "http://wellfound.com", "http://wellfound.com/", "https://remoteok.com", "https://remoteok.com/",
            "https://remoteok.io", "https://remoteok.io/", "http://remoteok.com", "http://remoteok.com/"
        }
        if raw.rstrip("/").lower() in bare_domains:
            return self._build_platform_fallback_url(src, t, c)

        return raw

    def _build_platform_fallback_url(self, source: str, title: str, company: str) -> str:
        import urllib.parse
        q = f"{title} {company}".strip()
        encoded_q = urllib.parse.quote(q)
        encoded_title = urllib.parse.quote(title or "engineer")

        if source == "naukri":
            return f"https://www.naukri.com/jobs-in-india?k={encoded_q or 'software%20developer'}"
        if source == "wellfound":
            return f"https://wellfound.com/jobs?q={encoded_q or 'startup'}"
        if source == "remoteok":
            return f"https://remoteok.com/remote-jobs?q={encoded_title}"
        return f"https://www.google.com/search?q={urllib.parse.quote(f'{q} job {source}'.strip())}"
