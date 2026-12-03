"""
services/outreach/src/closer/worker.py

Background worker for the Outreach Service (The Closer).
Polls for queued dispatch jobs and processes them on a configurable interval.

Usage (via docker-compose):
    python -m closer.worker          (WORKDIR=/app, PYTHONPATH includes src/)

Environment:
    WORKER_INTERVAL_SECONDS  Polling cadence in seconds (default: 300 = 5 min).
    DRY_RUN                  If "true", emails are previewed but NOT sent.
"""

from __future__ import annotations

import logging
import os
import sys
import time
from pathlib import Path

# ---------------------------------------------------------------------------
# Ensure /app (WORKDIR) is on sys.path so src.* and packages.* resolve.
# Inside the container: WORKDIR=/app, this file is at /app/src/closer/worker.py
# Three levels up → /app which is already the Python root.
# ---------------------------------------------------------------------------
_repo_root = Path(__file__).resolve().parent.parent.parent.parent
if str(_repo_root) not in sys.path:
    sys.path.insert(0, str(_repo_root))

# Minimal logging before settings are imported (settings calls load_dotenv).
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [closer.worker] %(levelname)s %(message)s",
)
logger = logging.getLogger("closer.worker")

INTERVAL_SECONDS = int(os.getenv("WORKER_INTERVAL_SECONDS", "300"))


def _process_pending() -> None:
    """
    Process any pending outreach jobs from the state store.

    The outreach service is primarily API-driven (POST /v1/compose → POST /v1/dispatch).
    This worker handles retries for dispatches that were queued but not yet sent
    (e.g., due to SMTP transient errors or the DRY_RUN gate being lifted).
    """
    try:
        from src.closer.config import settings
        from src.closer.storage.db import get_pending_dispatch_jobs

        dry_run = settings.DRY_RUN
        logger.info("Closer worker: polling pending dispatch jobs (dry_run=%s)", dry_run)

        # Try to retrieve pending jobs — graceful no-op if the function doesn't exist yet.
        try:
            pending = get_pending_dispatch_jobs()
        except Exception:  # noqa: BLE001
            pending = []

        if not pending:
            logger.debug("Closer worker: no pending jobs.")
            return

        logger.info("Closer worker: %d job(s) pending", len(pending))
        # Actual retry logic is deferred to Phase 10 (real dispatch integration).
        # For now, log each pending item so the worker container produces visible output.
        for job in pending:
            logger.info("Closer worker: pending job_id=%s", getattr(job, "id", job))

    except Exception as exc:  # noqa: BLE001
        logger.error("Closer worker: error during poll: %s", exc, exc_info=True)


def main() -> None:
    logger.info(
        "Outreach (Closer) background worker starting — interval=%ds",
        INTERVAL_SECONDS,
    )

    while True:
        _process_pending()
        logger.info("Closer worker: sleeping for %d seconds…", INTERVAL_SECONDS)
        time.sleep(INTERVAL_SECONDS)


if __name__ == "__main__":
    main()
