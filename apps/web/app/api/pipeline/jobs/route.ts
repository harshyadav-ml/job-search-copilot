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
  getJobIdsBySearchIdAsync,
  batchUpdateMatchScoresAsync,
  getCandidateProfileAsync,
  getLatestSearchAsync,
  syncSearchJobsToPipelineAsync,
} from "@/lib/storage/pipeline-db";
import { jsonError, jsonOk } from "@/lib/api-response";
import { getSafeJobUrl } from "@/lib/url-helper";
import { computeJobMatch, extractResumeSnapshot, CandidateProfileInput, MatchAnalysis } from "@/lib/matching";
import { isCorruptOrBinaryResume } from "@/lib/pdf-extract";

const DEFAULT_JOBS_LIMIT = 100;
const MAX_JOBS_LIMIT = 500;
const POST_TAILOR_STATES = new Set([
  "tailored",
  "review_complete",
  "composed",
  "compose_blocked",
  "approved",
  "drafted",
  "sent",
]);

function parsePositiveIntParam(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const state = url.searchParams.get("state") || undefined;
    const profileId = url.searchParams.get("profile_id") || undefined;
    const searchId = url.searchParams.get("search_id") || undefined;
    const limit = parsePositiveIntParam(url.searchParams.get("limit"), DEFAULT_JOBS_LIMIT, 1, MAX_JOBS_LIMIT);
    const offset = parsePositiveIntParam(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);

    // Load active candidate profile — pre-scores are computed ONLY when a valid resume is present
    const activeProfile = await getCandidateProfileAsync(profileId || "prof_default");
    let profileInput: CandidateProfileInput | null = null;
    if (
      activeProfile &&
      activeProfile.resume_raw &&
      activeProfile.resume_raw.trim().length >= 50 &&
      !isCorruptOrBinaryResume(activeProfile.resume_raw)
    ) {
      const resumeProfile = activeProfile.resume_profile as { skills?: unknown } | undefined;
      const parsedSkills = Array.isArray(resumeProfile?.skills)
        ? (resumeProfile.skills as string[])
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
    if (searchId && searchId !== latestSearch?.search_id) {
      await syncSearchJobsToPipelineAsync(searchId);
    }
    const rawPipelineJobs = await listPipelineJobsAsync({ state, profileId });
    const pipelineJobs = searchId
      ? (() => {
          return null;
        })()
      : rawPipelineJobs;
    const searchScopedJobs = searchId
      ? await (async () => {
          const searchJobIds = await getJobIdsBySearchIdAsync(searchId);
          return rawPipelineJobs.filter((pj) => searchJobIds.has(pj.job_id));
        })()
      : pipelineJobs!;
    const scoreUpdates: Array<{ job_id: string; match_score: number }> = [];
    const computedAnalysis = new Map<string, MatchAnalysis>();
    const effectiveScores = new Map<string, number | null>();

    // Only fetch full job records up front for rows missing a persisted match_score
    const jobsToScoreIds = profileInput
      ? searchScopedJobs
          .filter((pj) => pj.match_score === null || pj.match_score === undefined)
          .map((pj) => pj.job_id)
      : [];
    const jobsMap = jobsToScoreIds.length > 0 ? await getJobsMapAsync(jobsToScoreIds) : new Map();

    for (const pj of searchScopedJobs) {
      const hasPersistedScore = pj.match_score !== null && pj.match_score !== undefined;
      if (profileInput) {
        if (hasPersistedScore) {
          effectiveScores.set(pj.job_id, pj.match_score ?? null);
        } else {
          const jobListing = jobsMap.get(pj.job_id) ?? null;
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
          computedAnalysis.set(pj.job_id, matchAnalysis);
          effectiveScores.set(pj.job_id, matchAnalysis.match_score);
          scoreUpdates.push({ job_id: pj.job_id, match_score: matchAnalysis.match_score });
        }
      } else if (
        pj.state !== "discovered" &&
        pj.state !== "matched" &&
        pj.state !== "shortlisted" &&
        hasPersistedScore
      ) {
        effectiveScores.set(pj.job_id, pj.match_score ?? null);
      } else {
        effectiveScores.set(pj.job_id, null);
      }
    }

    if (scoreUpdates.length > 0) {
      batchUpdateMatchScoresAsync(scoreUpdates).catch(() => {});
    }

    const orderedJobs = hasResume
      ? [...searchScopedJobs].sort(
          (a, b) => (effectiveScores.get(b.job_id) ?? -1) - (effectiveScores.get(a.job_id) ?? -1)
        )
      : searchScopedJobs;

    const total = orderedJobs.length;
    const pagedJobs = orderedJobs.slice(offset, offset + limit);

    // Fetch missing job metadata strictly for the paginated slice
    const missingPageIds = pagedJobs
      .map((pj) => pj.job_id)
      .filter((id) => !jobsMap.has(id));
    if (missingPageIds.length > 0) {
      const pageMeta = await getJobsMapAsync(missingPageIds);
      for (const [id, jobRow] of Array.from(pageMeta.entries())) {
        jobsMap.set(id, jobRow);
      }
    }

    const enriched = pagedJobs.map((pj) => {
      const jobListing = jobsMap.get(pj.job_id) ?? null;
      const effectiveScore = effectiveScores.get(pj.job_id) ?? null;
      const cachedAnalysis = computedAnalysis.get(pj.job_id);
      const skillAnalysis =
        cachedAnalysis ??
        (profileInput && jobListing
          ? computeJobMatch(
              {
                title: jobListing.title || "Role",
                company: jobListing.company,
                description: jobListing.description,
                tags: jobListing.tags,
                source: jobListing.source,
                location: jobListing.location,
              },
              profileInput
            )
          : undefined);
      const isPostTailor = POST_TAILOR_STATES.has(pj.state);

      const topMatches = skillAnalysis ? skillAnalysis.top_matches : [];
      const topGaps = skillAnalysis ? skillAnalysis.top_gaps : [];
      const explanation = profileInput
        ? cachedAnalysis
          ? cachedAnalysis.explanation
          : isPostTailor
          ? "Updated from tailored resume evaluation."
          : skillAnalysis?.explanation || "Match score loaded from saved resume evaluation."
        : "Drop or paste your resume to calculate personalized match scores.";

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

    return jsonOk(
      {
        jobs: enriched,
        count: enriched.length,
        total,
        limit,
        offset,
        has_more: offset + enriched.length < total,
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
