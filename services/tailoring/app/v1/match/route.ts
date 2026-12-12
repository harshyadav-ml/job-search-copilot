/**
 * services/tailoring/app/v1/match/route.ts
 *
 * Route: POST /v1/match
 * Shortlist pre-scorer: batch evaluates candidate fit across a set of jobs.
 * Implements Step 3.2 of Tailoring Specification.
 */

import { NextRequest } from "next/server";
import { MatchRequestSchema } from "@copilot/contracts";
import { matchJobs, ProfileNotFoundError } from "@/lib/orchestrator";
import { requireServiceAuth } from "@/lib/auth";
import { errorEnvelope, getRequestId, jsonOk } from "@/lib/response";

export async function POST(req: NextRequest) {
  const authError = requireServiceAuth(req);
  if (authError) return authError;

  const requestId = getRequestId(req);

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return errorEnvelope("invalid_json", "Invalid JSON request body", 400, requestId);
  }

  const parseResult = MatchRequestSchema.safeParse(rawBody);
  if (!parseResult.success) {
    const errorDetails = parseResult.error.flatten();
    return errorEnvelope(
      "validation_error",
      "Invalid match request schema",
      422,
      requestId,
      { field_errors: errorDetails.fieldErrors }
    );
  }

  try {
    const result = await matchJobs(parseResult.data);
    return jsonOk(result, 200);
  } catch (err) {
    if (err instanceof ProfileNotFoundError) {
      return errorEnvelope("profile_not_found", err.message, 404, requestId);
    }
    console.error("[POST /v1/match] Error processing match request:", err);
    return errorEnvelope(
      "match_failed",
      err instanceof Error ? err.message : "Failed to execute match pre-scorer",
      500,
      requestId
    );
  }
}
