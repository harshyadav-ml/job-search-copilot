# ==============================================================================
# Discovery Service — Multi-arch Production Dockerfile
# Build context: repo root (so packages/contracts is accessible)
#
# Architecture support:
#   amd64 (Linux VPS / CI / Docker Desktop Intel)
#     → Google Chrome stable (best compatibility with undetected-chromedriver)
#   arm64 (Apple Silicon M1/M2 dev machines, Ampere VPS)
#     → Chromium + chromium-driver from Debian repos (native ARM64 packages)
#
# Usage:
#   API:    docker run <image>                       (default CMD)
#   Worker: docker run <image> python -m src.worker
#
# Build (auto-detects host arch):
#   docker compose -f docker-compose.local.yml up --build discovery
# Cross-build for amd64 from Apple Silicon:
#   docker buildx build --platform linux/amd64 -f services/discovery/Dockerfile .
# ==============================================================================

# ── TARGETARCH is injected automatically by Docker BuildKit ───────────────────
ARG TARGETARCH

FROM python:3.11-slim AS base

ARG TARGETARCH

# ── System packages + arch-specific browser ───────────────────────────────────
# Common shared libraries required by both Chrome and Chromium are installed
# unconditionally. The browser binary is then installed based on TARGETARCH.
RUN apt-get update && apt-get install -y --no-install-recommends \
      wget gnupg ca-certificates curl \
      xvfb xauth \
      fonts-liberation libglib2.0-0 libnss3 \
      libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 \
      libdbus-1-3 libxkbcommon0 libxcomposite1 libxdamage1 \
      libxrandr2 libgbm1 libasound2 \
 && if [ "$TARGETARCH" = "arm64" ]; then \
      # ── arm64: Chromium from Debian repos (native ARM64 binary) ──────────────
      # chromium-driver installs the matching chromedriver at /usr/bin/chromedriver.
      # On arm64 undetected-chromedriver cannot auto-download a driver, so we use
      # the system-provided one (pinned to the same Chromium version).
      apt-get install -y --no-install-recommends chromium chromium-driver; \
    else \
      # ── amd64: Google Chrome stable from Google's official Debian repo ────────
      # undetected-chromedriver auto-downloads a matching chromedriver on amd64.
      wget -qO- https://dl.google.com/linux/linux_signing_key.pub \
        | gpg --dearmor > /usr/share/keyrings/chrome.gpg \
      && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/chrome.gpg] \
          http://dl.google.com/linux/chrome/deb/ stable main" \
          > /etc/apt/sources.list.d/chrome.list \
      && apt-get update \
      && apt-get install -y --no-install-recommends google-chrome-stable; \
    fi \
 && rm -rf /var/lib/apt/lists/*

# ── Bake the correct CHROME_BIN into the image at build time ─────────────────
# ARG values can be used in RUN but NOT directly in ENV after a FROM. We write
# a one-line env file and source it in the entrypoint, then also set the ENV
# using a RUN-generated file so Python's os.environ picks it up.
#
# The /etc/chrome_env file is sourced by docker-entrypoint.sh at container start.
RUN if [ "$TARGETARCH" = "arm64" ]; then \
      printf 'CHROME_BIN=/usr/bin/chromium\nCHROMEDRIVER_PATH=/usr/bin/chromedriver\n' \
        > /etc/chrome_env; \
    else \
      printf 'CHROME_BIN=/usr/bin/google-chrome-stable\nCHROMEDRIVER_PATH=\n' \
        > /etc/chrome_env; \
    fi

# DISPLAY is always needed for Xvfb (headful Naukri scraping in the worker).
ENV DISPLAY=:99

WORKDIR /app

# ── Python dependencies ───────────────────────────────────────────────────────
COPY services/discovery/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# ── Shared contracts (committed Pydantic models — never re-generated at deploy) ─
# Copy to packages/contracts/pydantic/ so imports like
#   `from packages.contracts.pydantic.models import …` resolve correctly.
COPY packages/contracts/pydantic ./packages/contracts/pydantic
# Ensure parent namespace packages have __init__.py so Python can traverse them.
RUN touch packages/__init__.py packages/contracts/__init__.py

# ── Service source ────────────────────────────────────────────────────────────
COPY services/discovery/src ./src

# ── Entrypoint: sources /etc/chrome_env then execs the given command ──────────
# This makes CHROME_BIN and CHROMEDRIVER_PATH available to the Python process
# via os.environ without needing to bake them into an ENV layer (which cannot
# use ARG values directly after FROM).
COPY services/discovery/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# ── Non-root user ─────────────────────────────────────────────────────────────
RUN useradd -m -u 1001 app \
 && chown -R app:app /app

USER app

# ── Health check ──────────────────────────────────────────────────────────────
HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
  CMD python -c \
    "import urllib.request,sys; urllib.request.urlopen('http://localhost:8001/healthz').read()" \
    || exit 1

# ── Default: API process ──────────────────────────────────────────────────────
# Chrome / Xvfb are only used by the worker process; the API never spawns Chrome.
# Override CMD in docker-compose for the worker:
#   command: ["python", "-m", "src.worker"]
EXPOSE 8001
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["uvicorn", "src.api:app", "--host", "0.0.0.0", "--port", "8001", \
     "--workers", "1", "--log-level", "info"]
