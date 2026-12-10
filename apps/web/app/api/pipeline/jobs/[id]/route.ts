/**
 * apps/web/app/api/pipeline/jobs/[id]/route.ts
 *
 * Route: GET /api/pipeline/jobs/[id]
 * Aggregate view: Job record + tailoring run + outreach draft + audit events.
 */

import { NextRequest } from "next/server";
import { GatewayOrchestrator } from "@/lib/orchestrator";
import { getDetailedJobAsync, deleteJobPermanentlyAsync, EventsImmutableError } from "@/lib/storage/pipeline-db";
import { jsonError, jsonOk } from "@/lib/api-response";
import { getSafeJobUrl } from "@/lib/url-helper";
import { checkRateLimit } from "@/lib/rate-limit";

const orchestrator = new GatewayOrchestrator();

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const jobId = params.id;
    let detailed = await getDetailedJobAsync(jobId);

    if (!detailed) {
      return jsonError("not_found", `Job '${jobId}' not found in pipeline`, 404);
    }

    // If job was orphaned in tailoring or tailored state without an active run_id, safely reset to shortlisted
    // A GET route must be idempotent and NEVER start a new LLM tailoring run
    if ((detailed.state === "tailoring" || detailed.state === "tailored") && !detailed.run_id) {
      await orchestrator.transition(jobId, "shortlisted").catch(() => {});
      detailed.state = "shortlisted";
    }

    // If tailoring run is not yet in local DB, fetch from tailoring service
    if (detailed.run_id && (!detailed.run || detailed.state === "tailoring")) {
      try {
        const liveRun = await orchestrator.tailoring.getTailorRun(detailed.run_id);
        if (liveRun) {
          detailed = { ...detailed, run: liveRun as unknown as Record<string, unknown> };
          if ((liveRun.status === "success" || liveRun.status === "partial") && detailed.state === "tailoring") {
            await orchestrator.transition(jobId, "tailored", {
              run_id: liveRun.run_id,
            });
            detailed.state = "tailored";
          } else if (liveRun.status === "failed" && detailed.state === "tailoring") {
            await orchestrator.transition(jobId, "tailor_failed", {
              last_error: "Tailoring run failed",
            });
            detailed.state = "tailor_failed";
          }
        }
      } catch {
        // Fallback gracefully to existing record
      }
    }

    if (detailed && detailed.job) {
      detailed.job.url = getSafeJobUrl(detailed.job);
    }

    return jsonOk(detailed, 200);
  } catch (err) {
    const message = (err as Error).message || "Failed to fetch job details";
    return jsonError("server_error", message, 500);
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const rate = checkRateLimit(req, 30, 60_000, "pipeline_job_patch");
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many requests. Please slow down.", 429);
  }

  try {
    const jobId = params.id;
    const body = await req.json();

    if (body.action === "shortlist") {
      const updated = await orchestrator.shortlistJob(jobId);
      return jsonOk(updated, 200);
    } else if (body.action === "skip") {
      const updated = await orchestrator.transition(jobId, "skipped", {
        user_action: "skip_click",
      });
      return jsonOk(updated, 200);
    }

    return jsonError("schema_invalid", "Invalid action", 400);
  } catch (err) {
    const message = (err as Error).message || "Failed to update job";
    return jsonError("update_failed", message, 400);
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const rate = checkRateLimit(req, 30, 60_000, "pipeline_job_delete");
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many delete requests. Please slow down.", 429);
  }

  try {
    const jobId = params.id;
    await deleteJobPermanentlyAsync(jobId);
    return jsonOk({ job_id: jobId, deleted: true }, 200);
  } catch (err) {
    if (err instanceof EventsImmutableError) {
      return jsonError(err.code, err.message, 409);
    }
    const message = (err as Error).message || "Failed to delete job";
    return jsonError("delete_failed", message, 500);
  }
}
