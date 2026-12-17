/**
 * apps/web/app/api/pipeline/search/route.ts
 *
 * Route: POST /api/pipeline/search
 * Initiates job search via Discovery Service.
 */

import { NextRequest } from "next/server";
import { GatewayOrchestrator } from "@/lib/orchestrator";
import { jsonError, jsonOk, jsonServiceError } from "@/lib/api-response";
import { checkRateLimit } from "@/lib/rate-limit";

const orchestrator = new GatewayOrchestrator();

export async function POST(req: NextRequest) {
  const rate = checkRateLimit(req, 15, 60_000, "pipeline_search");
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many search requests. Please slow down.", 429);
  }

  let body: {
    query?: string;
    sources?: string[];
    limit_per_source?: number;
    max_age_days?: number;
  };
  try {
    body = await req.json();
  } catch {
    return jsonError("invalid_json", "Invalid JSON request body", 400);
  }

  try {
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
    return jsonServiceError(err, "search_failed", "Discovery search failed", 500);
  }
}
