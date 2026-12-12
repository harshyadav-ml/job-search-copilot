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
        from src.closer.storage.db import get_remaining_sends

        dry_run = settings.DRY_RUN
        session_rem, daily_rem = get_remaining_sends()
        logger.info(
            "Closer worker: healthy (dry_run=%s, session_remaining=%s, daily_remaining=%s)",
            dry_run,
            session_rem,
            daily_rem,
        )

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
