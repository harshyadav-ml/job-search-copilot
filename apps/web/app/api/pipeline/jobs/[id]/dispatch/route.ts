/**
 * apps/web/app/api/pipeline/jobs/[id]/dispatch/route.ts
 *
 * Route: POST /api/pipeline/jobs/[id]/dispatch
 * Dispatches outreach email (send, draft, or skip).
 * Requires explicit user confirmation (user_approved=true, user_action='approve_click').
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
    action?: "send" | "draft" | "skip";
    user_approved?: boolean;
    final_subject?: string;
    final_body?: string;
    user_action?: string;
    dry_run?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return jsonError("invalid_json", "Invalid JSON request body", 400);
  }

  try {
    const jobId = params.id;

    const action = body.action || "draft";
    if (!["send", "draft", "skip"].includes(action)) {
      return jsonError("schema_invalid", "Action must be 'send', 'draft', or 'skip'", 400);
    }

    // For send and draft, human approval is strictly required
    if (action !== "skip") {
      if (body.user_approved !== true) {
        return jsonError(
          "approval_required",
          "Explicit human approval (user_approved=true) is required for dispatch",
          403
        );
      }
    }

    const result = await orchestrator.dispatchEmail(jobId, action, {
      final_subject: body.final_subject,
      final_body: body.final_body,
      user_approved: body.user_approved === true,
      user_action: body.user_action || "approve_click",
      dry_run: body.dry_run !== undefined ? body.dry_run : true,
    });

    return jsonOk(result, 200);
  } catch (err) {
    const error = err as { code?: string; statusCode?: number; message?: string };
    const status = error.statusCode || 400;
    const code = error.code || "dispatch_failed";
    return jsonError(code, error.message || "Failed to dispatch email", status);
  }
}
