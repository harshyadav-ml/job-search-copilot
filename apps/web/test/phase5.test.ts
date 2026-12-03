/**
 * apps/web/test/phase5.test.ts
 *
 * Comprehensive Test Suite for Phase 5: Gateway Orchestrator.
 * Implements Step 5.6 of Implementation Plan:
 * 1. Table-driven tests for legal and illegal transitions.
 * 2. Gate precondition enforcement (review gate, ledger gate, human click gate).
 * 3. Scripted pipeline run (discovered -> ... -> drafted) with mocked services.
 * 4. Failure injection: service errors land in tailor_failed and compose_blocked, retries resume.
 * 5. Strict rejection of unapproved dispatch calls.
 */

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {
  GatewayOrchestrator,
  ALLOWED_TRANSITIONS,
  IllegalTransitionError,
  GateError,
  validateTransition,
  PipelineState,
} from "../lib/orchestrator.js";
import {
  setTestDatabase,
  getPipelineJob,
  upsertPipelineJob,
  upsertJob,
  getEvents,
  getDetailedJob,
} from "../lib/storage/pipeline-db.js";
import { DiscoveryClient, TailoringClient, OutreachClient, ServiceClientError } from "../lib/clients/index.js";
import { Job, EvidenceLedger, Draft, DispatchResult } from "@copilot/contracts";

function setupFreshTestDb() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      job_id TEXT PRIMARY KEY,
      search_id TEXT,
      title TEXT NOT NULL,
      company TEXT NOT NULL,
      location TEXT NOT NULL,
      description TEXT NOT NULL,
      description_html_removed BOOLEAN NOT NULL DEFAULT 1,
      salary TEXT NOT NULL DEFAULT 'Not specified',
      url TEXT NOT NULL,
      apply_url TEXT,
      posted_date TEXT,
      job_type TEXT NOT NULL DEFAULT 'unknown',
      tags TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL,
      also_found_on TEXT NOT NULL DEFAULT '[]',
      listing_contacts TEXT NOT NULL DEFAULT '[]',
      scraped_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS candidate_profiles (
      profile_id TEXT PRIMARY KEY,
      candidate TEXT NOT NULL,
      resume_raw TEXT NOT NULL,
      resume_format TEXT NOT NULL DEFAULT 'text',
      resume_profile TEXT,
      target_roles TEXT NOT NULL DEFAULT '[]',
      target_locations TEXT NOT NULL DEFAULT '[]',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS tailoring_runs (
      run_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      status TEXT NOT NULL,
      steps TEXT,
      jd_profile TEXT,
      original_score TEXT,
      tailored_resume TEXT,
      tailored_score TEXT,
      gaps TEXT NOT NULL DEFAULT '[]',
      artifacts TEXT NOT NULL DEFAULT '{}',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS evidence_ledgers (
      run_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      ledger TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS outreach_drafts (
      draft_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      recipient_email TEXT NOT NULL,
      recipient_name TEXT,
      recipient_origin TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      word_count INTEGER NOT NULL DEFAULT 0,
      generation_mode TEXT NOT NULL DEFAULT 'llm',
      fallback_used BOOLEAN NOT NULL DEFAULT 0,
      validation TEXT NOT NULL,
      guards TEXT,
      generation_count INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS pipeline_jobs (
      job_id TEXT PRIMARY KEY,
      profile_id TEXT,
      state TEXT NOT NULL,
      run_id TEXT,
      draft_id TEXT,
      match_score INTEGER,
      last_error TEXT,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS events (
      event_id TEXT PRIMARY KEY,
      ts TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      job_id TEXT,
      profile_id TEXT,
      service TEXT NOT NULL,
      type TEXT NOT NULL,
      ref TEXT,
      actor TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      error TEXT
    );
  `);
  setTestDatabase(db);
  return db;
}

const SAMPLE_JOB: Job = {
  job_id: "job_0123456789abcdef",
  title: "Machine Learning Engineer",
  company: "NeuralWorks",
  location: "Bangalore",
  description: "Looking for an ML engineer with Python, PyTorch, and NLP experience.",
  description_html_removed: true,
  salary: "₹18,00,000",
  url: "https://example.com/jobs/ml-eng",
  job_type: "full-time",
  source: "naukri",
  also_found_on: [],
  scraped_at: new Date().toISOString(),
  listing_contacts: [{ kind: "email", value: "careers@neuralworks.ai", origin: "listing_text" }],
  tags: ["python", "pytorch", "nlp"],
};

const SAMPLE_LEDGER: EvidenceLedger = {
  ledger_version: "1.0",
  candidate_name: "Alex Mercer",
  approved_claims: [
    {
      claim_id: "c_01",
      text: "Built NLP classifiers using Python.",
      source: "bullet:b_0001",
      skills: ["Python", "NLP"],
      origin: "resume_accepted",
    },
  ],
  approved_skills: ["Python", "NLP"],
  forbidden_claims: [{ term: "PyTorch", reason: "gap_cannot_safely_add" }],
  match_summary: {
    tailored_score: 82,
    top_matches: ["Python", "NLP"],
    top_gaps: ["PyTorch"],
  },
};

// ── 1. Table-driven tests for transitions ──────────────────────────────────────

test("Transition Guard: Table-driven legal transitions pass without error", () => {
  const legalCases: Array<{ from: PipelineState; to: PipelineState; evidence: any }> = [
    { from: "discovered", to: "matched", evidence: {} },
    { from: "matched", to: "shortlisted", evidence: {} },
    { from: "matched", to: "skipped", evidence: {} },
    { from: "shortlisted", to: "tailoring", evidence: {} },
    { from: "tailoring", to: "tailored", evidence: {} },
    { from: "tailoring", to: "tailor_failed", evidence: {} },
    { from: "tailor_failed", to: "tailoring", evidence: {} },
    { from: "tailored", to: "review_complete", evidence: { review_status: "complete" } },
    { from: "review_complete", to: "composed", evidence: { ledger_id: "run_test1" } },
    { from: "review_complete", to: "compose_blocked", evidence: {} },
    { from: "composed", to: "compose_blocked", evidence: {} },
    { from: "compose_blocked", to: "composed", evidence: { ledger_id: "run_test1" } },
    {
      from: "composed",
      to: "approved",
      evidence: {
        validation: { passed: true },
        guards: { optout: "clear" },
        user_action: "approve_click",
      },
    },
    { from: "composed", to: "skipped", evidence: {} },
    { from: "approved", to: "drafted", evidence: {} },
    { from: "approved", to: "sent", evidence: {} },
    { from: "drafted", to: "sent", evidence: {} },
    { from: "sent", to: "replied", evidence: {} },
    { from: "sent", to: "opted_out", evidence: {} },
  ];

  for (const tc of legalCases) {
    assert.doesNotThrow(
      () => validateTransition(tc.from, tc.to, tc.evidence),
      `Legal transition from ${tc.from} to ${tc.to} should not throw`
    );
  }
});

test("Transition Guard: Table-driven illegal transitions throw IllegalTransitionError", () => {
  const illegalCases: Array<[PipelineState, PipelineState]> = [
    ["discovered", "approved"],
    ["discovered", "composed"],
    ["discovered", "tailored"],
    ["shortlisted", "sent"],
    ["tailoring", "composed"],
    ["tailored", "composed"], // Must pass review_complete gate first!
    ["tailored", "sent"],
    ["review_complete", "approved"], // Must compose first!
    ["drafted", "tailoring"],
    ["sent", "composed"],
    ["skipped", "sent"],
    ["opted_out", "composed"],
    ["tailor_failed", "tailored"], // Must re-enter tailoring first!
  ];

  for (const [from, to] of illegalCases) {
    assert.throws(
      () => validateTransition(from, to, {}),
      (err: any) => err instanceof IllegalTransitionError,
      `Illegal transition from '${from}' to '${to}' should throw IllegalTransitionError`
    );
  }
});

test("Transition Guard: Gate preconditions strictly enforce rules", () => {
  // 1. review_complete gate
  assert.throws(
    () => validateTransition("tailored", "review_complete", { review_status: "incomplete" }),
    (err: any) => err instanceof GateError && err.gate === "review_incomplete"
  );
  assert.throws(
    () => validateTransition("tailored", "review_complete", {}),
    (err: any) => err instanceof GateError && err.gate === "review_incomplete"
  );

  // 2. composed gate (requires ledger)
  assert.throws(
    () => validateTransition("review_complete", "composed", {}),
    (err: any) => err instanceof GateError && err.gate === "no_ledger"
  );

  // 3. approved gate (requires user_action: 'approve_click', validation passed, optout clear)
  assert.throws(
    () =>
      validateTransition("composed", "approved", {
        validation: { passed: true },
        guards: { optout: "clear" },
        user_action: "system_cron", // NOT approve_click
      }),
    (err: any) => err instanceof GateError && err.gate === "approval_requirements"
  );

  assert.throws(
    () =>
      validateTransition("composed", "approved", {
        validation: { passed: false }, // Validation failed
        guards: { optout: "clear" },
        user_action: "approve_click",
      }),
    (err: any) => err instanceof GateError && err.gate === "approval_requirements"
  );

  assert.throws(
    () =>
      validateTransition("composed", "approved", {
        validation: { passed: true },
        guards: { optout: "blocked" }, // Optout blocked
        user_action: "approve_click",
      }),
    (err: any) => err instanceof GateError && err.gate === "approval_requirements"
  );
});

// ── 2. Scripted end-to-end pipeline run with mocked clients ────────────────────

test("Gateway Orchestrator: End-to-end scripted run from discovered to drafted", async () => {
  setupFreshTestDb();

  // Create fake clients
  const fakeDiscovery = new DiscoveryClient();
  fakeDiscovery.getSearch = async () => ({
    search_id: "srch_test1",
    status: "completed",
    source_status: { naukri: { status: "ok", count: 1 } },
    jobs: [SAMPLE_JOB],
    attribution: [],
  });

  const fakeTailoring = new TailoringClient();
  fakeTailoring.match = async (_profId, jobs) => ({
    schema_version: "1.0",
    results: [
      {
        job_id: jobs[0].job_id,
        match_score: 85,
        score_range: [75, 95],
        top_matches: ["Python", "NLP"],
        top_gaps: [],
        explanation: "Excellent match",
      },
    ],
    failed: [],
  });

  fakeTailoring.createTailorRun = async () => ({
    task_id: "task_01",
    run_id: "run_scripted_01",
    status: "running",
  });

  fakeTailoring.getTailorRun = async (runId) =>
    ({
      run_id: runId,
      job_id: SAMPLE_JOB.job_id,
      profile_id: "prof_alex",
      status: "success",
      steps: { rewrite_bullets: "ok" },
      artifacts: { tailored_pdf_url: "/files/tailored.pdf" },
    } as any);

  fakeTailoring.submitDecisions = async (runId) => {
    // Record ledger in DB
    const db = setupFreshTestDb; // already active
    return {
      run_id: runId,
      job_id: SAMPLE_JOB.job_id,
      review_status: "complete",
      evidence_ledger: SAMPLE_LEDGER,
      artifacts: { tailored_pdf_url: `/v1/tailor-runs/${runId}/files/tailored.pdf` },
    };
  };

  const fakeOutreach = new OutreachClient();
  fakeOutreach.compose = async (req) =>
    ({
      draft_id: "drf_scripted_01",
      job_id: req.job.job_id,
      subject: "ML Engineer Application",
      body: "Hi team, I would love to apply with my NLP and Python background.",
      word_count: 50,
      generation_mode: "llm",
      fallback_used: false,
      validation: {
        passed: true,
        checks: {
          word_limit: "pass",
          single_cta: "pass",
          no_placeholder_text: "pass",
          claims_in_ledger: "pass",
          no_forbidden_terms: "pass",
          no_fabricated_relationship: "pass",
          link_density: "pass",
        },
        unsupported_claims: [],
      },
      guards: {
        optout: "clear",
        duplicate: "clear",
        session_sends_remaining: 5,
        daily_sends_remaining: 10,
        dry_run: true,
      },
    } as Draft);

  fakeOutreach.dispatch = async (draftId, req) =>
    ({
      draft_id: draftId,
      job_id: SAMPLE_JOB.job_id,
      status: "drafted",
      provider: "gmail_api",
      provider_draft_id: "r-987654",
      dry_run: true,
      sender_alignment: { token_email: "alex@example.com", from_email: "alex@example.com", aligned: true },
      timestamp: new Date().toISOString(),
    } as DispatchResult);

  const orchestrator = new GatewayOrchestrator({
    discovery: fakeDiscovery,
    tailoring: fakeTailoring,
    outreach: fakeOutreach,
  });

  // Step 1: Poll discovery search -> job in 'discovered'
  const searchResult = await orchestrator.pollSearch("srch_test1", "prof_alex");
  assert.equal(searchResult.status, "completed");
  let pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "discovered");

  // Step 2: Match jobs -> advances to 'matched'
  await orchestrator.matchJobs("prof_alex", [SAMPLE_JOB.job_id]);
  pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "matched");
  assert.equal(pJob?.match_score, 85);

  // Step 3: Shortlist job -> advances to 'shortlisted'
  await orchestrator.shortlistJob(SAMPLE_JOB.job_id);
  pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "shortlisted");

  // Step 4: Start tailoring -> advances to 'tailoring'
  const runInfo = await orchestrator.startTailor(SAMPLE_JOB.job_id, "prof_alex");
  assert.equal(runInfo.run_id, "run_scripted_01");
  pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "tailoring");

  // Step 5: Check tailor progress -> advances to 'tailored'
  await orchestrator.checkTailorProgress(SAMPLE_JOB.job_id);
  pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "tailored");

  // Step 6: Submit review decisions -> advances to 'review_complete'
  const reviewResult = await orchestrator.submitReview(
    SAMPLE_JOB.job_id,
    [{ bullet_id: "b_0001", action: "accept" }],
    []
  );
  assert.equal(reviewResult.review_status, "complete");
  pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "review_complete");

  // Populate evidence ledger in DB for compose
  const db = setupFreshTestDb; // active db
  const testDb = (orchestrator as any).tailoring; // or direct db
  const { getDatabase } = await import("../lib/storage/pipeline-db.js");
  getDatabase().prepare("INSERT OR REPLACE INTO evidence_ledgers (run_id, job_id, ledger) VALUES (?, ?, ?)").run(
    "run_scripted_01",
    SAMPLE_JOB.job_id,
    JSON.stringify(SAMPLE_LEDGER)
  );

  // Step 7: Compose email -> advances to 'composed'
  const draft = await orchestrator.composeEmail(
    SAMPLE_JOB.job_id,
    { email: "careers@neuralworks.ai", origin: "listing_text" },
    { name: "Alex Mercer", email: "alex@example.com" }
  );
  assert.equal(draft.draft_id, "drf_scripted_01");
  pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "composed");

  // Save draft row in DB
  getDatabase().prepare(`
    INSERT OR REPLACE INTO outreach_drafts (draft_id, job_id, run_id, recipient_email, recipient_origin, subject, body, validation, guards)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "drf_scripted_01",
    SAMPLE_JOB.job_id,
    "run_scripted_01",
    "careers@neuralworks.ai",
    "listing_text",
    draft.subject,
    draft.body,
    JSON.stringify(draft.validation),
    JSON.stringify(draft.guards)
  );

  // Step 8: Dispatch with human confirmation -> advances to 'approved', then 'drafted'
  const dispatchResult = await orchestrator.dispatchEmail(SAMPLE_JOB.job_id, "draft", {
    user_approved: true,
    user_action: "approve_click",
  });
  assert.equal((dispatchResult as any).status, "drafted");
  pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "drafted");

  // Verify audit timeline contains events for all transitions
  const events = getEvents(SAMPLE_JOB.job_id);
  assert.ok(events.length >= 6, `Expected at least 6 events, got ${events.length}`);
});

// ── 3. Failure injection and degradation tests ─────────────────────────────────

test("Failure Injection: Groq error during tailoring lands job in tailor_failed; retry resumes", async () => {
  setupFreshTestDb();
  upsertJob(SAMPLE_JOB);
  upsertPipelineJob({
    job_id: SAMPLE_JOB.job_id,
    profile_id: "prof_alex",
    state: "shortlisted",
  });

  let failNext = true;
  const fakeTailoring = new TailoringClient();
  fakeTailoring.createTailorRun = async () => {
    if (failNext) {
      throw new ServiceClientError("Groq 429 rate limited", "llm_rate_limited", 503, "req_1", true);
    }
    return { task_id: "task_resume", run_id: "run_resumed", status: "running" };
  };

  const orchestrator = new GatewayOrchestrator({ tailoring: fakeTailoring });

  // 1. Initial attempt fails -> state becomes tailor_failed
  await assert.rejects(
    () => orchestrator.startTailor(SAMPLE_JOB.job_id, "prof_alex"),
    (err: any) => err.code === "llm_rate_limited"
  );
  let pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "tailor_failed");
  assert.ok(pJob?.last_error?.includes("Groq 429"));

  // 2. Retry with recovered service -> resumes and transitions tailor_failed -> tailoring
  failNext = false;
  const resumed = await orchestrator.startTailor(SAMPLE_JOB.job_id, "prof_alex");
  assert.equal(resumed.run_id, "run_resumed");
  pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "tailoring");
});

test("Failure Injection: Validation failure or opt-out lands in compose_blocked", async () => {
  setupFreshTestDb();
  upsertJob(SAMPLE_JOB);
  upsertPipelineJob({
    job_id: SAMPLE_JOB.job_id,
    profile_id: "prof_alex",
    run_id: "run_block_test",
    state: "review_complete",
  });

  const { getDatabase } = await import("../lib/storage/pipeline-db.js");
  getDatabase().prepare("INSERT OR REPLACE INTO evidence_ledgers (run_id, job_id, ledger) VALUES (?, ?, ?)").run(
    "run_block_test",
    SAMPLE_JOB.job_id,
    JSON.stringify(SAMPLE_LEDGER)
  );

  const fakeOutreach = new OutreachClient();
  fakeOutreach.compose = async (req) =>
    ({
      draft_id: "drf_blocked",
      job_id: req.job.job_id,
      subject: "Test",
      body: "Test body",
      word_count: 10,
      generation_mode: "llm",
      fallback_used: false,
      validation: {
        passed: false, // FAILED validation!
        checks: { claims_in_ledger: "fail" },
        unsupported_claims: [{ text: "PyTorch", reason: "forbidden_term" }],
      },
      guards: {
        optout: "clear",
        duplicate: "clear",
        session_sends_remaining: 5,
        daily_sends_remaining: 10,
        dry_run: true,
      },
    } as Draft);

  const orchestrator = new GatewayOrchestrator({ outreach: fakeOutreach });

  await orchestrator.composeEmail(
    SAMPLE_JOB.job_id,
    { email: "test@example.com", origin: "user_provided" },
    { name: "Alex", email: "alex@example.com" }
  );

  const pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "compose_blocked");
  assert.equal(pJob?.last_error, "validation_failed");
});

test("Security & Gates: Dispatch rejects when approve_click or user_approved is missing", async () => {
  setupFreshTestDb();
  upsertJob(SAMPLE_JOB);
  upsertPipelineJob({
    job_id: SAMPLE_JOB.job_id,
    profile_id: "prof_alex",
    draft_id: "drf_test_gate",
    state: "composed",
  });

  const { getDatabase } = await import("../lib/storage/pipeline-db.js");
  getDatabase().prepare(`
    INSERT OR REPLACE INTO outreach_drafts (draft_id, job_id, run_id, recipient_email, recipient_origin, subject, body, validation, guards)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "drf_test_gate",
    SAMPLE_JOB.job_id,
    "run_1",
    "test@example.com",
    "listing_text",
    "Subject",
    "Body",
    JSON.stringify({ passed: true }),
    JSON.stringify({ optout: "clear" })
  );

  const orchestrator = new GatewayOrchestrator();

  // Attempt without approve_click -> throws GateError
  await assert.rejects(
    () =>
      orchestrator.dispatchEmail(SAMPLE_JOB.job_id, "draft", {
        user_approved: true,
        user_action: "automated_cron",
      }),
    (err: any) => err instanceof GateError && err.gate === "approval_requirements"
  );

  // Job must remain in composed state
  const pJob = getPipelineJob(SAMPLE_JOB.job_id);
  assert.equal(pJob?.state, "composed");
});
