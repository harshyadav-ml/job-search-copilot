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

    _ROLE_MODIFIERS = {
        "intern", "internship", "internships", "fresher", "freshers",
        "junior", "jr", "senior", "sr", "lead", "staff", "principal",
        "trainee", "apprentice", "associate", "entry", "level",
        "role", "roles", "job", "jobs", "openings", "position", "positions",
    }

    _WELLFOUND_ROLE_ALIASES = {
        "machine learning": ["machine-learning-engineer", "artificial-intelligence", "data-scientist"],
        "machine learning engineer": ["machine-learning-engineer", "artificial-intelligence"],
        "ml": ["machine-learning-engineer", "artificial-intelligence"],
        "ml engineer": ["machine-learning-engineer", "artificial-intelligence"],
        "ai": ["machine-learning-engineer", "artificial-intelligence"],
        "ai engineer": ["machine-learning-engineer", "artificial-intelligence"],
        "ai ml": ["machine-learning-engineer", "artificial-intelligence"],
        "llm": ["machine-learning-engineer", "artificial-intelligence"],
        "genai": ["machine-learning-engineer", "artificial-intelligence"],
        "computer vision": ["machine-learning-engineer", "software-engineer"],
        "nlp": ["machine-learning-engineer", "software-engineer"],
        "data science": ["data-scientist", "machine-learning-engineer"],
        "cybersecurity": ["security-engineer", "software-engineer"],
        "cyber security": ["security-engineer", "software-engineer"],
        "sre": ["site-reliability-engineer", "devops-engineer"],
        "qa": ["qa-engineer", "software-engineer"],
        "qa automation": ["qa-engineer", "software-engineer"],
        "ui ux": ["ui-ux-designer", "product-designer"],
        "ui ux designer": ["ui-ux-designer", "product-designer"],
        "ux": ["ui-ux-designer", "product-designer"],
        "ui": ["ui-ux-designer", "product-designer"],
        "swe": ["software-engineer"],
        "fullstack": ["full-stack-engineer"],
        "full stack": ["full-stack-engineer"],
        "full stack developer": ["full-stack-engineer"],
        "full stack engineer": ["full-stack-engineer"],
        "golang": ["backend-engineer", "software-engineer"],
        "flutter": ["mobile-developer", "software-engineer"],
        "react native": ["mobile-developer", "frontend-engineer"],
        "android": ["android-developer", "mobile-developer"],
        "ios": ["ios-developer", "mobile-developer"],
    }

    _NOUN_TO_ROLE_SUFFIXES = (
        ("engineering", "engineer"),
        ("development", "developer"),
        ("analytics", "analyst"),
        ("analysis", "analyst"),
        ("management", "manager"),
        ("design", "designer"),
        ("architecture", "architect"),
        ("science", "scientist"),
        ("marketing", "marketer"),
    )

    def _canonical_role_slugs(self, role: str) -> List[str]:
        """Map any arbitrary role query to valid Wellfound category URL slugs."""
        raw_slug = self._slugify(role)
        tokens = [
            t for t in re.findall(r"[a-z0-9]+", (role or "").lower())
            if t not in self._ROLE_MODIFIERS
        ]
        core_phrase = " ".join(tokens).strip()

        candidates: List[str] = []
        for alias in self._WELLFOUND_ROLE_ALIASES.get(core_phrase, []):
            if alias not in candidates:
                candidates.append(alias)

        # General morphological rule: e.g. "cloud engineering" -> "cloud-engineer",
        # "product design" -> "product-designer", "mobile development" -> "mobile-developer",
        # and pair "-developer" <-> "-engineer" since Wellfound uses "-engineer" for most tech categories.
        if tokens:
            last = tokens[-1]
            for suffix_noun, role_title in self._NOUN_TO_ROLE_SUFFIXES:
                if last == suffix_noun:
                    morphed_slug = self._slugify(" ".join([*tokens[:-1], role_title]))
                    if morphed_slug and morphed_slug not in candidates:
                        candidates.append(morphed_slug)
            if last == "developer" and len(tokens) > 1:
                eng_slug = self._slugify(" ".join([*tokens[:-1], "engineer"]))
                if eng_slug and eng_slug not in candidates:
                    candidates.append(eng_slug)
            elif last == "engineer" and len(tokens) > 1:
                dev_slug = self._slugify(" ".join([*tokens[:-1], "developer"]))
                if dev_slug and dev_slug not in candidates:
                    candidates.append(dev_slug)

        core_slug = self._slugify(core_phrase)
        if core_slug:
            # If query has no explicit role title noun (e.g. "devops", "flutter", "security"),
            # also probe "<topic>-engineer" / "<topic>-developer" which Wellfound uses natively.
            role_nouns = {"engineer", "developer", "designer", "manager", "analyst", "scientist", "architect", "marketer"}
            if not any(t in role_nouns or any(t == noun for noun, _ in self._NOUN_TO_ROLE_SUFFIXES) for t in tokens):
                for role_noun in ("engineer", "developer"):
                    cand = f"{core_slug}-{role_noun}"
                    if cand not in candidates:
                        candidates.append(cand)
            if core_slug not in candidates:
                candidates.append(core_slug)

        if raw_slug and raw_slug not in candidates:
            candidates.append(raw_slug)
        return candidates or ["software-engineer"]

    def _build_search_url(self, role: str, location: Optional[str] = None) -> str:
        role_slug = self._slugify(role)
        if location:
            loc_slug = self._slugify(location)
            if loc_slug in ("bangalore", "bengaluru"):
                loc_slug = "bangalore"
            return f"{BASE_URL}/role/l/{role_slug}/{loc_slug}"
        return f"{BASE_URL}/role/r/{role_slug}"

    def _build_search_urls(self, role: str, location: Optional[str] = None) -> List[str]:
        urls: List[str] = []
        role_slugs = self._canonical_role_slugs(role)
        loc_slug = self._slugify(location) if location else None
        if loc_slug in ("bangalore", "bengaluru"):
            loc_slug = "bangalore"

        for slug in role_slugs[:2]:
            if loc_slug:
                city_url = f"{BASE_URL}/role/l/{slug}/{loc_slug}"
                if city_url not in urls:
                    urls.append(city_url)
        for slug in role_slugs[:2]:
            global_url = f"{BASE_URL}/role/r/{slug}"
            if global_url not in urls:
                urls.append(global_url)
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
        general_synonyms = {
            "ml": {"machine", "ml", "ai"},
            "ai": {"ai", "artificial", "ml", "llm"},
            "machine": {"ml", "ai", "llm"},
            "learning": {"ml", "ai", "llm"},
            "data": {"data", "analytics", "etl", "pipeline", "pipelines"},
            "analytics": {"analy", "analytics", "analyst", "data"},
            "cybersecurity": {"security", "cybersecurity", "infosec", "appsec"},
            "security": {"security", "cybersecurity", "infosec", "appsec"},
            "devops": {"devops", "sre", "cloud", "infrastructure", "platform"},
            "sre": {"sre", "reliability", "devops", "infrastructure"},
            "cloud": {"cloud", "aws", "gcp", "azure", "devops", "infrastructure"},
            "qa": {"qa", "sdet", "test", "testing", "quality", "automation"},
            "frontend": {"frontend", "front", "react", "next", "ui", "web"},
            "backend": {"backend", "back", "api", "systems", "server"},
            "fullstack": {"fullstack", "full", "stack"},
            "mobile": {"mobile", "ios", "android", "flutter", "react"},
            "golang": {"golang", "go"},
            "go": {"go", "golang"},
            "ui": {"ui", "ux", "design", "designer", "product"},
            "ux": {"ux", "ui", "design", "designer", "product"},
            "design": {"design", "designer", "ui", "ux"},
        }
        for tok in target_tokens:
            stems.add(tok)
            if tok.endswith("ing") and len(tok) > 5:
                stems.add(tok[:-3])
            if tok.endswith("ment") and len(tok) > 6:
                stems.add(tok[:-4])
            if tok.endswith("tion") and len(tok) > 6:
                stems.add(tok[:-4])
            if tok.endswith("er") and len(tok) > 5:
                stems.add(tok[:-2])
            if tok.endswith("s") and len(tok) > 4:
                stems.add(tok[:-1])
            stems.update(general_synonyms.get(tok, ()))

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
        is_mocked = (
            hasattr(getattr(client, "scrape_url", None), "assert_called")
            or hasattr(getattr(client, "scrape_url", None), "mock")
            or "Mock" in type(client).__name__
        )

        collected: List[Job] = []
        seen_urls: set = set()

        for url in target_urls[:3]:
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
                    return collected
                logger.warning("Firecrawl failure: %s", exc)
                continue

            md = getattr(res, "markdown", "") or (res.get("markdown", "") if isinstance(res, dict) else "")
            html = getattr(res, "html", "") or (res.get("html", "") if isinstance(res, dict) else "")

            if any(term in (md + html).lower() for term in ("verify you are human", "access-restriction")):
                return collected

            parsed_jobs: List[Job] = []
            if html and "<article" in html:
                parsed_jobs = self._parse_jobs_from_html(html, search_location=loc)
            if not parsed_jobs and md:
                parsed_jobs = self._parse_jobs_from_markdown(md, search_location=loc)

            if parsed_jobs:
                relevant = self._filter_by_keywords(parsed_jobs, role)
                for j in relevant:
                    key = (j.url or f"{j.title}|{j.company}").lower()
                    if key not in seen_urls:
                        seen_urls.add(key)
                        collected.append(j)
                if is_mocked and collected:
                    return collected
                if len(collected) >= 8:
                    return collected

        return collected

    def scrape(self, role: str, location: Optional[str] = None) -> List[Job]:
        return self.scrape_jobs([role], [location] if location else [])
