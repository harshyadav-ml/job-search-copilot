#!/usr/bin/env bash
# ==============================================================================
# scripts/start-dev.sh — Permanent, Self-Healing Multi-Service Development Runner
# ==============================================================================
set -e

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# Ensure Python microservices can resolve `packages.*` monorepo imports
export PYTHONPATH="$ROOT_DIR:${PYTHONPATH:-}"

# Python interpreter / uvicorn resolution
PYTHON_BIN="$ROOT_DIR/.venv/bin/python"
UVICORN_BIN="$ROOT_DIR/.venv/bin/uvicorn"
PIP_BIN="$ROOT_DIR/.venv/bin/pip"

if [[ ! -x "$PYTHON_BIN" ]]; then
  echo "❌ Error: Python virtualenv not found at .venv. Please create it or check your environment."
  exit 1
fi

if [[ ! -x "$UVICORN_BIN" ]]; then
  if command -v uvicorn >/dev/null 2>&1; then
    UVICORN_BIN="$(command -v uvicorn)"
  else
    echo "📦 Installing uvicorn in .venv..."
    "$PIP_BIN" install uvicorn --quiet
  fi
fi

# ── 1. Kill stale listening processes on target ports (never kill browser client sockets) ──
echo "🧹 Checking for stale processes on ports 3000, 8001, 8002, 8003..."
for port in 3000 8001 8002 8003; do
  pids=$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)
  if [[ -n "$pids" ]]; then
    for pid in $pids; do
      kill -9 "$pid" 2>/dev/null || true
    done
  fi
done

# ── 1b. Ensure @copilot/contracts and @copilot/pdf dist are up to date ───────
echo "📦 Building shared workspace packages (@copilot/contracts, @copilot/pdf)..."
npm run --workspace=@copilot/contracts build
npm run --workspace=@copilot/pdf build

# ── 2. Auto-verify & install scraper packages (Naukri & Wellfound) ─────────────
SCRAPERS_READY=true
if ! "$PYTHON_BIN" -c "import firecrawl, playwright, undetected_chromedriver" 2>/dev/null; then
  SCRAPERS_READY=false
fi

if [[ "$SCRAPERS_READY" == "false" ]]; then
  echo "📦 Installing scraper packages for Naukri & Wellfound (one-time setup)..."
  "$PIP_BIN" install firecrawl-py playwright undetected-chromedriver --quiet 2>/dev/null || true
  "$PYTHON_BIN" -m playwright install chromium --quiet 2>/dev/null || true
fi

# Track child PIDs
PIDS=()

cleanup() {
  echo ""
  echo "🛑 Shutting down all copilot services..."
  for pid in "${PIDS[@]}"; do
    if kill -0 "$pid" 2>/dev/null; then
      pkill -TERM -P "$pid" 2>/dev/null || true
      kill "$pid" 2>/dev/null || true
    fi
  done
  for port in 3000 8001 8002 8003; do
    pids=$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)
    if [[ -n "$pids" ]]; then
      for pid in $pids; do
        kill "$pid" 2>/dev/null || true
      done
    fi
  done
  wait 2>/dev/null || true
  echo "✅ All services stopped cleanly."
}

trap cleanup INT TERM EXIT

echo "=========================================================="
echo "🚀 Starting Job Search Copilot (All Services)"
echo "=========================================================="

# 1. Discovery Service (FastAPI :8001)
echo "▶ [1/4] Starting Discovery Service on :8001..."
(
  cd "$ROOT_DIR/services/discovery"
  "$UVICORN_BIN" src.api:app --host 0.0.0.0 --port 8001 --reload
) &
PIDS+=($!)

# 2. Tailoring Service (Next.js API :8002)
echo "▶ [2/4] Starting Tailoring Service on :8002..."
(
  cd "$ROOT_DIR/services/tailoring"
  PORT=8002 npm run dev
) &
PIDS+=($!)

# 3. Outreach Service (FastAPI :8003)
echo "▶ [3/4] Starting Outreach Service on :8003..."
(
  cd "$ROOT_DIR/services/outreach"
  "$UVICORN_BIN" closer.api:app --app-dir src --host 0.0.0.0 --port 8003 --reload
) &
PIDS+=($!)

# 4. Web Gateway & Dashboard (Next.js :3000)
echo "▶ [4/4] Starting Web Dashboard on :3000..."
(
  cd "$ROOT_DIR/apps/web"
  npm run dev
) &
PIDS+=($!)

echo ""
echo "✨ Stack is online! Open in your browser:"
echo "   👉 Web Dashboard:    http://localhost:3000"
echo "   👉 Discovery API:    http://localhost:8001/docs"
echo "   👉 Tailoring Engine: http://localhost:8002"
echo "   👉 Outreach Engine:  http://localhost:8003/docs"
echo ""
echo "Press Ctrl+C to stop all services."
echo "=========================================================="

# Wait on all background service processes
wait
