/**
 * apps/web/app/api/pipeline/jobs/route.ts
 *
 * Route: GET /api/pipeline/jobs
 * Returns all pipeline jobs joined with their job listing data.
 */

import { NextRequest } from "next/server";
import { listPipelineJobsAsync, getJobAsync, upsertPipelineJobAsync } from "@/lib/storage/pipeline-db";
import { jsonError, jsonOk } from "@/lib/api-response";
import { getSafeJobUrl } from "@/lib/url-helper";
import { computeJobMatch } from "@/lib/matching";

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const state = url.searchParams.get("state") || undefined;
    const profileId = url.searchParams.get("profile_id") || undefined;

    const pipelineJobs = await listPipelineJobsAsync({ state, profileId });
    const enriched = await Promise.all(
      pipelineJobs.map(async (pj) => {
        const jobListing = await getJobAsync(pj.job_id);
        const matchAnalysis = computeJobMatch({
          title: jobListing?.title || "Role",
          company: jobListing?.company,
          description: jobListing?.description,
          tags: jobListing?.tags,
          source: jobListing?.source,
        });

        const effectiveScore =
          pj.match_score !== null && pj.match_score !== undefined
            ? pj.match_score
            : matchAnalysis.match_score;

        // Persist computed match_score if previously unset
        if (pj.match_score === null || pj.match_score === undefined) {
          upsertPipelineJobAsync({
            job_id: pj.job_id,
            match_score: effectiveScore,
          }).catch(() => {});
        }

        return {
          job_id: pj.job_id,
          profile_id: pj.profile_id,
          state: pj.state,
          run_id: pj.run_id,
          draft_id: pj.draft_id,
          match_score: effectiveScore,
          top_matches: matchAnalysis.top_matches,
          top_gaps: matchAnalysis.top_gaps,
          explanation: matchAnalysis.explanation,
          last_error: pj.last_error,
          updated_at: pj.updated_at,
          title: jobListing?.title || "Role",
          company: jobListing?.company || "Company",
          location: jobListing?.location || "Remote",
          source: jobListing?.source || "unknown",
          posted_date: jobListing?.posted_date || null,
          url: getSafeJobUrl(jobListing),
        };
      })
    );

    return jsonOk({ jobs: enriched, count: enriched.length }, 200);
  } catch (err) {
    const message = (err as Error).message || "Failed to fetch jobs";
    return jsonError("server_error", message, 500);
  }
}
