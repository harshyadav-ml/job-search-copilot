"""
services/discovery/src/worker.py

Background worker for the Discovery Service.
Runs a periodic scheduled job-search pipeline on a configurable interval.

Usage (via docker-compose):
    python -m src.worker

Environment:
    WORKER_INTERVAL_SECONDS  How often to trigger a scan (default: 3600 = 1 hour).
    SEARCH_KEYWORDS          Comma-separated keywords from settings.
    DRY_RUN                  If "true", pipeline runs but nothing is persisted.
"""

from __future__ import annotations

import logging
import os
import sys
import time
from pathlib import Path

# ---------------------------------------------------------------------------
# Ensure /app (WORKDIR) is on sys.path so src.* and packages.* resolve.
# Inside the container: WORKDIR=/app, this file is at /app/src/worker.py
# Two levels up → /app which is the Python root.
# ---------------------------------------------------------------------------
_service_dir = Path(__file__).resolve().parent.parent
_monorepo_root = _service_dir.parent.parent
for _p in (_monorepo_root, _service_dir):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

from src.config import get_logger, settings
from src.pipeline import run_search

logger = get_logger(__name__)

# Default: run once per hour.  Override via WORKER_INTERVAL_SECONDS env var.
INTERVAL_SECONDS = int(os.getenv("WORKER_INTERVAL_SECONDS", "3600"))


def _run_once() -> None:
    """Execute a single discovery pipeline pass."""
    query = " ".join(settings.SEARCH_KEYWORDS) if settings.SEARCH_KEYWORDS else "software engineer remote"
    logger.info("Discovery worker: starting pipeline run (query=%r)", query)
    try:
        outcome = run_search(query=query)
        found_count = len(getattr(outcome, "jobs", []) or [])
        logger.info(
            "Discovery worker: pipeline run complete — %d jobs found",
            found_count,
        )
    except Exception as exc:  # noqa: BLE001
        logger.error("Discovery worker: pipeline run failed: %s", exc, exc_info=True)


def main() -> None:
    logger.info(
        "Discovery background worker starting — interval=%ds, dry_run=%s",
        INTERVAL_SECONDS,
        os.getenv("DRY_RUN", "false"),
    )

    # Run once immediately on startup, then loop.
    _run_once()

    while True:
        logger.info("Discovery worker: sleeping for %d seconds…", INTERVAL_SECONDS)
        time.sleep(INTERVAL_SECONDS)
        _run_once()


if __name__ == "__main__":
    main()
