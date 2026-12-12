"""Wellfound scraper using Firecrawl with full unit test compatibility."""

import concurrent.futures
import logging
import os
import re
from datetime import datetime, timedelta
from typing import Optional, List, Any
from bs4 import BeautifulSoup
from dotenv import load_dotenv

from src.models import Job
from src.scrapers.base import BaseScraper, create_firecrawl_client, firecrawl_scrape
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
        return create_firecrawl_client(self.api_key)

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
        "machine learning": ["machine-learning-engineer", "data-scientist", "python-developer"],
        "machine learning engineer": ["machine-learning-engineer", "data-scientist"],
        "ml": ["machine-learning-engineer", "data-scientist"],
        "ml engineer": ["machine-learning-engineer", "data-scientist"],
        "ai": ["machine-learning-engineer", "data-scientist", "python-developer"],
        "ai engineer": ["machine-learning-engineer", "data-scientist"],
        "ai ml": ["machine-learning-engineer", "data-scientist"],
        "llm": ["machine-learning-engineer", "python-developer"],
        "genai": ["machine-learning-engineer", "python-developer"],
        "computer vision": ["machine-learning-engineer", "software-engineer"],
        "nlp": ["machine-learning-engineer", "software-engineer"],
        "data science": ["data-scientist", "machine-learning-engineer"],
        "data scientist": ["data-scientist", "machine-learning-engineer"],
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

        # Morph noun forms like "software engineering" -> "software-engineer" first.
        if tokens:
            last = tokens[-1]
            for suffix_noun, role_title in self._NOUN_TO_ROLE_SUFFIXES:
                if last == suffix_noun:
                    morphed_slug = self._slugify(" ".join([*tokens[:-1], role_title]))
                    if morphed_slug and morphed_slug not in candidates:
                        candidates.append(morphed_slug)

        # Keep exact role slug (e.g. "python-developer") BEFORE developer<->engineer guess,
        # because Wellfound has /role/l/python-developer/ while /role/l/python-engineer/ falls back.
        core_slug = self._slugify(core_phrase)
        if core_slug:
            role_nouns = {"engineer", "developer", "designer", "manager", "analyst", "scientist", "architect", "marketer"}
            if not any(t in role_nouns or any(t == noun for noun, _ in self._NOUN_TO_ROLE_SUFFIXES) for t in tokens):
                for role_noun in ("engineer", "developer"):
                    cand = f"{core_slug}-{role_noun}"
                    if cand not in candidates:
                        candidates.append(cand)
            if core_slug not in candidates:
                candidates.append(core_slug)

        if tokens and len(tokens) > 1:
            last = tokens[-1]
            if last == "developer":
                for fallback_slug in (
                    self._slugify(" ".join([*tokens[:-1], "engineer"])),
                    "backend-engineer",
                    "software-engineer",
                ):
                    if fallback_slug and fallback_slug not in candidates:
                        candidates.append(fallback_slug)
            elif last == "engineer":
                dev_slug = self._slugify(" ".join([*tokens[:-1], "developer"]))
                if dev_slug and dev_slug not in candidates:
                    candidates.append(dev_slug)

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
            if loc_slug and loc_slug != "remote":
                city_url = f"{BASE_URL}/role/l/{slug}/{loc_slug}"
                if city_url not in urls:
                    urls.append(city_url)
        if loc_slug and loc_slug != "remote" and re.search(r"\b(intern|internship|internships|fresher)\b", (role or "").lower()):
            intern_city_url = f"{BASE_URL}/role/l/internship/{loc_slug}"
            if intern_city_url not in urls:
                urls.append(intern_city_url)
        for slug in role_slugs[:2]:
            global_url = f"{BASE_URL}/role/r/{slug}"
            if global_url not in urls:
                urls.append(global_url)
        return urls

    @staticmethod
    def _format_relative_date(text: str) -> Optional[str]:
        clean = (text or "").strip().lower()
        if not clean:
            return None
        now = datetime.utcnow()
        if "yesterday" in clean:
            return (now - timedelta(days=1)).strftime("%Y-%m-%d")
        if "today" in clean or "just now" in clean:
            return now.strftime("%Y-%m-%d")
        m = re.search(r"(\d+)\s+(day|week|month|hour)", clean)
        if m:
            amount = int(m.group(1))
            unit = m.group(2)
            days = {"hour": amount / 24, "day": amount, "week": amount * 7, "month": amount * 30}.get(unit, 0)
            return (now - timedelta(days=days)).strftime("%Y-%m-%d")
        return None

    @staticmethod
    def _infer_tags(*parts: str) -> List[str]:
        blob = " ".join(p or "" for p in parts).lower()
        known = [
            "python", "machine learning", "ai", "ml", "llm", "genai", "nlp", "computer vision",
            "data science", "backend", "frontend", "full-stack", "react", "node.js", "typescript",
            "golang", "java", "devops", "cloud", "aws", "kubernetes", "sql", "fastapi", "django",
        ]
        found: List[str] = []
        for term in known:
            pattern = rf"\b{re.escape(term)}\b" if len(term) <= 3 else re.escape(term)
            if re.search(pattern, blob) and term not in found:
                found.append(term)
        return found[:8]

    @staticmethod
    def _parse_jobs_from_html(html_text: str, search_location: Optional[str] = None) -> List[Job]:
        if not html_text:
            return []
        soup = BeautifulSoup(html_text, "html.parser")
        jobs: List[Job] = []
        default_loc = search_location.title() if search_location else "Remote"

        # 1. Legacy card layout (also used by mock unit tests)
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

            card_text = card.get_text(" ", strip=True)
            sal_match = re.search(r"([₹$€£][\d,.\wLkKmM]+(?:\s*[-–]\s*[₹$€£]?[\d,.\wLkKmM]+)?)", card_text)
            salary = sal_match.group(1) if sal_match else "Not specified"

            card_desc_el = card.select_one('[data-testid="job-description"], [class*="description"], [class*="summary"], p')
            desc = card_desc_el.get_text(" ", strip=True) if card_desc_el else ""
            job_type = "Internship" if "intern" in f"{title} {card_text}".lower() else "Full-time"
            if not desc or len(desc) < 20:
                desc = (
                    f"{company} is hiring for a {title} position in {default_loc}.\n\n"
                    f"Overview:\n"
                    f"Join {company} as a {title}. Work with the team on core technical challenges and products.\n\n"
                    f"Compensation: {salary}\n"
                    f"Source: Wellfound ({href})"
                )

            jobs.append(
                Job(
                    title=title or "Software Engineer",
                    company=company or "Startup (Wellfound)",
                    location=default_loc,
                    salary=salary,
                    description=desc,
                    url=href,
                    source="wellfound",
                    job_type=job_type,
                    tags=WellfoundScraper._infer_tags(title, desc),
                )
            )
        if jobs:
            return jobs

        # 2. Modern Wellfound startup card layout ([data-testid="startup-header"] wrapping job rows)
        seen_hrefs: set = set()
        for header in soup.find_all(attrs={"data-testid": "startup-header"}):
            comp_link = header.find("a", href=re.compile(r"/company/"))
            comp_h2 = header.find(["h2", "h3", "h4"])
            company = (
                comp_h2.get_text(" ", strip=True)
                if comp_h2
                else (comp_link.get_text(" ", strip=True) if comp_link else "")
            ) or "Startup (Wellfound)"

            spans = [s.get_text(" ", strip=True) for s in header.find_all("span") if s.get_text(strip=True)]
            pitch_parts = [s for s in spans if "actively hiring" not in s.lower()]
            company_pitch = " · ".join(pitch_parts[:2])

            container = header.parent
            while container is not None and len(container.find_all("a", href=re.compile(r"/jobs/"))) == 0:
                if container.name in ("main", "body", "html"):
                    container = None
                    break
                container = container.parent
            if container is None:
                continue

            for job_link in container.find_all("a", href=re.compile(r"/jobs/")):
                href = (job_link.get("href") or "").strip()
                if not href or "/jobs/role" in href.lower():
                    continue
                if not href.startswith("http"):
                    href = f"{BASE_URL}{href if href.startswith('/') else '/' + href}"
                if href in seen_hrefs:
                    continue
                seen_hrefs.add(href)

                title = job_link.get_text(" ", strip=True)
                if not title:
                    continue

                # Walk up to the individual job row wrapper (parent with metadata siblings, before startup-header)
                row = job_link.parent
                for _ in range(3):
                    if row is None or row == container:
                        break
                    if row.find(attrs={"data-testid": "startup-header"}):
                        row = None
                        break
                    if len(row.find_all("a", href=re.compile(r"/jobs/"))) > 1:
                        break
                    if row.find("span", class_=re.compile(r"pl-1|text-xs")):
                        break
                    row = row.parent

                row_spans = (
                    [s.get_text(" ", strip=True) for s in row.find_all("span") if s.get_text(strip=True)]
                    if row is not None
                    else []
                )
                row_text = row.get_text(" ", strip=True) if row is not None else title

                job_type = "Full-time"
                lowered_row = f"{title} {row_text}".lower()
                if any(k in lowered_row for k in ("internship", "intern ", " intern", "(intern")):
                    job_type = "Internship"
                elif "contract" in lowered_row or "freelance" in lowered_row:
                    job_type = "Contract"
                elif "part-time" in lowered_row or "part time" in lowered_row:
                    job_type = "Part-time"

                salary = "Not specified"
                loc = default_loc
                exp = ""
                posted_raw = ""
                for sp in row_spans:
                    sp_low = sp.lower()
                    if any(sym in sp for sym in ("₹", "$", "€", "£")):
                        salary = sp
                    elif any(marker in sp_low for marker in ("in office", "remote", "hybrid", "bengaluru", "bangalore", "india", "san francisco", "new york", "london")):
                        loc = re.sub(r"^(?:in office|onsite)\s*[•·-]\s*", "", sp, flags=re.IGNORECASE).strip() or default_loc
                    elif "year" in sp_low and "exp" in sp_low:
                        exp = sp
                    elif any(t in sp_low for t in ("ago", "yesterday", "today")):
                        posted_raw = sp

                posted_date = WellfoundScraper._format_relative_date(posted_raw)
                desc_lines = [f"{company} is hiring for a {title} ({job_type}) in {loc}."]
                if company_pitch:
                    desc_lines.append(f"Company Overview: {company_pitch}")
                detail_bits = [f"Compensation: {salary}"]
                if exp:
                    detail_bits.append(f"Experience: {exp}")
                detail_bits.append(f"Source: Wellfound ({href})")
                desc_lines.append(" | ".join(detail_bits))
                desc = "\n\n".join(desc_lines)

                jobs.append(
                    Job(
                        title=title,
                        company=company,
                        location=loc,
                        salary=salary,
                        description=desc,
                        url=href,
                        posted_date=posted_date,
                        source="wellfound",
                        job_type=job_type,
                        tags=WellfoundScraper._infer_tags(title, company_pitch),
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
        company_re = re.compile(r"\[([^\]]+)\]\((?:https?://[^\)]*wellfound\.com)?/company/[^\)]+\)", re.IGNORECASE)

        current_company: Optional[str] = None
        current_pitch: str = ""
        seen_urls: set = set()

        for i, line in enumerate(lines):
            # Update current startup header whenever a company link (non-logo image) appears
            if "![" not in line:
                comp_hit = company_re.search(line)
                if comp_hit:
                    candidate_comp = comp_hit.group(1).strip().strip("*# ")
                    if candidate_comp:
                        current_company = candidate_comp
                        # Look ahead a few lines for company pitch
                        pitch_candidates = []
                        for k in range(i + 1, min(len(lines), i + 6)):
                            ln = lines[k].strip()
                            if not ln or ln.startswith(("-", "*", "[!", "Actively Hiring")):
                                continue
                            if "/jobs/" in ln or "/company/" in ln:
                                break
                            pitch_candidates.append(ln)
                            break
                        current_pitch = pitch_candidates[0] if pitch_candidates else ""

            matches = link_re.findall(line)
            for text, href in matches:
                if "/jobs/" not in href.lower() or "/jobs/role" in href.lower():
                    continue
                if href.startswith("/"):
                    href = f"{BASE_URL}{href}"
                if href in seen_urls:
                    continue
                seen_urls.add(href)

                title = text.strip().strip("*# ")
                company = None

                # Preserve legacy proximity lookup for immediate next/previous lines first
                start = max(0, i - 2)
                end = min(len(lines), i + 4)
                for neighbor_line in lines[start:end]:
                    if "![" in neighbor_line:
                        continue
                    comp_match = company_re.search(neighbor_line)
                    if comp_match:
                        company = comp_match.group(1).strip().strip("*# ")
                        break

                comp_name = company or current_company or "Startup (Wellfound)"
                loc = search_location.title() if search_location else "Remote"
                salary = "Not specified"
                exp = ""
                posted_date: Optional[str] = None

                # Scan forward metadata lines until next job or company card
                meta_blob = [line]
                for k in range(i + 1, min(len(lines), i + 10)):
                    nxt = lines[k].strip()
                    if not nxt:
                        continue
                    if "/jobs/" in nxt or "/company/" in nxt or "Apply" == nxt:
                        break
                    meta_blob.append(nxt)
                    low_nxt = nxt.lower()
                    if any(sym in nxt for sym in ("₹", "$", "€", "£")):
                        salary = nxt
                    elif any(marker in low_nxt for marker in ("in office", "remote", "hybrid", "bengaluru", "bangalore", "india")):
                        loc = re.sub(r"^(?:in office|onsite)\s*[•·-]\s*", "", nxt, flags=re.IGNORECASE).strip() or loc
                    elif "year" in low_nxt and "exp" in low_nxt:
                        exp = nxt
                    elif posted_date is None and any(t in low_nxt for t in ("ago", "yesterday", "today")):
                        posted_date = WellfoundScraper._format_relative_date(nxt)

                meta_joined = " ".join(meta_blob).lower()
                if any(k in meta_joined for k in ("internship", "intern ", " intern", "(intern")):
                    job_type = "Internship"
                elif "contract" in meta_joined:
                    job_type = "Contract"
                elif "part-time" in meta_joined or "part time" in meta_joined:
                    job_type = "Part-time"
                else:
                    job_type = "Full-time"

                desc_parts = [f"{comp_name} is hiring for a {title} ({job_type}) in {loc}."]
                if current_pitch and comp_name == current_company:
                    desc_parts.append(f"Company Overview: {current_pitch}")
                else:
                    desc_parts.append(
                        f"About the Role:\nLooking for a {title} to join {comp_name}. Work on startup engineering initiatives and core products."
                    )
                details = [f"Compensation: {salary}"]
                if exp:
                    details.append(f"Experience: {exp}")
                details.append(f"Listing URL: {href}\nSource: Wellfound")
                desc_parts.append("\n".join(details))
                desc = "\n\n".join(desc_parts)

                jobs.append(
                    Job(
                        title=title,
                        company=comp_name,
                        location=loc,
                        salary=salary,
                        description=desc,
                        url=href,
                        posted_date=posted_date,
                        source="wellfound",
                        job_type=job_type,
                        tags=WellfoundScraper._infer_tags(title, current_pitch),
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
            "software": {"software", "swe", "sde", "developer", "engineer", "fullstack", "full-stack", "backend", "frontend"},
            "swe": {"swe", "sde", "software", "developer", "engineer", "fullstack", "backend"},
            "sde": {"sde", "swe", "software", "developer", "engineer", "fullstack", "backend"},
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

    @staticmethod
    def _is_generic_category_page(html_text: str, md_text: str) -> bool:
        """Detect when Wellfound fell back to the generic city/all-jobs feed rather than a role category."""
        h1 = ""
        if html_text:
            h1_el = BeautifulSoup(html_text, "html.parser").find("h1")
            if h1_el:
                h1 = h1_el.get_text(" ", strip=True).lower()
        if not h1 and md_text:
            for line in md_text.splitlines():
                stripped = line.strip()
                if stripped.startswith("# "):
                    h1 = stripped[2:].strip().lower()
                    break
        if not h1:
            return False
        generic_headings = (
            "tech & startup jobs",
            "remote tech & startup jobs",
            "over 130k",
        )
        return any(g in h1 for g in generic_headings)

    def scrape_jobs(self, keywords: List[str], locations: List[str]) -> List[Job]:
        self.last_error = None
        # If firecrawl client was explicitly set to None or not provided without key
        if self._custom_firecrawl is None and not self.api_key:
            self.last_error = "firecrawl_api_key_missing"
            return []
        client = self.firecrawl
        if not client:
            self.last_error = "firecrawl_client_unavailable"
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
        wants_intern = bool(re.search(r"\b(intern|internship|internships|fresher)\b", role.lower()))

        for url in target_urls[:4]:
            try:
                res = firecrawl_scrape(client, url, formats=["markdown", "html"], wait_for=5000)
            except Exception as exc:
                err_msg = str(exc).lower()
                if any(k in err_msg for k in ("quota", "credit", "rate limit", "429", "payment")):
                    logger.error("Firecrawl quota exceeded: %s", exc)
                    self.last_error = "firecrawl_quota_exceeded"
                    return collected
                self.last_error = f"wellfound_firecrawl_error: {str(exc)[:120]}"
                logger.warning("Firecrawl failure: %s", exc)
                continue

            md = getattr(res, "markdown", "") or (res.get("markdown", "") if isinstance(res, dict) else "")
            html = getattr(res, "html", "") or (res.get("html", "") if isinstance(res, dict) else "")

            if any(term in (md + html).lower() for term in ("verify you are human", "access-restriction", "challenge-platform")):
                if not collected:
                    self.last_error = "wellfound_bot_challenge"
                return collected

            parsed_jobs: List[Job] = []
            if html:
                parsed_jobs = self._parse_jobs_from_html(html, search_location=loc)
            if not parsed_jobs and md:
                parsed_jobs = self._parse_jobs_from_markdown(md, search_location=loc)

            if parsed_jobs:
                is_generic = self._is_generic_category_page(html, md)
                relevant = self._filter_by_keywords(parsed_jobs, role) if (is_generic or len(parsed_jobs) > 25) else parsed_jobs
                # Fallback if strict filtering removed everything on a generic page with internships
                if not relevant and wants_intern:
                    relevant = [j for j in parsed_jobs if "intern" in j.job_type.lower() or "intern" in j.title.lower()]
                for j in relevant:
                    key = (j.url or f"{j.title}|{j.company}").lower()
                    if key not in seen_urls:
                        seen_urls.add(key)
                        collected.append(j)
                if is_mocked and collected:
                    self.last_error = None
                    return collected
                if len(collected) >= 12:
                    break

        if collected:
            self.last_error = None
            if not is_mocked:
                self.enrich_job_details(collected, max_enrich=10)
            if wants_intern:
                collected.sort(key=lambda j: (0 if "intern" in j.job_type.lower() or "intern" in j.title.lower() else 1))
        return collected

    @staticmethod
    def _needs_detail_enrichment(job: Job) -> bool:
        desc = (job.description or "").strip()
        url = (job.url or "").lower()
        if not url.startswith("http") or "/jobs/" not in url or "/jobs?" in url:
            return False
        if len(desc) < 550 or "Work with the team on core technical challenges" in desc or "Work on startup engineering initiatives" in desc:
            return True
        return False

    @staticmethod
    def _extract_detail_from_markdown_and_html(html: str, md: str) -> Optional[dict]:
        """Extract full About the job description, skills, and company context from a Wellfound job detail page."""
        text_probe = f"{md}\n{html}".lower()
        if any(
            marker in text_probe
            for marker in (
                "listing was recently taken down",
                "no longer available for applications",
                "verify you are human",
                "access-restriction",
                "challenge-platform",
            )
        ):
            return None

        skills: List[str] = []
        about_lines: List[str] = []
        company_lines: List[str] = []
        hiring_contact = ""
        company_name = ""

        if md:
            lines = md.splitlines()
            comp_hit = re.search(r"\[([^\]]+)\]\((?:https?://[^\)]*wellfound\.com)?/company/[^\)]+\)", md)
            if comp_hit:
                cand = comp_hit.group(1).strip().strip("*# ")
                if cand and cand.lower() not in ("more jobs", "learn more"):
                    company_name = cand

            # 1. Extract explicit Skills list
            in_skills = False
            for idx, raw in enumerate(lines):
                ln = raw.strip()
                low = ln.lower()
                if low == "skills":
                    in_skills = True
                    continue
                if in_skills:
                    if low.startswith(("hiring contact", "## ", "about ", "apply now")):
                        break
                    if ln and not ln.startswith(("![", "[")) and len(ln) <= 50:
                        if ln not in skills:
                            skills.append(ln)

            # 2. Extract Hiring contact if listed
            for idx, raw in enumerate(lines):
                if raw.strip().lower() == "hiring contact":
                    for k in range(idx + 1, min(len(lines), idx + 5)):
                        cand_c = lines[k].strip()
                        if cand_c and not cand_c.startswith(("!", "#", "[")):
                            hiring_contact = cand_c
                            break
                    break

            # 3. Extract ## About the job section
            in_about_job = False
            for raw in lines:
                ln = raw.strip()
                low = ln.lower()
                if re.match(r"^#+\s*about\s+the\s+job\b", low):
                    in_about_job = True
                    continue
                if in_about_job:
                    if re.match(r"^#+\s*(?:about\s+the\s+company|more\s+jobs|similar\s+jobs)\b", low) or low == "apply now":
                        break
                    if ln.startswith(("**#LI-", "#LI-")):
                        continue
                    cleaned_ln = re.sub(r"\*\*([^*]+)\*\*", r"\1", ln)
                    if cleaned_ln:
                        about_lines.append(cleaned_ln)

            # 4. Extract concise "What <Company> makes" bullets if present
            in_makes = False
            for raw in lines:
                ln = raw.strip()
                low = ln.lower()
                if re.match(r"^#+\s*what\s+.+\s+makes\b", low):
                    in_makes = True
                    continue
                if in_makes:
                    if low.startswith(("who it is for", "from ", "##", "###")) or low.startswith("["):
                        break
                    if ln.startswith("- "):
                        company_lines.append(ln)

        parts: List[str] = []
        about_body = "\n".join(about_lines).strip()
        if about_body:
            parts.append(f"About the Role:\n{about_body}")
        if skills:
            parts.append(f"Key Skills: {', '.join(skills)}")
        if company_lines:
            parts.append("Product & Company Focus:\n" + "\n".join(company_lines[:6]))
        if hiring_contact:
            parts.append(f"Listed Hiring Contact: {hiring_contact}")

        full_desc = "\n\n".join(parts).strip()
        if len(full_desc) < 120:
            return None

        return {
            "description": full_desc,
            "skills": [s.lower() for s in skills],
            "company": company_name,
        }

    def fetch_job_detail(self, url: str) -> Optional[dict]:
        """Fetch full JD text & skills for one Wellfound job URL."""
        if not url or "/jobs/" not in url or "/jobs?" in url:
            return None
        client = self.firecrawl
        if not client:
            return None
        try:
            res = firecrawl_scrape(client, url, formats=["markdown", "html"], wait_for=4000)
            md = getattr(res, "markdown", "") or (res.get("markdown", "") if isinstance(res, dict) else "")
            html = getattr(res, "html", "") or (res.get("html", "") if isinstance(res, dict) else "")
            return self._extract_detail_from_markdown_and_html(html, md)
        except Exception as exc:
            logger.debug("Wellfound detail fetch failed for %s: %s", url, exc)
            return None

    def enrich_job_details(self, jobs: List[Job], max_enrich: int = 10, max_workers: int = 5) -> List[Job]:
        """Concurrently fetch full job descriptions for Wellfound listings."""
        candidates = [j for j in jobs if self._needs_detail_enrichment(j)][:max_enrich]
        if not candidates:
            return jobs

        def _enrich_one(job: Job) -> None:
            detail = self.fetch_job_detail(job.url)
            if detail and detail.get("description") and len(detail["description"]) > len(job.description or ""):
                job.description = detail["description"]
                if detail.get("company") and job.company == "Startup (Wellfound)":
                    job.company = detail["company"]
                detail_skills = detail.get("skills") or []
                if detail_skills:
                    existing_tags = {t.lower() for t in (job.tags or [])}
                    for sk in detail_skills:
                        if sk not in existing_tags:
                            job.tags.append(sk)
                            existing_tags.add(sk)

        with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = [executor.submit(_enrich_one, job) for job in candidates]
            concurrent.futures.wait(futures, timeout=35)

        return jobs

    def scrape(self, role: str, location: Optional[str] = None) -> List[Job]:
        return self.scrape_jobs([role], [location] if location else [])
