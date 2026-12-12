"""Unit tests for the Firecrawl-backed Wellfound scraper."""

from unittest.mock import MagicMock

from src.models import Job
from src.scrapers.wellfound_scraper import WellfoundScraper


def test_build_search_url():
    scraper = WellfoundScraper()
    assert scraper._build_search_url("product manager", "bangalore") == (
        "https://wellfound.com/role/l/product-manager/bangalore"
    )


def test_scrape_jobs_calls_firecrawl_and_maps_html():
    firecrawl = MagicMock()
    firecrawl.scrape_url.return_value = {
        "html": """
        <article data-testid="job-card">
          <a href="/jobs/product-manager-123"><h2>Product Manager</h2></a>
          <h4>Acme Labs</h4>
          <p>Bangalore, India · ₹12,00,000 - ₹18,00,000</p>
        </article>
        """,
        "markdown": "",
    }
    scraper = WellfoundScraper(firecrawl=firecrawl)

    jobs = scraper.scrape_jobs(["product manager"], ["bangalore"])

    firecrawl.scrape_url.assert_called_once()
    assert len(jobs) == 1
    assert isinstance(jobs[0], Job)
    assert jobs[0].title == "Product Manager"
    assert jobs[0].company == "Acme Labs"
    assert jobs[0].url == "https://wellfound.com/jobs/product-manager-123"
    assert jobs[0].source == "wellfound"
    assert "₹12,00,000" in jobs[0].salary
    assert set(jobs[0].to_dict()) == {
        "title", "company", "location", "description", "salary", "url",
        "posted_date", "job_type", "source", "scraped_at",
    }


def test_scrape_jobs_handles_firecrawl_failure():
    firecrawl = MagicMock()
    firecrawl.scrape_url.side_effect = RuntimeError("quota exceeded")
    firecrawl.scrape.side_effect = RuntimeError("quota exceeded")
    scraper = WellfoundScraper(firecrawl=firecrawl)

    assert scraper.scrape_jobs(["engineer"], ["pune"]) == []


def test_parse_markdown_fills_company_and_location_fallback():
    scraper = WellfoundScraper()
    markdown = (
        "## [Data Engineer](https://wellfound.com/jobs/data-engineer-123)\n"
        "[Acme Labs](https://wellfound.com/company/acme-labs)\n"
    )

    jobs = scraper._parse_jobs_from_markdown(markdown, "hyderabad")

    assert jobs[0].company == "Acme Labs"
    assert jobs[0].location == "Hyderabad"


def test_parse_markdown_falls_back_to_startup_company():
    scraper = WellfoundScraper()
    markdown = "[AI Engineer](https://wellfound.com/jobs/ai-engineer-123)"

    jobs = scraper._parse_jobs_from_markdown(markdown, "remote")

    assert jobs[0].company == "Startup (Wellfound)"
    assert jobs[0].location == "Remote"


def test_restricted_page_returns_no_jobs():
    firecrawl = MagicMock()
    firecrawl.scrape_url.return_value = {
        "markdown": "One more step before you proceed...",
        "html": "<html><body>Verify you are human</body></html>",
    }

    assert WellfoundScraper(firecrawl=firecrawl).scrape_jobs(["engineer"], ["pune"]) == []


def test_scrape_jobs_without_key_returns_empty():
    scraper = WellfoundScraper()
    scraper.firecrawl = None
    assert scraper.scrape_jobs(["engineer"], ["pune"]) == []


def test_modern_startup_html_and_canonical_role_slugs():
    scraper = WellfoundScraper()
    assert scraper._canonical_role_slugs("python developer")[0] == "python-developer"

    modern_html = """
    <html><body>
      <h1>Python Developer Jobs in Bengaluru</h1>
      <div class="mb-6 w-full rounded border bg-white">
        <div data-testid="startup-header">
          <a href="/company/simplismart"><h2>Simplismart</h2></a>
          <span class="text-xs text-neutral-1000">AI Inference Platform</span>
        </div>
        <div class="mb-4 w-full px-4">
          <div>
            <div>
              <a href="https://wellfound.com/jobs/5137374-gen-ai-intern">Generative AI Developer Intern</a>
              <span>Internship</span>
            </div>
            <div>
              <span class="pl-1 text-xs">₹20L – ₹30L</span>
              <span class="pl-1 text-xs">In office • Bengaluru</span>
              <span class="pl-1 text-xs">7 days ago</span>
            </div>
          </div>
        </div>
      </div>
    </body></html>
    """
    jobs = scraper._parse_jobs_from_html(modern_html, "bangalore")
    assert len(jobs) == 1
    assert jobs[0].company == "Simplismart"
    assert jobs[0].title == "Generative AI Developer Intern"
    assert jobs[0].job_type == "internship"
    assert "₹20L" in jobs[0].salary
    assert jobs[0].location == "Bengaluru"


def test_markdown_tracks_company_across_job_cards():
    scraper = WellfoundScraper()
    markdown = (
        "[**DexCare**](https://wellfound.com/company/dexcare-1)\n"
        "Actively Hiring\n"
        "Patient care platform\n"
        "- Top 5% of responders\n"
        "- Responds within a day\n"
        "- Healthcare\n"
        "[ML Engineer - II](https://wellfound.com/jobs/5206314-ml-engineer-ii) Full-time\n"
        "₹25L – ₹40L • No equity\n"
        "In office • Bengaluru\n"
        "3years of exp\n"
        "7 days ago\n"
    )
    jobs = scraper._parse_jobs_from_markdown(markdown, "bangalore")
    assert len(jobs) == 1
    assert jobs[0].company == "DexCare"
    assert jobs[0].salary == "₹25L – ₹40L • No equity"
    assert jobs[0].location == "Bengaluru"


def test_wellfound_extract_detail_parses_about_job_skills_and_skips_takedown():
    scraper = WellfoundScraper()
    detail_md = """
[Ethos](https://wellfound.com/company/ethos)

Skills

SQL

dbt

Amplitude

Hiring contact

Janie Alcorn

## About the job

**Duties and Responsibilities:**

- Design event-based foundational data models for funnels and core metrics.
- Build scalable self-serve analytics datasets and AI workflows.

## About the company

### What Ethos makes

- Insurance technology platform
"""
    detail = scraper._extract_detail_from_markdown_and_html("", detail_md)
    assert detail is not None
    assert detail["company"] == "Ethos"
    assert "Design event-based foundational data models" in detail["description"]
    assert "Key Skills: SQL, dbt, Amplitude" in detail["description"]
    assert "Listed Hiring Contact: Janie Alcorn" in detail["description"]
    assert detail["skills"] == ["sql", "dbt", "amplitude"]

    taken_down = "The job listing was recently taken down and is no longer available for applications."
    assert scraper._extract_detail_from_markdown_and_html("", taken_down) is None