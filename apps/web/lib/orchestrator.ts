/**
 * apps/web/lib/orchestrator.ts
 *
 * Gateway Orchestrator:
 * - Implements the Stage State Machine from Architecture Section 7
 * - Enforces the Transition Guard and Gate Preconditions
 * - Orchestrates calls across Discovery, Tailoring, and Outreach services
 */

import {
  AuditEvent,
  EventType,
  ComposeRequest,
  Job,
  MatchResult,
  SearchResponse,
  SearchResult,
} from "@copilot/contracts";
import crypto from "crypto";
import { DiscoveryClient, TailoringClient, OutreachClient, ServiceClientError } from "./clients";
import {
  getPipelineJob,
  getPipelineJobAsync,
  getJob,
  getJobAsync,
  getJobsMapAsync,
  upsertPipelineJob,
  upsertPipelineJobAsync,
  ingestDiscoveredJobsAsync,
  upsertSearchRecordAsync,
  recordEventAsync,
  PipelineJobRecord,
  getDetailedJob,
  getDetailedJobAsync,
  getCandidateProfileAsync,
  upsertEvidenceLedgerAsync,
  getEvidenceLedgerAsync,
  upsertBulletDecisionsAsync,
  updateJobEnrichmentAsync,
} from "./storage/pipeline-db";

export type PipelineState =
  | "discovered"
  | "matched"
  | "shortlisted"
  | "tailoring"
  | "tailored"
  | "tailor_failed"
  | "review_complete"
  | "composed"
  | "compose_blocked"
  | "approved"
  | "drafted"
  | "sent"
  | "skipped"
  | "replied"
  | "opted_out";

export const ALLOWED_TRANSITIONS: Record<PipelineState, PipelineState[]> = {
  discovered: ["matched", "skipped"],
  matched: ["shortlisted", "skipped"],
  shortlisted: ["tailoring", "skipped"],
  tailoring: ["tailored", "tailor_failed", "shortlisted", "skipped"],
  tailor_failed: ["tailoring", "shortlisted", "skipped"],
  tailored: ["review_complete", "tailoring", "shortlisted", "skipped"],
  review_complete: ["composed", "compose_blocked", "tailoring", "skipped"],
  composed: ["approved", "compose_blocked", "review_complete", "tailoring", "skipped"],
  compose_blocked: ["composed", "review_complete", "tailoring", "skipped"],
  approved: ["drafted", "sent", "skipped"],
  drafted: ["sent", "skipped"],
  sent: ["replied", "opted_out", "skipped"],
  skipped: ["shortlisted"],
  replied: [],
  opted_out: [],
};

export class IllegalTransitionError extends Error {
  readonly fromState: string;
  readonly toState: string;
  constructor(fromState: string, toState: string) {
    super(`Illegal transition from '${fromState}' to '${toState}'`);
    this.name = "IllegalTransitionError";
    this.fromState = fromState;
    this.toState = toState;
  }
}

export class GateError extends Error {
  readonly gate: string;
  readonly details?: Record<string, unknown>;
  constructor(gate: string, details?: Record<string, unknown>) {
    super(`Gate failed: ${gate}`);
    this.name = "GateError";
    this.gate = gate;
    this.details = details;
  }
}

export interface TransitionEvidence {
  review_status?: string;
  ledger_id?: string;
  evidence_ledger?: unknown;
  validation?: {
    passed: boolean;
    checks?: Record<string, string>;
    unsupported_claims?: Array<unknown>;
  };
  guards?: {
    optout?: string;
    duplicate?: string;
  };
  user_action?: "approve_click" | "skip_click" | "system" | string;
  [key: string]: unknown;
}

/**
 * Pure transition guard function: validates state change and preconditions.
 */
export function validateTransition(
  currentState: PipelineState,
  toState: PipelineState,
  evidence: TransitionEvidence = {}
): void {
  const allowed = ALLOWED_TRANSITIONS[currentState] || [];
  if (!allowed.includes(toState)) {
    throw new IllegalTransitionError(currentState, toState);
  }

  if (toState === "review_complete") {
    if (evidence.review_status !== "complete") {
      throw new GateError("review_incomplete", { review_status: evidence.review_status });
    }
  }

  if (toState === "composed") {
    if (!evidence.ledger_id && !evidence.evidence_ledger) {
      throw new GateError("no_ledger");
    }
  }

  if (toState === "approved") {
    const validationPassed = evidence.validation?.passed === true;
    const optoutClear = evidence.guards?.optout === "clear";
    const userClicked = evidence.user_action === "approve_click";

    if (!(validationPassed && optoutClear && userClicked)) {
      throw new GateError("approval_requirements", {
        validationPassed,
        optoutClear,
        userClicked,
      });
    }
  }
}

export class GatewayOrchestrator {
  public discovery: DiscoveryClient;
  public tailoring: TailoringClient;
  public outreach: OutreachClient;

  constructor(clients?: {
    discovery?: DiscoveryClient;
    tailoring?: TailoringClient;
    outreach?: OutreachClient;
  }) {
    this.discovery = clients?.discovery || new DiscoveryClient();
    this.tailoring = clients?.tailoring || new TailoringClient();
    this.outreach = clients?.outreach || new OutreachClient();
  }

  /**
   * Move a job to a new state after validating all rules, updating DB, and recording audit event.
   */
  async transition(
    jobId: string,
    toState: PipelineState,
    evidence: TransitionEvidence = {}
  ): Promise<PipelineJobRecord> {
    const jobLocal = getPipelineJob(jobId);
    const jobAsync = await getPipelineJobAsync(jobId).catch(() => null);
    const localTs = jobLocal?.updated_at ? Date.parse(jobLocal.updated_at) : 0;
    const asyncTs = jobAsync?.updated_at ? Date.parse(jobAsync.updated_at) : 0;
    const job =
      jobLocal && (!jobAsync || localTs > asyncTs)
        ? jobLocal
        : (jobAsync || jobLocal);
    if (!job) {
      throw new Error(`Job '${jobId}' not found in pipeline`);
    }

    if (job === jobAsync && jobAsync && jobLocal && jobAsync.state !== jobLocal.state) {
      upsertPipelineJob({
        job_id: jobId,
        state: jobAsync.state,
        run_id: jobAsync.run_id ?? jobLocal.run_id ?? undefined,
        draft_id: jobAsync.draft_id ?? jobLocal.draft_id ?? undefined,
        profile_id: jobAsync.profile_id ?? jobLocal.profile_id ?? undefined,
      });
    }

    const currentState = job.state as PipelineState;
    validateTransition(currentState, toState, evidence);

    const updatePayload: Partial<PipelineJobRecord> & { job_id: string } = {
      job_id: jobId,
      state: toState,
    };

    if (evidence.run_id) updatePayload.run_id = evidence.run_id as string;
    if (evidence.draft_id) updatePayload.draft_id = evidence.draft_id as string;
    if (evidence.match_score !== undefined) updatePayload.match_score = evidence.match_score as number;
    if (evidence.last_error !== undefined) updatePayload.last_error = evidence.last_error as string;

    const updated = await upsertPipelineJobAsync(updatePayload);

    // Map state transition to valid AuditEvent type
    const eventTypeMap: Record<string, EventType> = {
      matched: "job.matched",
      shortlisted: "job.matched",
      tailoring: "tailor.started",
      tailored: "tailor.completed",
      tailor_failed: "tailor.completed",
      review_complete: "tailor.review_completed",
      composed: "email.composed",
      compose_blocked: "email.validation_failed",
      approved: "email.composed",
      drafted: "email.drafted",
      sent: "email.sent",
      replied: "email.sent",
      opted_out: "contact.opted_out",
      skipped: "email.skipped",
    };
    const eventType: EventType = eventTypeMap[toState] || "job.discovered";

    // Record audit event
    const event: AuditEvent = {
      event_id: `evt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      ts: new Date().toISOString(),
      job_id: jobId,
      profile_id: job.profile_id || undefined,
      service: "gateway",
      type: eventType,
      ref: {
        run_id: updated.run_id || undefined,
        draft_id: updated.draft_id || undefined,
      },
      actor: evidence.user_action === "approve_click" ? "user" : "system",
      payload: {
        from: currentState,
        to: toState,
        ...(typeof evidence.dry_run === "boolean" ? { dry_run: evidence.dry_run } : {}),
        evidence: {
          user_action: evidence.user_action,
          review_status: evidence.review_status,
        },
      },
    };
    await recordEventAsync(event);

    return updated;
  }

  // ── High-level pipeline stage methods ───────────────────────────────────────

  /**
   * Discovery: initiate search
   */
  async startSearch(
    query: string,
    options?: { sources?: string[]; limit_per_source?: number; max_age_days?: number }
  ): Promise<SearchResponse> {
    const res = await this.discovery.search(query, options);
    if (res?.search_id) {
      await upsertSearchRecordAsync(res.search_id, query).catch(() => { });
    }
    return res;
  }

  /**
   * Discovery: poll search and register discovered jobs.
   * Ingests any available jobs on EVERY poll tick (not just when status === "completed")
   * so the UI shows partial results as each scraper source finishes.
   */
  async pollSearch(searchId: string, profileId?: string): Promise<SearchResult> {
    const result = await this.discovery.getSearch(searchId);

    // Ingest jobs in batch on every poll — partial (running) or final (completed)
    if (Array.isArray(result.jobs) && result.jobs.length > 0) {
      const newlyAdded = await ingestDiscoveredJobsAsync(result.jobs, searchId, profileId);
      const newlyAddedSet = new Set(newlyAdded);
      for (const job of result.jobs) {
        if (newlyAddedSet.has(job.job_id)) {
          await recordEventAsync({
            event_id: `evt_disc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            ts: new Date().toISOString(),
            job_id: job.job_id,
            profile_id: profileId,
            service: "discovery",
            type: "job.discovered",
            ref: { search_id: searchId },
            actor: "system",
            payload: {
              title: job.title,
              company: job.company,
              source: job.source,
            },
          });
        }
      }
    }

    return result;
  }

  /**
   * Match: calculate match scores for candidate profile and advance jobs to 'matched'
   */
  async matchJobs(profileId: string, jobIds: string[]): Promise<MatchResult> {
    const jobsMap = await getJobsMapAsync(jobIds);
    const jobsToScore: Array<{ job_id: string; title: string; company: string; description: string }> = [];

    for (const jid of jobIds) {
      const canonicalJob = jobsMap.get(jid) || getJob(jid);
      if (canonicalJob) {
        jobsToScore.push({
          job_id: canonicalJob.job_id,
          title: canonicalJob.title,
          company: canonicalJob.company,
          description: canonicalJob.description,
        });
      }
    }

    if (jobsToScore.length === 0) {
      return { results: [], failed: [] };
    }

    let matchOutcome: MatchResult;
    try {
      matchOutcome = await this.tailoring.match(profileId, jobsToScore);
    } catch (err) {
      const isProfileMissing =
        err instanceof ServiceClientError &&
        (err.statusCode === 404 || err.code === "profile_not_found");
      if (!isProfileMissing) throw err;

      const storedProfile =
        (await getCandidateProfileAsync(profileId)) ||
        (await getCandidateProfileAsync("prof_default"));
      if (!storedProfile || !storedProfile.resume_raw || storedProfile.resume_raw.trim().length < 20) {
        throw err;
      }
      const cand = storedProfile.candidate || {};
      await this.tailoring.createProfile({
        profile_id: profileId,
        candidate: {
          name: cand.name || "Candidate",
          email: cand.email || "candidate@example.com",
          portfolio_url: cand.portfolio_url || null,
          linkedin_url: cand.linkedin_url || null,
        },
        resume_raw: storedProfile.resume_raw,
        resume_format: "text",
        target_roles: storedProfile.target_roles || [],
      });
      matchOutcome = await this.tailoring.match(profileId, jobsToScore);
    }

    for (const item of matchOutcome.results) {
      const pJob = (await getPipelineJobAsync(item.job_id).catch(() => null)) || getPipelineJob(item.job_id);
      if (pJob && pJob.state === "discovered") {
        await this.transition(item.job_id, "matched", {
          match_score: item.match_score,
        });
      }
    }

    return matchOutcome;
  }

  /**
   * Shortlist: mark a matched or discovered job as shortlisted
   */
  async shortlistJob(jobId: string): Promise<PipelineJobRecord> {
    const job = getPipelineJob(jobId) || (await getPipelineJobAsync(jobId));
    if (!job) {
      throw new Error(`Job '${jobId}' not found in pipeline`);
    }
    if (job.state === "discovered") {
      await this.transition(jobId, "matched");
    }
    const refreshed = getPipelineJob(jobId) || job;
    if (["shortlisted", "tailoring", "tailored", "tailor_failed", "review_complete"].includes(refreshed.state)) {
      return refreshed;
    }
    return this.transition(jobId, "shortlisted");
  }

  /**
   * Ensure a Naukri / Wellfound job has its full listing description (not just search card snippet)
   * before displaying or tailoring. Safe no-op in tests or when already enriched.
   */
  async ensureFullJobDescription(job: Job): Promise<Job> {
    if (!job || !job.job_id || !job.url) return job;
    const desc = (job.description || "").trim();
    const src = (job.source || "").toLowerCase();
    const url = job.url.trim();
    const looksTruncated =
      desc.length < 300 ||
      /\.\.\.(?:\r?\n|$)/.test(desc) ||
      /Collaborate with engineering and product teams|Work with the team on core technical challenges|Work on startup engineering initiatives/i.test(desc);
    const isEnrichableSource =
      (src === "naukri" || src === "wellfound") &&
      /(?:naukri\.com\/.*(?:job-listings-|job-details\/)|wellfound\.com\/jobs\/)/i.test(url);

    if (!looksTruncated || !isEnrichableSource) return job;
    if (typeof (this.discovery as { enrichJob?: unknown })?.enrichJob !== "function") return job;

    try {
      const res = await this.discovery.enrichJob(
        job.job_id,
        { url, source: src, description: desc },
        { timeoutMs: 10000 }
      );
      if (res?.enriched && res.description && res.description.length > desc.length) {
        const mergedTags = Array.from(
          new Set([
            ...(Array.isArray(job.tags) ? job.tags : []),
            ...(Array.isArray(res.tags) ? res.tags : []),
          ].map((t) => String(t).toLowerCase()).filter(Boolean))
        );
        const updatedContacts =
          Array.isArray(res.listing_contacts) && res.listing_contacts.length > 0
            ? (res.listing_contacts as Job["listing_contacts"])
            : job.listing_contacts;
        const updatedCompany =
          res.company && (!job.company || job.company === "Startup (Wellfound)" || job.company === "N/A")
            ? res.company
            : job.company;

        await updateJobEnrichmentAsync(job.job_id, {
          description: res.description,
          tags: mergedTags,
          company: updatedCompany,
          listing_contacts: updatedContacts as Array<{ kind: string; value: string; origin: string }>,
        }).catch(() => { });

        return {
          ...job,
          description: res.description,
          tags: mergedTags,
          company: updatedCompany,
          listing_contacts: updatedContacts,
        };
      }
    } catch {
      // Non-fatal fallback to existing description
    }
    return job;
  }

  /**
   * Tailoring: start run for a shortlisted job (or re-tailor from tailored / tailor_failed / review_complete).
   * On failure, automatically transitions to 'tailor_failed'.
   */
  async startTailor(jobId: string, profileId?: string): Promise<{ run_id: string; task_id?: string }> {
    let canonicalJob = getJob(jobId) || (await getJobAsync(jobId));
    if (!canonicalJob) {
      throw new Error(`Job '${jobId}' not found`);
    }
    canonicalJob = await this.ensureFullJobDescription(canonicalJob);

    const pJobLocal = getPipelineJob(jobId);
    const pJobAsync = await getPipelineJobAsync(jobId).catch(() => null);
    const localTs = pJobLocal?.updated_at ? Date.parse(pJobLocal.updated_at) : 0;
    const asyncTs = pJobAsync?.updated_at ? Date.parse(pJobAsync.updated_at) : 0;
    const pJob =
      pJobLocal && (!pJobAsync || localTs > asyncTs)
        ? pJobLocal
        : (pJobAsync || pJobLocal);
    if (pJobAsync && pJobLocal && pJobAsync.state !== pJobLocal.state && pJob === pJobAsync) {
      // Sync local SQLite state with authoritative async state before validating transition
      upsertPipelineJob({
        job_id: jobId,
        state: pJobAsync.state,
        run_id: pJobAsync.run_id ?? pJobLocal.run_id ?? undefined,
        profile_id: pJobAsync.profile_id ?? pJobLocal.profile_id ?? undefined,
      });
    }
    const profId = profileId || pJob?.profile_id || "prof_default";

    // Advance to shortlisted first if not already there (also re-activate skipped roles)
    const currentState = (pJob?.state || "discovered") as PipelineState;
    if (currentState === "discovered") {
      await this.transition(jobId, "matched");
      await this.transition(jobId, "shortlisted");
    } else if (currentState === "matched" || currentState === "skipped") {
      await this.transition(jobId, "shortlisted");
    }

    // Transition shortlisted / tailor_failed / tailored / review_complete -> tailoring
    if (currentState !== "tailoring") {
      await this.transition(jobId, "tailoring", { last_error: "" });
    }

    try {
      // Sync candidate profile to tailoring service if candidate has a saved resume
      let resumeHash = "default";
      try {
        const storedProfile =
          (await getCandidateProfileAsync(profId)) ||
          (await getCandidateProfileAsync("prof_default"));
        if (storedProfile && storedProfile.resume_raw && storedProfile.resume_raw.trim().length >= 20) {
          resumeHash = crypto
            .createHash("sha256")
            .update(storedProfile.resume_raw)
            .digest("hex")
            .slice(0, 8);

          const cand = storedProfile.candidate || {};
          await this.tailoring.createProfile({
            profile_id: profId,
            candidate: {
              name: cand.name || "Candidate",
              email: cand.email || "candidate@example.com",
              portfolio_url: cand.portfolio_url || null,
              linkedin_url: cand.linkedin_url || null,
            },
            resume_raw: storedProfile.resume_raw,
            resume_format: "text",
            target_roles: storedProfile.target_roles || [],
          });
        }
      } catch (syncErr) {
        console.warn("[orchestrator] Warning syncing profile to tailoring:", (syncErr as Error).message);
      }

      const idempotencyKey =
        currentState === "tailor_failed" || currentState === "tailored" || currentState === "review_complete"
          ? `${jobId}:tailor:${resumeHash}:retry_${Date.now()}`
          : `${jobId}:tailor:${resumeHash}:1`;

      const runAccepted = await this.tailoring.createTailorRun({
        profile_id: profId,
        job: {
          job_id: canonicalJob.job_id,
          title: canonicalJob.title,
          company: canonicalJob.company,
          description: canonicalJob.description,
        },
        idempotency_key: idempotencyKey,
      });

      await upsertPipelineJobAsync({
        job_id: jobId,
        run_id: runAccepted.run_id,
        draft_id: null,
        profile_id: profId,
      });

      // Poll progress in the background so it reaches 'tailored' state even if the user navigates away
      const pollTimer = setTimeout(async () => {
        for (let i = 0; i < 100; i++) {
          try {
            await new Promise((r) => {
              const t = setTimeout(r, 1500);
              (t as { unref?: () => void })?.unref?.();
            });
            const progress = await this.checkTailorProgress(jobId);
            if (progress.state === "tailored" || progress.state === "tailor_failed") break;
          } catch {
            // Keep polling
          }
        }
      }, 500);
      (pollTimer as { unref?: () => void })?.unref?.();

      return {
        run_id: runAccepted.run_id,
        task_id: runAccepted.task_id,
      };
    } catch (err) {
      const msg = (err as Error).message || "Tailor run initialization failed";
      await this.transition(jobId, "tailor_failed", {
        last_error: msg,
      });
      throw err;
    }
  }

  /**
   * Check run progress and transition to 'tailored' when successful
   */
  async checkTailorProgress(jobId: string): Promise<PipelineJobRecord> {
    const pJob = (await getPipelineJobAsync(jobId).catch(() => null)) || getPipelineJob(jobId);
    if (!pJob || !pJob.run_id) {
      throw new Error(`Job '${jobId}' has no active tailoring run`);
    }

    try {
      const run = await this.tailoring.getTailorRun(pJob.run_id);
      const latest = (await getPipelineJobAsync(jobId).catch(() => null)) || getPipelineJob(jobId) || pJob;
      if (run.status === "success" || run.status === "partial") {
        if (latest.state === "tailoring") {
          try {
            return await this.transition(jobId, "tailored", {
              run_id: run.run_id,
              last_error: "",
            });
          } catch (transErr) {
            if (transErr instanceof IllegalTransitionError) {
              return (await getPipelineJobAsync(jobId).catch(() => null)) || getPipelineJob(jobId) || latest;
            }
            throw transErr;
          }
        }
      } else if (run.status === "failed") {
        if (latest.state === "tailoring") {
          return await this.transition(jobId, "tailor_failed", {
            last_error: "Tailoring run status: failed",
          });
        }
      }
    } catch (err) {
      const isDefinitiveFailure =
        err instanceof ServiceClientError &&
        (err.statusCode === 404 || err.statusCode === 400 || err.statusCode === 422);
      const latest = (await getPipelineJobAsync(jobId).catch(() => null)) || getPipelineJob(jobId) || pJob;
      if (isDefinitiveFailure && latest.state === "tailoring") {
        return await this.transition(jobId, "tailor_failed", {
          last_error: (err as Error).message,
        });
      }
    }

    return (await getPipelineJobAsync(jobId).catch(() => null)) || getPipelineJob(jobId) || pJob;
  }

  /**
   * Review: forward bullet decisions to Tailoring.
   * On success, transitions to 'review_complete' with evidence ledger.
   */
  async submitReview(
    jobId: string,
    decisions: Array<{
      bullet_id: string;
      action: "accept" | "revert" | "edit";
      final_text?: string | null;
    }>,
    acknowledgedRiskFlags: string[]
  ) {
    const pJob = (await getPipelineJobAsync(jobId).catch(() => null)) || getPipelineJob(jobId);
    if (!pJob || !pJob.run_id) {
      throw new Error(`Job '${jobId}' has no active tailoring run`);
    }

    const allowedReviewStates = new Set([
      "tailoring",
      "tailored",
      "review_complete",
      "composed",
      "compose_blocked",
    ]);
    if (!allowedReviewStates.has(pJob.state)) {
      throw new IllegalTransitionError(pJob.state, "review_complete");
    }

    const response = await this.tailoring.submitDecisions(
      pJob.run_id,
      decisions,
      acknowledgedRiskFlags
    );

    if (response.review_status === "complete") {
      await upsertBulletDecisionsAsync(pJob.run_id, decisions);
      if (response.evidence_ledger) {
        await upsertEvidenceLedgerAsync(pJob.run_id, jobId, response.evidence_ledger);
      }

      const latest = (await getPipelineJobAsync(jobId).catch(() => null)) || getPipelineJob(jobId) || pJob;
      if (latest.state === "tailoring") {
        await this.transition(jobId, "tailored", {
          run_id: pJob.run_id,
        });
      }

      if (latest.state !== "review_complete") {
        await this.transition(jobId, "review_complete", {
          run_id: pJob.run_id,
          review_status: "complete",
          ledger_id: response.run_id,
          evidence_ledger: response.evidence_ledger,
        });
      } else if (latest.run_id !== pJob.run_id) {
        await upsertPipelineJobAsync({
          job_id: jobId,
          run_id: pJob.run_id,
        });
      }
    }

    return response;
  }

  /**
   * Compose: create draft email via Outreach service.
   * Requires review_complete state. Transitions to 'composed' or 'compose_blocked'.
   */
  async composeEmail(
    jobId: string,
    recipient: { email: string; name?: string | null; origin: "listing_text" | "user_provided" | "user_research" },
    sender: { name: string; email: string; portfolio_url?: string | null },
    personalizationNote?: string,
    options?: { mode?: "llm" | "template"; include_portfolio_url?: boolean; max_words?: number }
  ) {
    const detailed = (await getDetailedJobAsync(jobId).catch(() => null)) || getDetailedJob(jobId);
    if (!detailed || !detailed.job) {
      throw new Error(`Job '${jobId}' not found`);
    }

    const allowedComposeStates = new Set(["review_complete", "compose_blocked", "composed", "drafted"]);
    if (!allowedComposeStates.has(detailed.state)) {
      throw new Error(`Cannot compose email in state '${detailed.state}', expected 'review_complete'`);
    }

    // Evidence ledger from tailoring decisions
    let evidenceLedger = detailed.ledger;
    if (!evidenceLedger) {
      evidenceLedger = await getEvidenceLedgerAsync(detailed.run_id, jobId);
    }
    const runLedger = (detailed.run as { evidence_ledger?: Record<string, unknown> } | undefined)?.evidence_ledger;
    if (!evidenceLedger && runLedger) {
      evidenceLedger = runLedger;
    }

    if (!evidenceLedger) {
      throw new GateError("no_ledger");
    }

    const composeReq: ComposeRequest = {
      schema_version: "1.0",
      idempotency_key: `${jobId}:compose:${Date.now()}`,
      job: {
        job_id: detailed.job.job_id,
        title: detailed.job.title,
        company: detailed.job.company,
        url: detailed.job.url,
        description_excerpt: detailed.job.description.slice(0, 1500),
      },
      recipient,
      sender,
      evidence_ledger: evidenceLedger as ComposeRequest["evidence_ledger"],
      personalization_note: personalizationNote,
      options: {
        mode: options?.mode || "llm",
        include_portfolio_url: options?.include_portfolio_url ?? false,
        max_words: options?.max_words ?? 150,
      },
    };

    try {
      const draft = await this.outreach.compose(composeReq);
      const alreadyComposed = detailed.state === "composed" || detailed.state === "drafted";

      if (draft.validation.passed && draft.guards.optout === "clear") {
        if (alreadyComposed) {
          await upsertPipelineJobAsync({
            job_id: jobId,
            state: "composed",
            draft_id: draft.draft_id,
            last_error: null,
          });
          await recordEventAsync({
            event_id: `evt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            ts: new Date().toISOString(),
            job_id: jobId,
            service: "gateway",
            type: "email.composed",
            ref: {
              run_id: detailed.run_id || undefined,
              draft_id: draft.draft_id,
            },
            actor: "user",
            payload: {
              from: detailed.state,
              to: "composed",
              regenerated: true,
            },
          });
        } else {
          await this.transition(jobId, "composed", {
            draft_id: draft.draft_id,
            ledger_id: detailed.run_id || undefined,
            evidence_ledger: evidenceLedger as ComposeRequest["evidence_ledger"],
          });
        }
      } else {
        const blockReason = draft.validation.passed ? "optout_blocked" : "validation_failed";
        if (detailed.state === "drafted" || detailed.state === "compose_blocked") {
          await upsertPipelineJobAsync({
            job_id: jobId,
            state: "compose_blocked",
            draft_id: draft.draft_id,
            last_error: blockReason,
          });
          await recordEventAsync({
            event_id: `evt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            ts: new Date().toISOString(),
            job_id: jobId,
            service: "gateway",
            type: "email.validation_failed",
            ref: {
              run_id: detailed.run_id || undefined,
              draft_id: draft.draft_id,
            },
            actor: "system",
            payload: {
              from: detailed.state,
              to: "compose_blocked",
              regenerated: true,
            },
          });
        } else {
          await this.transition(jobId, "compose_blocked", {
            draft_id: draft.draft_id,
            last_error: blockReason,
          });
        }
      }

      return draft;
    } catch (err) {
      if (
        err instanceof ServiceClientError &&
        err.statusCode === 403 &&
        detailed.state !== "drafted" &&
        detailed.state !== "compose_blocked"
      ) {
        await this.transition(jobId, "compose_blocked", {
          last_error: "recipient_opted_out",
        });
      }
      throw err;
    }
  }

  /**
   * Dispatch: user-approved send/draft/skip action.
   * Crucial rule: user_action MUST be 'approve_click' and user_approved MUST be true.
   */
  async dispatchEmail(
    jobId: string,
    action: "send" | "draft" | "skip",
    params: {
      final_subject?: string;
      final_body?: string;
      user_approved: boolean;
      user_action: "approve_click" | string;
      dry_run?: boolean;
    }
  ) {
    const detailed = (await getDetailedJobAsync(jobId).catch(() => null)) || getDetailedJob(jobId);
    if (!detailed) {
      throw new Error(`Job '${jobId}' not found in pipeline`);
    }

    if (action === "skip") {
      return await this.transition(jobId, "skipped", {
        user_action: "skip_click",
      });
    }

    if (!detailed.draft_id) {
      throw new Error(`Job '${jobId}' has no composed draft`);
    }

    const isDryRun = params.dry_run !== undefined ? params.dry_run : true;
    const contentDigest = crypto
      .createHash("sha1")
      .update(`${params.final_subject || ""}\n${params.final_body || ""}`)
      .digest("hex")
      .slice(0, 8);
    const idempKey = `${detailed.draft_id}:dispatch:${action}:${isDryRun ? "dry" : "live"}:${contentDigest}`;

    const draft = detailed.draft as { validation?: { passed: boolean }; guards?: { optout: string } } | undefined;
    const validationPassed = draft?.validation?.passed !== false;
    const optoutClear = draft?.guards?.optout !== "blocked";

    // If job was compose_blocked because initial draft failed validation, allow user-edited body
    // to be validated by Outreach dispatch and promote compose_blocked -> composed first
    if (
      detailed.state === "compose_blocked" &&
      optoutClear &&
      params.user_approved === true &&
      params.user_action === "approve_click" &&
      params.final_body &&
      params.final_body.trim().length > 0
    ) {
      const result = await this.outreach.dispatch(detailed.draft_id, {
        action,
        final_subject: params.final_subject,
        final_body: params.final_body,
        user_approved: params.user_approved,
        dry_run: params.dry_run !== undefined ? params.dry_run : true,
        idempotency_key: `${detailed.draft_id}:dispatch`,
      });
      if (result.status === "sent" || result.status === "drafted" || result.status === "dry_run") {
        await this.transition(jobId, "composed", {
          draft_id: detailed.draft_id,
          ledger_id: detailed.run_id || undefined,
          evidence_ledger: detailed.ledger || { ok: true },
        });
        await this.transition(jobId, "approved", {
          validation: { passed: true },
          guards: { optout: "clear" },
          user_action: params.user_action,
        });
        if (result.status === "sent") {
          await this.transition(jobId, "sent", { user_action: params.user_action });
        } else {
          await this.transition(jobId, "drafted", { user_action: params.user_action });
        }
      }
      return result;
    }

    const approvalEvidence: TransitionEvidence = {
      validation: { passed: validationPassed },
      guards: { optout: optoutClear ? "clear" : "blocked" },
      user_action: params.user_action,
    };

    // Allow saving/regenerating draft or promoting to live send when already in 'drafted',
    // or retrying when an earlier attempt landed in 'approved'. Validate 'composed -> approved'
    // preconditions in memory BEFORE dispatching so failures never trap the job in 'approved'.
    if (detailed.state === "composed") {
      validateTransition("composed", "approved", approvalEvidence);
    } else if (detailed.state === "approved") {
      validateTransition("composed", "approved", approvalEvidence);
    } else if (detailed.state === "drafted") {
      validateTransition("composed", "approved", approvalEvidence);
    } else {
      throw new IllegalTransitionError(detailed.state, "approved");
    }

    // Call Outreach dispatch FIRST; persist transitions only on successful delivery/draft outcome
    const result = await this.outreach.dispatch(detailed.draft_id, {
      action,
      final_subject: params.final_subject,
      final_body: params.final_body,
      user_approved: params.user_approved,
      dry_run: isDryRun,
      idempotency_key: idempKey,
    });

    if (result.status === "sent") {
      if (detailed.state === "composed") {
        await this.transition(jobId, "approved", approvalEvidence);
      }
      await this.transition(jobId, "sent", { user_action: params.user_action, dry_run: isDryRun });
    } else if (result.status === "drafted" || result.status === "dry_run") {
      if (detailed.state === "composed") {
        await this.transition(jobId, "approved", approvalEvidence);
        await this.transition(jobId, "drafted", { user_action: params.user_action, dry_run: isDryRun });
      } else if (detailed.state === "approved") {
        await this.transition(jobId, "drafted", { user_action: params.user_action, dry_run: isDryRun });
      } else if (detailed.state === "drafted") {
        // Already in 'drafted' (e.g., saving a Gmail draft after dry_run); record audit event cleanly
        await recordEventAsync({
          event_id: `evt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          ts: new Date().toISOString(),
          job_id: jobId,
          profile_id: detailed.profile_id || undefined,
          service: "gateway",
          type: "email.drafted",
          ref: {
            run_id: detailed.run_id || undefined,
            draft_id: detailed.draft_id,
          },
          actor: "user",
          payload: {
            from: "drafted",
            to: "drafted",
            action,
            dry_run: isDryRun,
          },
        });
      }
    }

    return result;
  }
}
