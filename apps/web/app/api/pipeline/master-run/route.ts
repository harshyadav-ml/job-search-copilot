/**
 * apps/web/app/api/pipeline/master-run/route.ts
 *
 * Route: POST /api/pipeline/master-run
 * Executes unattended master workflow runner.
 */

import { NextRequest } from "next/server";
import { masterRun } from "@/lib/master-run";
import { jsonError, jsonOk } from "@/lib/api-response";
import { checkRateLimit } from "@/lib/rate-limit";

export async function POST(req: NextRequest) {
  const rate = checkRateLimit(req, 5, 60_000, "pipeline_master_run");
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many master run requests. Please slow down.", 429);
  }

  try {
    const body = await req.json();
    const query = body?.query || "machine learning engineer";
    const profileId = body?.profile_id || "prof_default";

    const result = await masterRun(profileId, query, {
      threshold: body?.threshold,
      maxAutoTailor: body?.max_auto_tailor,
      concurrency: body?.concurrency,
    });

    return jsonOk(result, 200);
  } catch (err) {
    const message = (err as Error).message || "Master workflow execution failed";
    return jsonError("master_run_failed", message, 500);
  }
}
