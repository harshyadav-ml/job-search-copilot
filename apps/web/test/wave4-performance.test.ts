/**
 * apps/web/test/wave4-performance.test.ts
 *
 * Wave 4 Performance & Caching Verification (PERF-01):
 * - Batched CSV export job metadata lookup (no N+1 getJobAsync calls)
 * - Batched buildInboxAsync job metadata lookup (no N+1 getJobAsync calls)
 * - GET /api/pipeline/jobs pagination (limit, offset, total, has_more) and persisted score reuse
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import {
  setTestDatabase,
  upsertJob,
  upsertPipelineJob,
  upsertCandidateProfileAsync,
  recordEvent,
} from "../lib/storage/pipeline-db.js";
import { GET as handleExportCsv } from "../app/api/pipeline/export.csv/route.js";
import { GET as handleListJobs } from "../app/api/pipeline/jobs/route.js";
import { buildInboxAsync } from "../lib/master-run.js";
import type { Job } from "@copilot/contracts";

function setupInMemoryDb(): Database.Database {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE candidate_profiles (
      profile_id TEXT PRIMARY KEY,
      candidate TEXT NOT NULL,
      resume_raw TEXT NOT NULL,
      resume_format TEXT DEFAULT 'text',
      resume_profile TEXT,
      target_roles TEXT DEFAULT '[]',
      target_locations TEXT DEFAULT '[]',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE searches (
      search_id TEXT PRIMARY KEY,
      query TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE jobs (
      job_id TEXT PRIMARY KEY,
      search_id TEXT,
      title TEXT NOT NULL,
      company TEXT NOT NULL,
      location TEXT NOT NULL,
      description TEXT NOT NULL,
      description_html_removed BOOLEAN DEFAULT 1,
      salary TEXT DEFAULT 'Not specified',
      url TEXT NOT NULL,
      apply_url TEXT,
      posted_date TEXT,
      job_type TEXT DEFAULT 'unknown',
      tags TEXT DEFAULT '[]',
      source TEXT NOT NULL,
      also_found_on TEXT DEFAULT '[]',
      listing_contacts TEXT DEFAULT '[]',
      scraped_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE pipeline_jobs (
      job_id TEXT PRIMARY KEY,
      profile_id TEXT,
      state TEXT NOT NULL,
      run_id TEXT,
      draft_id TEXT,
      match_score INTEGER,
      last_error TEXT,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE tailoring_runs (
      run_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      status TEXT NOT NULL,
      steps TEXT DEFAULT '{}',
      jd_profile TEXT,
      original_score TEXT,
      tailored_resume TEXT,
      tailored_score TEXT,
      gaps TEXT,
      artifacts TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE outreach_drafts (
      draft_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      recipient_email TEXT NOT NULL,
      recipient_name TEXT,
      recipient_origin TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      word_count INTEGER DEFAULT 0,
      generation_mode TEXT DEFAULT 'llm',
      fallback_used BOOLEAN DEFAULT 0,
      validation TEXT NOT NULL,
      guards TEXT,
      generation_count INTEGER DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE events (
      event_id TEXT PRIMARY KEY,
      ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      job_id TEXT,
      profile_id TEXT,
      service TEXT NOT NULL,
      type TEXT NOT NULL,
      ref TEXT,
      actor TEXT NOT NULL,
      payload TEXT DEFAULT '{}',
      error TEXT
    );
  `);
  setTestDatabase(db);
  return db;
}

function makeJob(id: string, title: string, company: string, url: string): Job {
  return {
    job_id: id,
    title,
    company,
    location: "Remote",
    description: "Build distributed backend systems with Python and PostgreSQL.",
    description_html_removed: true,
    salary: "Competitive",
    url,
    job_type: "full-time",
    source: "remoteok",
    also_found_on: [],
    scraped_at: new Date().toISOString(),
    listing_contacts: [],
    tags: ["python"],
  };
}

test("PERF-01 Batched Lookups: export.csv and buildInboxAsync batch job metadata queries (no N+1)", async () => {
  const db = setupInMemoryDb();

  const jobs = [
    makeJob("job_batch_1", "Backend Engineer", "AlphaCorp", "https://remoteok.com/jobs/1"),
    makeJob("job_batch_2", "ML Engineer", "BetaLabs", "https://remoteok.com/jobs/2"),
    makeJob("job_batch_3", "Systems Engineer", "GammaInc", "https://remoteok.com/jobs/3"),
    makeJob("job_batch_4", "Platform Engineer", "DeltaCo", "https://remoteok.com/jobs/4"),
  ];
  for (const j of jobs) {
    upsertJob(j);
    upsertPipelineJob({
      job_id: j.job_id,
      state: j.job_id === "job_batch_1" ? "tailored" : "composed",
      match_score: 82,
    });
    recordEvent({
      event_id: `evt_${j.job_id}`,
      ts: new Date().toISOString(),
      job_id: j.job_id,
      service: "outreach",
      type: "email.sent",
      actor: "system",
      ref: { draft_id: `drf_${j.job_id}` },
      payload: { recipient_email: "founder@example.com", subject: "Hi", status: "sent", word_count: 42 },
    });
  }

  // Spy on db.prepare SQL statements during export.csv & buildInboxAsync
  const preparedSqls: string[] = [];
  const origPrepare = db.prepare.bind(db);
  (db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
    preparedSqls.push(sql);
    return origPrepare(sql);
  };

  try {
    // 1. Verify export.csv executes 1 batched SELECT ... WHERE job_id IN (...) and zero per-row SELECT * FROM jobs WHERE job_id = ?
    const csvReq = new NextRequest("http://localhost:3000/api/pipeline/export.csv");
    const csvRes = await handleExportCsv(csvReq);
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes("AlphaCorp"));
    assert.ok(csvText.includes("DeltaCo"));

    const exportPerRowQueries = preparedSqls.filter((s) =>
      /SELECT\s+\*\s+FROM\s+jobs\s+WHERE\s+job_id\s*=/i.test(s)
    );
    const exportBatchedQueries = preparedSqls.filter((s) =>
      /FROM\s+jobs\s+WHERE\s+job_id\s+IN\s*\(/i.test(s)
    );
    assert.equal(exportPerRowQueries.length, 0, "export.csv must not perform per-row job SELECTs");
    assert.equal(exportBatchedQueries.length, 1, "export.csv must batch job metadata into a single query");

    // 2. Verify buildInboxAsync executes 1 batched SELECT ... WHERE job_id IN (...) and preserves URL
    preparedSqls.length = 0;
    const inbox = await buildInboxAsync();
    assert.equal(inbox.length, 4);
    assert.equal(inbox.find((i) => i.job_id === "job_batch_2")?.url, "https://remoteok.com/jobs/2");
    assert.equal(inbox.find((i) => i.job_id === "job_batch_3")?.company, "GammaInc");

    const inboxPerRowQueries = preparedSqls.filter((s) =>
      /SELECT\s+\*\s+FROM\s+jobs\s+WHERE\s+job_id\s*=/i.test(s)
    );
    const inboxBatchedQueries = preparedSqls.filter((s) =>
      /FROM\s+jobs\s+WHERE\s+job_id\s+IN\s*\(/i.test(s)
    );
    assert.equal(inboxPerRowQueries.length, 0, "buildInboxAsync must not perform per-row job SELECTs");
    assert.equal(inboxBatchedQueries.length, 1, "buildInboxAsync must batch job metadata into a single query");
  } finally {
    (db as unknown as { prepare: typeof db.prepare }).prepare = origPrepare;
  }
});

test("PERF-01 Jobs Pagination & Persisted Score Reuse: GET /api/pipeline/jobs paginates and keeps persisted match_score", async () => {
  setupInMemoryDb();

  await upsertCandidateProfileAsync({
    profile_id: "prof_default",
    candidate: { name: "Jane Doe", email: "jane@example.com" },
    resume_raw:
      "Jane Doe — Software Engineer skilled in Python, TypeScript, React, PostgreSQL, Docker, and FastAPI systems.",
    target_roles: ["Backend Engineer"],
  });

  // Deliberately give persisted scores that would differ from heuristic computation if recomputed
  upsertJob(makeJob("job_pg_1", "Pastry Chef", "Bakery", "https://remoteok.com/jobs/10"));
  upsertPipelineJob({ job_id: "job_pg_1", state: "discovered", match_score: 91 });

  upsertJob(makeJob("job_pg_2", "Barista", "Cafe", "https://remoteok.com/jobs/11"));
  upsertPipelineJob({ job_id: "job_pg_2", state: "discovered", match_score: 77 });

  upsertJob(makeJob("job_pg_3", "Florist", "Garden", "https://remoteok.com/jobs/12"));
  upsertPipelineJob({ job_id: "job_pg_3", state: "discovered", match_score: 64 });

  // Page 1: limit=2, offset=0 -> highest scores first (91, 77)
  const page1Req = new NextRequest("http://localhost:3000/api/pipeline/jobs?limit=2&offset=0");
  const page1Res = await handleListJobs(page1Req);
  assert.equal(page1Res.status, 200);
  const page1 = await page1Res.json();

  assert.equal(page1.total, 3);
  assert.equal(page1.limit, 2);
  assert.equal(page1.offset, 0);
  assert.equal(page1.count, 2);
  assert.equal(page1.has_more, true);
  assert.equal(page1.jobs[0].job_id, "job_pg_1");
  assert.equal(page1.jobs[0].match_score, 91, "Persisted match_score must be reused without recomputation");
  assert.equal(page1.jobs[1].job_id, "job_pg_2");
  assert.equal(page1.jobs[1].match_score, 77);

  // Page 2: limit=2, offset=2 -> last item (64), has_more=false
  const page2Req = new NextRequest("http://localhost:3000/api/pipeline/jobs?limit=2&offset=2");
  const page2Res = await handleListJobs(page2Req);
  assert.equal(page2Res.status, 200);
  const page2 = await page2Res.json();

  assert.equal(page2.total, 3);
  assert.equal(page2.count, 1);
  assert.equal(page2.has_more, false);
  assert.equal(page2.jobs[0].job_id, "job_pg_3");
  assert.equal(page2.jobs[0].match_score, 64);
});

test("Batch B: GET /api/pipeline/jobs preserves top_matches/top_gaps on refresh and supports search_id filtering", async () => {
  setupInMemoryDb();

  await upsertCandidateProfileAsync({
    profile_id: "prof_default",
    candidate: { name: "Jane Doe", email: "jane@example.com" },
    resume_raw:
      "Jane Doe — Backend Engineer skilled in Python, TypeScript, FastAPI, PostgreSQL, Docker, and React.",
    target_roles: ["Backend Engineer"],
  });

  upsertJob({
    ...makeJob("job_hist_1", "Older Role", "HistCo", "https://remoteok.com/jobs/20"),
    search_id: "search_hist",
    description: "Legacy system",
  });
  upsertPipelineJob({ job_id: "job_hist_1", state: "discovered", match_score: 95 });

  upsertJob({
    ...makeJob("job_live_1", "Backend Engineer", "LiveCo", "https://remoteok.com/jobs/21"),
    search_id: "search_live_1",
    description: "Build Python and FastAPI microservices on PostgreSQL with Kubernetes.",
    tags: ["Python", "FastAPI", "PostgreSQL", "Kubernetes"],
  });
  // Persisted score already present (simulates page refresh)
  upsertPipelineJob({ job_id: "job_live_1", state: "discovered", match_score: 84 });

  const searchReq = new NextRequest(
    "http://localhost:3000/api/pipeline/jobs?search_id=search_live_1&limit=500"
  );
  const searchRes = await handleListJobs(searchReq);
  assert.equal(searchRes.status, 200);
  const data = await searchRes.json();

  assert.equal(data.total, 1);
  assert.equal(data.jobs.length, 1);
  assert.equal(data.jobs[0].job_id, "job_live_1");
  assert.equal(data.jobs[0].match_score, 84, "Must preserve persisted match_score");
  assert.ok(
    Array.isArray(data.jobs[0].top_matches) && data.jobs[0].top_matches.length > 0,
    "Must still populate top_matches badges on refresh"
  );
  assert.ok(
    Array.isArray(data.jobs[0].top_gaps) && data.jobs[0].top_gaps.includes("Kubernetes"),
    "Must still populate top_gaps badges on refresh"
  );
});
