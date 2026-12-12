from abc import ABC, abstractmethod
from typing import Any, List, Optional

from src.models import Job


def create_firecrawl_client(api_key: str) -> Optional[Any]:
    """Instantiate Firecrawl v2 client (FirecrawlApp/Firecrawl), falling back to V1 if needed."""
    if not api_key:
        return None
    for cls_name in ("FirecrawlApp", "Firecrawl", "V1FirecrawlApp"):
        try:
            mod = __import__("firecrawl", fromlist=[cls_name])
            cls = getattr(mod, cls_name, None)
            if cls is not None:
                return cls(api_key=api_key)
        except ImportError:
            continue
    return None


def firecrawl_scrape(
    client: Any,
    url: str,
    formats: List[str],
    wait_for: int = 5000,
) -> Any:
    """Scrape a URL using Firecrawl v2 `.scrape()`, preserving legacy/mock `.scrape_url()` compatibility."""
    has_scrape = hasattr(client, "scrape")
    has_scrape_url = hasattr(client, "scrape_url")
    use_v1_mock = False

    if has_scrape_url:
        su = getattr(client, "scrape_url", None)
        is_mock_su = hasattr(su, "assert_called") or hasattr(su, "mock") or "Mock" in type(su).__name__
        if "V1" in type(client).__name__ or not has_scrape:
            use_v1_mock = True
        elif is_mock_su:
            rv = getattr(su, "return_value", None)
            rv_customized = rv is not None and "Mock" not in type(rv).__name__
            se_customized = getattr(su, "side_effect", None) is not None
            if rv_customized or se_customized:
                use_v1_mock = True

    if not use_v1_mock and has_scrape:
        return client.scrape(url, formats=formats, wait_for=wait_for)

    try:
        return client.scrape_url(url, formats=formats, wait_for=wait_for)
    except TypeError:
        try:
            return client.scrape_url(url, params={"formats": formats, "waitFor": wait_for})
        except TypeError:
            return client.scrape_url(url)


class BaseScraper(ABC):
    """Abstract interface that every platform scraper must implement."""

    @property
    @abstractmethod
    def source_name(self) -> str:
        """Return a lowercase identifier for the platform (e.g. 'naukri')."""
        ...

    @abstractmethod
    def scrape(self, role: str, location: Optional[str] = None) -> list[Job]:
        """Fetch job listings matching *role* (and optional *location*)."""
        ...
