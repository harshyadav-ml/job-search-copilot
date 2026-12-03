/**
 * apps/web/test/phase7.test.ts
 *
 * Acceptance Test Suite for Phase 7: Master Workflow Runner.
 * Implements Step 7.5 of Implementation Plan:
 * 1. Produces an inbox of N tailored jobs awaiting human review.
 * 2. Never sets user_approved and never dispatches emails.
 * 3. Enforces threshold filtering and max_auto_tailor cap.
 * 4. Idempotency: rerunning does not duplicate jobs or re-tailor existing runs.
 * 5. Bounded concurrency pool respects rate limits.
 * 6. High-failure abort rule (>50% failures emits pipeline.run_aborted).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  masterRun,
  buildInbox,
  runWithConcurrency,
  getDailyTailoredCount,
} from "../lib/master-run.js";
import {
  setTestDatabase,
  getPipelineJob,
  listPipelineJobs,
  getEvents,
} from "../lib/storage/pipeline-db.js";
import { DiscoveryClient, TailoringClient, OutreachClient } from "../lib/clients/index.js";
import { Job } from "@copilot/contracts";

function setupFreshDb() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      job_id TEXT PRIMARY KEY, search_id TEXT, title TEXT NOT NULL, company TEXT NOT NULL,
      location TEXT NOT NULL, description TEXT NOT NULL, description_html_removed BOOLEAN DEFAULT 1,
      salary TEXT DEFAULT 'Not specified', url TEXT NOT NULL, apply_url TEXT, posted_date TEXT,
      job_type TEXT DEFAULT 'unknown', tags TEXT DEFAULT '[]', source TEXT NOT NULL,
      also_found_on TEXT DEFAULT '[]', listing_contacts TEXT DEFAULT '[]', scraped_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS pipeline_jobs (
      job_id TEXT PRIMARY KEY, profile_id TEXT, state TEXT NOT NULL, run_id TEXT, draft_id TEXT,
      match_score INTEGER, last_error TEXT, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS tailoring_runs (
      run_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, profile_id TEXT NOT NULL, status TEXT NOT NULL,
      steps TEXT, jd_profile TEXT, original_score TEXT, tailored_resume TEXT, tailored_score TEXT,
      gaps TEXT DEFAULT '[]', artifacts TEXT DEFAULT '{}', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS evidence_ledgers (
      run_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, ledger TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS outreach_drafts (
      draft_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, run_id TEXT NOT NULL, recipient_email TEXT NOT NULL,
      recipient_name TEXT, recipient_origin TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
      word_count INTEGER DEFAULT 0, generation_mode TEXT DEFAULT 'llm', fallback_used BOOLEAN DEFAULT 0,
      validation TEXT NOT NULL, guards TEXT, generation_count INTEGER DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS events (
      event_id TEXT PRIMARY KEY, ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP, job_id TEXT, profile_id TEXT,
      service TEXT NOT NULL, type TEXT NOT NULL, ref TEXT, actor TEXT NOT NULL, payload TEXT DEFAULT '{}', error TEXT
    );
  `);
  setTestDatabase(db);
  return db;
}

const JOBS_FIXTURE: Job[] = [
  {
    job_id: "job_0000000000000001",
    title: "Senior ML Engineer",
    company: "AlphaAI",
    location: "Bangalore",
    description: "Deep learning and Python role.",
    description_html_removed: true,
    salary: "₹25L",
    url: "https://example.com/job1",
    job_type: "full-time",
    source: "naukri",
    also_found_on: [],
    scraped_at: new Date().toISOString(),
    listing_contacts: [],
    tags: ["python", "ml"],
  },
  {
    job_id: "job_0000000000000002",
    title: "NLP Specialist",
    company: "BetaTech",
    location: "Remote",
    description: "NLP and Transformers role.",
    description_html_removed: true,
    salary: "₹20L",
    url: "https://example.com/job2",
    job_type: "full-time",
    source: "remoteok",
    also_found_on: [],
    scraped_at: new Date().toISOString(),
    listing_contacts: [],
    tags: ["nlp", "transformers"],
  },
  {
    job_id: "job_0000000000000003",
    title: "Java Architect",
    company: "GammaLegacy",
    location: "Bangalore",
    description: "Enterprise Java and Spring role.",
    description_html_removed: true,
    salary: "₹15L",
    url: "https://example.com/job3",
    job_type: "full-time",
    source: "naukri",
    also_found_on: [],
    scraped_at: new Date().toISOString(),
    listing_contacts: [],
    tags: ["java", "spring"],
  },
];

test("Master Workflow: Automated discovery -> match -> selection -> tailoring produces inbox", async () => {
  setupFreshDb();

  const fakeDiscovery = new DiscoveryClient();
  fakeDiscovery.search = async () => ({
    search_id: "srch_auto_01",
    status: "queued",
    parsed_query: { role: "ML", role_aliases: [], location: "Bangalore", urls: {} },
  });
  fakeDiscovery.getSearch = async () => ({
    search_id: "srch_auto_01",
    status: "completed",
    source_status: { naukri: { status: "ok", count: 2 }, remoteok: { status: "ok", count: 1 } },
    jobs: JOBS_FIXTURE,
    attribution: [],
  });

  const fakeTailoring = new TailoringClient();
  fakeTailoring.match = async (_profId, jobs) => ({
    schema_version: "1.0",
    results: [
      { job_id: "job_0000000000000001", match_score: 85, score_range: [75, 95], top_matches: ["Python"], top_gaps: [], explanation: "Great" },
      { job_id: "job_0000000000000002", match_score: 72, score_range: [62, 82], top_matches: ["NLP"], top_gaps: [], explanation: "Good" },
      { job_id: "job_0000000000000003", match_score: 40, score_range: [30, 50], top_matches: [], top_gaps: ["Java"], explanation: "Mismatch" },
    ],
    failed: [],
  });

  fakeTailoring.createTailorRun = async (req) => ({
    task_id: `task_${req.job.job_id}`,
    run_id: `run_${req.job.job_id}`,
    status: "running",
  });

  fakeTailoring.getTailorRun = async (runId) =>
    ({
      run_id: runId,
      job_id: runId.replace("run_", ""),
      profile_id: "prof_alex",
      status: "success",
      steps: { rewrite_bullets: "ok" },
      artifacts: { tailored_pdf_url: "/files/tailored.pdf" },
    } as any);

  const result = await masterRun("prof_alex", "machine learning", { threshold: 65, maxAutoTailor: 2 }, {
    discovery: fakeDiscovery,
    tailoring: fakeTailoring,
  });

  assert.equal(result.total_discovered, 3);
  assert.equal(result.total_scored, 3);
  assert.equal(result.selected_count, 2, "Only jobs with score >= 65 should be selected");
  assert.equal(result.tailored_count, 2);
  assert.equal(result.inbox.length, 2);

  for (const item of result.inbox) {
    assert.equal(item.state, "tailored");
    assert.equal(item.reason, "needs_resume_review");
  }
});

test("Master Workflow Safety: Never calls dispatch or approves emails", async () => {
  // Static analysis of master-run.ts: confirm no dispatch calls or user_approved
  const masterRunPath = fs.existsSync(path.resolve(process.cwd(), "lib/master-run.ts"))
    ? path.resolve(process.cwd(), "lib/master-run.ts")
    : path.resolve(process.cwd(), "apps/web/lib/master-run.ts");
  const masterRunCode = fs.readFileSync(masterRunPath, "utf-8");

  assert.ok(!masterRunCode.includes("dispatchEmail"), "master-run.ts must never call dispatchEmail");
  assert.ok(!masterRunCode.includes("user_approved: true"), "master-run.ts must never set user_approved");
  assert.ok(!masterRunCode.includes("approve_click"), "master-run.ts must never simulate approve_click");
});

test("Master Workflow Idempotency: Repeating search does not duplicate or re-tailor existing jobs", async () => {
  setupFreshDb();

  const fakeDiscovery = new DiscoveryClient();
  fakeDiscovery.search = async () => ({ search_id: "srch_idem_1", status: "queued", parsed_query: { role: "ML", role_aliases: [], location: "Bangalore", urls: {} } });
  fakeDiscovery.getSearch = async () => ({
    search_id: "srch_idem_1",
    status: "completed",
    source_status: { naukri: { status: "ok", count: 1 } },
    jobs: [JOBS_FIXTURE[0]],
    attribution: [],
  });

  let tailorCalls = 0;
  const fakeTailoring = new TailoringClient();
  fakeTailoring.match = async (_profId, jobs) => ({
    schema_version: "1.0",
    results: [{ job_id: jobs[0].job_id, match_score: 90, score_range: [80, 100], top_matches: ["Python"], top_gaps: [], explanation: "Match" }],
    failed: [],
  });
  fakeTailoring.createTailorRun = async (req) => {
    tailorCalls++;
    return { task_id: "task_1", run_id: "run_1", status: "running" };
  };
  fakeTailoring.getTailorRun = async (runId) =>
    ({
      run_id: runId,
      job_id: JOBS_FIXTURE[0].job_id,
      status: "success",
      steps: { rewrite_bullets: "ok" },
    } as any);

  // Run 1: first discovery and tailoring
  const run1 = await masterRun("prof_alex", "ml", { threshold: 65, maxAutoTailor: 1 }, {
    discovery: fakeDiscovery,
    tailoring: fakeTailoring,
  });
  assert.equal(run1.tailored_count, 1);
  assert.equal(tailorCalls, 1);

  // Run 2: repeat same query
  const run2 = await masterRun("prof_alex", "ml", { threshold: 65, maxAutoTailor: 1 }, {
    discovery: fakeDiscovery,
    tailoring: fakeTailoring,
  });
  // Since job_0000000000000001 is already in 'tailored', it must not be re-tailored
  assert.equal(run2.tailored_count, 0, "Already tailored job must not be re-tailored");
  assert.equal(tailorCalls, 1, "Tailoring service must not be invoked again");
});

test("Master Workflow Rate & Concurrency: runWithConcurrency strictly bounds concurrent workers", async () => {
  let activeWorkers = 0;
  let maxObservedWorkers = 0;

  const items = [1, 2, 3, 4, 5, 6];
  const concurrencyCap = 2;

  await runWithConcurrency(items, concurrencyCap, async (item) => {
    activeWorkers++;
    maxObservedWorkers = Math.max(maxObservedWorkers, activeWorkers);
    await new Promise((resolve) => setTimeout(resolve, 20));
    activeWorkers--;
    return item * 2;
  });

  assert.equal(maxObservedWorkers <= concurrencyCap, true, `Max concurrent workers (${maxObservedWorkers}) must not exceed ${concurrencyCap}`);
});

test("Master Workflow Abort: High failure rate (>50%) aborts run and records pipeline.run_aborted event", async () => {
  setupFreshDb();

  const fakeDiscovery = new DiscoveryClient();
  fakeDiscovery.search = async () => ({ search_id: "srch_abort_01", status: "queued", parsed_query: { role: "ML", role_aliases: [], location: "Bangalore", urls: {} } });
  fakeDiscovery.getSearch = async () => ({
    search_id: "srch_abort_01",
    status: "completed",
    source_status: {},
    jobs: [JOBS_FIXTURE[0], JOBS_FIXTURE[1]],
    attribution: [],
  });

  const fakeTailoring = new TailoringClient();
  fakeTailoring.match = async () => ({
    schema_version: "1.0",
    results: [
      { job_id: JOBS_FIXTURE[0].job_id, match_score: 85, score_range: [75, 95], top_matches: [], top_gaps: [], explanation: "" },
      { job_id: JOBS_FIXTURE[1].job_id, match_score: 80, score_range: [70, 90], top_matches: [], top_gaps: [], explanation: "" },
    ],
    failed: [],
  });

  // Tailoring fails on both jobs
  fakeTailoring.createTailorRun = async () => {
    throw new Error("Groq API quota exhausted");
  };

  const result = await masterRun("prof_alex", "ml", { threshold: 65, maxAutoTailor: 2 }, {
    discovery: fakeDiscovery,
    tailoring: fakeTailoring,
  });

  assert.equal(result.aborted, true, "Run must be marked as aborted");
  assert.equal(result.failed_count, 2);

  // Check audit event
  const events = getEvents();
  const abortEvent = events.find((e) => e.type === "pipeline.run_aborted");
  assert.ok(abortEvent, "pipeline.run_aborted event must be logged");
  assert.equal((abortEvent.payload as any).reason, "high_tailoring_failure_rate");
});
