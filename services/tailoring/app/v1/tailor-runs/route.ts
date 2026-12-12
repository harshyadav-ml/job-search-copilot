/**
 * services/tailoring/app/v1/tailor-runs/route.ts
 *
 * Route: POST /v1/tailor-runs
 * Initiates an asynchronous tailoring run for a stored profile and job.
 * Implements Step 3.3 of Tailoring Specification.
 */

import { NextRequest } from "next/server";
import { TailorRunRequestSchema } from "@copilot/contracts";
import { createTailorRun, ProfileNotFoundError } from "@/lib/orchestrator";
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

  const parseResult = TailorRunRequestSchema.safeParse(rawBody);
  if (!parseResult.success) {
    const errorDetails = parseResult.error.flatten();
    return errorEnvelope(
      "validation_error",
      "Invalid tailor run request schema",
      422,
      requestId,
      { field_errors: errorDetails.fieldErrors }
    );
  }

  try {
    const accepted = await createTailorRun(parseResult.data);
    return jsonOk(accepted, 202);
  } catch (err) {
    if (err instanceof ProfileNotFoundError) {
      return errorEnvelope("profile_not_found", err.message, 404, requestId);
    }
    console.error("[POST /v1/tailor-runs] Error creating tailor run:", err);
    return errorEnvelope(
      "run_creation_failed",
      err instanceof Error ? err.message : "Failed to create tailoring run",
      500,
      requestId
    );
  }
}
