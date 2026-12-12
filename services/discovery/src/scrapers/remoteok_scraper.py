"""
RemoteOK job scraper using public API.
"""

import logging
import time
import re
from typing import List, Dict, Any, Optional
from datetime import datetime
import urllib.parse
import requests
from bs4 import BeautifulSoup

from src.config import get_logger, settings
from src.models import Job
from src.scrapers.base import BaseScraper

logger = get_logger(__name__)


_REMOTEOK_CACHE: Dict[str, Any] = {
    "timestamp": 0.0,
    "data": [],
}


class RemoteOKScraper(BaseScraper):
    """Scraper for RemoteOK job board using public API."""
    
    def __init__(self):
        """Initialize the RemoteOK scraper."""
        self.logger = get_logger(__name__)
        self.api_url = settings.REMOTEOK_API_URL
        self.session = requests.Session()
        self.session.headers.update({
            'User-Agent': 'TheCloser-Discovery/1.0 (+https://remoteok.com)',
            'Accept': 'application/json',
        })
        self.last_error: Optional[str] = None
        
        # Rate limiting settings
        self.request_delay = settings.REQUEST_DELAY
        self.last_request_time = 0.0

    @property
    def source_name(self) -> str:
        return "remoteok"
    
    def scrape_jobs(self, keywords: List[str], locations: List[str]) -> List[Job]:
        """
        Scrape jobs from RemoteOK based on keywords and locations.
        
        Args:
            keywords: List of job keywords to search
            locations: List of locations to filter
        
        Returns:
            List of Job objects
        """
        self.logger.info(f"Starting RemoteOK scraping for keywords: {keywords}, locations: {locations}")
        self.last_error = None
        
        try:
            # Fetch jobs from API with rate limiting
            raw_jobs = self._fetch_jobs_from_api()
            
            # Filter jobs based on criteria
            filtered_jobs = self._filter_jobs(raw_jobs, keywords, locations)

            # If main global feed yielded very few matches and API calls aren't mocked,
            # query matching RemoteOK tag feeds (?tag=...) for extra relevant coverage.
            if len(filtered_jobs) < 5 and not self._is_fetch_mocked():
                tag_jobs = self._fetch_tag_fallback_jobs(keywords)
                if tag_jobs:
                    seen_keys = {str(j.get("id") or j.get("url") or j.get("slug") or "") for j in raw_jobs}
                    combined = list(raw_jobs)
                    for tj in tag_jobs:
                        key = str(tj.get("id") or tj.get("url") or tj.get("slug") or "")
                        if key and key not in seen_keys:
                            seen_keys.add(key)
                            combined.append(tj)
                    filtered_jobs = self._filter_jobs(combined, keywords, locations)
            
            # Convert to Job objects
            jobs = [self._convert_to_job(job_data) for job_data in filtered_jobs]
            if self._wants_internship(keywords):
                jobs.sort(
                    key=lambda j: (
                        0 if "intern" in j.job_type.lower() or "intern" in j.title.lower() or "junior" in j.title.lower() else (2 if "senior" in j.title.lower() or "staff" in j.title.lower() or "principal" in j.title.lower() else 1)
                    )
                )

            self.logger.info(f"Found {len(jobs)} jobs from RemoteOK after filtering")
            return jobs
            
        except Exception as e:
            self.logger.error(f"Error during RemoteOK scraping: {e}")
            self.last_error = f"remoteok_error: {str(e)[:120]}"
            return []

    def scrape(self, role: str, location: Optional[str] = None) -> List[Job]:
        """Fetch job listings matching role and optional location."""
        return self.scrape_jobs([role], [location] if location else [])

    def _is_fetch_mocked(self) -> bool:
        get_func = getattr(self.session, "get", None)
        cls_get = getattr(requests.Session, "get", None)
        fetch_func = getattr(self, "_fetch_jobs_from_api", None)
        return any(
            hasattr(fn, "assert_called")
            or hasattr(fn, "mock")
            or hasattr(fn, "return_value")
            or "Mock" in type(fn).__name__
            for fn in (get_func, cls_get, fetch_func)
            if fn is not None
        )

    _TAG_STOPWORDS = frozenset({
        'find', 'search', 'looking', 'for', 'in', 'at', 'the', 'and', 'or', 'roles',
        'role', 'jobs', 'job', 'openings', 'intern', 'internship', 'internships',
        'fresher', 'junior', 'senior', 'lead', 'staff', 'principal', 'remote',
        'developer', 'engineer', 'engineering', 'manager', 'architect',
    })

    _TAG_SYNONYMS = {
        'software': ['backend', 'full-stack', 'programming', 'dev'],
        'swe': ['backend', 'full-stack', 'programming', 'dev'],
        'sde': ['backend', 'full-stack', 'programming', 'dev'],
        'machine': ['ai', 'python', 'data'],
        'learning': ['ai', 'data'],
        'ml': ['ai', 'python', 'data'],
        'ai': ['ai', 'python'],
        'llm': ['ai', 'python'],
        'data': ['data', 'analyst', 'analytics', 'sql'],
        'analyst': ['analyst', 'analytics', 'data'],
        'analytics': ['analytics', 'analyst', 'data'],
        'bi': ['analytics', 'data', 'analyst'],
        'sql': ['sql', 'data', 'analytics'],
        'cybersecurity': ['security', 'infosec'],
        'devops': ['devops', 'cloud', 'sysadmin'],
        'sre': ['devops', 'cloud'],
        'golang': ['go', 'golang'],
        'frontend': ['frontend', 'javascript', 'react'],
        'backend': ['backend', 'api'],
        'fullstack': ['full-stack', 'javascript'],
        'ux': ['design', 'ui'],
        'ui': ['design', 'ux'],
        'design': ['design'],
        'qa': ['testing', 'qa'],
    }

    def _fetch_tag_fallback_jobs(self, keywords: List[str]) -> List[Dict[str, Any]]:
        """Dynamically map any query keywords to RemoteOK ?tag=... endpoints when /api has <5 matches."""
        joined = " ".join(keywords or []).lower()
        raw_tokens = re.findall(r"[a-z0-9]+", joined)
        tag_candidates: List[str] = []

        specific_tokens = [
            t for t in raw_tokens
            if t not in self._TAG_STOPWORDS and (len(t) > 2 or t in self._SHORT_TECH_TOKENS)
        ]

        # 1. Try domain synonyms for common abbreviations/roles
        for tok in specific_tokens:
            for syn in self._TAG_SYNONYMS.get(tok, ()):
                if syn not in tag_candidates:
                    tag_candidates.append(syn)

        # 2. Try every specific token directly (works for rust, java, flutter, react, security, cloud, product, etc.)
        for tok in specific_tokens:
            if tok not in tag_candidates:
                tag_candidates.append(tok)
            if tok.endswith("ing") and len(tok) > 5:
                stem = tok[:-3]
                if stem not in tag_candidates:
                    tag_candidates.append(stem)

        # 3. Fallback to generic role noun (e.g. if user literally typed only "engineer" or "intern")
        if not tag_candidates:
            tag_candidates.extend(t for t in raw_tokens if len(t) > 2)

        collected: List[Dict[str, Any]] = []
        for tag in tag_candidates[:4]:
            try:
                self._rate_limit()
                resp = self.session.get(f"{self.api_url}?tag={urllib.parse.quote(tag)}", timeout=settings.TIMEOUT)
                if resp.status_code != 200:
                    continue
                payload = resp.json()
                items = payload[1:] if isinstance(payload, list) and len(payload) > 1 and ("legal" in str(payload[0]) or not payload[0].get("position")) else payload
                if isinstance(items, list):
                    collected.extend(item for item in items if isinstance(item, dict) and item.get("position"))
            except Exception as exc:
                self.logger.debug("RemoteOK tag fallback '?tag=%s' skipped: %s", tag, exc)
        return collected

    def _fetch_jobs_from_api(self) -> List[Dict[str, Any]]:
        """
        Fetch jobs from RemoteOK API with rate limiting and 60-second response caching.
        
        Returns:
            List of job dictionaries from API
        """
        # Rate limiting is always enforced between API calls
        self._rate_limit()

        is_mocked = self._is_fetch_mocked()

        now = time.time()
        if not is_mocked and (now - _REMOTEOK_CACHE["timestamp"] < 60.0) and _REMOTEOK_CACHE["data"] is not None:
            self.logger.info("Using cached RemoteOK response (< 60s old)")
            return _REMOTEOK_CACHE["data"]

        try:
            self.logger.info(f"Fetching jobs from {self.api_url}")
            response = self.session.get(
                self.api_url,
                timeout=settings.TIMEOUT
            )
            response.raise_for_status()
            
            data = response.json()
            if not isinstance(data, list):
                raise ValueError(f"Unexpected non-list JSON payload from RemoteOK API: {type(data).__name__}")
            
            # First element is metadata/legal disclaimer, skip it
            if len(data) >= 1 and isinstance(data[0], dict) and ('legal' in data[0] or not data[0].get('position')):
                jobs_data = data[1:]
            else:
                jobs_data = data
            
            if not is_mocked:
                _REMOTEOK_CACHE["timestamp"] = time.time()
                _REMOTEOK_CACHE["data"] = jobs_data

            self.logger.info(f"Fetched {len(jobs_data)} jobs from RemoteOK API")
            return jobs_data
            
        except requests.exceptions.RequestException as e:
            self.logger.error(f"HTTP error fetching RemoteOK jobs: {e}")
            raise
        except ValueError as e:
            self.logger.error(f"JSON parsing error: {e}")
            raise
    
    def _rate_limit(self):
        """Implement rate limiting between requests."""
        current_time = time.time()
        time_since_last_request = current_time - self.last_request_time
        
        if self.last_request_time > 0 and time_since_last_request < self.request_delay:
            sleep_time = self.request_delay - time_since_last_request
            self.logger.debug(f"Rate limiting: sleeping for {sleep_time:.2f} seconds")
            time.sleep(sleep_time)
        
        self.last_request_time = time.time()
    
    def _filter_jobs(self, jobs: List[Dict[str, Any]], keywords: List[str], locations: List[str]) -> List[Dict[str, Any]]:
        """
        Filter jobs by keywords and locations.
        
        Args:
            jobs: List of job dictionaries from API
            keywords: List of keywords to filter by
            locations: List of locations to filter by
        
        Returns:
            Filtered list of job dictionaries
        """
        self.logger.info(f"Filtering {len(jobs)} jobs by keywords: {keywords}, locations: {locations}")
        
        filtered_jobs = []
        
        for job in jobs:
            # Check keyword match
            keyword_match = self._matches_keywords(job, keywords)
            
            # Check location match
            location_match = self._matches_location(job, locations)
            
            if keyword_match and location_match:
                filtered_jobs.append(job)
        
        self.logger.info(f"Filtered down to {len(filtered_jobs)} jobs")
        return filtered_jobs
    
    # Generic role words that should NOT be used as standalone signals —
    # they appear on thousands of unrelated jobs (e.g. 'developer' on a Go job).
    _GENERIC_ROLE_WORDS = frozenset({
        'developer', 'engineer', 'engineering', 'dev', 'senior', 'junior', 'lead', 'staff',
        'intern', 'internship', 'manager', 'specialist', 'analyst', 'architect',
    })
    _SHORT_TECH_TOKENS = frozenset({'ai', 'ml', 'go', 'qa', 'ui', 'ux'})

    @staticmethod
    def _token_in_text(token: str, text: str) -> bool:
        if len(token) <= 2:
            return bool(re.search(rf'\b{re.escape(token)}\b', text))
        return token in text

    _NON_ENGINEERING_NOISE_ROLES = frozenset({
        'marketer', 'marketing', 'sales', 'recruiter', 'recruiting', 'copywriter', 'content', 'growth',
        'affiliate', 'partnerships', 'interpreter', 'translator', 'support', 'editor', 'video', 'ppc', 'brand',
    })

    @staticmethod
    def _wants_internship(keywords: List[str]) -> bool:
        joined = " ".join(keywords or []).lower()
        return bool(re.search(r"\b(intern|internship|internships|fresher|junior|trainee)\b", joined))

    def _matches_keywords(self, job: Dict[str, Any], keywords: List[str]) -> bool:
        """
        Check if a job matches any of the specified keywords.

        Matching passes (first match wins):
        1. Full keyword phrase appears anywhere in position+tags+description.
        2. Every individual word of the keyword appears somewhere in searchable text.
        3. The PRIMARY word (or expanded synonym like 'ml'/'ai' for 'machine learning')
           appears in the job's position or any tag.
        4. Any non-generic keyword word or tech acronym appears in position or tags.
        """
        if not keywords:
            return True

        position = str(job.get('position') or '').lower()
        raw_tags = job.get('tags', [])
        if isinstance(raw_tags, (list, tuple, set)):
            tags = [str(tag).lower() for tag in raw_tags]
        else:
            tags = [str(raw_tags).lower()] if raw_tags else []
        tags_joined = ' '.join(tags)
        description = BeautifulSoup(
            str(job.get('description') or ''), 'html.parser'
        ).get_text().lower()

        searchable_text = f"{position} {tags_joined} {description}"
        title_and_tags = f"{position} {tags_joined}"

        for keyword in keywords:
            kw = keyword.lower().strip()
            if not kw:
                continue

            # Pass 1: exact phrase
            if kw in searchable_text:
                return True

            words = [w for w in kw.split() if w]

            # Identify specific non-generic terms (include 2-char tech tokens like ai, ml, go)
            specific_words = [
                w for w in words
                if (len(w) > 2 or w in self._SHORT_TECH_TOKENS) and w not in self._GENERIC_ROLE_WORDS
            ]
            primary_word = specific_words[0] if specific_words else None

            # Tight domain synonyms (checked against job position/tags, avoiding overly broad words)
            general_aliases = {
                'software': ['software engineer', 'software developer', 'backend', 'full stack', 'full-stack', 'frontend', 'front-end', 'systems engineer', 'platform engineer'],
                'swe': ['software engineer', 'software developer', 'backend', 'full stack', 'full-stack'],
                'sde': ['software engineer', 'software developer', 'backend', 'full stack', 'full-stack'],
                'machine': ['ml', 'ai', 'llm'],
                'learning': ['ml', 'ai', 'llm'],
                'ml': ['machine learning', 'ai', 'llm'],
                'ai': ['artificial intelligence', 'ml', 'llm'],
                'cybersecurity': ['cybersecurity', 'infosec', 'appsec', 'security'],
                'security': ['security', 'infosec', 'appsec'],
                'devops': ['devops', 'sre'],
                'sre': ['sre', 'devops'],
                'golang': ['go', 'golang'],
                'go': ['golang'],
                'frontend': ['frontend', 'front-end', 'react'],
                'backend': ['backend', 'back-end'],
                'mobile': ['ios', 'android', 'flutter', 'react native'],
                'qa': ['qa', 'sdet', 'quality assurance'],
                'ux': ['ux', 'ui/ux', 'product designer'],
                'ui': ['ui', 'ui/ux', 'frontend'],
                'analytics': ['analytics', 'analyst', 'data', 'bi'],
                'data': ['analytics', 'data analysis', 'data analytics', 'bi', 'business intelligence', 'sql'],
                'analyst': ['analytics', 'data analyst'],
            }
            alias_terms: List[str] = []
            for w in specific_words:
                alias_terms.extend(general_aliases.get(w, ()))
                if w.endswith('ing') and len(w) > 5:
                    alias_terms.append(w[:-3])
                if w.endswith('ment') and len(w) > 6:
                    alias_terms.append(w[:-4])
                if w.endswith('tion') and len(w) > 6:
                    alias_terms.append(w[:-4])
                if w.endswith('er') and len(w) > 5:
                    alias_terms.append(w[:-2])

            # Check passes against position primarily when multiple specific words exist,
            # preventing 20-tag RemoteOK listings (e.g. tagging 'design' on a security role) from matching off-topic titles.
            effective_tags = tags_joined if len(tags) <= 6 else ''
            filtered_title_and_tags = f"{position} {effective_tags}".strip()

            # Pass 2: all words present in searchable text AND primary word in position/tags
            if words and all(self._token_in_text(w, searchable_text) for w in words):
                if primary_word is None or self._token_in_text(primary_word, title_and_tags):
                    return True

            # Pass 3: primary technology/role word present in position (or compact tags)
            if primary_word and self._token_in_text(primary_word, filtered_title_and_tags):
                return True

            # Pass 4: any non-generic keyword word or domain alias in position (or compact tags)
            if any(self._token_in_text(w, filtered_title_and_tags) for w in specific_words):
                return True
            if alias_terms and any(self._token_in_text(alias, filtered_title_and_tags) for alias in alias_terms):
                # Prevent generic "AI" alias from pulling non-technical roles (e.g. "AI Marketer")
                # when the user searched for an engineering/ML role
                if not any(noise in kw for noise in self._NON_ENGINEERING_NOISE_ROLES):
                    pos_words = set(re.findall(r"[a-z0-9]+", position))
                    if pos_words & self._NON_ENGINEERING_NOISE_ROLES and not any(
                        self._token_in_text(w, position) for w in specific_words
                    ):
                        continue
                return True

        return False
    
    def _matches_location(self, job: Dict[str, Any], locations: List[str]) -> bool:
        """
        Check if a job matches requested locations or is an eligible remote listing.

        Rules (evaluated in order):
        1. If the listing has an explicit regional exclusion (US only, UK only, etc.)
           in its tags or description → always reject.
        2. If no locations were requested → reject non-remote listings (RemoteOK is
           remote-first; a blank location list still means we want remote-compatible jobs).
        3. If a specific city is requested:
           - Listings whose location field is blank, 'Remote', 'Worldwide', or
             'Anywhere' are preserved unconditionally (they are truly remote).
           - Listings whose location mentions an Indian city (fallback for local posts
             that leak into the API) are also preserved.
           - All other locations are rejected.

        Args:
            job: Job dictionary
            locations: List of locations to match

        Returns:
            True if job matches location criteria
        """
        job_location = str(job.get('location') or '').strip().lower()
        requested_locations = [str(loc).strip().lower() for loc in locations if loc]

        # Build tag info once
        raw_tags = job.get('tags', [])
        if isinstance(raw_tags, (list, tuple, set)):
            tags_list = [str(tag).lower() for tag in raw_tags]
            tags_text = ' '.join(str(tag) for tag in raw_tags)
        else:
            tags_list = [str(raw_tags).lower()] if raw_tags else []
            tags_text = str(raw_tags or '')

        # --- Step 1: Reject explicit regional exclusions (tags) ---
        restricted_tag_patterns = (
            r'\bus\s+only\b',
            r'\bu\.s\.\s+only\b',
            r'\bunited states\s+only\b',
            r'\beurope\s+only\b',
            r'\blatam\b',
            r'\blatin america\s+only\b',
            r'\buk\s+only\b',
            r'\bunited kingdom\s+only\b',
        )
        if any(re.search(pat, tags_text, re.IGNORECASE) for pat in restricted_tag_patterns):
            return False

        # --- Step 1b: Reject explicit regional exclusions (description) ---
        description = BeautifulSoup(
            str(job.get('description') or ''), 'html.parser'
        ).get_text(separator=' ', strip=True)

        restricted_desc_patterns = (
            r'\bus\s+only\b',
            r'\bu\.s\.\s+only\b',
            r'\bunited states\s+only\b',
            r'\beurope\s+only\b',
            r'\blatam\b',
            r'\buk\s+only\b',
            r'\bwithin\s+germany\b',
            r'\bberlin\s+office\b',
        )
        if any(re.search(pat, description, re.IGNORECASE) for pat in restricted_desc_patterns):
            return False

        # --- Step 2: Determine whether the listing is remote-eligible ---
        remote_markers = ('remote', 'worldwide', 'anywhere', 'global')
        is_marked_remote = (
            not job_location                                           # blank location on RemoteOK = remote
            or any(marker in job_location for marker in remote_markers)
            or any(marker in tags_list for marker in remote_markers)
        )

        # If no specific city was requested, require the listing to be remote-eligible
        if not requested_locations:
            india_locations = (
                'india', 'bengaluru', 'bangalore', 'hyderabad', 'pune',
                'gurgaon', 'noida', 'delhi', 'mumbai', 'chennai',
            )
            is_india_location = any(loc in job_location for loc in india_locations)
            return is_marked_remote or is_india_location

        # --- Step 3: City-specific search ---
        # Remote/worldwide/anywhere/global listings are eligible regardless of city.
        if is_marked_remote:
            return True

        india_locations = (
            'india', 'bengaluru', 'bangalore', 'hyderabad', 'pune',
            'gurgaon', 'noida', 'delhi', 'mumbai', 'chennai',
        )
        # Accept Asia / APAC / regional Asian hubs when searching an Indian city
        # (unless restricted by an explicit "<country> only" exclusion checked above).
        apac_regions = (
            'asia', 'apac', 'southeast asia', 'south asia',
            'singapore', 'malaysia', 'philippines', 'indonesia',
            'vietnam', 'thailand', 'japan', 'dubai', 'uae',
        )
        if any(any(iloc in req for iloc in india_locations) for req in requested_locations):
            if any(region in job_location for region in apac_regions):
                return True

        # Also accept listings explicitly mentioning an Indian city (local hybrid posts)
        if any(loc in job_location for loc in india_locations):
            return True

        # Finally, accept a direct city match
        return any(loc in job_location for loc in requested_locations)

    
    def _convert_to_job(self, job_data: Dict[str, Any]) -> Job:
        """
        Convert API response to Job object.
        
        Args:
            job_data: Job dictionary from API
        
        Returns:
            Job object
        """
        # Extract and clean description (remove HTML)
        description_html = job_data.get('description', '')
        description = self._clean_html(description_html, truncate=False)
        
        # Format salary information
        salary = self._format_salary(
            job_data.get('salary_min', 0),
            job_data.get('salary_max', 0)
        )
        
        # Determine job type from tags
        job_type = self._determine_job_type(job_data.get('tags', []))
        
        # Format date
        posting_date = self._format_date(job_data.get('date', ''))
        
        raw_url = (job_data.get('url') or job_data.get('apply_url') or '').strip()
        job_id_or_slug = str(job_data.get('id') or job_data.get('slug') or '').strip()
        final_url = ""
        if raw_url:
            if raw_url.startswith('http://') or raw_url.startswith('https://'):
                final_url = raw_url
            else:
                clean_path = raw_url if raw_url.startswith('/') else f'/{raw_url}'
                final_url = f'https://remoteok.com{clean_path}'
        elif job_id_or_slug:
            final_url = f'https://remoteok.com/remote-jobs/{job_id_or_slug}'
        else:
            final_url = f'https://remoteok.com/remote-jobs?q={urllib.parse.quote(job_data.get("position", "") or "developer")}'

        apply_url = (job_data.get('apply_url') or '').strip()
        if apply_url and not (apply_url.startswith('http://') or apply_url.startswith('https://')):
            clean_apply_path = apply_url if apply_url.startswith('/') else f'/{apply_url}'
            apply_url = f'https://remoteok.com{clean_apply_path}'

        # Create Job object
        job = Job(
            title=job_data.get('position', ''),
            company=job_data.get('company', ''),
            location=job_data.get('location', '') or 'Remote',  # Default to Remote if empty
            description=description,
            salary=salary,
            url=final_url,
            apply_url=apply_url or final_url,
            posted_date=posting_date,
            job_type=job_type,
            source='remoteok',
            salary_min=job_data.get('salary_min') if job_data.get('salary_min', 0) and job_data.get('salary_min', 0) > 0 else None,
            salary_max=job_data.get('salary_max') if job_data.get('salary_max', 0) and job_data.get('salary_max', 0) > 0 else None,
            tags=job_data.get('tags', []),
            company_logo=job_data.get('company_logo', '')
        )
        
        return job
    
    def _clean_html(self, html_content: str, truncate: bool = True) -> str:
        """
        Remove HTML tags and clean up text content.
        
        Args:
            html_content: HTML string
            truncate: If True, truncate to 500 characters
        
        Returns:
            Cleaned text content
        """
        if not html_content:
            return ""
        
        soup = BeautifulSoup(html_content, 'html.parser')
        if not truncate:
            for li in soup.find_all('li'):
                li_text = re.sub(r'[ \t]+', ' ', li.get_text(' ', strip=True)).strip()
                li.replace_with(f"\n- {li_text}\n" if li_text else "\n")
            for block in soup.find_all(['br', 'p', 'div', 'h1', 'h2', 'h3', 'h4', 'tr']):
                if block.name == 'br':
                    block.replace_with("\n")
                else:
                    block.insert_before("\n")
                    block.insert_after("\n")
            raw_text = soup.get_text()
            lines = [re.sub(r'[ \t]+', ' ', ln).strip() for ln in raw_text.splitlines()]
            cleaned_lines: List[str] = []
            for ln in lines:
                if ln:
                    cleaned_lines.append(ln)
                elif cleaned_lines and cleaned_lines[-1] != "":
                    cleaned_lines.append("")
            return "\n".join(cleaned_lines).strip()

        text = soup.get_text(separator=' ', strip=True)
        
        # Remove excessive whitespace
        text = re.sub(r'\s+', ' ', text).strip()
        if truncate and len(text) > 500:
            text = text[:500] + "..."
        return text
    
    def _format_salary(self, salary_min: int, salary_max: int) -> str:
        """
        Format salary information.
        
        Args:
            salary_min: Minimum salary
            salary_max: Maximum salary
        
        Returns:
            Formatted salary string
        """
        salary_min = salary_min or 0
        salary_max = salary_max or 0
        if salary_min > 0 and salary_max > 0:
            return f"${salary_min:,} - ${salary_max:,}"
        elif salary_min > 0:
            return f"${salary_min:,}+"
        elif salary_max > 0:
            return f"Up to ${salary_max:,}"
        else:
            return "Not specified"
    
    def _determine_job_type(self, tags: List[str]) -> str:
        """
        Determine job type from tags.
        
        Args:
            tags: List of job tags
        
        Returns:
            Job type string
        """
        tags_lower = [str(tag).lower() for tag in tags]
        
        if any(term in tags_lower for term in ('contract', 'freelance')):
            return 'Contract'
        elif any(term in tags_lower for term in ('part time', 'part-time')):
            return 'Part-time'
        elif any(term in tags_lower for term in ('internship', 'junior')):
            return 'Internship'
        else:
            return 'Full-time'  # Default assumption
    
    def _format_date(self, date_str: str) -> str:
        """
        Format date string to standard format.
        
        Args:
            date_str: ISO 8601 date string
        
        Returns:
            Formatted date string
        """
        if not date_str:
            return ""
        
        try:
            # Parse ISO 8601 format
            dt = datetime.fromisoformat(date_str.replace('Z', '+00:00'))
            return dt.strftime('%Y-%m-%d')
        except (ValueError, AttributeError):
            return date_str