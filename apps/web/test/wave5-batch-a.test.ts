/**
 * apps/web/test/wave5-batch-a.test.ts
 *
 * Batch A Backend & Session Cookie Verification:
 * - #5: Session cookie `Secure` flag dynamically matches HTTP vs HTTPS / x-forwarded-proto
 * - #3: Failed / skipped dispatch never traps a 'composed' job in 'approved', and 'drafted' allows 'draft' re-save
 * - #9: Tailor route maps IllegalTransitionError to HTTP 409
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { POST as handleSessionPost } from "../app/api/auth/session/route.js";
import { POST as handleTailorPost } from "../app/api/pipeline/jobs/[id]/tailor/route.js";
import {
  setTestDatabase,
  upsertJob,
  upsertPipelineJob,
  getPipelineJobAsync,
} from "../lib/storage/pipeline-db.js";
import {
  GatewayOrchestrator,
  IllegalTransitionError,
} from "../lib/orchestrator.js";
import type { DiscoveryClient, TailoringClient, OutreachClient } from "../lib/clients/index.js";
import type { DispatchResult, Job } from "@copilot/contracts";

function setupDb(): Database.Database {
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
  return db;
}

function makeJob(id: string): Job {
  return {
    job_id: id,
    title: "Backend Engineer",
    company: "Acme",
    location: "Remote",
    description: "Python and PostgreSQL experience.",
    description_html_removed: true,
    salary: "Competitive",
    url: "https://remoteok.com/jobs/1",
    job_type: "full-time",
    source: "remoteok",
    also_found_on: [],
    scraped_at: new Date().toISOString(),
    listing_contacts: [],
    tags: ["python"],
  };
}

test("#5 Session Cookie Secure Flag: omits Secure over plain HTTP in production and sets Secure over HTTPS", async () => {
  const mutableEnv = process.env as Record<string, string | undefined>;
  const origNodeEnv = mutableEnv.NODE_ENV;
  const origAccessKey = mutableEnv.APP_ACCESS_KEY;

  mutableEnv.NODE_ENV = "production";
  mutableEnv.APP_ACCESS_KEY = "batch-a-test-access-key";

  try {
    // 1. Plain HTTP local Docker production request -> no Secure attribute
    const httpReq = new NextRequest("http://localhost:3000/api/auth/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ access_key: "batch-a-test-access-key" }),
    });
    const httpRes = await handleSessionPost(httpReq);
    assert.equal(httpRes.status, 200);
    const httpCookie = httpRes.headers.get("set-cookie") || "";
    assert.match(httpCookie, /copilot_session=/);
    assert.match(httpCookie, /HttpOnly/i);
    assert.ok(!/;\s*Secure\b/i.test(httpCookie), "HTTP request must not mark cookie Secure");

    // 2. HTTPS forwarded proto (Caddy / Vercel) -> Secure attribute present
    const httpsReq = new NextRequest("http://localhost:3000/api/auth/session", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ access_key: "batch-a-test-access-key" }),
    });
    const httpsRes = await handleSessionPost(httpsReq);
    assert.equal(httpsRes.status, 200);
    const httpsCookie = httpsRes.headers.get("set-cookie") || "";
    assert.match(httpsCookie, /;\s*Secure\b/i);
  } finally {
    mutableEnv.NODE_ENV = origNodeEnv;
    mutableEnv.APP_ACCESS_KEY = origAccessKey;
  }
});

test("#3 Outreach Transitions: dispatch failure does not trap job in approved and drafted allows re-saving draft", async () => {
  setupDb();
  upsertJob(makeJob("job_dispatch_safe"));
  upsertPipelineJob({
    job_id: "job_dispatch_safe",
    state: "composed",
    run_id: "run_1",
    draft_id: "drf_safe_1",
  });

  let callNum = 0;
  const mockOutreach = {
    dispatch: async (_draftId: string, req: { action: string; dry_run?: boolean }): Promise<DispatchResult> => {
      callNum++;
      if (callNum === 1) {
        return {
          draft_id: "drf_safe_1",
          job_id: "job_dispatch_safe",
          status: "skipped_limit",
          dry_run: Boolean(req.dry_run),
          timestamp: new Date().toISOString(),
        };
      }
      if (callNum === 2) {
        return {
          draft_id: "drf_safe_1",
          job_id: "job_dispatch_safe",
          status: "dry_run",
          dry_run: true,
          timestamp: new Date().toISOString(),
        };
      }
      if (callNum === 3) {
        return {
          draft_id: "drf_safe_1",
          job_id: "job_dispatch_safe",
          status: "drafted",
          dry_run: false,
          timestamp: new Date().toISOString(),
        };
      }
      return {
        draft_id: "drf_safe_1",
        job_id: "job_dispatch_safe",
        status: "sent",
        dry_run: false,
        timestamp: new Date().toISOString(),
      };
    },
  } as unknown as OutreachClient;

  const orchestrator = new GatewayOrchestrator({
    discovery: {} as DiscoveryClient,
    tailoring: {} as TailoringClient,
    outreach: mockOutreach,
  });

  // 1. Missing approve_click fails BEFORE calling dispatch
  await assert.rejects(
    orchestrator.dispatchEmail("job_dispatch_safe", "send", {
      final_subject: "Subject",
      final_body: "Body?",
      user_approved: true,
      user_action: "automated",
      dry_run: false,
    })
  );
  assert.equal(callNum, 0);

  // 2. skipped_limit does NOT trap job in 'approved' — state remains 'composed'
  const skipRes = (await orchestrator.dispatchEmail("job_dispatch_safe", "send", {
    final_subject: "Subject",
    final_body: "Body?",
    user_approved: true,
    user_action: "approve_click",
    dry_run: false,
  })) as DispatchResult;
  assert.equal(skipRes.status, "skipped_limit");
  assert.equal((await getPipelineJobAsync("job_dispatch_safe"))?.state, "composed");

  // 3. Dry-run draft succeeds -> transitions composed -> approved -> drafted
  const dryRes = (await orchestrator.dispatchEmail("job_dispatch_safe", "draft", {
    final_subject: "Subject",
    final_body: "Body?",
    user_approved: true,
    user_action: "approve_click",
    dry_run: true,
  })) as DispatchResult;
  assert.equal(dryRes.status, "dry_run");
  assert.equal((await getPipelineJobAsync("job_dispatch_safe"))?.state, "drafted");

  // 4. Saving live Gmail draft from already-'drafted' state works without IllegalTransitionError
  const draftRes = (await orchestrator.dispatchEmail("job_dispatch_safe", "draft", {
    final_subject: "Subject",
    final_body: "Body?",
    user_approved: true,
    user_action: "approve_click",
    dry_run: false,
  })) as DispatchResult;
  assert.equal(draftRes.status, "drafted");
  assert.equal((await getPipelineJobAsync("job_dispatch_safe"))?.state, "drafted");

  // 5. Promoting 'drafted' -> 'sent'
  const sendRes = (await orchestrator.dispatchEmail("job_dispatch_safe", "send", {
    final_subject: "Subject",
    final_body: "Body?",
    user_approved: true,
    user_action: "approve_click",
    dry_run: false,
  })) as DispatchResult;
  assert.equal(sendRes.status, "sent");
  assert.equal((await getPipelineJobAsync("job_dispatch_safe"))?.state, "sent");
  assert.ok(!(sendRes instanceof IllegalTransitionError));
});

test("#9 Tailor API Route Status: returns HTTP 409 when transitioning from already-sent state", async () => {
  setupDb();
  upsertJob(makeJob("job_already_sent"));
  upsertPipelineJob({
    job_id: "job_already_sent",
    state: "sent",
    run_id: "run_done",
  });

  const req = new NextRequest("http://localhost:3000/api/pipeline/jobs/job_already_sent/tailor", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ profile_id: "prof_default" }),
  });

  const res = await handleTailorPost(req, { params: { id: "job_already_sent" } });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.error?.code, "invalid_state");
});
