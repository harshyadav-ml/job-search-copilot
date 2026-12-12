/**
 * apps/web/app/api/pipeline/jobs/[id]/route.ts
 *
 * Route: GET /api/pipeline/jobs/[id]
 * Aggregate view: Job record + tailoring run + outreach draft + audit events.
 */

import { NextRequest } from "next/server";
import { GatewayOrchestrator, IllegalTransitionError } from "@/lib/orchestrator";
import { ServiceClientError } from "@/lib/clients";
import { getDetailedJobAsync, deleteJobPermanentlyAsync, EventsImmutableError } from "@/lib/storage/pipeline-db";
import { jsonError, jsonOk } from "@/lib/api-response";
import { getSafeJobUrl } from "@/lib/url-helper";
import { checkRateLimit } from "@/lib/rate-limit";

const orchestrator = new GatewayOrchestrator();

function hasCompletedTailoringRun(run: Record<string, unknown> | undefined | null): boolean {
  if (!run) return false;
  const status = String(run.status || "").toLowerCase();
  if (status !== "success" && status !== "partial") return false;
  const resumeObj = (run.tailored_resume || run.tailoredResume) as
    | { tailoredExperience?: unknown[]; tailoredSummary?: string }
    | undefined;
  if (!resumeObj) return false;
  const hasExp = Array.isArray(resumeObj.tailoredExperience) && resumeObj.tailoredExperience.length > 0;
  const hasSummary = typeof resumeObj.tailoredSummary === "string" && resumeObj.tailoredSummary.trim().length > 0;
  return hasExp || hasSummary;
}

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

    // Fetch live run when missing locally or while tailoring is active
    const existingRun = (detailed.run as Record<string, unknown> | undefined) || undefined;
    if (
      detailed.run_id &&
      (!existingRun || detailed.state === "tailoring" || (detailed.state === "tailor_failed" && !hasCompletedTailoringRun(existingRun)))
    ) {
      try {
        const liveRun = await orchestrator.tailoring.getTailorRun(detailed.run_id);
        if (liveRun) {
          detailed = { ...detailed, run: liveRun as unknown as Record<string, unknown> };
        }
      } catch (pollErr) {
        // Only fail on definitive missing run (HTTP 404); leave transient network/compile errors in 'tailoring'
        const isMissingRun = pollErr instanceof ServiceClientError && pollErr.statusCode === 404;
        if (isMissingRun && detailed.state === "tailoring" && !hasCompletedTailoringRun(existingRun)) {
          const errMsg = pollErr.message || "Tailoring run not found";
          try {
            await orchestrator.transition(jobId, "tailor_failed", { last_error: errMsg });
            detailed.state = "tailor_failed";
            detailed.last_error = errMsg;
          } catch {
            const latest = await getDetailedJobAsync(jobId).catch(() => null);
            if (latest) detailed = { ...detailed, state: latest.state, last_error: latest.last_error };
          }
        }
      }
    }

    // Reconcile state cleanly against the resolved run without racing concurrent pollers
    const resolvedRun = (detailed.run as Record<string, unknown> | undefined) || undefined;
    if (resolvedRun) {
      const runStatus = String(resolvedRun.status || "").toLowerCase();
      if (runStatus === "success" || runStatus === "partial") {
        if (detailed.state === "tailoring") {
          try {
            await orchestrator.transition(jobId, "tailored", {
              run_id: (resolvedRun.run_id as string) || detailed.run_id || undefined,
              last_error: "",
            });
            detailed.state = "tailored";
            detailed.last_error = null;
          } catch (transErr) {
            if (transErr instanceof IllegalTransitionError) {
              // Concurrent poller already transitioned state; adopt authoritative DB state
              const latest = await getDetailedJobAsync(jobId).catch(() => null);
              if (latest) {
                detailed.state = latest.state;
                detailed.last_error = latest.last_error;
              } else {
                detailed.state = "tailored";
              }
            }
          }
        } else if (detailed.state === "tailor_failed" && hasCompletedTailoringRun(resolvedRun)) {
          // Recover from stale/raced tailor_failed when run output actually succeeded
          try {
            await orchestrator.transition(jobId, "tailoring", { last_error: "" });
            await orchestrator.transition(jobId, "tailored", {
              run_id: (resolvedRun.run_id as string) || detailed.run_id || undefined,
              last_error: "",
            });
            detailed.state = "tailored";
            detailed.last_error = null;
          } catch {
            const latest = await getDetailedJobAsync(jobId).catch(() => null);
            if (latest && latest.state !== "tailor_failed") {
              detailed.state = latest.state;
              detailed.last_error = latest.last_error;
            }
          }
        }
      } else if (runStatus === "failed" && detailed.state === "tailoring") {
        try {
          await orchestrator.transition(jobId, "tailor_failed", {
            last_error: "Tailoring run failed",
          });
          detailed.state = "tailor_failed";
          detailed.last_error = "Tailoring run failed";
        } catch {
          const latest = await getDetailedJobAsync(jobId).catch(() => null);
          if (latest) {
            detailed.state = latest.state;
            detailed.last_error = latest.last_error;
          }
        }
      }
    }

    if (detailed && detailed.job) {
      const enrichedJob = await orchestrator.ensureFullJobDescription(
        detailed.job as unknown as import("@copilot/contracts").Job
      );
      detailed = {
        ...detailed,
        job: {
          ...enrichedJob,
          url: getSafeJobUrl(enrichedJob),
        },
      };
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
