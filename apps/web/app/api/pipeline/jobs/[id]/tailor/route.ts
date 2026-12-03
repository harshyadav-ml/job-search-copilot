/**
 * apps/web/app/api/pipeline/jobs/[id]/tailor/route.ts
 *
 * Route: POST /api/pipeline/jobs/[id]/tailor
 * Transitions shortlisted -> tailoring; starts async tailoring run.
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

  try {
    const jobId = params.id;
    let profileId: string | undefined;

    try {
      const body = await req.json();
      profileId = body?.profile_id;
    } catch {
      // Body is optional if profile_id already attached to job
    }

    const result = await orchestrator.startTailor(jobId, profileId);
    return jsonOk(result, 202);
  } catch (err) {
    const message = (err as Error).message || "Failed to start tailoring run";
    return jsonError("tailor_failed", message, 500);
  }
}

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const jobId = params.id;
    const progress = await orchestrator.checkTailorProgress(jobId);
    return jsonOk(progress, 200);
  } catch (err) {
    const message = (err as Error).message || "Failed to check tailoring progress";
    return jsonError("server_error", message, 500);
  }
}
