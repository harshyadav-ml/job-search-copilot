/**
 * apps/web/app/api/pipeline/match/route.ts
 *
 * Route: POST /api/pipeline/match
 * Batch pre-scoring for shortlist; transitions discovered -> matched.
 */

import { NextRequest } from "next/server";
import { GatewayOrchestrator } from "@/lib/orchestrator";
import { jsonError, jsonOk, jsonServiceError } from "@/lib/api-response";
import { checkRateLimit } from "@/lib/rate-limit";

const orchestrator = new GatewayOrchestrator();

export async function POST(req: NextRequest) {
  const rate = checkRateLimit(req, 20, 60_000, "pipeline_match");
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many match requests. Please slow down.", 429);
  }

  let body: { profile_id?: string; job_ids?: string[] };
  try {
    body = await req.json();
  } catch {
    return jsonError("invalid_json", "Invalid JSON request body", 400);
  }

  try {
    if (!body || !body.profile_id || !Array.isArray(body.job_ids)) {
      return jsonError("schema_invalid", "Missing 'profile_id' or 'job_ids' array", 400);
    }

    const result = await orchestrator.matchJobs(body.profile_id, body.job_ids);
    return jsonOk(result, 200);
  } catch (err) {
    return jsonServiceError(err, "match_failed", "Match pre-scoring failed", 500);
  }
}
