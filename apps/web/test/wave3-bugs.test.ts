/**
 * apps/web/test/wave3-bugs.test.ts
 *
 * Wave 3 Correctness & Consistency Verification:
 * - BUG-03: Standardized monorepo SQLite path resolution & non-swallowed prevent_events_delete 409
 * - BUG-04: Deterministic idempotency_key on compose_blocked retry dispatch
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import {
  EventsImmutableError,
  deleteEventsAsync,
  resolveDbPath,
  setTestDatabase,
  upsertJob,
  upsertPipelineJob,
} from "../lib/storage/pipeline-db.js";
import { DELETE as handleDeleteTimeline } from "../app/api/pipeline/timeline/route.js";
import { GatewayOrchestrator } from "../lib/orchestrator.js";
import { DiscoveryClient, OutreachClient, TailoringClient } from "../lib/clients/index.js";
import { DispatchResult, Job } from "@copilot/contracts";

test("BUG-03 Path Unification: relative SQLITE_DB_PATH resolves consistently to monorepo root", () => {
  const prevSqlite = process.env.SQLITE_DB_PATH;
  const prevDbUrl = process.env.DATABASE_URL;
  try {
    process.env.SQLITE_DB_PATH = "db/dev.db";
    delete process.env.DATABASE_URL;
    const resolved = resolveDbPath();
    assert.ok(resolved.endsWith(path.join("db", "dev.db")), `Expected repo-root db/dev.db, got ${resolved}`);
  } finally {
    if (prevSqlite === undefined) delete process.env.SQLITE_DB_PATH;
    else process.env.SQLITE_DB_PATH = prevSqlite;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
  }
});

test("BUG-03 Immutability: deleteEventsAsync surfaces EventsImmutableError and DELETE /api/pipeline/timeline returns 409", async () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE events (
      event_id TEXT PRIMARY KEY,
      ts TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      job_id TEXT,
      profile_id TEXT,
      service TEXT NOT NULL,
      type TEXT NOT NULL,
      ref TEXT,
      actor TEXT NOT NULL,
      payload TEXT DEFAULT '{}',
      error TEXT
    );
    CREATE TRIGGER prevent_events_delete BEFORE DELETE ON events
    BEGIN
      SELECT RAISE(ABORT, 'events table is append-only; DELETE is forbidden');
    END;
    INSERT INTO events (event_id, service, type, actor) VALUES ('evt_1', 'gateway', 'job.discovered', 'system');
  `);
  setTestDatabase(db);

  await assert.rejects(
    () => deleteEventsAsync(["evt_1"]),
    (err: unknown) => err instanceof EventsImmutableError && err.statusCode === 409
  );

  const req = new NextRequest("http://localhost:3000/api/pipeline/timeline?event_id=evt_1", {
    method: "DELETE",
  });
  const res = await handleDeleteTimeline(req);
  assert.equal(res.status, 409);
  const json = await res.json();
  assert.equal(json.error?.code, "events_immutable");
});

test("BUG-04 Deterministic Retry Key: compose_blocked retry dispatch uses deterministic draft_id key", async () => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE jobs (
      job_id TEXT PRIMARY KEY, search_id TEXT, title TEXT NOT NULL, company TEXT NOT NULL,
      location TEXT NOT NULL, description TEXT NOT NULL, description_html_removed BOOLEAN DEFAULT 1,
      salary TEXT DEFAULT 'Not specified', url TEXT NOT NULL, apply_url TEXT, posted_date TEXT,
      job_type TEXT DEFAULT 'unknown', tags TEXT DEFAULT '[]', source TEXT NOT NULL,
      also_found_on TEXT DEFAULT '[]', listing_contacts TEXT DEFAULT '[]', scraped_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE pipeline_jobs (
      job_id TEXT PRIMARY KEY, profile_id TEXT, state TEXT NOT NULL, run_id TEXT, draft_id TEXT,
      match_score INTEGER, last_error TEXT, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE outreach_drafts (
      draft_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, run_id TEXT NOT NULL, recipient_email TEXT NOT NULL,
      recipient_name TEXT, recipient_origin TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
      word_count INTEGER DEFAULT 0, generation_mode TEXT DEFAULT 'llm', fallback_used BOOLEAN DEFAULT 0,
      validation TEXT NOT NULL, guards TEXT, generation_count INTEGER DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE events (
      event_id TEXT PRIMARY KEY, ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP, job_id TEXT, profile_id TEXT,
      service TEXT NOT NULL, type TEXT NOT NULL, ref TEXT, actor TEXT NOT NULL, payload TEXT DEFAULT '{}', error TEXT
    );
  `);
  setTestDatabase(db);

  const job: Job = {
    job_id: "job_retry_1234",
    title: "Backend Engineer",
    company: "Acme",
    location: "Remote",
    description: "Python",
    description_html_removed: true,
    salary: "Competitive",
    url: "https://remoteok.com/jobs/1",
    job_type: "full-time",
    source: "remoteok",
    also_found_on: [],
    scraped_at: new Date().toISOString(),
    listing_contacts: [],
    tags: [],
  };
  upsertJob(job);
  upsertPipelineJob({ job_id: job.job_id, state: "compose_blocked", run_id: "run_1", draft_id: "drf_retry_1" });

  const capturedKeys: string[] = [];
  const mockOutreach = {
    dispatch: async (_draftId: string, req: { idempotency_key?: string }): Promise<DispatchResult> => {
      capturedKeys.push(req.idempotency_key || "");
      return {
        draft_id: "drf_retry_1",
        job_id: job.job_id,
        status: "dry_run",
        dry_run: true,
        timestamp: new Date().toISOString(),
      };
    },
  } as unknown as OutreachClient;

  const orchestrator = new GatewayOrchestrator({
    discovery: {} as DiscoveryClient,
    tailoring: {} as TailoringClient,
    outreach: mockOutreach,
  });

  await orchestrator.dispatchEmail(job.job_id, "send", {
    final_subject: "Subject",
    final_body: "Fixed body?",
    user_approved: true,
    user_action: "approve_click",
    dry_run: true,
  });

  assert.equal(capturedKeys.length, 1);
  assert.equal(capturedKeys[0], "drf_retry_1:dispatch");
});
