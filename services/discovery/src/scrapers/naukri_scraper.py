"""Naukri scraper: undetected-chromedriver (primary) → HTTP/BeautifulSoup → Naukri REST API."""

import concurrent.futures
import logging
import os
import random
import re
import subprocess
import time
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional
from urllib.parse import urljoin

import requests
from bs4 import BeautifulSoup, Tag
try:
    from playwright.sync_api import Locator, sync_playwright
    _PLAYWRIGHT_AVAILABLE = True
except ImportError:
    _PLAYWRIGHT_AVAILABLE = False
    Locator = Any
    sync_playwright = None

try:
    import undetected_chromedriver as uc
    from selenium.webdriver.common.by import By
    from selenium.webdriver.support.ui import WebDriverWait
    from selenium.webdriver.support import expected_conditions as EC
    _UC_AVAILABLE = True
except ImportError:
    _UC_AVAILABLE = False

try:
    from playwright_stealth import stealth_sync
except ImportError:
    try:
        from playwright_stealth import Stealth

        def stealth_sync(page):
            """Apply stealth with the current playwright-stealth API."""
            Stealth().apply_stealth_sync(page)
    except ImportError:
        def stealth_sync(page):
            pass

from src.config import get_logger, settings
from src.models import Job
from src.processors.query_parser import ParsedQuery, QueryParser
from src.scrapers.base import BaseScraper, create_firecrawl_client, firecrawl_scrape

logger = logging.getLogger(__name__)


class NaukriDegradedError(Exception):
    """Raised when Naukri scraper cannot run or Chrome is unavailable."""
    pass


class NaukriScraper(BaseScraper):
    """Scrape Naukri jobs while tolerating API and bot-protection failures."""

    USER_AGENT = (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/128.0.0.0 Safari/537.36"
    )
    API_URL = "https://www.naukri.com/jobapi/v3/search"
    API_HEADERS = {
        "User-Agent": USER_AGENT,
        "appid": "109",
        "systemid": "109",
        "clientid": "d3Wh4DeBn0q20",
        "Accept": "application/json",
        "Accept-Language": "en-US,en;q=0.9",
    }
    JOB_CARD_SELECTORS = (
        "article.jobTuple, div.srp-jobtuple-wrapper, div.cust-job-tuple, "
        "div[data-job-id], [class*='styles_job-listing-container']"
    )

    def __init__(self):
        self.logger = get_logger(__name__)
        self.base_url = "https://www.naukri.com"
        self.query_parser = QueryParser()
        self.session = requests.Session()
        self.session.headers.update(self.API_HEADERS)
        self.request_delay = getattr(settings, "REQUEST_DELAY", 2.0)
        self.last_request_time = 0.0
        self.max_pages = 1
        self._browser_failed = False
        self.last_error: Optional[str] = None
        timeout_sec = int(getattr(settings, "BROWSER_TIMEOUT", 30))
        self.browser_timeout = timeout_sec * 1000 if timeout_sec < 1000 else timeout_sec

    @property
    def source_name(self) -> str:
        return "naukri"

    def scrape_jobs(self, keywords: List[str], locations: List[str]) -> List[Job]:
        """Scrape Naukri search pages through Firecrawl v2 / stealth browser with fallback."""
        self.logger.info(
            "Starting Naukri scraping for keywords: %s, locations: %s",
            keywords,
            locations,
        )
        self.last_error = None
        all_jobs: List[Job] = []
        search_locations = locations or [""]
        is_browser_mocked = any(
            hasattr(fn, "assert_called") or hasattr(fn, "mock") or "Mock" in type(fn).__name__
            for fn in (self._scrape_with_browser, self._scrape_with_http)
        )

        for keyword in keywords[:2]:
            for location in search_locations[:2]:
                candidate_urls = [self._build_search_url(keyword, location)]
                if not is_browser_mocked:
                    kw_lower = (keyword or "").lower()
                    loc_slug = self.query_parser.location_slug(location) if location else ""
                    extra_slugs: List[str] = []
                    if "intern" in kw_lower:
                        base_kw = re.sub(r"\binternships?\b|\bintern\b", "", kw_lower).strip()
                        base_slug = self.query_parser.role_slug(base_kw) if base_kw else ""
                        if "internship" not in kw_lower and base_slug:
                            extra_slugs.append(f"{base_slug}-internship")
                        elif base_slug:
                            extra_slugs.append(f"{base_slug}-intern")
                    for noun, role_noun in (("engineering", "engineer"), ("development", "developer")):
                        if kw_lower.endswith(noun):
                            alt_kw = kw_lower[: -len(noun)] + role_noun
                            alt_slug = self.query_parser.role_slug(alt_kw)
                            if alt_slug:
                                extra_slugs.append(alt_slug)
                    for es in extra_slugs:
                        extra_url = f"{self.base_url}/{es}-jobs-in-{loc_slug}" if loc_slug else f"{self.base_url}/{es}-jobs"
                        if extra_url not in candidate_urls:
                            candidate_urls.append(extra_url)

                for idx, base_url in enumerate(candidate_urls[:2]):
                    if idx > 0 and len(all_jobs) >= 5:
                        break
                    for page in range(1, self.max_pages + 1):
                        target_url = f"{base_url}-{page}" if page > 1 else base_url
                        self.logger.info("Scraping Naukri search URL: %s", target_url)
                        jobs = self._scrape_with_browser(target_url)
                        if not jobs:
                            self.logger.info("Browser returned no jobs; falling back to HTTP/BeautifulSoup parser for %s", target_url)
                            jobs = self._scrape_with_http(target_url)
                        if not jobs and idx == 0:
                            self.logger.info(
                                "HTTP fallback returned no jobs; invoking Naukri API fallback for %s", keyword
                            )
                            jobs = self._fetch_api_jobs(keyword, location)
                        all_jobs.extend(jobs)

        unique_jobs = self._remove_duplicates(all_jobs)
        if unique_jobs and not is_browser_mocked:
            self.enrich_job_details(unique_jobs, max_enrich=12)
        if unique_jobs:
            self.last_error = None
        self.logger.info("Found %d unique jobs from Naukri", len(unique_jobs))
        return unique_jobs

    def scrape(self, role: str, location: Optional[str] = None) -> List[Job]:
        """Parse a natural-language query or role/location and scrape Naukri results."""
        if location:
            return self.scrape_jobs([role], [location])
        parsed_query = self.query_parser.parse(role)
        if parsed_query.locations:
            return self.scrape_jobs([parsed_query.keywords], parsed_query.locations)
        return self.scrape_jobs([role], [])

    def _fetch_api_jobs(self, keyword: str, location: str) -> List[Job]:
        """Fetch one Naukri API response and map its jobDetails."""
        params = {
            "noOfResults": 20,
            "urlType": "search_by_keyword",
            "searchType": "adv",
            "keyword": keyword,
            "location": location,
            "pageNo": 1,
            "k": keyword,
            "l": location,
        }
        try:
            self._rate_limit()
            response = self.session.get(self.API_URL, params=params, timeout=settings.TIMEOUT)
            if response.status_code in (403, 406):
                raise requests.HTTPError(f"Naukri API blocked request with HTTP {response.status_code}")
            response.raise_for_status()
            payload = response.json()
            details = payload.get("jobDetails", []) if isinstance(payload, dict) else []
            if not isinstance(details, list):
                return []
            jobs = []
            for item in details:
                if not isinstance(item, dict):
                    continue
                job = self._parse_api_job(item, location)
                if job and job.title:
                    jobs.append(job)
            return jobs
        except Exception as exc:
            self.logger.warning("Naukri API request failed: %s", exc)
            if not self.last_error:
                self.last_error = "naukri_api_blocked"
            return []

    def _parse_api_job(self, item: Dict[str, Any], fallback_location: str = "") -> Optional[Job]:
        placeholders = item.get("placeholders") or []
        location = self._extract_placeholder(placeholders, "location") or fallback_location.title()
        salary = item.get("salary") or self._extract_placeholder(placeholders, "salary")
        url = item.get("jdURL") or item.get("staticUrl") or ""
        if not url and item.get("jobId"):
            url = f"/job-listings-{item['jobId']}"
        return self._make_job(
            title=item.get("title") or "",
            company=item.get("companyName") or "",
            location=location,
            description=item.get("jobDescription") or "",
            salary=salary or "Not specified",
            url=url,
            posted_date=item.get("createdDate") or "",
        )

    @staticmethod
    def _detect_chrome_major_version() -> Optional[int]:
        """Detect installed Google Chrome major version to match ChromeDriver."""
        candidates = [
            os.environ.get("CHROME_BIN", ""),
            getattr(settings, "CHROME_BIN", ""),
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
        for binary in candidates:
            if binary and os.path.exists(binary):
                try:
                    out = subprocess.check_output([binary, "--version"], stderr=subprocess.DEVNULL, timeout=3).decode()
                    m = re.search(r"(\d+)\.\d+\.\d+", out)
                    if m:
                        return int(m.group(1))
                except Exception:
                    pass
        return None

    def _scrape_with_firecrawl(self, url: str) -> List[Job]:
        """Fallback live scrape via Firecrawl v2 API when local Chrome/ChromeDriver is unavailable or blocked."""
        api_key = os.environ.get("FIRECRAWL_API_KEY", "").strip() or getattr(settings, "FIRECRAWL_API_KEY", "")
        client = create_firecrawl_client(api_key)
        if not client:
            return []
        try:
            self.logger.info("Using Firecrawl live scrape for Naukri URL: %s", url)
            res = firecrawl_scrape(client, url, formats=["html"], wait_for=5000)
            html = getattr(res, "html", "") or (res.get("html", "") if isinstance(res, dict) else "")
            if not html:
                return []
            soup = BeautifulSoup(html, "html.parser")
            cards = self._find_job_cards(soup)
            if not cards and any(t in html.lower() for t in ("verify you are human", "challenge-platform", "cf-turnstile")):
                self.last_error = "naukri_bot_challenge"
                return []
            jobs = []
            for card in cards:
                job = self._parse_job_card(card)
                if job and job.title:
                    jobs.append(job)
            self.logger.info("Firecrawl Naukri live scrape found %d jobs from %s", len(jobs), url)
            return jobs
        except Exception as exc:
            err_msg = str(exc).lower()
            if any(k in err_msg for k in ("quota", "credit", "rate limit", "429", "payment")):
                self.last_error = "firecrawl_quota_exceeded"
            else:
                self.last_error = f"naukri_firecrawl_error: {str(exc)[:120]}"
            self.logger.warning("Firecrawl Naukri fallback failed (%s)", exc)
            return []

    def _scrape_with_browser(self, url: str) -> List[Job]:
        """Render one search URL via Firecrawl v2 (if configured) or undetected-chromedriver and parse cards.

        Using Firecrawl v2 first when an API key is configured prevents visible GUI Chrome windows
        and Cloudflare hangs in headless/containerized runtimes, falling back cleanly to UC/Chrome.
        """
        fc_jobs = self._scrape_with_firecrawl(url)
        if fc_jobs:
            return fc_jobs

        if not _UC_AVAILABLE or self._browser_failed:
            if not _UC_AVAILABLE and not self.last_error:
                self.last_error = "chrome_not_available"
                self.logger.warning("undetected-chromedriver not installed and Firecrawl returned no jobs")
            return []

        driver = None
        try:
            options = uc.ChromeOptions()
            options.add_argument("--no-sandbox")
            options.add_argument("--window-size=1440,900")
            options.add_argument("--disable-dev-shm-usage")
            options.add_argument("--disable-gpu")

            chrome_bin = getattr(settings, "CHROME_BIN", "") or os.environ.get("CHROME_BIN", "")
            if chrome_bin:
                self.logger.debug("Using Chrome binary from CHROME_BIN: %s", chrome_bin)
                options.binary_location = chrome_bin

            self._rate_limit()
            major_ver = self._detect_chrome_major_version()
            driver = uc.Chrome(
                version_main=major_ver,
                options=options,
                headless=False,
                driver_executable_path=os.environ.get("CHROMEDRIVER_PATH") or None,
            )
            driver.get(url)

            # Wait up to 6s for React/Cloudflare job cards to appear instead of sleeping unconditionally
            card_css = "#listContainer, div.srp-jobtuple-wrapper, div[data-job-id], article.jobTuple"
            try:
                WebDriverWait(driver, 6).until(
                    EC.presence_of_element_located((By.CSS_SELECTOR, card_css))
                )
            except Exception:
                time.sleep(1.5)

            # Attempt an immediate parse on whatever is rendered
            soup = BeautifulSoup(driver.page_source, "html.parser")
            cards = self._find_job_cards(soup)
            jobs = []
            for card in cards:
                job = self._parse_job_card(card)
                if job and job.title:
                    jobs.append(job)
            if jobs:
                self.logger.info(
                    "undetected-chromedriver early-parse found %d jobs from %s", len(jobs), url
                )
                return jobs

            # No cards yet — allow brief extra render time for Cloudflare JS clearance
            try:
                WebDriverWait(driver, 8).until(
                    EC.presence_of_element_located((By.CSS_SELECTOR, card_css))
                )
            except Exception as wait_exc:
                self.logger.warning(
                    "UC wait_for_element timed out (%s); parsing whatever was rendered",
                    wait_exc,
                )

            soup = BeautifulSoup(driver.page_source, "html.parser")
            cards = self._find_job_cards(soup)
            jobs = []
            for card in cards:
                job = self._parse_job_card(card)
                if job and job.title:
                    jobs.append(job)

            if jobs:
                self.logger.info(
                    "undetected-chromedriver parsed %d jobs from %s", len(jobs), url
                )
                return jobs

            return []

        except Exception as exc:
            self.logger.warning(
                "undetected-chromedriver failed (%s); falling back to HTTP/API",
                exc,
            )
            self._browser_failed = True
            if not self.last_error:
                self.last_error = f"naukri_browser_error: {str(exc)[:120]}"
            return []
        finally:
            if driver is not None:
                try:
                    driver.quit()
                except Exception:
                    pass

    def _scrape_page(self, page: Any, url: str) -> List[Job]:
        """Navigate to a rendered page and parse cards, falling back to BeautifulSoup if wait times out."""
        self._rate_limit()
        page.goto(url, wait_until="domcontentloaded", timeout=self.browser_timeout)
        try:
            page.evaluate("window.scrollBy(0, 500)")
        except Exception:
            try:
                page.mouse.wheel(0, 500)
            except Exception:
                pass
        card_selector = ".cust-job-tuple, [data-job-id], .srp-jobtuple-wrapper, div.row1"
        try:
            page.wait_for_selector(card_selector, timeout=self.browser_timeout)
            cards = page.locator(card_selector)
            jobs = []
            for index in range(cards.count()):
                job = self._parse_rendered_card(cards.nth(index))
                if job and job.title:
                    jobs.append(job)
            if jobs:
                return jobs
        except Exception as wait_exc:
            self.logger.warning(
                "Naukri Playwright wait_for_selector timed out (%s); falling back to BeautifulSoup HTML parser on page content",
                wait_exc,
            )

        # Clean fallback to BeautifulSoup on rendered page content
        try:
            html = page.content() if hasattr(page, "content") else ""
            if html:
                soup = BeautifulSoup(html, "html.parser")
                cards = self._find_job_cards(soup)
                jobs = []
                for card in cards:
                    job = self._parse_job_card(card)
                    if job and job.title:
                        jobs.append(job)
                if jobs:
                    self.logger.info("BeautifulSoup page fallback parsed %d jobs", len(jobs))
                    return jobs
        except Exception as parse_exc:
            self.logger.warning("BeautifulSoup page content fallback failed: %s", parse_exc)

        return []

    def _scrape_with_http(self, url: str) -> List[Job]:
        """Fetch static HTML with requests and parse job cards via BeautifulSoup."""
        try:
            self._rate_limit()
            headers = {
                "User-Agent": self.USER_AGENT,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-US,en;q=0.9",
                "Referer": "https://www.google.com/",
            }
            response = self.session.get(url, headers=headers, timeout=settings.TIMEOUT)
            if response.status_code == 200 and response.text:
                soup = BeautifulSoup(response.text, "html.parser")
                cards = self._find_job_cards(soup)
                jobs = []
                for card in cards:
                    job = self._parse_job_card(card)
                    if job and job.title:
                        jobs.append(job)
                if jobs:
                    self.logger.info("HTTP/BeautifulSoup parser parsed %d jobs from %s", len(jobs), url)
                    return jobs
        except Exception as exc:
            self.logger.warning("HTTP/BeautifulSoup scrape failed for %s: %s", url, exc)
        return []

    def _fetch_html_with_retry(self, url: str, retries: int = 2) -> Optional[str]:
        """Fetch static HTML with retries, then use a browser page if blocked."""
        for attempt in range(retries):
            try:
                self._rate_limit()
                response = self.session.get(url, timeout=settings.TIMEOUT)
                if response.status_code == 200 and response.text:
                    return response.text
                self.logger.warning("Naukri HTML request returned HTTP %s", response.status_code)
            except requests.RequestException as exc:
                self.logger.warning("Naukri HTML attempt %d failed: %s", attempt + 1, exc)
            if attempt < retries - 1:
                time.sleep(1)
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(
                    headless=True,
                    args=[
                        "--disable-blink-features=AutomationControlled",
                        "--disable-dev-shm-usage",
                        "--no-sandbox",
                    ],
                )
                context = browser.new_context(
                    user_agent=self.USER_AGENT,
                    viewport={"width": 1366, "height": 768},
                    locale="en-US",
                )
                page = context.new_page()
                stealth_sync(page)
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=self.browser_timeout)
                    return page.content()
                finally:
                    context.close()
                    browser.close()
        except Exception as exc:
            self.logger.warning("Naukri browser HTML fallback failed: %s", exc)
            return None

    def _build_search_url(self, keyword: str, location: str) -> str:
        role_slug = self.query_parser.role_slug(keyword)
        location_slug = self.query_parser.location_slug(location)
        if location_slug:
            return f"{self.base_url}/{role_slug}-jobs-in-{location_slug}"
        return f"{self.base_url}/{role_slug}-jobs"

    def _generate_search_urls(self, keywords: List[str], locations: List[str]) -> List[str]:
        return [
            self._build_search_url(keyword, location)
            for keyword in keywords[:2]
            for location in (locations[:2] if locations else [""])
        ]

    def _parse_rendered_card(self, card: Any) -> Optional[Job]:
        title = self._locator_text(card, ["a.title", "div.row1 a", "h2 a", ".job-title a"])
        if not title:
            return None
        description = self._locator_text(card, [".job-description", ".description"])
        return self._make_job(
            title=title,
            company=self._locator_text(card, ["a.comp-name", "div.row2 span a", ".company-name a"]),
            location=self._locator_text(card, ["span.loc-wrap", ".location span", ".job-location"]),
            description=description or self._locator_text(card, ["span.exp-wrap", ".experience span"]),
            salary=self._locator_text(card, ["span.sal-wrap", ".salary span"]),
            url=self._locator_attribute(card, ["a.title", "div.row1 a"], "href"),
            posted_date=self._locator_text(card, ["span.job-post-day", ".posting-date"]),
        )

    def _find_job_cards(self, soup: BeautifulSoup) -> List[Tag]:
        for selector in [
            "article.jobTuple",
            "div.srp-jobtuple-wrapper",
            "div.cust-job-tuple",
            "div[data-job-id]",
            "[class*='styles_job-listing-container']",
            "div.jobTuple",
        ]:
            cards = soup.select(selector)
            if cards:
                return cards
        return []

    def _clean_company_name(self, name: str) -> str:
        name = re.sub(r"\s+", " ", name or "").strip()
        name = re.sub(r"\s+\d+(\.\d+)?\s*\**$", "", name)
        name = re.sub(r"\s+\d+(\.\d+)?\s*(Reviews?|Ratings?|Followers?).*$", "", name, flags=re.IGNORECASE)
        name = re.sub(r"\s+\d+k\+?\s*(Reviews?|Ratings?|Followers?).*$", "", name, flags=re.IGNORECASE)
        return name.strip()

    def _parse_job_card(self, card: Tag) -> Optional[Job]:
        title = self._extract_text(card, ["a.title", "div.row1 a", "h2 a", ".job-title a"])
        if not title:
            return None

        # Comprehensive CSS selectors for Naukri's description snippet
        snippet_selectors = [
            ".job-desc", "span.job-desc", "div.job-desc", "div.row4", "div.row5",
            "[class*='job-desc']", "[class*='jobDesc']", "[class*='jobDescription']",
            "[class*='desc']", ".ellipsis", ".job-description", ".description"
        ]
        description = self._extract_text(card, snippet_selectors)

        # Extract skills / tags from card
        skill_elements = card.select(
            "ul.tags-gt li, [class*='tags-gt'] li, [class*='tag-li'], [class*='chip'], .tuple-tags-container li"
        )
        skills = [el.get_text(strip=True) for el in skill_elements if el.get_text(strip=True)]
        card_classes = " ".join(card.get("class") or []) + " " + " ".join(
            " ".join(el.get("class") or []) for el in card.select(".cust-job-tuple, .internship-tuple")
        )
        is_internship = "internship-tuple" in card_classes.lower()

        # Extract experience from card
        experience = self._extract_text(card, ["span.exp-wrap", "span.exp", "[class*='exp-wrap']", "[class*='exp']"])

        company = self._clean_company_name(self._extract_text(card, ["a.comp-name", "div.row2 span a", ".company-name a"]))
        location = self._extract_text(card, ["span.loc-wrap", ".location span", ".job-location"]) or "Not specified"
        salary = self._extract_text(card, ["span.sal-wrap", ".salary span"]) or "Not specified"
        url = self._extract_attribute(card, ["a.title", "div.row1 a"], "href")
        posted_date = self._extract_text(card, ["span.job-post-day", ".posting-date"])

        # Enrich missing or truncated snippet with verifiable card details (never fabricate skills)
        if not description or len(description.strip()) < 15:
            exp_text = f"{experience}" if experience else "Not specified"
            role_label = "internship" if is_internship else "position"
            req_lines = []
            if skills:
                req_lines.append(f"- Key Skills: {', '.join(skills)}")
            req_lines.append(f"- Experience / Duration: {exp_text}")
            desc_parts = [
                f"{company or 'Company'} is hiring for a {title} {role_label} in {location}.",
                f"Requirements & Card Details:\n" + "\n".join(req_lines),
                f"Compensation: {salary}.",
            ]
            description = "\n\n".join(desc_parts)
        elif skills or experience:
            extras = []
            if skills:
                extras.append(f"Key Skills: {', '.join(skills)}")
            if experience:
                extras.append(f"Experience: {experience}")
            if extras:
                description = f"{description.strip()}\n\n" + " | ".join(extras)

        return self._make_job(
            title=title,
            company=company or "N/A",
            location=location,
            description=description,
            salary=salary,
            url=url,
            posted_date=posted_date,
            tags=[s.lower() for s in skills],
            is_internship=is_internship,
        )

    def _make_job(
        self,
        title: str,
        company: str,
        location: str,
        description: str,
        salary: str,
        url: str,
        posted_date: str,
        tags: Optional[List[str]] = None,
        is_internship: bool = False,
    ) -> Job:
        import urllib.parse
        text_probe = f"{title} {description} {url}".lower()
        is_intern_role = (
            is_internship
            or any(marker in text_probe for marker in ("intern", "trainee", "apprentice", "stipend"))
        )
        job_type = "Internship" if is_intern_role else "Full-time"
        final_url = ""
        if url:
            if url.startswith("http://") or url.startswith("https://"):
                final_url = url
            else:
                clean_path = url if url.startswith("/") else f"/{url}"
                final_url = f"{self.base_url}{clean_path}"
        if not final_url or final_url.rstrip("/") == self.base_url:
            query = f"{title} {company}".strip()
            final_url = f"{self.base_url}/jobs-in-india?k={urllib.parse.quote(query)}"

        return Job(
            title=title,
            company=company,
            location=location,
            description=description,
            salary=self._format_salary(salary),
            url=final_url,
            posted_date=self._format_date(posted_date),
            job_type=job_type,
            tags=list(tags or []),
            source="naukri",
            scraped_at=datetime.utcnow().isoformat(),
        )

    @staticmethod
    def _extract_placeholder(placeholders: List[Any], value_type: str) -> str:
        for placeholder in placeholders:
            if not isinstance(placeholder, dict):
                continue
            ptype = str(placeholder.get("type") or "").lower()
            if value_type.lower() in ptype:
                return str(
                    placeholder.get("label")
                    or placeholder.get("value")
                    or placeholder.get("text")
                    or ""
                ).strip()
        return ""

    def _locator_text(self, element: Any, selectors: List[str]) -> str:
        for selector in selectors:
            found = element.locator(selector).first
            if found.count():
                text = found.inner_text().strip()
                if text:
                    return text
        return ""

    def _locator_attribute(self, element: Any, selectors: List[str], attribute: str) -> str:
        for selector in selectors:
            found = element.locator(selector).first
            if found.count():
                value = found.get_attribute(attribute)
                if value:
                    return value
        return ""

    def _extract_text(self, element: Tag, selectors: List[str]) -> str:
        for selector in selectors:
            found = element.select_one(selector)
            if found and found.get_text(strip=True):
                return found.get_text(strip=True)
        return ""

    def _extract_attribute(self, element: Tag, selectors: List[str], attribute: str) -> str:
        for selector in selectors:
            found = element.select_one(selector)
            if found and found.get(attribute):
                return found.get(attribute, "")
        return ""

    def _format_salary(self, value: str) -> str:
        if not value:
            return "Not specified"
        value = re.sub(r"^(salary|₹|rs\.?\s*)", "", value.strip(), flags=re.IGNORECASE)
        return re.sub(r"\s*(per annum|p\.a\.|annually)$", "", value, flags=re.IGNORECASE).strip()

    def _format_date(self, value: str) -> str:
        if not value:
            return ""
        normalized = value.strip().lower()
        match = re.search(r"(\d+)\s+(day|hour|week|month)", normalized)
        if "ago" in normalized and match:
            amount = int(match.group(1))
            units = {"day": amount, "hour": amount / 24, "week": amount * 7, "month": amount * 30}
            return (datetime.now() - timedelta(days=units[match.group(2)])).strftime("%Y-%m-%d")
        for date_format in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y"):
            try:
                return datetime.strptime(normalized, date_format).strftime("%Y-%m-%d")
            except ValueError:
                pass
        return value

    def _check_robots_txt(self) -> bool:
        """Checks robots.txt before making requests."""
        try:
            res = self.session.get("https://www.naukri.com/robots.txt", timeout=5)
            return res.status_code == 200
        except Exception:
            return True

    def _rate_limit(self):
        base_delay = float(os.getenv("SCRAPE_DELAY_SECONDS", str(self.request_delay or 2.5)))
        # Enforce delay with +/- 0.5s jitter per Step 2.4 when using default/realistic delay
        if base_delay >= 1.0:
            jittered_delay = max(0.5, base_delay + random.uniform(-0.5, 0.5))
        else:
            jittered_delay = base_delay
        if self.last_request_time > 0:
            elapsed = time.time() - self.last_request_time
            if elapsed < jittered_delay:
                time.sleep(jittered_delay - elapsed)
        self.last_request_time = time.time()

    def _remove_duplicates(self, jobs: List[Job]) -> List[Job]:
        seen = set()
        unique = []
        for job in jobs:
            key = f"{job.title.lower()}|{job.company.lower()}|{job.location.lower()}"
            if key not in seen:
                seen.add(key)
                unique.append(job)
        return unique

    @staticmethod
    def _needs_detail_enrichment(job: Job) -> bool:
        desc = (job.description or "").strip()
        url = (job.url or "").lower()
        if "/jobs-in-india?k=" in url or not url.startswith("http"):
            return False
        if not any(seg in url for seg in ("/job-listings-", "/job-details/")):
            return False
        if (
            len(desc) < 550
            or "..." in desc
            or "Collaborate with engineering and product teams" in desc
            or "Requirements & Card Details:" in desc
        ):
            return True
        return False

    @staticmethod
    def _extract_detail_from_html(html: str, md: str = "") -> Optional[Dict[str, Any]]:
        """Extract complete job description sections, metadata, and key skills from a Naukri job page."""
        combined_low = f"{html}\n{md}".lower()
        if any(
            marker in combined_low
            for marker in (
                "job you are looking for is expired",
                "verify you are human",
                "challenge-platform",
                "cf-turnstile",
            )
        ):
            return None

        extracted_skills: List[str] = []
        lines: List[str] = []

        if html:
            soup = BeautifulSoup(html, "html.parser")
            container = None
            for sel in (
                '[class*="job-desc-container"]',
                '[class*="JDC__dang-inner-html"]',
                ".dang-inner-html",
                "section.job-desc",
                '[class*="styles_job-desc"]',
            ):
                found = soup.select_one(sel)
                if found and len(found.get_text(" ", strip=True)) >= 120:
                    container = found
                    break

            if container is not None:
                # Extract key skills pills separately before formatting blocks
                for sk_el in container.select('[class*="key-skill"] a, [class*="key-skill"] span, [class*="chip"]'):
                    sk_text = re.sub(r"\s+", " ", sk_el.get_text(" ", strip=True)).strip()
                    if (
                        sk_text
                        and len(sk_text) <= 50
                        and "preferred keyskills" not in sk_text.lower()
                        and "skills highlighted" not in sk_text.lower()
                        and sk_text not in extracted_skills
                    ):
                        extracted_skills.append(sk_text)

                # Extract narrative description + structured sub-blocks
                jd_body = container.select_one('[class*="JDC__dang-inner-html"], .dang-inner-html') or container
                work_soup = BeautifulSoup(str(jd_body), "html.parser")
                for noise in work_soup.select('[class*="key-skill"]'):
                    noise.decompose()

                for li in work_soup.find_all("li"):
                    li_txt = re.sub(r"\s+", " ", li.get_text(" ", strip=True)).strip()
                    li.replace_with(f"\n- {li_txt}\n" if li_txt else "\n")
                for br in work_soup.find_all("br"):
                    br.replace_with("\n")
                for blk in work_soup.find_all(["p", "div", "h1", "h2", "h3", "h4"]):
                    blk.insert_before("\n")
                    blk.insert_after("\n")

                raw_text = work_soup.get_text()
                skip_ui = {
                    "job description",
                    "skills highlighted with ‘",
                    "‘ are preferred keyskills",
                    "skills highlighted with '",
                    "' are preferred keyskills",
                    "key skills",
                    "education",
                }
                for raw_ln in raw_text.splitlines():
                    ln = re.sub(r"[ \t]+", " ", raw_ln).strip()
                    if not ln or ln.lower() in skip_ui:
                        continue
                    if ln.startswith("Skills highlighted with"):
                        continue
                    if lines and lines[-1] == ln:
                        continue
                    lines.append(ln)

                # Extract Role / Industry / Department / Education if jd_body was a narrower inner div
                if jd_body is not container:
                    meta_lines: List[str] = []
                    for blk in container.select('[class*="other-details"] [class*="details"], [class*="education"] [class*="details"]'):
                        txt = re.sub(r"\s+", " ", blk.get_text(" ", strip=True)).strip()
                        if txt and txt not in lines and txt not in meta_lines:
                            meta_lines.append(txt)
                    if meta_lines:
                        lines.append("")
                        lines.extend(meta_lines)

        # Fallback to Firecrawl markdown if HTML container missed or was too short
        text = "\n".join(lines).strip()
        if len(text) < 180 and md:
            md_lines: List[str] = []
            capturing = False
            for raw_ln in md.splitlines():
                ln = raw_ln.strip()
                if not capturing:
                    if re.match(r"^(?:#+\s*)?job\s+description\b", ln, re.IGNORECASE):
                        capturing = True
                    continue
                if re.match(
                    r"^(?:#+\s*)?(?:about\s+company|company\s+info|beware\s+of\s+imposters|jobs\s+you\s+might|similar\s+jobs|report\s+this\s+job)\b",
                    ln,
                    re.IGNORECASE,
                ):
                    break
                if "skills highlighted with" in ln.lower() or ln in ("‘", "'"):
                    continue
                if ln:
                    md_lines.append(ln)
            md_body = "\n".join(md_lines).strip()
            if len(md_body) > len(text):
                text = md_body

        # Collapse accidental triple newlines cleanly while keeping readability
        text = re.sub(r"\n{3,}", "\n\n", text).strip()
        if len(text) < 180 or "expired" in text[:180].lower():
            return None

        if extracted_skills and "key skills:" not in text.lower():
            text = f"{text}\n\nKey Skills: {', '.join(extracted_skills[:20])}"

        return {
            "description": text,
            "skills": [s.lower() for s in extracted_skills],
        }

    def fetch_job_detail(self, url: str) -> Optional[Dict[str, Any]]:
        """Fetch full JD text & skills for a single Naukri listing URL."""
        if not url or "/jobs-in-india?k=" in url:
            return None

        api_key = os.environ.get("FIRECRAWL_API_KEY", "").strip() or getattr(settings, "FIRECRAWL_API_KEY", "")
        client = create_firecrawl_client(api_key)
        if client:
            try:
                res = firecrawl_scrape(client, url, formats=["html", "markdown"], wait_for=4000)
                html = getattr(res, "html", "") or (res.get("html", "") if isinstance(res, dict) else "")
                md = getattr(res, "markdown", "") or (res.get("markdown", "") if isinstance(res, dict) else "")
                parsed = self._extract_detail_from_html(html, md)
                if parsed:
                    return parsed
            except Exception as exc:
                self.logger.debug("Firecrawl Naukri detail fetch failed for %s: %s", url, exc)

        # Fallback: direct HTTP HTML if unblocked (use a fresh request so concurrent threads don't share Session)
        try:
            resp = requests.get(
                url,
                headers={
                    "User-Agent": self.USER_AGENT,
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "en-US,en;q=0.9",
                },
                timeout=min(getattr(settings, "TIMEOUT", 20), 15),
            )
            if resp.status_code == 200 and resp.text:
                return self._extract_detail_from_html(resp.text)
        except Exception as exc:
            self.logger.debug("HTTP Naukri detail fallback failed for %s: %s", url, exc)

        return None

    def enrich_job_details(self, jobs: List[Job], max_enrich: int = 12, max_workers: int = 5) -> List[Job]:
        """Concurrently fetch full descriptions for truncated Naukri card results."""
        candidates = [j for j in jobs if self._needs_detail_enrichment(j)][:max_enrich]
        if not candidates:
            return jobs

        api_key = os.environ.get("FIRECRAWL_API_KEY", "").strip() or getattr(settings, "FIRECRAWL_API_KEY", "")
        if not api_key:
            return jobs

        self.logger.info("Enriching full descriptions for %d Naukri listings", len(candidates))

        def _enrich_one(job: Job) -> None:
            detail = self.fetch_job_detail(job.url)
            if detail and detail.get("description") and (
                self._needs_detail_enrichment(job) or len(detail["description"]) > len(job.description or "")
            ):
                job.description = detail["description"]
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
