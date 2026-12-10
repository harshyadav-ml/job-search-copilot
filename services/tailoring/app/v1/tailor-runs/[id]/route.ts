/**
 * services/tailoring/app/v1/tailor-runs/[id]/route.ts
 *
 * Route: GET /v1/tailor-runs/[id]
 * Retrieves tailoring run progress, status, and results.
 * Implements Step 3.3 of Tailoring Specification.
 */

import { NextRequest } from "next/server";
import { getTailorRun } from "@/lib/orchestrator";
import { requireServiceAuth } from "@/lib/auth";
import { errorEnvelope, getRequestId, jsonOk } from "@/lib/response";

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const authError = requireServiceAuth(req);
  if (authError) return authError;

  const requestId = getRequestId(req);
  const runId = params.id;

  if (!runId) {
    return errorEnvelope("invalid_id", "Run ID is required", 400, requestId);
  }

  try {
    const run = await getTailorRun(runId);
    if (!run) {
      return errorEnvelope(
        "run_not_found",
        `Tailoring run '${runId}' not found`,
        404,
        requestId
      );
    }

    return jsonOk(run, 200);
  } catch (err) {
    console.error(`[GET /v1/tailor-runs/${runId}] Error:`, err);
    return errorEnvelope(
      "internal_error",
      err instanceof Error ? err.message : "Failed to retrieve tailoring run",
      500,
      requestId
    );
  }
}
