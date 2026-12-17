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
import { GET as handleJobDetailGet } from "../app/api/pipeline/jobs/[id]/route.js";
import { GET as handleStatusGet } from "../app/api/pipeline/status/route.js";
import {
  setTestDatabase,
  upsertJob,
  upsertPipelineJob,
  getPipelineJobAsync,
  resetStaleTailoringOnResumeChangeAsync,
} from "../lib/storage/pipeline-db.js";
import {
  GatewayOrchestrator,
  IllegalTransitionError,
} from "../lib/orchestrator.js";
import { BaseServiceClient, ServiceClientError } from "../lib/clients/base.js";
import { computeJobMatch } from "../lib/matching.js";
import { jsonServiceError } from "../lib/api-response.js";
import type { DiscoveryClient, TailoringClient, OutreachClient } from "../lib/clients/index.js";
import { DispatchResultSchema, SearchResultSchema, TailoringRunSchema, type DispatchResult, type Job } from "@copilot/contracts";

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

test("DispatchResultSchema accepts null sender_alignment and BaseServiceClient maps ZodError to 502", async () => {
  const parsed = DispatchResultSchema.parse({
    draft_id: "drf_null_align_1",
    job_id: "job_1e22d7794304516d",
    status: "skipped_duplicate",
    provider: null,
    provider_message_id: null,
    provider_draft_id: null,
    dry_run: false,
    sender_alignment: null,
    error: null,
    timestamp: "2026-12-11T17:13:00Z",
  });
  assert.equal(parsed.sender_alignment, null);

  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ unexpected: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;

    const client = new BaseServiceClient({ baseUrl: "http://127.0.0.1:8003", maxRetries: 0 });
    await assert.rejects(
      () => client.request("/v1/emails/drf_1/dispatch", { method: "POST" }, DispatchResultSchema),
      (err: unknown) =>
        err instanceof ServiceClientError &&
        err.code === "contract_validation_error" &&
        err.statusCode === 502
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Resume upload invalidates stale un-sent tailored runs while preserving sent/drafted jobs", async () => {
  const db = setupDb();
  setTestDatabase(db);

  upsertPipelineJob({ job_id: "job_tailored_old", state: "tailored", run_id: "run_old_1", match_score: 70 });
  upsertPipelineJob({ job_id: "job_reviewed_old", state: "review_complete", run_id: "run_old_2", match_score: 75 });
  upsertPipelineJob({ job_id: "job_sent_keep", state: "sent", run_id: "run_old_3", match_score: 90 });

  await resetStaleTailoringOnResumeChangeAsync();

  const j1 = await getPipelineJobAsync("job_tailored_old");
  const j2 = await getPipelineJobAsync("job_reviewed_old");
  const j3 = await getPipelineJobAsync("job_sent_keep");

  assert.equal(j1?.state, "matched");
  assert.equal(j1?.run_id, null);
  assert.equal(j1?.match_score, null);
  assert.equal(j2?.state, "matched");
  assert.equal(j2?.run_id, null);
  assert.equal(j3?.state, "sent");
  assert.equal(j3?.run_id, "run_old_3");
  assert.equal(j3?.match_score, 90);
});

test("ensureFullJobDescription enriches truncated Naukri listings and updates DB", async () => {
  setupDb();
  const shortNaukriJob: Job = {
    job_id: "job_naukri_enrich_1",
    title: "Data Analyst",
    company: "Thyrocare",
    location: "Bengaluru",
    description: "1 to 3 years of work experience in the relevant field...",
    description_html_removed: true,
    salary: "Competitive",
    url: "https://www.naukri.com/job-listings-data-analyst-thyrocare-bengaluru-100926013955",
    job_type: "full-time",
    source: "naukri",
    also_found_on: [],
    scraped_at: new Date().toISOString(),
    listing_contacts: [],
    tags: ["sql"],
  };
  upsertJob(shortNaukriJob);

  const fullText =
    "Responsibilities:\n- Own SQL extraction, data cleaning, and reporting pipelines for business stakeholders.\n- Build automated dashboards in Tableau/Power BI and partner with data engineering.\nWhat are we looking for?\n- Strong SQL, Python, Excel, and analytics experience across consumer datasets.\nKey Skills: SQL, Python, Power BI, Machine Learning";

  let enrichCalls = 0;
  const orchestrator = new GatewayOrchestrator({
    discovery: {
      enrichJob: async (id: string) => {
        enrichCalls++;
        assert.equal(id, "job_naukri_enrich_1");
        return {
          job_id: id,
          enriched: true,
          description: fullText,
          tags: ["sql", "power bi", "machine learning"],
        };
      },
    } as unknown as DiscoveryClient,
  });

  const enriched = await orchestrator.ensureFullJobDescription(shortNaukriJob);
  assert.equal(enrichCalls, 1);
  assert.equal(enriched.description, fullText);
  assert.ok(enriched.tags.includes("power bi"));

  // Second call on already-long JD without truncation stub must skip enrichment
  const second = await orchestrator.ensureFullJobDescription(enriched);
  assert.equal(enrichCalls, 1);
  assert.equal(second.description, fullText);
});

test("SearchResultSchema preserves progress_text and error, and computeJobMatch avoids short substring false positives", () => {
  const sr = SearchResultSchema.parse({
    search_id: "srch_progress_1",
    status: "running",
    source_status: { remoteok: { status: "ok", count: 5 } },
    jobs: [],
    progress_text: "remoteok: 5 found · naukri: scraping...",
    error: null,
  });
  assert.equal(sr.progress_text, "remoteok: 5 found · naukri: scraping...");
  assert.equal(sr.error, null);

  const match = computeJobMatch(
    {
      title: "Backend Engineer",
      description: "Looking for Java, Go, and ML experience.",
      tags: ["java", "go", "ml"],
    },
    {
      skills: ["JavaScript", "Django", "HTML"],
      resume_raw: "Built web pages with HTML, JavaScript, and Django.",
    }
  );
  assert.ok(!match.top_matches.includes("Java"), "JavaScript must not match Java");
  assert.ok(!match.top_matches.includes("Go"), "Django must not match Go");
  assert.ok(!match.top_matches.includes("ML"), "HTML must not match ML");
});

test("Contracts accept nullable optional Pydantic fields and format ZodErrors concisely", async () => {
  const srNull = SearchResultSchema.parse({
    search_id: "srch_null_progress_1",
    status: "completed",
    source_status: { remoteok: { status: "ok", count: 2 } },
    jobs: [
      {
        job_id: "job_1e22d7794304516d",
        search_id: null,
        title: "Python Developer",
        company: "Acme",
        location: "Bengaluru",
        description: "Build Python backend services.",
        url: "https://remoteok.com/job/123",
        source: "remoteok",
        scraped_at: "2026-12-11T12:00:00Z",
      },
    ],
    progress_text: null,
    error: null,
  });
  assert.equal(srNull.progress_text, null);
  assert.equal(srNull.jobs[0].search_id, null);

  const trNull = TailoringRunSchema.parse({
    run_id: "run_1234567890",
    job_id: "job_1e22d7794304516d",
    profile_id: "prof_12345678",
    status: "queued",
    steps: null,
    jdProfile: null,
    originalScore: null,
    tailoredResume: null,
    tailoredScore: null,
  });
  assert.equal(trNull.steps, null);

  const fakeClient = new BaseServiceClient({
    baseUrl: "http://127.0.0.1:8001",
    serviceToken: "test-token",
    maxRetries: 0,
  });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ wrong: "shape" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;

  try {
    await assert.rejects(
      () => fakeClient.request("/v1/searches/srch_1", {}, SearchResultSchema),
      (err: unknown) => {
        if (!(err instanceof ServiceClientError)) return false;
        assert.equal(err.code, "contract_validation_error");
        assert.equal(err.statusCode, 502);
        assert.ok(!err.message.trim().startsWith("["), "must not expose raw Zod JSON array");
        assert.ok(err.message.includes("Unexpected service response"));

        const res = jsonServiceError(err, "not_found", "Fallback", 404);
        assert.equal(res.status, 502);
        return true;
      }
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("extractTextFromPdfBuffer preserves nested parentheses in Tj/TJ operators and strict stream boundaries", async () => {
  const { extractTextFromPdfBuffer } = await import("../lib/pdf-extract.js");
  const fakePdf = [
    "%PDF-1.4",
    "1 0 obj",
    "<< /Type /Metadata /Note (upstream data) >>",
    "stream",
    "BT",
    "/F1 11 Tf",
    "1 0 0 1 72 720 Tm",
    "(Model (v2) Classifier) Tj",
    "0 -16 Td",
    "[(Accuracy ) -40 (91.3% (validated))] TJ",
    "ET",
    "endstream",
    "endobj",
    "%%EOF",
  ].join("\n");

  const extracted = extractTextFromPdfBuffer(Buffer.from(fakePdf, "latin1"));
  assert.ok(extracted.includes("Model (v2) Classifier"), `Got: ${extracted}`);
  assert.ok(extracted.includes("Accuracy") && extracted.includes("91.3% (validated)"), `Got: ${extracted}`);
});

test("isPostgresConfigured trips circuit-breaker cooldown after TLS/connectivity error", async () => {
  const { isPostgresConfigured, isPgCooldownActive, tripPgCooldown, resetPgCooldown } = await import("../lib/storage/pipeline-db.js");
  const prevDbUrl = process.env.DATABASE_URL;
  try {
    resetPgCooldown();
    process.env.DATABASE_URL = "postgresql://user:pass@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres";
    assert.equal(isPgCooldownActive(), false);
    tripPgCooldown(new Error("self-signed certificate in certificate chain"));
    assert.equal(isPgCooldownActive(), true);
    assert.equal(isPostgresConfigured(), false);
  } finally {
    resetPgCooldown();
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
  }
});

test("GET /api/pipeline/jobs/[id] and checkTailorProgress ignore transient poll errors and heal stale tailor_failed with completed run", async () => {
  const db = setupDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS tailoring_runs (
      run_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      status TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      steps TEXT,
      jd_profile TEXT,
      original_score TEXT,
      tailored_resume TEXT,
      tailored_score TEXT,
      gaps TEXT,
      artifacts TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  setTestDatabase(db);

  upsertJob({
    job_id: "job_race_recovery_1",
    title: "Software Engineer",
    company: "Brevan Howard",
    location: "Bengaluru",
    description: "Build low-latency Python and SQL services for financial analytics.",
    description_html_removed: true,
    salary: "Not specified",
    url: "https://example.com/job/race-recovery",
    job_type: "full-time",
    source: "naukri",
    also_found_on: [],
    scraped_at: new Date().toISOString(),
    listing_contacts: [],
    tags: ["python", "sql"],
  });

  // 1. Transient 502 during checkTailorProgress keeps state as 'tailoring'
  upsertPipelineJob({
    job_id: "job_race_recovery_1",
    state: "tailoring",
    run_id: "run_race_1",
    profile_id: "prof_default",
  });

  const transientTailoring = {
    getTailorRun: async () => {
      throw new ServiceClientError("Bad Gateway", "http_502", 502, "req_502", true);
    },
  } as unknown as TailoringClient;
  const orch = new GatewayOrchestrator({ tailoring: transientTailoring });
  const progressAfterTransient = await orch.checkTailorProgress("job_race_recovery_1");
  assert.equal(progressAfterTransient.state, "tailoring");

  // 2. Stale tailor_failed + completed tailoring_runs row self-heals to 'tailored' on GET
  db.prepare(
    `INSERT OR REPLACE INTO tailoring_runs (run_id, job_id, profile_id, status, steps, tailored_resume)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    "run_race_1",
    "job_race_recovery_1",
    "prof_default",
    "success",
    JSON.stringify({ parse_resume: "cached", parse_jd: "ok", rewrite_bullets: "ok" }),
    JSON.stringify({
      tailoredSummary: "Built reliable Python and SQL pipelines.",
      tailoredSkills: ["Python", "SQL"],
      tailoredExperience: [
        {
          company: "Project",
          title: "Project",
          bullets: [{ bullet_id: "b_0001", original: "Orig", tailored: "Tailored", confirmed: true }],
        },
      ],
    })
  );
  upsertPipelineJob({
    job_id: "job_race_recovery_1",
    state: "tailor_failed",
    run_id: "run_race_1",
    last_error: "Concurrent poll race",
  });

  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "transient" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;

    const getRes = await handleJobDetailGet(
      new NextRequest("http://localhost:3000/api/pipeline/jobs/job_race_recovery_1"),
      { params: { id: "job_race_recovery_1" } }
    );
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.state, "tailored");
    assert.equal(getBody.last_error, null);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("preparePgConnectionString strips sslmode so pg.Client retains explicit strict SSL CA config", async () => {
  const { preparePgConnectionString, resolvePgSslConfig } = await import("../lib/storage/pipeline-db.js");
  const { default: pg } = await import("pg");
  const prevCa = process.env.DB_CA_CERT;
  try {
    process.env.DB_CA_CERT = "-----BEGIN CERTIFICATE-----\\nTESTCA\\n-----END CERTIFICATE-----";
    const rawUrl = "postgresql://user:pass@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres?sslmode=require";
    const ssl = resolvePgSslConfig(rawUrl);
    assert.ok(ssl?.ca?.includes("TESTCA"));
    const prepared = preparePgConnectionString(rawUrl, Boolean(ssl));
    assert.equal(prepared.includes("sslmode"), false);
    const client = new pg.Client({ connectionString: prepared, ssl });
    assert.equal((client as unknown as { ssl: { rejectUnauthorized?: boolean; ca?: string } }).ssl.rejectUnauthorized, true);
    assert.ok((client as unknown as { ssl: { ca?: string } }).ssl.ca?.includes("TESTCA"));
  } finally {
    if (prevCa === undefined) delete process.env.DB_CA_CERT;
    else process.env.DB_CA_CERT = prevCa;
  }
});

test("PDF route preserves snake_case jd_profile keywords when regenerating from tailoring_runs", async () => {
  const db = setupDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS tailoring_runs (
      run_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      status TEXT NOT NULL,
      steps TEXT, jd_profile TEXT, original_score TEXT, tailored_resume TEXT, tailored_score TEXT, gaps TEXT, artifacts TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS bullet_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, bullet_id TEXT NOT NULL, action TEXT NOT NULL, final_text TEXT, decided_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS candidate_profiles (profile_id TEXT PRIMARY KEY, candidate TEXT NOT NULL, resume_raw TEXT NOT NULL, resume_format TEXT DEFAULT 'text', resume_profile TEXT, target_roles TEXT DEFAULT '[]', target_locations TEXT DEFAULT '[]', updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS evidence_ledgers (run_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, ledger TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
  `);
  setTestDatabase(db);

  upsertJob({
    job_id: "job_pdf_jd_snake1",
    title: "ML Intern",
    company: "Acme AI",
    location: "Remote",
    description: "Need Scikit-learn and PostgreSQL experience.",
    description_html_removed: true,
    salary: "Not specified",
    url: "https://example.com/job/pdf-snake",
    job_type: "internship",
    source: "naukri",
    also_found_on: [],
    scraped_at: new Date().toISOString(),
    listing_contacts: [],
    tags: ["scikit-learn"],
  });
  db.prepare(
    `INSERT INTO candidate_profiles (profile_id, candidate, resume_raw, resume_profile) VALUES (?, ?, ?, ?)`
  ).run(
    "prof_default",
    JSON.stringify({ name: "Harsh Yadav", email: "harsh@example.com" }),
    "Harsh Yadav\nharsh@example.com\nSkills: Python, Scikit-learn\nProjects:\nClassifier - Built ML model.",
    JSON.stringify({
      contact: { name: "Harsh Yadav", email: "harsh@example.com" },
      summary: "ML candidate",
      skills: ["Python", "Scikit-learn"],
      projects: [{ name: "Classifier", dates: "Jan 2026 - Feb 2026", bullets: ["Built ML model."] }],
      education: [{ institution: "BTU", degree: "B.Tech", field: "IT", graduationDate: "Jun 2027" }],
    })
  );
  db.prepare(
    `INSERT INTO tailoring_runs (run_id, job_id, profile_id, status, jd_profile, original_score, tailored_resume, tailored_score, gaps) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    "run_pdf_snake_1",
    "job_pdf_jd_snake1",
    "prof_default",
    "success",
    JSON.stringify({
      jobTitle: "ML Research Intern",
      company: "Acme AI",
      requiredSkills: ["Scikit-learn", "PostgreSQL"],
      preferredSkills: [],
      tools: ["Docker"],
      keywords: ["UniqueJdTokenXyz"],
    }),
    JSON.stringify({ overallScore: 62, criticalMissingRequirements: ["PostgreSQL"] }),
    JSON.stringify({
      tailoredSummary: "ML candidate focused on Scikit-learn.",
      tailoredSkills: ["Scikit-learn", "Python"],
      tailoredExperience: [
        {
          company: "Classifier",
          title: "Project",
          bullets: [{ bullet_id: "b_1", original: "Built ML model.", tailored: "Built Scikit-learn ML model.", confirmed: true }],
        },
      ],
    }),
    JSON.stringify({ overallScore: 76, criticalMissingRequirements: [] }),
    JSON.stringify([])
  );
  upsertPipelineJob({
    job_id: "job_pdf_jd_snake1",
    profile_id: "prof_default",
    state: "tailored",
    run_id: "run_pdf_snake_1",
    match_score: 62,
  });

  const { GET: handlePdfGet } = await import("../app/api/pipeline/jobs/[id]/pdf/route.js");
  const { createRequire } = await import("node:module");
  const req = createRequire(import.meta.url);
  const pdfParse = req("pdf-parse") as (buf: Buffer) => Promise<{ text: string }>;
  const res = await handlePdfGet(
    new NextRequest("http://localhost:3000/api/pipeline/jobs/job_pdf_jd_snake1/pdf?type=comparison"),
    { params: { id: "job_pdf_jd_snake1" } }
  );
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  const parsed = await pdfParse(buf);
  assert.ok(parsed.text.includes("UniqueJdTokenXyz"), "Comparison PDF must retain jd_profile keywords");
  assert.ok(parsed.text.includes("ML Research Intern"), "Comparison PDF must retain jd_profile jobTitle");
});

test("Orchestrator handles matchJobs 404 profile sync, compose_blocked re-compose, and skip without draft", async () => {
  const db = setupDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS candidate_profiles (profile_id TEXT PRIMARY KEY, candidate TEXT NOT NULL, resume_raw TEXT NOT NULL, resume_format TEXT DEFAULT 'text', resume_profile TEXT, target_roles TEXT DEFAULT '[]', target_locations TEXT DEFAULT '[]', updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS evidence_ledgers (run_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, ledger TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
  `);
  setTestDatabase(db);

  upsertJob({
    job_id: "job_orch_fix_1",
    title: "Backend Engineer",
    company: "BetaCo",
    location: "Remote",
    description: "Python and SQL engineering role.",
    description_html_removed: true,
    salary: "Not specified",
    url: "https://example.com/job/orch-fix",
    job_type: "full-time",
    source: "naukri",
    also_found_on: [],
    scraped_at: new Date().toISOString(),
    listing_contacts: [],
    tags: ["python"],
  });
  db.prepare(
    `INSERT INTO candidate_profiles (profile_id, candidate, resume_raw, target_roles) VALUES (?, ?, ?, ?)`
  ).run(
    "prof_default",
    JSON.stringify({ name: "Harsh", email: "harsh@example.com" }),
    "Experienced Python and SQL software engineer with FastAPI projects and REST APIs.",
    JSON.stringify(["backend engineer"])
  );

  // 1. matchJobs syncs profile and retries once after 404 profile_not_found
  let matchCalls = 0;
  let profileSynced = false;
  const mockTailoring = {
    createProfile: async () => {
      profileSynced = true;
      return { profile_id: "prof_default" };
    },
    match: async () => {
      matchCalls++;
      if (matchCalls === 1) {
        throw new ServiceClientError("Profile not found", "profile_not_found", 404, "req_m1", false);
      }
      return {
        results: [{ job_id: "job_orch_fix_1", match_score: 82, score_range: [72, 92], top_matches: ["Python"], top_gaps: [], explanation: "Strong match" }],
        failed: [],
      };
    },
  } as unknown as TailoringClient;

  upsertPipelineJob({ job_id: "job_orch_fix_1", state: "discovered", profile_id: "prof_default" });
  const orch = new GatewayOrchestrator({ tailoring: mockTailoring });
  const matchRes = await orch.matchJobs("prof_default", ["job_orch_fix_1"]);
  assert.equal(profileSynced, true);
  assert.equal(matchCalls, 2);
  assert.equal(matchRes.results[0].match_score, 82);

  // 2. composeEmail re-composing while already compose_blocked does not throw IllegalTransitionError
  db.prepare(`INSERT INTO evidence_ledgers (run_id, job_id, ledger) VALUES (?, ?, ?)`).run(
    "run_x",
    "job_orch_fix_1",
    JSON.stringify({
      candidate_name: "Harsh",
      approved_claims: [],
      approved_skills: ["Python", "SQL"],
      forbidden_claims: [],
      match_summary: { tailored_score: 82, top_matches: ["Python"], top_gaps: [] },
    })
  );
  upsertPipelineJob({ job_id: "job_orch_fix_1", state: "compose_blocked", run_id: "run_x", profile_id: "prof_default" });
  const mockOutreach = {
    compose: async () => ({
      draft_id: "drf_retry_blocked",
      job_id: "job_orch_fix_1",
      subject: "Backend Engineer",
      body: "Draft body",
      word_count: 2,
      generation_mode: "template",
      fallback_used: true,
      validation: { passed: false, checks: {}, unsupported_claims: [{ text: "x", reason: "y" }] },
      guards: { optout: "clear", duplicate: "clear", session_sends_remaining: 5, daily_sends_remaining: 10, dry_run: true },
    }),
  } as unknown as OutreachClient;
  const orch2 = new GatewayOrchestrator({ outreach: mockOutreach });
  const blockedDraft = await orch2.composeEmail(
    "job_orch_fix_1",
    { email: "recruiter@betaco.com", origin: "user_provided" },
    { name: "Harsh", email: "harsh@example.com" }
  );
  assert.equal(blockedDraft.draft_id, "drf_retry_blocked");
  assert.equal((await getPipelineJobAsync("job_orch_fix_1"))?.state, "compose_blocked");

  // 3. dispatchEmail action='skip' works even without draft_id
  upsertPipelineJob({ job_id: "job_orch_fix_1", state: "shortlisted", draft_id: null });
  const skipped = await orch2.dispatchEmail("job_orch_fix_1", "skip", {
    user_approved: false,
    user_action: "skip_click",
  });
  assert.equal((skipped as { state?: string }).state, "skipped");
});

test("Status route falls back from localhost to 127.0.0.1 and exposes allow_live_dispatch", async () => {
  const prevOutreachUrl = process.env.OUTREACH_URL;
  const prevServiceToken = process.env.SERVICE_TOKEN;
  const prevFetch = globalThis.fetch;
  const seenUrls: string[] = [];

  try {
    process.env.OUTREACH_URL = "http://localhost:8003";
    process.env.SERVICE_TOKEN = "test_status_token";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.startsWith("http://localhost:8003")) {
        throw new Error("connect ECONNREFUSED ::1:8003");
      }
      return new Response(
        JSON.stringify({
          dry_run: true,
          allow_live_dispatch: true,
          daily_sends_remaining: 9,
          session_sends_remaining: 4,
          max_daily_sends: 10,
          max_session_sends: 5,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as typeof fetch;

    const res = await handleStatusGet();
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.outreach_online, true);
    assert.equal(body.allow_live_dispatch, true);
    assert.equal(body.daily_sends_remaining, 9);
    assert.equal(body.session_sends_remaining, 4);
    assert.deepEqual(seenUrls, [
      "http://localhost:8003/v1/status",
      "http://127.0.0.1:8003/v1/status",
    ]);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevOutreachUrl === undefined) delete process.env.OUTREACH_URL;
    else process.env.OUTREACH_URL = prevOutreachUrl;
    if (prevServiceToken === undefined) delete process.env.SERVICE_TOKEN;
    else process.env.SERVICE_TOKEN = prevServiceToken;
  }
});

test("resolvePgSslConfig does not throw synchronously when DB_CA_CERT is unreadable", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { resolvePgSslConfig } = await import("../lib/storage/pipeline-db.js");

  const tmpCert = path.join(os.tmpdir(), `unreadable-ca-${Date.now()}.crt`);
  const prevCa = process.env.DB_CA_CERT;
  fs.writeFileSync(tmpCert, "-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----\n");
  try {
    fs.chmodSync(tmpCert, 0o000);
    process.env.DB_CA_CERT = tmpCert;
    const ssl = resolvePgSslConfig("postgresql://user:pass@aws-1-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require");
    assert.equal(ssl?.rejectUnauthorized, true);
  } finally {
    if (prevCa === undefined) delete process.env.DB_CA_CERT;
    else process.env.DB_CA_CERT = prevCa;
    try {
      fs.chmodSync(tmpCert, 0o644);
      fs.unlinkSync(tmpCert);
    } catch {}
  }
});
