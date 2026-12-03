/**
 * apps/web/app/api/pipeline/search/route.ts
 *
 * Route: POST /api/pipeline/search
 * Initiates job search via Discovery Service.
 */

import { NextRequest } from "next/server";
import { GatewayOrchestrator } from "@/lib/orchestrator";
import { jsonError, jsonOk } from "@/lib/api-response";

const orchestrator = new GatewayOrchestrator();

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (!body || !body.query) {
      return jsonError("schema_invalid", "Missing required field 'query'", 400);
    }

    const response = await orchestrator.startSearch(body.query, {
      sources: body.sources,
      limit_per_source: body.limit_per_source,
      max_age_days: body.max_age_days,
    });

    return jsonOk(response, 202);
  } catch (err) {
    const message = (err as Error).message || "Discovery search failed";
    console.error("[api/pipeline/search] POST error:", message);
    return jsonError("search_failed", message, 500);
  }
}
