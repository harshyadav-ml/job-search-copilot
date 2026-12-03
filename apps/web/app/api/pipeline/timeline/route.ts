/**
 * apps/web/app/api/pipeline/timeline/route.ts
 *
 * Route: GET /api/pipeline/timeline
 * Fetches unified audit events across all services.
 */

import { NextRequest } from "next/server";
import { getEventsAsync } from "@/lib/storage/pipeline-db";
import { jsonError, jsonOk } from "@/lib/api-response";

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const jobId = url.searchParams.get("job_id") || undefined;
    const limit = parseInt(url.searchParams.get("limit") || "100", 10);

    const events = await getEventsAsync(jobId, limit);
    return jsonOk({ events, count: events.length }, 200);
  } catch (err) {
    const message = (err as Error).message || "Failed to fetch audit timeline";
    return jsonError("server_error", message, 500);
  }
}
