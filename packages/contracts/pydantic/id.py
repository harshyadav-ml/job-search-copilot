"""
Canonical ID helpers for Job Search Copilot (Python implementation).
Must produce identical hashes to TypeScript implementation for all vectors.
"""

import hashlib
import re
import urllib.parse
from typing import Optional, Dict

TRACKING_PARAMS = {
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "utm_id",
    "ref",
    "source",
    "fbclid",
    "gclid",
    "msclkid",
    "mc_eid",
    "_ga",
    "_gl",
}


def normalize_url(raw_url: Optional[str]) -> str:
    """
    Normalizes a URL:
    - Lowercases scheme and host
    - Removes standard ports (80 for http, 443 for https)
    - Collapses redundant slashes and strips trailing slash from pathname
    - Strips tracking query parameters and sorts remaining query parameters
    - Strips hash/fragment
    """
    if not raw_url or not isinstance(raw_url, str):
        return ""
    trimmed = raw_url.strip()
    if not trimmed:
        return ""

    try:
        parsed = urllib.parse.urlsplit(trimmed)
    except Exception:
        return ""

    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        return ""

    netloc = parsed.netloc.lower()
    if scheme == "http" and netloc.endswith(":80"):
        netloc = netloc[:-3]
    elif scheme == "https" and netloc.endswith(":443"):
        netloc = netloc[:-4]

    path = parsed.path
    # Collapse redundant slashes
    path = re.sub(r"/+", "/", path)
    if len(path) > 1 and path.endswith("/"):
        path = path[:-1]
    elif not path:
        path = "/"

    # Parse and filter query parameters
    query_entries = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    filtered = [
        (k, v) for k, v in query_entries if k.lower() not in TRACKING_PARAMS
    ]
    # Sort by key, then value
    filtered.sort(key=lambda item: (item[0], item[1]))

    new_query = urllib.parse.urlencode(filtered)
    search = f"?{new_query}" if new_query else ""

    return f"{scheme}://{netloc}{path}{search}"


def mint_job_id(
    url: Optional[str] = None,
    company: Optional[str] = None,
    title: Optional[str] = None,
    source: Optional[str] = None,
    fallback: Optional[Dict[str, str]] = None,
) -> str:
    """
    Mints canonical job_id = 'job_' + sha256(normalized_url)[:16]
    Falls back to sha256(fallback:company|title|source)[:16] if URL is absent or invalid.
    """
    target = ""
    if url and isinstance(url, str):
        target = normalize_url(url)

    if not target:
        c = (company or (fallback.get("company") if fallback else "") or "").strip().lower()
        t = (title or (fallback.get("title") if fallback else "") or "").strip().lower()
        s = (source or (fallback.get("source") if fallback else "") or "").strip().lower()
        if c or t or s:
            target = f"fallback:{c}|{t}|{s}"

    if not target:
        raise ValueError("Cannot mint job_id: both valid URL and fallback fields are missing")

    digest = hashlib.sha256(target.encode("utf-8")).hexdigest()
    return f"job_{digest[:16]}"
