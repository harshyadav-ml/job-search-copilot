#!/usr/bin/env bash
# ==============================================================================
# scripts/deploy.sh — Production Release Helper
#
# Automates the Phase 9 release order:
#   Backup → Migrate → Discovery → Tailoring → Outreach
#
# Usage:
#   ./scripts/deploy.sh [--sha <git-sha>] [--dry-run]
#
# Prerequisites:
#   - Docker + compose plugin installed on the VPS
#   - All .env files in place (services/{discovery,tailoring,outreach}/.env)
#   - DATABASE_URL_MIGRATOR exported (or in .env.migrator)
#   - DOMAIN exported (e.g. export DOMAIN=example.com)
#   - credentials.json placed at ./secrets/credentials.json
#
# Safety:
#   - DRY_RUN is NEVER modified by this script.
#   - The script will ABORT on any error (set -euo pipefail).
#   - A pg_dump backup is taken and verified before migrations run.
#
# Release order per deployment-plan.md §11.2:
#   contracts → producers → consumers (EC-H8.1)
#   Backup → Migrate → Discovery → Tailoring → Outreach → Smoke test
# ==============================================================================

set -euo pipefail

# ── Helpers ───────────────────────────────────────────────────────────────────
log()  { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [INFO]  $*"; }
warn() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [WARN]  $*" >&2; }
die()  { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [ERROR] $*" >&2; exit 1; }

# ── Argument parsing ──────────────────────────────────────────────────────────
GIT_SHA="${GIT_SHA:-$(git rev-parse --short HEAD 2>/dev/null || echo 'unknown')}"
SCRIPT_DRY_RUN=false   # This is the DEPLOY SCRIPT dry-run (not the email DRY_RUN flag)

while [[ $# -gt 0 ]]; do
  case "$1" in
    --sha)       GIT_SHA="$2"; shift 2 ;;
    --dry-run)   SCRIPT_DRY_RUN=true; shift ;;
    *)           die "Unknown argument: $1" ;;
  esac
done

export GIT_SHA

COMPOSE="docker compose -f docker-compose.prod.yml"
if [[ "$SCRIPT_DRY_RUN" == "true" ]]; then
  COMPOSE="echo [DRY-RUN] docker compose -f docker-compose.prod.yml"
fi

# ── Safety guard: never modify DRY_RUN ────────────────────────────────────────
# This script must NEVER set DRY_RUN=false in any service's environment.
# That is a manual Phase 9.4 step done directly on the Outreach service only.
if grep -r "DRY_RUN=false" services/ apps/ docker-compose.prod.yml 2>/dev/null | grep -v ".env.example"; then
  die "SAFETY: DRY_RUN=false detected in a tracked file. Aborting. " \
      "DRY_RUN must remain true until the controlled Phase 9.4 send."
fi

log "Starting release for SHA=${GIT_SHA}"

# ── 1. Backup ─────────────────────────────────────────────────────────────────
log "Step 1/6: Database backup …"

BACKUP_DIR="${BACKUP_DIR:-./backups}"
mkdir -p "$BACKUP_DIR"
BACKUP_FILE="${BACKUP_DIR}/pre-release-$(date -u +%Y%m%dT%H%M%SZ)-${GIT_SHA}.dump"

if [[ -z "${DATABASE_URL_MIGRATOR:-}" ]]; then
  # Try loading from .env.migrator if present
  if [[ -f .env.migrator ]]; then
    # shellcheck disable=SC1091
    set -a; source .env.migrator; set +a
  fi
fi

if [[ -z "${DATABASE_URL_MIGRATOR:-}" ]]; then
  die "DATABASE_URL_MIGRATOR is not set. Cannot take backup. Set it in the environment or .env.migrator."
fi

if [[ "$SCRIPT_DRY_RUN" == "false" ]]; then
  pg_dump --format=custom --no-password \
    "$DATABASE_URL_MIGRATOR" \
    --file="$BACKUP_FILE"

  # Verify the dump is non-empty
  if [[ ! -s "$BACKUP_FILE" ]]; then
    die "Backup file is empty: $BACKUP_FILE. Aborting release."
  fi
  log "Backup saved to ${BACKUP_FILE} ($(du -sh "$BACKUP_FILE" | cut -f1))"
else
  log "[DRY-RUN] Would run: pg_dump --format=custom \$DATABASE_URL_MIGRATOR --file=${BACKUP_FILE}"
fi

# ── 2. Migrate ────────────────────────────────────────────────────────────────
log "Step 2/6: Applying database migrations …"

$COMPOSE run --rm migrate

log "Migrations complete."

# ── 3. Build images ───────────────────────────────────────────────────────────
log "Step 3/6: Building service images (SHA=${GIT_SHA}) …"

$COMPOSE build discovery-api tailoring-api outreach-api

log "Images built."

# ── 4. Deploy Discovery ────────────────────────────────────────────────────────
log "Step 4/6: Deploying Discovery (producer of Job) …"

$COMPOSE up -d discovery-api discovery-worker

# Wait for Discovery to pass its health check
wait_healthy() {
  local service="$1"
  local cmd="$2"
  local max_attempts=20
  local attempt=0
  log "  Waiting for ${service} to become healthy …"
  until $COMPOSE exec -T "$service" sh -c "$cmd" > /dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [[ $attempt -ge $max_attempts ]]; then
      die "${service} failed to become healthy after ${max_attempts} attempts. Aborting."
    fi
    sleep 5
  done
  log "  ${service} is healthy."
}

if [[ "$SCRIPT_DRY_RUN" == "false" ]]; then
  wait_healthy "discovery-api" "python -c \"import urllib.request; urllib.request.urlopen('http://localhost:8001/healthz')\""
fi

# ── 5. Deploy Tailoring ────────────────────────────────────────────────────────
log "Step 5/6: Deploying Tailoring (producer of evidence ledger) …"

$COMPOSE up -d tailoring-api tailoring-worker

if [[ "$SCRIPT_DRY_RUN" == "false" ]]; then
  wait_healthy "tailoring-api" "node -e \"require('http').get('http://localhost:8002/healthz',r=>{process.exit(r.statusCode===200?0:1)})\""
fi

# ── 6. Deploy Outreach ────────────────────────────────────────────────────────
log "Step 6/6: Deploying Outreach (consumer of evidence ledger) …"

# Outreach is exactly 1 replica + 1 worker — enforced by the compose file.
$COMPOSE up -d outreach-api outreach-worker

if [[ "$SCRIPT_DRY_RUN" == "false" ]]; then
  wait_healthy "outreach-api" "python -c \"import urllib.request; urllib.request.urlopen('http://localhost:8003/healthz')\""
fi

# ── 7. Smoke tests ────────────────────────────────────────────────────────────
log "Smoke tests …"

if [[ "$SCRIPT_DRY_RUN" == "false" ]]; then
  DISCOVERY_STATUS=$($COMPOSE exec -T discovery-api python -c "import urllib.request; print(urllib.request.urlopen('http://localhost:8001/healthz').read().decode())" || echo '{"status":"error"}')
  TAILORING_STATUS=$($COMPOSE exec -T tailoring-api node -e "require('http').get('http://localhost:8002/healthz',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>console.log(d))})" || echo '{"status":"error"}')
  OUTREACH_STATUS=$($COMPOSE exec -T outreach-api python -c "import urllib.request; print(urllib.request.urlopen('http://localhost:8003/healthz').read().decode())" || echo '{"status":"error"}')

  log "  discovery: ${DISCOVERY_STATUS}"
  log "  tailoring: ${TAILORING_STATUS}"
  log "  outreach:  ${OUTREACH_STATUS}"

  for svc_status in "$DISCOVERY_STATUS" "$TAILORING_STATUS" "$OUTREACH_STATUS"; do
    if echo "$svc_status" | grep -q '"error"'; then
      die "One or more services failed health check. Check logs: docker compose -f docker-compose.prod.yml logs"
    fi
  done
fi

log "════════════════════════════════════════════════════"
log "Release ${GIT_SHA} complete."
log ""
log "Next steps:"
log "  1. Deploy the Gateway to Vercel (merge to main triggers auto-deploy)."
log "  2. Run the full post-deploy smoke test: GET /api/health"
log "  3. Run the master pipeline in DRY_RUN mode and confirm the review inbox."
log ""
log "⚠️  DRY_RUN is still TRUE on all services."
log "    To send real email (Phase 9.4), follow the controlled send procedure:"
log "    - Set DRY_RUN=false in services/outreach/.env"
log "    - Restart ONLY the outreach service: docker compose -f docker-compose.prod.yml restart outreach-api outreach-worker"
log "    - Use your own second address as the first recipient."
log "    - Set DRY_RUN=true again after the test send."
log "════════════════════════════════════════════════════"
