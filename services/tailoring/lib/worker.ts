/**
 * services/tailoring/lib/worker.ts
 *
 * Background worker for the Tailoring Service.
 *
 * Responsibility: Process async PDF generation jobs that were queued by API
 * routes but not yet rendered (e.g., during high-load bursts, or when the
 * PDF renderer was temporarily unavailable).
 *
 * Currently implemented as a lightweight heartbeat loop so that:
 *   - The Docker container stays alive and can be monitored.
 *   - Future job-queue integration (BullMQ, pg-boss, etc.) can be dropped in
 *     without changing the compose configuration.
 *
 * Usage (via docker-compose tailoring-worker service):
 *   npm run worker --workspace services/tailoring
 */

import { createServer } from 'http';

const INTERVAL_MS = parseInt(process.env.WORKER_INTERVAL_SECONDS ?? '60', 10) * 1000;
const DRY_RUN = process.env.DRY_RUN === 'true';

console.log(`[tailoring:worker] Starting — interval=${INTERVAL_MS / 1000}s dry_run=${DRY_RUN}`);

// ---------------------------------------------------------------------------
// Minimal health probe HTTP server on port 8092 so Docker HEALTHCHECK and
// orchestrators can verify the worker is alive without touching the main API.
// ---------------------------------------------------------------------------
const healthServer = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ status: 'ok', service: 'tailoring-worker' }));
});
healthServer.listen(8092, () => {
  console.log('[tailoring:worker] Health probe listening on :8092');
});

// ---------------------------------------------------------------------------
// Main poll loop
// ---------------------------------------------------------------------------
async function processPending(): Promise<void> {
  // Phase 10 hook: integrate with a real job queue here.
  // For now, emit a heartbeat so the container produces visible log output.
  console.log('[tailoring:worker] Heartbeat — no pending jobs.');
}

(async function main() {
  // Run once immediately on startup.
  await processPending();

  setInterval(async () => {
    try {
      await processPending();
    } catch (err) {
      console.error('[tailoring:worker] Error during poll:', err);
    }
  }, INTERVAL_MS);
})();
