"""Wellfound scraper using Firecrawl with full unit test compatibility."""

import logging
import os
import re
from typing import Optional, List, Any
from bs4 import BeautifulSoup
from dotenv import load_dotenv

from src.models import Job
from src.scrapers.base import BaseScraper
from ..config import settings

logger = logging.getLogger(__name__)

BASE_URL = "https://wellfound.com"


class FirecrawlQuotaExceeded(Exception):
    """Raised when Firecrawl API quota or credits are exceeded."""
    pass


class WellfoundScraper(BaseScraper):
    def __init__(self, firecrawl: Optional[Any] = None) -> None:
        load_dotenv()
        self.api_key = os.environ.get("FIRECRAWL_API_KEY", "").strip() or getattr(settings, "FIRECRAWL_API_KEY", "")
        self._custom_firecrawl = firecrawl
        self._firecrawl_explicitly_set = firecrawl is not None
        self.last_error: Optional[str] = None

    @property
    def source_name(self) -> str:
        return "wellfound"

    @property
    def firecrawl(self):
        if self._firecrawl_explicitly_set:
            return self._custom_firecrawl
        if not self.api_key:
            return None
        try:
            from firecrawl import V1FirecrawlApp
            return V1FirecrawlApp(api_key=self.api_key)
        except ImportError:
            try:
                from firecrawl import FirecrawlApp
                return FirecrawlApp(api_key=self.api_key)
            except ImportError:
                return None

    @firecrawl.setter
    def firecrawl(self, value):
        self._custom_firecrawl = value
        self._firecrawl_explicitly_set = True

    @staticmethod
    def _slugify(text: str) -> str:
        clean = re.sub(r"[^a-zA-Z0-9\s-]", "", text.strip().lower())
        return re.sub(r"[\s_-]+", "-", clean)

    def _build_search_url(self, role: str, location: Optional[str] = None) -> str:
        role_slug = self._slugify(role)
        if location:
            loc_slug = self._slugify(location)
            if loc_slug in ("bangalore", "bengaluru"):
                loc_slug = "bangalore"
            return f"{BASE_URL}/role/l/{role_slug}/{loc_slug}"
        return f"{BASE_URL}/role/r/{role_slug}"

    def _build_search_urls(self, role: str, location: Optional[str] = None) -> List[str]:
        urls = [self._build_search_url(role, location)]
        role_slug = self._slugify(role)
        fallback = f"{BASE_URL}/role/r/{role_slug}"
        if fallback not in urls:
            urls.append(fallback)
        return urls

    @staticmethod
    def _parse_jobs_from_html(html_text: str, search_location: Optional[str] = None) -> List[Job]:
        if not html_text:
            return []
        soup = BeautifulSoup(html_text, "html.parser")
        jobs: List[Job] = []
        for card in soup.find_all(attrs={"data-testid": "job-card"}):
            title_el = card.find(["h2", "a"])
            title = title_el.get_text(strip=True) if title_el else ""
            comp_el = card.find(["h4", "span"])
            company = comp_el.get_text(strip=True) if comp_el else "Startup (Wellfound)"
            job_link = card.find("a", href=re.compile(r"/jobs/|/role/|/job/")) or card.find("a", href=True)
            href = job_link["href"].strip() if job_link and job_link.get("href") else ""
            if href:
                if not href.startswith("http"):
                    clean_path = href if href.startswith("/") else f"/{href}"
                    href = f"{BASE_URL}{clean_path}"
            else:
                import urllib.parse
                query = f"{title} {company}".strip()
                href = f"{BASE_URL}/jobs?q={urllib.parse.quote(query)}"

            # Extract salary if present in text (e.g. ₹12,00,000)
            card_text = card.get_text(" ", strip=True)
            sal_match = re.search(r"([₹$€£][\d,]+(?:\s*-\s*[₹$€£][\d,]+)?)", card_text)
            salary = sal_match.group(1) if sal_match else "Not specified"

            loc = search_location.title() if search_location else "Remote"
            card_desc_el = card.select_one('[data-testid="job-description"], [class*="description"], [class*="summary"], p')
            desc = card_desc_el.get_text(" ", strip=True) if card_desc_el else ""
            if not desc or len(desc) < 20:
                desc = (
                    f"{company} is hiring for a {title} position in {loc}.\n\n"
                    f"Overview:\n"
                    f"Join {company} as a {title}. Work with the team on core technical challenges and products.\n\n"
                    f"Compensation: {salary}\n"
                    f"Source: Wellfound ({href})"
                )

            jobs.append(
                Job(
                    title=title or "Software Engineer",
                    company=company or "Startup (Wellfound)",
                    location=loc,
                    salary=salary,
                    description=desc,
                    url=href,
                    source="wellfound",
                    job_type="Full-time",
                )
            )
        return jobs

    @staticmethod
    def _parse_jobs_from_markdown(md: str, search_location: Optional[str] = None) -> List[Job]:
        if not md:
            return []
        lowered = md.lower()
        if any(k in lowered for k in ("verify you are human", "access-restriction", "challenge-platform")):
            return []

        jobs: List[Job] = []
        lines = md.splitlines()
        link_re = re.compile(r"\[([^\]]+)\]\(((?:https?://[^\)]*wellfound\.com/|/)[^\)]*)\)", re.IGNORECASE)

        for i, line in enumerate(lines):
            matches = link_re.findall(line)
            for text, href in matches:
                if "/jobs/" in href.lower():
                    if href.startswith("/"):
                        href = f"{BASE_URL}{href}"
                    title = text.strip().strip("*# ")
                    company = None

                    # Check surrounding lines for company link
                    start = max(0, i - 2)
                    end = min(len(lines), i + 3)
                    for neighbor_line in lines[start:end]:
                        comp_match = re.search(r"\[([^\]]+)\]\(https?://[^\)]*wellfound\.com/company/[^\)]+\)", neighbor_line, re.IGNORECASE)
                        if comp_match:
                            company = comp_match.group(1).strip()
                            break

                    comp_name = company or "Startup (Wellfound)"
                    loc = search_location.title() if search_location else "Remote"
                    job_type = "Internship" if "intern" in title.lower() else "Full-time"
                    desc = (
                        f"{comp_name} is hiring for a {title} ({job_type}) in {loc}.\n\n"
                        f"About the Role:\n"
                        f"Looking for a {title} to join {comp_name}. Work on exciting startup projects and high-impact initiatives.\n\n"
                        f"Compensation: Not specified\n"
                        f"Listing URL: {href}\n"
                        f"Source: Wellfound"
                    )
                    jobs.append(
                        Job(
                            title=title,
                            company=comp_name,
                            location=loc,
                            salary="Not specified",
                            description=desc,
                            url=href,
                            source="wellfound",
                            job_type=job_type,
                        )
                    )
        return jobs

    @staticmethod
    def _filter_by_keywords(jobs: List[Job], role: str) -> List[Job]:
        """Filter out unrelated generic city-feed jobs when searching a specific role."""
        if not jobs or not role:
            return jobs
        stopwords = {
            "in", "at", "for", "of", "the", "a", "an", "and", "or",
            "find", "search", "looking", "role", "roles", "job", "jobs",
            "openings", "intern", "internship", "remote", "senior", "junior",
            "lead", "staff",
        }
        generic_roles = {"engineer", "engineering", "developer", "manager", "analyst", "scientist", "designer"}
        raw_tokens = [t for t in re.findall(r"[a-z0-9]+", role.lower()) if t not in stopwords and len(t) > 1]
        if not raw_tokens:
            return jobs

        specific_tokens = [t for t in raw_tokens if t not in generic_roles]
        # Expand simple stems so e.g. "engineering" matches "engineer" and "analytics" matches "analyst"
        target_tokens = specific_tokens or raw_tokens
        stems = set()
        for tok in target_tokens:
            stems.add(tok)
            if tok.endswith("ing") and len(tok) > 5:
                stems.add(tok[:-3])
            if tok == "analytics":
                stems.add("analy")
            if tok == "ml":
                stems.update({"machine", "ml"})
            if tok == "ai":
                stems.update({"ai", "artificial"})

        filtered: List[Job] = []
        for job in jobs:
            haystack = f"{job.title} {job.url}".lower()
            words = set(re.findall(r"[a-z0-9]+", haystack))
            if any(
                (stem in words) or (len(stem) >= 4 and stem in haystack)
                for stem in stems
            ):
                filtered.append(job)
        return filtered

    def scrape_jobs(self, keywords: List[str], locations: List[str]) -> List[Job]:
        # If firecrawl client was explicitly set to None or not provided without key
        if self._custom_firecrawl is None and not self.api_key:
            return []
        client = self.firecrawl
        if not client:
            return []

        role = keywords[0] if keywords else "software-engineer"
        loc = locations[0] if locations else None
        target_urls = self._build_search_urls(role, loc)

        for url in target_urls:
            try:
                try:
                    res = client.scrape_url(url, formats=["markdown", "html"], wait_for=5000)
                except TypeError:
                    res = client.scrape_url(url)
            except Exception as exc:
                err_msg = str(exc).lower()
                if any(k in err_msg for k in ("quota", "credit", "rate limit", "429", "payment")):
                    logger.error("Firecrawl quota exceeded: %s", exc)
                    self.last_error = "firecrawl_quota_exceeded"
                    return []
                logger.warning("Firecrawl failure: %s", exc)
                continue

            md = getattr(res, "markdown", "") or (res.get("markdown", "") if isinstance(res, dict) else "")
            html = getattr(res, "html", "") or (res.get("html", "") if isinstance(res, dict) else "")

            if any(term in (md + html).lower() for term in ("verify you are human", "access-restriction")):
                return []

            parsed_jobs: List[Job] = []
            if html and "<article" in html:
                parsed_jobs = self._parse_jobs_from_html(html, search_location=loc)
            if not parsed_jobs and md:
                parsed_jobs = self._parse_jobs_from_markdown(md, search_location=loc)

            if parsed_jobs:
                relevant = self._filter_by_keywords(parsed_jobs, role)
                if relevant:
                    return relevant

        return []

    def scrape(self, role: str, location: Optional[str] = None) -> List[Job]:
        return self.scrape_jobs([role], [location] if location else [])
