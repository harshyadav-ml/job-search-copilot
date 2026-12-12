/**
 * apps/web/lib/master-run.ts
 *
 * Master Workflow Runner:
 * Automates discovery -> matching -> auto-selection -> tailoring with bounded concurrency.
 * Stops strictly at human gates (Review gate, Outreach approval gate).
 * Never sets user_approved and never dispatches emails.
 *
 * Implements Phase 7 specifications.
 */

import { DiscoveryClient, TailoringClient, OutreachClient } from "./clients";
import { GatewayOrchestrator } from "./orchestrator";
import {
  getPipelineJobAsync,
  listPipelineJobs,
  listPipelineJobsAsync,
  recordEventAsync,
  getJob,
  getJobsMetaMapAsync,
  getDatabase,
} from "./storage/pipeline-db";

export interface MasterRunOptions {
  threshold?: number;        // Minimum match score to auto-tailor (default: 65)
  maxAutoTailor?: number;    // Maximum jobs to auto-tailor in this run (default: 5)
  concurrency?: number;      // Tailoring concurrency cap (default: 2, for Groq 30 RPM limit)
  dailyCeiling?: number;     // Absolute ceiling on auto-tailored jobs per day (default: 10)
}

export interface InboxItem {
  job_id: string;
  state: string;
  match_score?: number | null;
  run_id?: string | null;
  draft_id?: string | null;
  reason: "needs_resume_review" | "needs_email_approval" | "compose_blocked" | "tailoring_in_progress";
  title?: string;
  company?: string;
  location?: string;
  source?: string;
  url?: string;
}

export interface MasterRunResult {
  search_id: string;
  total_discovered: number;
  total_scored: number;
  selected_count: number;
  picks: Array<{ job_id: string; match_score: number }>;
  tailored_count: number;
  failed_count: number;
  aborted: boolean;
  inbox: InboxItem[];
}

/**
 * Run tasks with a bounded concurrency pool.
 */
export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  task: (item: T) => Promise<R>
): Promise<Array<{ status: "fulfilled"; value: R } | { status: "rejected"; reason: unknown }>> {
  const results: Array<{ status: "fulfilled"; value: R } | { status: "rejected"; reason: unknown }> = new Array(items.length);
  let currentIndex = 0;

  async function worker() {
    while (currentIndex < items.length) {
      const idx = currentIndex++;
      try {
        const val = await task(items[idx]);
        results[idx] = { status: "fulfilled", value: val };
      } catch (err) {
        results[idx] = { status: "rejected", reason: err };
      }
    }
  }

  const pool = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(pool);
  return results;
}

/**
 * Computes how many jobs have already been tailored today across the pipeline.
 */
export function getDailyTailoredCount(): number {
  try {
    const db = getDatabase();
    const today = new Date().toISOString().slice(0, 10);
    const row = db.prepare(`
      SELECT count(*) as count FROM pipeline_jobs
      WHERE state NOT IN ('discovered', 'matched', 'shortlisted')
      AND updated_at >= ?
    `).get(`${today} 00:00:00`) as { count: number } | undefined;
    return row?.count ?? 0;
  } catch {
    return 0;
  }
}

export async function getDailyTailoredCountAsync(): Promise<number> {
  try {
    const jobs = await listPipelineJobsAsync();
    const today = new Date().toISOString().slice(0, 10);
    const excluded = new Set(["discovered", "matched", "shortlisted"]);
    return jobs.filter(
      (j) => !excluded.has(j.state) && (j.updated_at || "").slice(0, 10) >= today
    ).length;
  } catch {
    return getDailyTailoredCount();
  }
}

/**
 * Builds the human review inbox:
 * Jobs in tailored (review pending), composed (approval pending), compose_blocked (needs attention).
 */
export function buildInbox(profileId?: string): InboxItem[] {
  const jobs = listPipelineJobs(profileId ? { profileId } : undefined);

  const inbox: InboxItem[] = [];
  for (const j of jobs) {
    let reason: InboxItem["reason"] | null = null;
    if (j.state === "tailored") {
      reason = "needs_resume_review";
    } else if (j.state === "composed") {
      reason = "needs_email_approval";
    } else if (j.state === "compose_blocked") {
      reason = "compose_blocked";
    } else if (j.state === "tailoring") {
      reason = "tailoring_in_progress";
    }

    if (reason) {
      const canonical = getJob(j.job_id);
      inbox.push({
        job_id: j.job_id,
        state: j.state,
        match_score: j.match_score,
        run_id: j.run_id,
        draft_id: j.draft_id,
        reason,
        title: canonical?.title || "Software Engineer",
        company: canonical?.company || "Company",
        location: canonical?.location || "Remote",
        source: canonical?.source || "direct",
        url: canonical?.url || "",
      });
    }
  }

  return inbox;
}

/**
 * Async inbox builder that reads from Postgres when configured (with SQLite fallback).
 */
export async function buildInboxAsync(profileId?: string): Promise<InboxItem[]> {
  const jobs = await listPipelineJobsAsync(profileId ? { profileId } : undefined);
  const actionable: Array<{ job: (typeof jobs)[number]; reason: InboxItem["reason"] }> = [];

  for (const j of jobs) {
    let reason: InboxItem["reason"] | null = null;
    if (j.state === "tailored") {
      reason = "needs_resume_review";
    } else if (j.state === "composed") {
      reason = "needs_email_approval";
    } else if (j.state === "compose_blocked") {
      reason = "compose_blocked";
    } else if (j.state === "tailoring") {
      reason = "tailoring_in_progress";
    }

    if (reason) {
      actionable.push({ job: j, reason });
    }
  }

  if (actionable.length === 0) {
    return [];
  }

  const metaMap = await getJobsMetaMapAsync(actionable.map((item) => item.job.job_id));
  return actionable.map(({ job: j, reason }) => {
    const canonical = metaMap.get(j.job_id);
    return {
      job_id: j.job_id,
      state: j.state,
      match_score: j.match_score,
      run_id: j.run_id,
      draft_id: j.draft_id,
      reason,
      title: canonical?.title || "Software Engineer",
      company: canonical?.company || "Company",
      location: canonical?.location || "Remote",
      source: canonical?.source || "direct",
      url: canonical?.url || "",
    };
  });
}

/**
 * Execute unattended master workflow.
 */
export async function masterRun(
  profileId: string,
  query: string,
  opts: MasterRunOptions = {},
  clients?: {
    discovery?: DiscoveryClient;
    tailoring?: TailoringClient;
    outreach?: OutreachClient;
  }
): Promise<MasterRunResult> {
  const threshold = opts.threshold ?? 65;
  const maxAutoTailor = opts.maxAutoTailor ?? 5;
  const concurrency = opts.concurrency ?? 2;
  const dailyCeiling = opts.dailyCeiling ?? 10;

  const orchestrator = new GatewayOrchestrator(clients);

  // ── Step 1: Discover ────────────────────────────────────────────────────────
  const searchResp = await orchestrator.startSearch(query);
  const searchId = searchResp.search_id;

  // Poll for completion (up to 30s)
  let searchResult = await orchestrator.pollSearch(searchId, profileId);
  let pollAttempts = 0;
  while (searchResult.status !== "completed" && searchResult.status !== "failed" && pollAttempts < 15) {
    await new Promise((r) => setTimeout(r, 1000));
    searchResult = await orchestrator.pollSearch(searchId, profileId);
    pollAttempts++;
  }

  const discoveredJobs = searchResult.jobs || [];

  if (discoveredJobs.length === 0) {
    return {
      search_id: searchId,
      total_discovered: 0,
      total_scored: 0,
      selected_count: 0,
      picks: [],
      tailored_count: 0,
      failed_count: 0,
      aborted: false,
      inbox: await buildInboxAsync(profileId),
    };
  }

  // ── Step 2: Match (batched pre-scoring) ──────────────────────────────────────
  const jobIds = discoveredJobs.map((j) => j.job_id);
  const matchResult = await orchestrator.matchJobs(profileId, jobIds);
  const scoredItems = matchResult.results || [];

  // ── Step 3: Select top matches (match_score >= threshold) ───────────────────
  // Calculate remaining daily allowance
  const todayTailored = await getDailyTailoredCountAsync();
  const dailyRemaining = Math.max(0, dailyCeiling - todayTailored);
  const effectiveMax = Math.min(maxAutoTailor, dailyRemaining);

  const eligiblePicks = scoredItems
    .filter((s) => s.match_score >= threshold)
    .sort((a, b) => b.match_score - a.match_score);

  // Filter out jobs that already have a tailoring run (idempotency check)
  const picksToTailor: Array<{ job_id: string; match_score: number }> = [];
  for (const pick of eligiblePicks) {
    if (picksToTailor.length >= effectiveMax) break;
    const pJob = await getPipelineJobAsync(pick.job_id);
    // If not already tailored or beyond
    if (pJob && (pJob.state === "discovered" || pJob.state === "matched" || pJob.state === "shortlisted")) {
      picksToTailor.push({ job_id: pick.job_id, match_score: pick.match_score });
    }
  }

  for (const pick of picksToTailor) {
    const current = await getPipelineJobAsync(pick.job_id);
    if (current && current.state === "matched") {
      await orchestrator.shortlistJob(pick.job_id);
    }
  }

  // ── Step 4: Tailor (with concurrency cap) ───────────────────────────────────
  let tailoredCount = 0;
  let failedCount = 0;

  if (picksToTailor.length > 0) {
    const outcomes = await runWithConcurrency(picksToTailor, concurrency, async (pick) => {
      // Start tailoring and poll briefly for terminal completion
      const run = await orchestrator.startTailor(pick.job_id, profileId);
      let progress = await orchestrator.checkTailorProgress(pick.job_id);
      let checks = 0;
      while (progress.state === "tailoring" && checks < 20) {
        await new Promise((r) => setTimeout(r, 1500));
        progress = await orchestrator.checkTailorProgress(pick.job_id);
        checks++;
      }
      if (progress.state === "tailor_failed") {
        throw new Error(progress.last_error || "Tailoring failed");
      }
      return run;
    });

    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled") {
        tailoredCount++;
      } else {
        failedCount++;
      }
    }
  }

  // ── Step 5: Safety check: If > 50% failed, abort and emit pipeline.run_aborted
  let aborted = false;
  if (picksToTailor.length > 0 && failedCount / picksToTailor.length > 0.5) {
    aborted = true;
    await recordEventAsync({
      event_id: `evt_abort_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      ts: new Date().toISOString(),
      profile_id: profileId,
      service: "gateway",
      type: "pipeline.run_aborted",
      actor: "system",
      payload: {
        reason: "high_tailoring_failure_rate",
        failed_count: failedCount,
        total_picks: picksToTailor.length,
        failure_rate: failedCount / picksToTailor.length,
      },
    });
  }

  // Return review inbox containing jobs awaiting human attention
  const inbox = await buildInboxAsync(profileId);

  return {
    search_id: searchId,
    total_discovered: discoveredJobs.length,
    total_scored: scoredItems.length,
    selected_count: picksToTailor.length,
    picks: picksToTailor,
    tailored_count: tailoredCount,
    failed_count: failedCount,
    aborted,
    inbox,
  };
}
