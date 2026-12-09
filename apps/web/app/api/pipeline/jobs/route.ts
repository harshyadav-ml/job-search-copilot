/**
 * apps/web/app/api/pipeline/jobs/route.ts
 *
 * Route: GET /api/pipeline/jobs
 * Returns all pipeline jobs joined with their job listing data.
 */

import { NextRequest } from "next/server";
import {
  listPipelineJobsAsync,
  getJobsMapAsync,
  batchUpdateMatchScoresAsync,
  getCandidateProfileAsync,
  getLatestSearchAsync,
  syncSearchJobsToPipelineAsync,
} from "@/lib/storage/pipeline-db";
import { jsonError, jsonOk } from "@/lib/api-response";
import { getSafeJobUrl } from "@/lib/url-helper";
import { computeJobMatch, extractResumeSnapshot, CandidateProfileInput } from "@/lib/matching";
import { isCorruptOrBinaryResume } from "@/lib/pdf-extract";

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const state = url.searchParams.get("state") || undefined;
    const profileId = url.searchParams.get("profile_id") || undefined;

    // Load active candidate profile — pre-scores are computed ONLY when a valid resume is present
    const activeProfile = await getCandidateProfileAsync(profileId || "prof_default");
    let profileInput: CandidateProfileInput | null = null;
    if (
      activeProfile &&
      activeProfile.resume_raw &&
      activeProfile.resume_raw.trim().length >= 50 &&
      !isCorruptOrBinaryResume(activeProfile.resume_raw)
    ) {
      const parsedSkills = Array.isArray((activeProfile.resume_profile as any)?.skills)
        ? ((activeProfile.resume_profile as any).skills as string[])
        : [];
      const snapshot = extractResumeSnapshot(activeProfile.resume_raw, activeProfile.candidate);
      const mergedSkills = Array.from(new Set([...parsedSkills, ...snapshot.skills]));
      profileInput = {
        skills: mergedSkills,
        target_roles: activeProfile.target_roles,
        summary: snapshot.summary,
        resume_raw: activeProfile.resume_raw,
        location: snapshot.location,
      };
    }

    const hasResume = Boolean(profileInput);
    const latestSearch = await getLatestSearchAsync();
    if (latestSearch?.search_id) {
      await syncSearchJobsToPipelineAsync(latestSearch.search_id);
    }
    const pipelineJobs = await listPipelineJobsAsync({ state, profileId });
    const jobsMap = await getJobsMapAsync(pipelineJobs.map((pj) => pj.job_id));
    const scoreUpdates: Array<{ job_id: string; match_score: number }> = [];

    const enriched = pipelineJobs.map((pj) => {
      const jobListing = jobsMap.get(pj.job_id) ?? null;
      let effectiveScore: number | null = null;
      let topMatches: string[] = [];
      let topGaps: string[] = [];
      let explanation = "Drop or paste your resume to calculate personalized match scores.";

      if (profileInput) {
        const matchAnalysis = computeJobMatch(
          {
            title: jobListing?.title || "Role",
            company: jobListing?.company,
            description: jobListing?.description,
            tags: jobListing?.tags,
            source: jobListing?.source,
            location: jobListing?.location,
          },
          profileInput
        );

        const isPostTailor = [
          "tailored",
          "review_complete",
          "composed",
          "compose_blocked",
          "approved",
          "drafted",
          "sent",
        ].includes(pj.state);

        effectiveScore =
          isPostTailor && pj.match_score !== null && pj.match_score !== undefined
            ? pj.match_score
            : matchAnalysis.match_score;

        topMatches = matchAnalysis.top_matches;
        topGaps = matchAnalysis.top_gaps;
        explanation = matchAnalysis.explanation;

        if (!isPostTailor && pj.match_score !== effectiveScore && effectiveScore !== null) {
          scoreUpdates.push({ job_id: pj.job_id, match_score: effectiveScore });
        }
      } else if (
        pj.state !== "discovered" &&
        pj.state !== "matched" &&
        pj.state !== "shortlisted" &&
        pj.match_score !== null &&
        pj.match_score !== undefined
      ) {
        effectiveScore = pj.match_score;
      }

      return {
        job_id: pj.job_id,
        search_id: jobListing?.search_id || null,
        profile_id: pj.profile_id,
        state: pj.state,
        run_id: pj.run_id,
        draft_id: pj.draft_id,
        match_score: effectiveScore,
        top_matches: topMatches,
        top_gaps: topGaps,
        explanation,
        last_error: pj.last_error,
        updated_at: pj.updated_at,
        scraped_at: jobListing?.scraped_at || pj.updated_at || null,
        title: jobListing?.title || "Role",
        company: jobListing?.company || "Company",
        location: jobListing?.location || "Remote",
        source: jobListing?.source || "unknown",
        posted_date: jobListing?.posted_date || null,
        url: getSafeJobUrl(jobListing),
      };
    });

    if (scoreUpdates.length > 0) {
      batchUpdateMatchScoresAsync(scoreUpdates).catch(() => { });
    }

    if (hasResume) {
      enriched.sort((a, b) => (b.match_score ?? -1) - (a.match_score ?? -1));
    }

    return jsonOk(
      {
        jobs: enriched,
        count: enriched.length,
        has_resume: hasResume,
        latest_search: latestSearch,
      },
      200
    );
  } catch (err) {
    const message = (err as Error).message || "Failed to fetch jobs";
    return jsonError("server_error", message, 500);
  }
}
