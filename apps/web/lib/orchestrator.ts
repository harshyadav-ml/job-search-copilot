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
import { DiscoveryClient, TailoringClient, OutreachClient, ServiceClientError } from "./clients";
import {
  getPipelineJob,
  getJob,
  upsertPipelineJob,
  upsertJob,
  recordEvent,
  PipelineJobRecord,
  getDetailedJob,
  getDatabase,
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
  discovered: ["matched"],
  matched: ["shortlisted", "skipped"],
  shortlisted: ["tailoring"],
  tailoring: ["tailored", "tailor_failed", "shortlisted"],
  tailor_failed: ["tailoring", "shortlisted"],
  tailored: ["review_complete"],
  review_complete: ["composed", "compose_blocked"],
  composed: ["approved", "compose_blocked", "skipped"],
  compose_blocked: ["composed"],
  approved: ["drafted", "sent"],
  drafted: ["sent"],
  sent: ["replied", "opted_out"],
  skipped: [],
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
    const job = getPipelineJob(jobId);
    if (!job) {
      throw new Error(`Job '${jobId}' not found in pipeline`);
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

    const updated = upsertPipelineJob(updatePayload);

    // Map state transition to valid AuditEvent type
    const eventTypeMap: Record<string, EventType> = {
      matched: "job.matched",
      tailoring: "tailor.started",
      tailored: "tailor.completed",
      review_complete: "tailor.review_completed",
      composed: "email.composed",
      compose_blocked: "email.validation_failed",
      drafted: "email.drafted",
      sent: "email.sent",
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
        evidence: {
          user_action: evidence.user_action,
          review_status: evidence.review_status,
        },
      },
    };
    recordEvent(event);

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
    return this.discovery.search(query, options);
  }

  /**
   * Discovery: poll search and register discovered jobs.
   * Ingests any available jobs on EVERY poll tick (not just when status === "completed")
   * so the UI shows partial results as each scraper source finishes.
   */
  async pollSearch(searchId: string, profileId?: string): Promise<SearchResult> {
    const result = await this.discovery.getSearch(searchId);

    // Ingest jobs on every poll — partial (running) or final (completed)
    if (Array.isArray(result.jobs) && result.jobs.length > 0) {
      for (const job of result.jobs) {
        upsertJob(job);
        const existing = getPipelineJob(job.job_id);
        if (!existing) {
          upsertPipelineJob({
            job_id: job.job_id,
            profile_id: profileId,
            state: "discovered",
          });

          recordEvent({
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
    const jobsToScore: Array<{ job_id: string; title: string; company: string; description: string }> = [];

    for (const jid of jobIds) {
      const canonicalJob = getJob(jid);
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

    const matchOutcome = await this.tailoring.match(profileId, jobsToScore);

    for (const item of matchOutcome.results) {
      const pJob = getPipelineJob(item.job_id);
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
    const job = getPipelineJob(jobId);
    if (!job) {
      throw new Error(`Job '${jobId}' not found in pipeline`);
    }
    if (job.state === "discovered") {
      await this.transition(jobId, "matched");
    }
    if (job.state === "shortlisted") {
      return job;
    }
    return this.transition(jobId, "shortlisted");
  }

  /**
   * Tailoring: start run for a shortlisted job.
   * On failure, automatically transitions to 'tailor_failed'.
   */
  async startTailor(jobId: string, profileId?: string): Promise<{ run_id: string; task_id?: string }> {
    const canonicalJob = getJob(jobId);
    if (!canonicalJob) {
      throw new Error(`Job '${jobId}' not found`);
    }

    const pJob = getPipelineJob(jobId);
    const profId = profileId || pJob?.profile_id || "prof_default";

    // Advance to shortlisted first if not already there
    const currentState = pJob?.state || "discovered";
    if (currentState === "discovered") {
      await this.transition(jobId, "matched");
      await this.transition(jobId, "shortlisted");
    } else if (currentState === "matched") {
      await this.transition(jobId, "shortlisted");
    }

    // Transition shortlisted -> tailoring (or tailor_failed -> tailoring)
    if (currentState !== "tailoring") {
      await this.transition(jobId, "tailoring");
    }

    try {
      // Sync candidate profile to tailoring service if candidate has a saved resume
      try {
        const sdb = getDatabase();
        const pRow = (sdb.prepare(
          "SELECT profile_id, candidate, resume_raw, target_roles FROM candidate_profiles WHERE profile_id = ?"
        ).get(profId) || sdb.prepare(
          "SELECT profile_id, candidate, resume_raw, target_roles FROM candidate_profiles WHERE profile_id = 'prof_default'"
        ).get()) as { profile_id: string; candidate: string; resume_raw: string; target_roles?: string } | undefined;

        if (pRow && pRow.resume_raw && pRow.resume_raw.trim().length >= 20) {
          let cand: any = { name: "Candidate", email: "candidate@example.com" };
          try { cand = JSON.parse(pRow.candidate || "{}"); } catch {}
          let roles: string[] = [];
          try { roles = JSON.parse(pRow.target_roles || "[]"); } catch {}

          await this.tailoring.createProfile({
            profile_id: profId,
            candidate: {
              name: cand.name || "Candidate",
              email: cand.email || "candidate@example.com",
              portfolio_url: cand.portfolio_url || null,
              linkedin_url: cand.linkedin_url || null,
            },
            resume_raw: pRow.resume_raw,
            resume_format: "text",
            target_roles: roles,
          }).catch(() => {});
        }
      } catch {
        // Non-fatal sync attempt
      }

      const runAccepted = await this.tailoring.createTailorRun({
        profile_id: profId,
        job: {
          job_id: canonicalJob.job_id,
          title: canonicalJob.title,
          company: canonicalJob.company,
          description: canonicalJob.description,
        },
        idempotency_key: `${jobId}:tailor:1`,
      });

      upsertPipelineJob({
        job_id: jobId,
        run_id: runAccepted.run_id,
        profile_id: profId,
      });

      // Poll progress quickly in the background so it reaches 'tailored' state
      setTimeout(async () => {
        for (let i = 0; i < 5; i++) {
          try {
            await new Promise((r) => setTimeout(r, 800));
            const progress = await this.checkTailorProgress(jobId);
            if (progress.state === "tailored") break;
          } catch {
            // Keep polling
          }
        }
      }, 500);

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
    const pJob = getPipelineJob(jobId);
    if (!pJob || !pJob.run_id) {
      throw new Error(`Job '${jobId}' has no active tailoring run`);
    }

    try {
      const run = await this.tailoring.getTailorRun(pJob.run_id);
      if (run.status === "success" || run.status === "partial") {
        if (pJob.state === "tailoring") {
          return await this.transition(jobId, "tailored", {
            run_id: run.run_id,
          });
        }
      } else if (run.status === "failed") {
        if (pJob.state === "tailoring") {
          return await this.transition(jobId, "tailor_failed", {
            last_error: "Tailoring run status: failed",
          });
        }
      }
    } catch (err) {
      if (pJob.state === "tailoring") {
        return await this.transition(jobId, "tailor_failed", {
          last_error: (err as Error).message,
        });
      }
    }

    return getPipelineJob(jobId)!;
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
    const pJob = getPipelineJob(jobId);
    if (!pJob || !pJob.run_id) {
      throw new Error(`Job '${jobId}' has no active tailoring run`);
    }

    const response = await this.tailoring.submitDecisions(
      pJob.run_id,
      decisions,
      acknowledgedRiskFlags
    );

    if (response.review_status === "complete") {
      if (response.evidence_ledger) {
        try {
          getDatabase().prepare(`
            INSERT INTO evidence_ledgers (run_id, job_id, ledger)
            VALUES (?, ?, ?)
            ON CONFLICT(run_id) DO UPDATE SET ledger = excluded.ledger
          `).run(pJob.run_id, jobId, JSON.stringify(response.evidence_ledger));
        } catch {}
      }

      await this.transition(jobId, "review_complete", {
        review_status: "complete",
        ledger_id: response.run_id,
        evidence_ledger: response.evidence_ledger,
      });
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
    const detailed = getDetailedJob(jobId);
    if (!detailed || !detailed.job) {
      throw new Error(`Job '${jobId}' not found`);
    }

    if (detailed.state !== "review_complete" && detailed.state !== "compose_blocked") {
      throw new Error(`Cannot compose email in state '${detailed.state}', expected 'review_complete'`);
    }

    // Evidence ledger from tailoring decisions
    let evidenceLedger = detailed.ledger;
    if (!evidenceLedger && detailed.run_id) {
      try {
        const row = getDatabase().prepare("SELECT ledger FROM evidence_ledgers WHERE run_id = ?").get(detailed.run_id) as { ledger: string } | undefined;
        if (row) {
          evidenceLedger = JSON.parse(row.ledger);
        }
      } catch {}
    }
    if (!evidenceLedger && (detailed.run as any)?.evidence_ledger) {
      evidenceLedger = (detailed.run as any).evidence_ledger;
    }

    if (!evidenceLedger) {
      throw new GateError("no_ledger");
    }

    const composeReq: ComposeRequest = {
      schema_version: "1.0",
      idempotency_key: `${jobId}:compose:1`,
      job: {
        job_id: detailed.job.job_id,
        title: detailed.job.title,
        company: detailed.job.company,
        url: detailed.job.url,
        description_excerpt: detailed.job.description.slice(0, 300),
      },
      recipient,
      sender,
      evidence_ledger: evidenceLedger,
      personalization_note: personalizationNote,
      options: {
        mode: options?.mode || "llm",
        include_portfolio_url: options?.include_portfolio_url ?? false,
        max_words: options?.max_words ?? 150,
      },
    };

    try {
      const draft = await this.outreach.compose(composeReq);

      if (draft.validation.passed && draft.guards.optout === "clear") {
        await this.transition(jobId, "composed", {
          draft_id: draft.draft_id,
          ledger_id: detailed.run_id || undefined,
          evidence_ledger: evidenceLedger,
        });
      } else {
        await this.transition(jobId, "compose_blocked", {
          draft_id: draft.draft_id,
          last_error: draft.validation.passed ? "optout_blocked" : "validation_failed",
        });
      }

      return draft;
    } catch (err) {
      if (err instanceof ServiceClientError && err.statusCode === 403) {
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
    const detailed = getDetailedJob(jobId);
    if (!detailed || !detailed.draft_id) {
      throw new Error(`Job '${jobId}' has no composed draft`);
    }

    if (action === "skip") {
      return await this.transition(jobId, "skipped", {
        user_action: "skip_click",
      });
    }

    const draft = detailed.draft as { validation?: { passed: boolean }; guards?: { optout: string } } | undefined;
    const validationPassed = draft?.validation?.passed !== false;
    const optoutClear = draft?.guards?.optout !== "blocked";

    // Transition composed -> approved
    await this.transition(jobId, "approved", {
      validation: { passed: validationPassed },
      guards: { optout: optoutClear ? "clear" : "blocked" },
      user_action: params.user_action,
    });

    // Call Outreach dispatch
    const result = await this.outreach.dispatch(detailed.draft_id, {
      action,
      final_subject: params.final_subject,
      final_body: params.final_body,
      user_approved: params.user_approved,
      dry_run: params.dry_run !== undefined ? params.dry_run : true,
      idempotency_key: `${detailed.draft_id}:dispatch:1`,
    });

    if (result.status === "sent") {
      await this.transition(jobId, "sent", { user_action: params.user_action });
    } else if (result.status === "drafted" || result.status === "dry_run") {
      await this.transition(jobId, "drafted", { user_action: params.user_action });
    }

    return result;
  }
}
