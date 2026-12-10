/**
 * services/tailoring/app/v1/tailor-runs/[id]/decisions/route.ts
 *
 * Route: POST /v1/tailor-runs/[id]/decisions
 * Server-side review gate: accepts candidate decisions, validates heuristics on edits,
 * persists decisions, generates evidence ledger and server PDFs.
 * Implements Step 3.4 & 3.5 of Tailoring Specification.
 */

import { NextRequest } from "next/server";
import { DecisionsRequestSchema } from "@copilot/contracts";
import { processDecisions, ReviewGateError } from "@/lib/orchestrator";
import { requireServiceAuth } from "@/lib/auth";
import { errorEnvelope, getRequestId, jsonOk } from "@/lib/response";

export async function POST(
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

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return errorEnvelope("invalid_json", "Invalid JSON request body", 400, requestId);
  }

  const parseResult = DecisionsRequestSchema.safeParse(rawBody);
  if (!parseResult.success) {
    const errorDetails = parseResult.error.flatten();
    return errorEnvelope(
      "validation_error",
      "Invalid decisions request schema",
      422,
      requestId,
      { field_errors: errorDetails.fieldErrors }
    );
  }

  try {
    const response = await processDecisions(runId, parseResult.data);
    return jsonOk(response, 200);
  } catch (err) {
    if (err instanceof ReviewGateError) {
      return errorEnvelope(
        err.code,
        err.message,
        err.statusCode,
        requestId,
        err.details
      );
    }

    console.error(`[POST /v1/tailor-runs/${runId}/decisions] Error:`, err);
    return errorEnvelope(
      "review_failed",
      err instanceof Error ? err.message : "Failed to process review decisions",
      500,
      requestId
    );
  }
}
