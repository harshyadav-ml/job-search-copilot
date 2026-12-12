"""
services/discovery/src/main.py

Main entry point for the Job Agent application.
Calls run_search from src.pipeline and writes the CSV export.
Implements Step 2.1 of Phase 2.
"""

import argparse
import logging
import sys
from pathlib import Path

# Add service dir & monorepo root to path for direct execution imports
_service_dir = Path(__file__).resolve().parent.parent
_monorepo_root = _service_dir.parent.parent
for _p in (_monorepo_root, _service_dir):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from src.config import settings, setup_logging, get_logger
from src.pipeline import run_search


def main():
    """Main CLI function to run the job agent search."""
    argument_parser = argparse.ArgumentParser(description="Scrape jobs from configured platforms")
    argument_parser.add_argument(
        "-q", "--query",
        help="Natural-language job query, for example: find product manager roles in bangalore",
    )
    argument_parser.add_argument(
        "--sources",
        nargs="+",
        default=None,
        help="Sources to scrape (naukri, remoteok, wellfound)",
    )
    argument_parser.add_argument(
        "--limit",
        type=int,
        default=25,
        help="Maximum jobs per source",
    )
    args = argument_parser.parse_args()

    # Set up logging
    setup_logging()
    logger = get_logger(__name__)

    logger.info("Starting Job Agent CLI")

    query = args.query
    if not query:
        # Fallback to configured search keywords
        keywords = settings.SEARCH_KEYWORDS or ["developer"]
        locations = settings.LOCATIONS or ["remote"]
        query = f"find {' '.join(keywords)} jobs in {' '.join(locations)}"

    outcome = run_search(
        query=query,
        sources=args.sources,
        limit=args.limit,
    )

    logger.info("Found %d unique jobs.", len(outcome.jobs))
    if outcome.export_csv:
        logger.info("Jobs saved to CSV: %s", outcome.export_csv)
    for source, status_info in outcome.source_status.items():
        logger.info("Source [%s]: status=%s, count=%d, error=%s", source, status_info["status"], status_info["count"], status_info.get("error"))

    return outcome


if __name__ == "__main__":
    main()