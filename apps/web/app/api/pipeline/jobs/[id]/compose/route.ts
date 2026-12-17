/**
 * apps/web/app/api/pipeline/jobs/[id]/compose/route.ts
 *
 * Route: POST /api/pipeline/jobs/[id]/compose
 * Generates cold email draft grounded in the evidence ledger.
 * Requires review_complete state. Transitions to composed or compose_blocked.
 */

import { NextRequest } from "next/server";
import { GatewayOrchestrator } from "@/lib/orchestrator";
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

  let body: {
    recipient?: Parameters<typeof orchestrator.composeEmail>[1];
    sender?: Parameters<typeof orchestrator.composeEmail>[2];
    personalization_note?: string;
    options?: Parameters<typeof orchestrator.composeEmail>[4];
  };
  try {
    body = await req.json();
  } catch {
    return jsonError("invalid_json", "Invalid JSON request body", 400);
  }

  try {
    const jobId = params.id;

    if (!body || !body.recipient || !body.sender) {
      return jsonError("schema_invalid", "Missing 'recipient' or 'sender' in compose request", 400);
    }

    const draft = await orchestrator.composeEmail(
      jobId,
      body.recipient,
      body.sender,
      body.personalization_note,
      body.options
    );

    return jsonOk(draft, 200);
  } catch (err) {
    const error = err as { code?: string; statusCode?: number; message?: string };
    const status = error.statusCode || 400;
    const code = error.code || "compose_failed";
    return jsonError(code, error.message || "Failed to compose email", status);
  }
}
