/**
 * apps/web/app/api/pipeline/jobs/[id]/review/route.ts
 *
 * Route: POST /api/pipeline/jobs/[id]/review
 * Forwards review decisions to Tailoring service; on success marks review_complete.
 */

import { NextRequest } from "next/server";
import { GatewayOrchestrator, IllegalTransitionError, GateError } from "@/lib/orchestrator";
import { jsonError, jsonOk } from "@/lib/api-response";
import { checkRateLimit } from "@/lib/rate-limit";

const orchestrator = new GatewayOrchestrator();

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const rate = checkRateLimit(req);
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many requests. Please slow down.", 429);
  }

  let body: { decisions?: unknown; acknowledged_risk_flags?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonError("invalid_json", "Invalid JSON request body", 400);
  }

  try {
    const jobId = params.id;

    if (!body || !Array.isArray(body.decisions)) {
      return jsonError("schema_invalid", "Missing 'decisions' array in request body", 400);
    }

    const acknowledgedFlags = Array.isArray(body.acknowledged_risk_flags) ? body.acknowledged_risk_flags : [];
    const response = await orchestrator.submitReview(
      jobId,
      body.decisions as Parameters<typeof orchestrator.submitReview>[1],
      acknowledgedFlags
    );

    return jsonOk(response, 200);
  } catch (err) {
    if (err instanceof IllegalTransitionError || err instanceof GateError) {
      return jsonError("invalid_state", err.message, 409);
    }
    const error = err as { code?: string; statusCode?: number; message?: string };
    const status = error.statusCode || 500;
    const code = error.code || "review_failed";
    return jsonError(code, error.message || "Failed to submit review decisions", status);
  }
}
