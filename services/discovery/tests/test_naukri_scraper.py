"""Unit tests for the Playwright-based Naukri scraper."""

from unittest.mock import MagicMock, patch

from bs4 import BeautifulSoup

from src.models import Job
from src.scrapers.naukri_scraper import NaukriScraper


class FakeElement:
    def __init__(self, text="", attribute=None, exists=True):
        self.text = text
        self.attribute = attribute
        self.exists = exists

    @property
    def first(self):
        return self

    def count(self):
        return 1 if self.exists else 0

    def inner_text(self):
        return self.text

    def get_attribute(self, name):
        return self.attribute


class FakeCard:
    def __init__(self, values):
        self.values = values

    def locator(self, selector):
        return self.values.get(selector, FakeElement(exists=False))


class FakeCards:
    def __init__(self, cards):
        self.cards = cards

    def count(self):
        return len(self.cards)

    def nth(self, index):
        return self.cards[index]


class FakePage:
    def __init__(self, cards):
        self.cards = cards
        self.goto_calls = []
        self.wait_calls = []
        self.mouse = MagicMock()

    def evaluate(self, script):
        self.evaluate_script = script

    def goto(self, url, **kwargs):
        self.goto_calls.append((url, kwargs))

    def wait_for_selector(self, selector, **kwargs):
        self.wait_calls.append((selector, kwargs))

    def locator(self, selector):
        return FakeCards(self.cards)


def make_job(title="Python Developer"):
    return Job(
        title=title,
        company="Test Company",
        location="Bangalore",
        description="Build Python services.",
        url="https://www.naukri.com/python-developer-123",
        source="naukri",
    )


def test_scraper_initialization():
    scraper = NaukriScraper()
    assert scraper.base_url == "https://www.naukri.com"
    assert "article.jobTuple" in scraper.JOB_CARD_SELECTORS
    assert "styles_job-listing-container" in scraper.JOB_CARD_SELECTORS
    assert scraper.browser_timeout == 30000
    assert scraper.USER_AGENT.startswith("Mozilla/5.0 (Macintosh")


def test_scrape_jobs_uses_browser_search_url():
    scraper = NaukriScraper()
    with patch.object(scraper, "_scrape_with_browser", return_value=[]) as mock_browser, \
         patch.object(scraper, "_scrape_with_http", return_value=[]):
        jobs = scraper.scrape_jobs(["product manager"], ["bangalore"])

    assert jobs == []
    mock_browser.assert_called_once_with(
        "https://www.naukri.com/product-manager-jobs-in-bangalore"
    )


def test_scrape_page_waits_for_cards_and_maps_rendered_dom():
    scraper = NaukriScraper()
    card = FakeCard(
        {
            "a.title": FakeElement("Python Developer", "/python-developer-123"),
            "a.comp-name": FakeElement("Test Company"),
            "span.loc-wrap": FakeElement("Bangalore"),
            "span.exp-wrap": FakeElement("2-4 years"),
            "span.sal-wrap": FakeElement("₹5,00,000 - ₹8,00,000"),
            "span.job-post-day": FakeElement("2 days ago"),
        }
    )
    page = FakePage([card])

    with patch.object(scraper, "_rate_limit"):
        jobs = scraper._scrape_page(page, "https://www.naukri.com/python-developer-jobs-in-bangalore")

    assert len(jobs) == 1
    assert jobs[0].title == "Python Developer"
    assert jobs[0].company == "Test Company"
    assert jobs[0].location == "Bangalore"
    assert jobs[0].salary == "5,00,000 - ₹8,00,000"
    assert jobs[0].url == "https://www.naukri.com/python-developer-123"
    assert page.goto_calls[0][0].endswith("python-developer-jobs-in-bangalore")
    assert page.wait_calls[0] == (
        ".cust-job-tuple, [data-job-id], .srp-jobtuple-wrapper, div.row1",
        {"timeout": 30000},
    )
    assert page.evaluate_script == "window.scrollBy(0, 500)"


def test_scrape_page_falls_back_to_beautifulsoup_on_wait_timeout():
    scraper = NaukriScraper()
    page = MagicMock()
    page.wait_for_selector.side_effect = Exception("Timeout 30000ms exceeded")
    page.content.return_value = """
    <div class="srp-jobtuple-wrapper">
        <a class="title" href="/job-details/python-dev-123">Python Developer</a>
        <a class="comp-name">Acme Corp</a>
        <span class="loc-wrap">Bangalore</span>
    </div>
    """
    with patch.object(scraper, "_rate_limit"):
        jobs = scraper._scrape_page(page, "https://www.naukri.com/python-developer-jobs")

    assert len(jobs) == 1
    assert jobs[0].title == "Python Developer"
    assert jobs[0].company == "Acme Corp"
    assert jobs[0].location == "Bangalore"


def test_scrape_jobs_returns_empty_when_playwright_fails():
    scraper = NaukriScraper()
    with patch.object(scraper, "_scrape_with_browser", return_value=[]), \
         patch.object(scraper, "_scrape_with_http", return_value=[]):
        assert scraper.scrape_jobs(["python developer"], ["pune"]) == []


def test_scrape_jobs_falls_back_to_http_parser():
    scraper = NaukriScraper()
    with patch.object(scraper, "_scrape_with_browser", return_value=[]), \
         patch.object(scraper, "_scrape_with_http", return_value=[make_job()]) as mock_http:
        jobs = scraper.scrape_jobs(["python developer"], ["bangalore"])
        assert len(jobs) == 1
        mock_http.assert_called_once()


def test_api_fallback_maps_job_details():
    scraper = NaukriScraper()
    response = MagicMock()
    response.json.return_value = {
        "jobDetails": [{
            "title": "Python Developer",
            "companyName": "Acme",
            "placeholders": [
                {"type": "location", "value": "Pune"},
                {"type": "salary", "value": "₹8-12 Lacs P.A."},
            ],
            "jobDescription": "Build APIs.",
            "jdURL": "/python-developer-123",
            "createdDate": "2026-09-24",
        }]
    }

    with patch.object(scraper.session, "get", return_value=response) as mock_get:
        jobs = scraper._fetch_api_jobs("python developer", "pune")

    assert mock_get.call_args.kwargs["params"] == {
        "noOfResults": 20,
        "urlType": "search_by_keyword",
        "searchType": "adv",
        "keyword": "python developer",
        "location": "pune",
        "pageNo": 1,
        "k": "python developer",
        "l": "pune",
    }
    assert mock_get.call_args.args == ("https://www.naukri.com/jobapi/v3/search",)
    response.raise_for_status.assert_called_once_with()
    assert jobs[0].title == "Python Developer"
    assert jobs[0].company == "Acme"
    assert jobs[0].location == "Pune"
    assert jobs[0].source == "naukri"


def test_api_location_uses_placeholder_label():
    scraper = NaukriScraper()
    job = scraper._parse_api_job(
        {
            "title": "Machine Learning Intern",
            "companyName": "Acme",
            "placeholders": [{"type": "location", "label": "Bangalore"}],
        },
        "",
    )

    assert job.location == "Bangalore"


def test_generate_search_urls():
    scraper = NaukriScraper()
    urls = scraper._generate_search_urls(["python developer"], ["Bangalore"])
    assert urls == ["https://www.naukri.com/python-developer-jobs-in-bangalore"]


def test_static_card_helpers_remain_compatible():
    scraper = NaukriScraper()
    html = """
    <div class="srp-jobtuple-wrapper">
        <a class="title" href="/job-details/python-developer-123">Python Developer</a>
        <a class="comp-name">Test Company</a>
        <span class="loc-wrap">Bangalore</span>
    </div>
    """
    card = BeautifulSoup(html, "html.parser").find("div", class_="srp-jobtuple-wrapper")
    job = scraper._parse_job_card(card)
    assert isinstance(job, Job)
    assert job.title == "Python Developer"
    assert job.url == "https://www.naukri.com/job-details/python-developer-123"


def test_remove_duplicates_is_case_insensitive():
    scraper = NaukriScraper()
    first = make_job()
    second = make_job()
    second.title = "python developer"
    second.company = "test company"
    second.location = "bangalore"
    assert len(scraper._remove_duplicates([first, second])) == 1


def test_format_date_and_salary():
    scraper = NaukriScraper()
    assert scraper._format_date("2026-09-23") == "2026-09-23"
    assert len(scraper._format_date("2 days ago")) == 10
    assert scraper._format_salary("") == "Not specified"
    assert "5,00,000" in scraper._format_salary("₹5,00,000 per annum")


def test_naukri_parses_internship_tuple_and_skill_tags():
    scraper = NaukriScraper()
    html = """
    <div class="srp-jobtuple-wrapper" data-job-id="180626502541">
      <div class="cust-job-tuple internship-tuple">
        <div class="row1"><h2><a class="title" href="/job-listings-junior-ai-123">Junior AI Developer</a></h2></div>
        <div class="row2"><a class="comp-name">Dentsu Webchutney</a></div>
        <div class="row3">
          <span class="exp-wrap">No fixed duration</span>
          <span class="sal-wrap">Unpaid</span>
          <span class="loc-wrap">Bengaluru</span>
        </div>
        <div class="row5"><ul class="tags-gt"><li class="tag-li">Python</li><li class="tag-li">ML</li></ul></div>
        <div class="row6"><span class="job-post-day">Starts in 1-3 months</span></div>
      </div>
    </div>
    """
    card = BeautifulSoup(html, "html.parser").find("div", class_="srp-jobtuple-wrapper")
    job = scraper._parse_job_card(card)
    assert job is not None
    assert job.job_type == "internship"
    assert "python" in job.tags
    assert "ml" in job.tags


def test_naukri_firecrawl_prefers_v2_scrape():
    scraper = NaukriScraper()
    fake_v2 = MagicMock()
    fake_v2.scrape.return_value = MagicMock(
        html='<div class="srp-jobtuple-wrapper"><a class="title" href="/job-listings-ml-1">ML Intern</a><a class="comp-name">Acme</a><span class="loc-wrap">Bengaluru</span></div>'
    )
    del fake_v2.scrape_url
    with patch.dict("os.environ", {"FIRECRAWL_API_KEY": "fc-test-key"}), \
         patch("firecrawl.FirecrawlApp", return_value=fake_v2):
        jobs = scraper._scrape_with_firecrawl("https://www.naukri.com/machine-learning-intern-jobs-in-bangalore")
    assert len(jobs) == 1
    assert jobs[0].title == "ML Intern"
    fake_v2.scrape.assert_called_once()


def test_naukri_extract_detail_from_html_parses_full_jd_and_skips_expired():
    scraper = NaukriScraper()
    full_html = """
    <section class="styles_job-desc-container__txpYf">
      <div class="styles_JDC__dang-inner-html__h0K4t">
        <p><strong>Responsibilities:</strong></p>
        <ul>
          <li>Own SQL data extraction and cleaning for business metrics dashboards.</li>
          <li>Partner with product and engineering teams to automate recurring reports and analytics workflows.</li>
        </ul>
        <p><strong>What are we looking for?</strong></p>
        <ul>
          <li>1 to 3 years of experience with SQL, Python/R, Tableau or Power BI.</li>
        </ul>
      </div>
      <div class="styles_other-details__oEN4O">
        <div class="styles_details__Y424J"><label>Role:</label><span>Data Analyst</span></div>
        <div class="styles_details__Y424J"><label>Employment Type:</label><span>Full Time, Permanent</span></div>
      </div>
      <div class="styles_key-skill__GIPn_">
        <a><span>SQL</span></a>
        <a><span>Python</span></a>
        <a><span>Power BI</span></a>
      </div>
    </section>
    """
    detail = scraper._extract_detail_from_html(full_html)
    assert detail is not None
    assert "Own SQL data extraction and cleaning" in detail["description"]
    assert "What are we looking for?" in detail["description"]
    assert "Key Skills: SQL, Python, Power BI" in detail["description"]
    assert detail["skills"] == ["sql", "python", "power bi"]

    expired_html = "<div>Job you are looking for is expired. There are similar jobs below.</div>"
    assert scraper._extract_detail_from_html(expired_html) is None


def test_naukri_never_fabricates_python_skills_and_enriches_synthetic_descriptions():
    scraper = NaukriScraper()
    html = """
    <div class="srp-jobtuple-wrapper" data-job-id="999000111">
      <div class="row1"><h2><a class="title" href="/job-listings-devops-intern-1">DevOps Intern</a></h2></div>
      <div class="row2"><a class="comp-name">CloudNine</a></div>
      <div class="row3"><span class="loc-wrap">Bengaluru</span></div>
    </div>
    """
    card = BeautifulSoup(html, "html.parser").find("div", class_="srp-jobtuple-wrapper")
    job = scraper._parse_job_card(card)
    assert job is not None
    assert "Python, Applied Engineering, Problem Solving" not in job.description
    assert job.tags == []
    assert scraper._needs_detail_enrichment(job) is True

    # Real JD >= 180 chars must replace low-quality card boilerplate even if slightly shorter
    concise_real_jd = (
        "Responsibilities: Manage Terraform AWS infrastructure modules, CI/CD Jenkins pipelines, "
        "Kubernetes cluster autoscaling, monitoring alerts, and Linux troubleshooting with platform engineers. "
        "Requirements: 0-1 years with Docker, AWS, and shell scripting."
    )
    assert len(concise_real_jd) >= 180
    job.description = job.description + "\n" + ("Additional card metadata. " * 10)
    with patch.dict("os.environ", {"FIRECRAWL_API_KEY": "fc-test-key"}), \
         patch.object(scraper, "fetch_job_detail", return_value={"description": concise_real_jd, "skills": ["aws", "docker"]}):
        scraper.enrich_job_details([job], max_enrich=1)
    assert job.description == concise_real_jd
    assert "aws" in job.tags and "docker" in job.tags
