# ==============================================================================
# Outreach Service — Production Dockerfile
# Build context: repo root (so packages/contracts is accessible)
# Usage:
#   API:    docker run <image>                                   (default CMD)
#   Worker: docker run <image> python -m src.closer.worker
#
# IMPORTANT: Run exactly ONE replica + ONE worker by design.
#   - Session counter semantics and exactly-once send guarantees require
#     a single dispatcher (deployment-plan.md §3.3).
#   - Volume /var/lib/outreach must be a named Docker volume (token.json lives there).
#
# Package layout inside container (WORKDIR=/app):
#   /app/src/            → service source (importable as `src.*`)
#   /app/packages/contracts/pydantic/  → shared Pydantic models
#                           (importable as `packages.contracts.pydantic.*`)
# ==============================================================================

FROM python:3.11-slim

WORKDIR /app

# ── Python dependencies ────────────────────────────────────────────────────────
COPY services/outreach/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# ── Shared contracts ──────────────────────────────────────────────────────────
# Copy to packages/contracts/pydantic/ so imports like
#   `from packages.contracts.pydantic.models import …` resolve correctly.
COPY packages/contracts/pydantic ./packages/contracts/pydantic
# Ensure parent namespace packages have __init__.py so Python can traverse them.
RUN touch packages/__init__.py packages/contracts/__init__.py

# ── Service source ─────────────────────────────────────────────────────────────
COPY services/outreach/src ./src

# ── Persistent state directory (OAuth token.json written here on refresh) ─────
# Mount a named volume at /var/lib/outreach in production.
# GMAIL_TOKEN_PATH defaults to /var/lib/outreach/token.json
RUN useradd -m -u 1001 app \
 && mkdir -p /var/lib/outreach \
 && chown -R app:app /app /var/lib/outreach

USER app

# ── Health check ───────────────────────────────────────────────────────────────
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD python -c \
    "import urllib.request,sys; urllib.request.urlopen('http://localhost:8003/healthz').read()" \
    || exit 1

# ── Default: API process ───────────────────────────────────────────────────────
# Override with:  command: ["python", "-m", "src.closer.worker"]  for the worker.
EXPOSE 8003
CMD ["uvicorn", "closer.api:app", "--app-dir", "src", \
     "--host", "0.0.0.0", "--port", "8003", \
     "--workers", "1", "--log-level", "info"]
