/**
 * apps/web/app/api/pipeline/timeline/route.ts
 *
 * Route: GET /api/pipeline/timeline
 * Fetches unified audit events enriched with real job metadata AND structured job-by-job journeys.
 */

import { NextRequest } from "next/server";
import { getEventsAsync, getJobsMetaMapAsync, listPipelineJobsAsync, deleteEventsAsync, EventsImmutableError } from "@/lib/storage/pipeline-db";
import { jsonError, jsonOk } from "@/lib/api-response";
import { checkRateLimit } from "@/lib/rate-limit";

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const jobId = url.searchParams.get("job_id") || undefined;
    const rawLimit = parseInt(url.searchParams.get("limit") || "120", 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, rawLimit), 1000) : 120;

    const [events, pipelineJobs] = await Promise.all([
      getEventsAsync(jobId, limit),
      jobId ? Promise.resolve([]) : listPipelineJobsAsync(),
    ]);

    const cleanPipelineJobs = pipelineJobs.filter(
      (pj) => !pj.job_id.startsWith("job_test_") && pj.state !== "discovered" && pj.state !== "matched"
    );

    const allJobIds = [
      ...events.map((e) => e.job_id).filter((id): id is string => Boolean(id)),
      ...cleanPipelineJobs.map((pj) => pj.job_id),
    ];

    const metaMap = await getJobsMetaMapAsync(allJobIds);

    const enrichedEvents = events.map((e) => {
      const meta = e.job_id ? metaMap.get(e.job_id) : undefined;
      return {
        ...e,
        job_title: meta?.title || (e.payload?.title as string | undefined) || undefined,
        job_company: meta?.company || (e.payload?.company as string | undefined) || undefined,
        job_location: meta?.location || (e.payload?.location as string | undefined) || undefined,
        job_source: meta?.source || (e.payload?.source as string | undefined) || undefined,
      };
    });

    const journeys = cleanPipelineJobs
      .map((pj) => {
        const meta = metaMap.get(pj.job_id);
        return {
          job_id: pj.job_id,
          title: meta?.title || "Role",
          company: meta?.company || "Company",
          location: meta?.location || "Remote",
          source: meta?.source || "direct",
          state: pj.state,
          match_score: pj.match_score ?? null,
          updated_at: pj.updated_at || null,
        };
      })
      .sort((a, b) => {
        const aSkip = a.state === "skipped" ? 1 : 0;
        const bSkip = b.state === "skipped" ? 1 : 0;
        if (aSkip !== bSkip) return aSkip - bSkip;
        const tA = a.updated_at ? new Date(a.updated_at).getTime() : 0;
        const tB = b.updated_at ? new Date(b.updated_at).getTime() : 0;
        return tB - tA;
      });

    return jsonOk({ events: enrichedEvents, journeys, count: enrichedEvents.length }, 200);
  } catch (err) {
    const message = (err as Error).message || "Failed to fetch audit timeline";
    return jsonError("server_error", message, 500);
  }
}

export async function DELETE(req: NextRequest) {
  const rate = checkRateLimit(req, 20, 60_000, "pipeline_timeline_delete");
  if (!rate.allowed) {
    return jsonError("rate_limit_exceeded", "Too many delete requests. Please slow down.", 429);
  }

  try {
    const url = new URL(req.url);
    const singleId = url.searchParams.get("event_id");
    const multiIds = url.searchParams.get("event_ids");
    let ids: string[] = [];

    if (singleId) ids.push(singleId);
    if (multiIds) ids.push(...multiIds.split(",").map((s) => s.trim()).filter(Boolean));

    if (ids.length === 0) {
      try {
        const body = await req.json();
        if (Array.isArray(body?.event_ids)) {
          ids = body.event_ids.map(String).filter(Boolean);
        } else if (body?.event_id) {
          ids = [String(body.event_id)];
        }
      } catch {}
    }

    if (ids.length === 0) {
      return jsonError("validation_error", "event_id or event_ids is required", 400);
    }

    await deleteEventsAsync(ids);
    return jsonOk({ deleted_count: ids.length, deleted: true }, 200);
  } catch (err) {
    if (err instanceof EventsImmutableError) {
      return jsonError(err.code, err.message, 409);
    }
    const message = (err as Error).message || "Failed to delete timeline events";
    return jsonError("delete_failed", message, 500);
  }
}
