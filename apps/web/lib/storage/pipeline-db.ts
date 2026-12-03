/**
 * apps/web/lib/storage/pipeline-db.ts
 *
 * Pipeline database storage using better-sqlite3.
 * Manages pipeline_jobs, jobs, and events.
 */

import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import pg from "pg";
import { AuditEvent, Job } from "@copilot/contracts";
import { getSafeJobUrl } from "../url-helper";

export interface PipelineJobRecord {
  job_id: string;
  profile_id?: string | null;
  state: string;
  run_id?: string | null;
  draft_id?: string | null;
  match_score?: number | null;
  last_error?: string | null;
  updated_at?: string;
}

export interface DetailedPipelineJob extends PipelineJobRecord {
  job?: Job;
  run?: Record<string, unknown>;
  draft?: Record<string, unknown>;
  ledger?: any;
  events?: AuditEvent[];
}

let _db: Database.Database | null = null;
let _pgPool: pg.Pool | null = null;

export function isPostgresConfigured(): boolean {
  if (_db) return false; // If test DB was explicitly set via setTestDatabase, stay in SQLite test mode
  const envUrl = process.env.DATABASE_URL || "";
  return envUrl.startsWith("postgres://") || envUrl.startsWith("postgresql://");
}

export function getPgPool(): pg.Pool {
  if (_pgPool) return _pgPool;
  let databaseUrl = process.env.DATABASE_URL || "";
  if (databaseUrl.includes("sslmode=require")) {
    databaseUrl = databaseUrl.replace("sslmode=require", "sslmode=no-verify");
  }
  _pgPool = new pg.Pool({
    connectionString: databaseUrl,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 5000,
    max: 10,
    idleTimeoutMillis: 30000,
  });
  return _pgPool;
}

export function resolveDbPath(): string {
  const envUrl = process.env.SQLITE_DB_PATH || process.env.DATABASE_URL || "file:./db/dev.db";
  let clean = envUrl;
  if (clean.startsWith("postgres://") || clean.startsWith("postgresql://")) {
    clean = process.env.SQLITE_DB_PATH || "db/dev.db";
  }
  clean = clean.replace(/^(sqlite:\/\/\/|file:)/, "");
  if (!path.isAbsolute(clean)) {
    // If running in apps/web, look for root dev.db or db/dev.db
    const candidateRoot = path.resolve(process.cwd(), clean);
    if (fs.existsSync(candidateRoot)) {
      clean = candidateRoot;
    } else {
      const rootDb = path.resolve(process.cwd(), "..", "..", clean);
      if (fs.existsSync(rootDb)) {
        clean = rootDb;
      } else {
        const fallbackDb = path.resolve(process.cwd(), "db", clean);
        if (fs.existsSync(fallbackDb)) {
          clean = fallbackDb;
        } else {
          clean = candidateRoot;
        }
      }
    }
  }
  return clean;
}

export function getDatabase(): Database.Database {
  if (_db) return _db;

  const dbPath = resolveDbPath();
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  _db = new Database(dbPath);
  _db.pragma("journal_mode = WAL");
  _db.pragma("foreign_keys = ON");

  // Ensure schema exists
  ensureSchema(_db);
  return _db;
}

export function setTestDatabase(testDb: Database.Database): void {
  _db = testDb;
  ensureSchema(_db);
}

function ensureSchema(db: Database.Database): void {
  // Check if pipeline_jobs exists
  const tableCheck = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='pipeline_jobs'").get();
  if (tableCheck) return;

  // Find schema_sqlite.sql
  const searchPaths = [
    path.resolve(process.cwd(), "db/schema_sqlite.sql"),
    path.resolve(process.cwd(), "../../db/schema_sqlite.sql"),
    path.resolve(__dirname, "../../../../db/schema_sqlite.sql"),
  ];

  let schemaSql = "";
  for (const p of searchPaths) {
    if (fs.existsSync(p)) {
      schemaSql = fs.readFileSync(p, "utf-8");
      break;
    }
  }

  if (schemaSql) {
    db.exec(schemaSql);
  } else {
    // Fallback minimal schema
    db.exec(`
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
  }
}

export function getPipelineJob(jobId: string): PipelineJobRecord | null {
  const db = getDatabase();
  const row = db.prepare("SELECT * FROM pipeline_jobs WHERE job_id = ?").get(jobId) as PipelineJobRecord | undefined;
  return row || null;
}

export function listPipelineJobs(filter?: { state?: string; profileId?: string }): PipelineJobRecord[] {
  const db = getDatabase();
  let query = "SELECT * FROM pipeline_jobs";
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filter?.state) {
    conditions.push("state = ?");
    params.push(filter.state);
  }
  if (filter?.profileId) {
    conditions.push("profile_id = ?");
    params.push(filter.profileId);
  }

  if (conditions.length > 0) {
    query += " WHERE " + conditions.join(" AND ");
  }
  query += " ORDER BY updated_at DESC";

  return db.prepare(query).all(...params) as PipelineJobRecord[];
}

export function upsertPipelineJob(data: Partial<PipelineJobRecord> & { job_id: string }): PipelineJobRecord {
  const db = getDatabase();
  const existing = getPipelineJob(data.job_id);
  const now = new Date().toISOString();

  // Ensure canonical job exists in jobs table first to satisfy foreign key
  if (!getJob(data.job_id)) {
    try {
      db.prepare(`
        INSERT OR IGNORE INTO jobs (
          job_id, title, company, location, description, url, source, scraped_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        data.job_id,
        "Discovered Role",
        "Company",
        "Remote",
        "",
        "",
        "discovery",
        now
      );
    } catch {
      // Safe ignore
    }
  }

  // Ensure candidate profile exists if profile_id is provided
  if (data.profile_id) {
    try {
      db.prepare(`
        INSERT OR IGNORE INTO candidate_profiles (profile_id, candidate, resume_raw)
        VALUES (?, ?, ?)
      `).run(data.profile_id, "Candidate", "");
    } catch {
      // Safe ignore
    }
  }

  if (existing) {
    const updated: PipelineJobRecord = {
      ...existing,
      ...data,
      updated_at: now,
    };
    try {
      db.prepare(`
        UPDATE pipeline_jobs
        SET profile_id = ?, state = ?, run_id = ?, draft_id = ?, match_score = ?, last_error = ?, updated_at = ?
        WHERE job_id = ?
      `).run(
        updated.profile_id ?? null,
        updated.state,
        updated.run_id ?? null,
        updated.draft_id ?? null,
        updated.match_score ?? null,
        updated.last_error ?? null,
        now,
        updated.job_id
      );
    } catch (err) {
      if ((err as Error).message.includes("FOREIGN KEY")) {
        // Fallback with cleared foreign keys
        db.prepare(`
          UPDATE pipeline_jobs
          SET profile_id = NULL, state = ?, run_id = NULL, draft_id = NULL, match_score = ?, last_error = ?, updated_at = ?
          WHERE job_id = ?
        `).run(updated.state, updated.match_score ?? null, updated.last_error ?? null, now, updated.job_id);
      } else {
        throw err;
      }
    }

    if (isPostgresConfigured()) {
      upsertPipelineJobPg(data).catch((err) =>
        console.warn("[pipeline-db-pg] upsertPipelineJob error:", (err as Error).message)
      );
    }

    return updated;
  } else {
    const newRecord: PipelineJobRecord = {
      job_id: data.job_id,
      profile_id: data.profile_id ?? null,
      state: data.state || "discovered",
      run_id: data.run_id ?? null,
      draft_id: data.draft_id ?? null,
      match_score: data.match_score ?? null,
      last_error: data.last_error ?? null,
      updated_at: now,
    };
    try {
      db.prepare(`
        INSERT INTO pipeline_jobs (job_id, profile_id, state, run_id, draft_id, match_score, last_error, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        newRecord.job_id,
        newRecord.profile_id,
        newRecord.state,
        newRecord.run_id,
        newRecord.draft_id,
        newRecord.match_score,
        newRecord.last_error,
        now
      );
    } catch (err) {
      if ((err as Error).message.includes("FOREIGN KEY")) {
        // Retry with cleared optional FKs
        db.prepare(`
          INSERT INTO pipeline_jobs (job_id, profile_id, state, run_id, draft_id, match_score, last_error, updated_at)
          VALUES (?, NULL, ?, NULL, NULL, ?, ?, ?)
        `).run(
          newRecord.job_id,
          newRecord.state,
          newRecord.match_score,
          newRecord.last_error,
          now
        );
      } else {
        throw err;
      }
    }

    if (isPostgresConfigured()) {
      upsertPipelineJobPg(data).catch((err) =>
        console.warn("[pipeline-db-pg] upsertPipelineJob error:", (err as Error).message)
      );
    }

    return newRecord;
  }
}

export function getJob(jobId: string): Job | null {
  const db = getDatabase();
  try {
    const row = db.prepare("SELECT * FROM jobs WHERE job_id = ?").get(jobId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      job_id: row.job_id as string,
      search_id: row.search_id as string | undefined,
      title: row.title as string,
      company: row.company as string,
      location: row.location as string,
      description: row.description as string,
      description_html_removed: Boolean(row.description_html_removed),
      salary: (row.salary as string) || "Not specified",
      url: getSafeJobUrl({
        url: row.url as string,
        apply_url: (row.apply_url as string) || null,
        source: row.source as string,
        title: row.title as string,
        company: row.company as string,
      }),
      apply_url: (row.apply_url as string) || null,
      posted_date: (row.posted_date as string) || null,
      job_type: (row.job_type as any) || "unknown",
      tags: typeof row.tags === "string" ? JSON.parse(row.tags) : (row.tags || []),
      source: row.source as string,
      also_found_on: typeof row.also_found_on === "string" ? JSON.parse(row.also_found_on) : (row.also_found_on || []),
      scraped_at: row.scraped_at as string,
      listing_contacts: typeof row.listing_contacts === "string" ? JSON.parse(row.listing_contacts) : (row.listing_contacts || []),
    };
  } catch {
    return null;
  }
}

export function upsertJob(job: Job): void {
  const db = getDatabase();
  try {
    // Ensure parent search exists in searches table if search_id is specified
    if (job.search_id) {
      try {
        db.prepare(`
          INSERT OR IGNORE INTO searches (search_id, query)
          VALUES (?, ?)
        `).run(job.search_id, job.title || "Job Search");
      } catch {
        // Safe ignore if searches table is not configured
      }
    }

    const runInsert = (searchId: string | null) => {
      db.prepare(`
        INSERT INTO jobs (
          job_id, search_id, title, company, location, description,
          description_html_removed, salary, url, apply_url, posted_date,
          job_type, tags, source, also_found_on, listing_contacts, scraped_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET
          title=excluded.title,
          company=excluded.company,
          location=excluded.location,
          description=excluded.description,
          salary=excluded.salary,
          url=excluded.url,
          apply_url=excluded.apply_url,
          posted_date=excluded.posted_date,
          job_type=excluded.job_type,
          tags=excluded.tags,
          source=excluded.source,
          also_found_on=excluded.also_found_on,
          listing_contacts=excluded.listing_contacts
      `).run(
        job.job_id,
        searchId,
        job.title,
        job.company,
        job.location,
        job.description,
        job.description_html_removed ? 1 : 0,
        job.salary || "Not specified",
        job.url,
        job.apply_url ?? null,
        job.posted_date ?? null,
        job.job_type || "unknown",
        JSON.stringify(job.tags || []),
        job.source,
        JSON.stringify(job.also_found_on || []),
        JSON.stringify(job.listing_contacts || []),
        job.scraped_at || new Date().toISOString()
      );
    };

    try {
      runInsert(job.search_id ?? null);
    } catch (insertErr) {
      if ((insertErr as Error).message.includes("FOREIGN KEY") && job.search_id) {
        // If search_id caused the foreign key violation, fallback to null
        runInsert(null);
      } else {
        throw insertErr;
      }
    }
  } catch (err) {
    console.warn("[pipeline-db] upsertJob warning:", (err as Error).message);
  }

  if (isPostgresConfigured()) {
    upsertJobPg(job).catch((err) =>
      console.warn("[pipeline-db-pg] upsertJob error:", (err as Error).message)
    );
  }
}

export function recordEvent(event: AuditEvent): void {
  const db = getDatabase();
  try {
    db.prepare(`
      INSERT INTO events (event_id, ts, job_id, profile_id, service, type, ref, actor, payload, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.event_id,
      event.ts,
      event.job_id ?? null,
      event.profile_id ?? null,
      event.service,
      event.type,
      event.ref ? JSON.stringify(event.ref) : null,
      event.actor,
      JSON.stringify(event.payload || {}),
      event.error ? JSON.stringify(event.error) : null
    );
  } catch (err) {
    console.warn("[pipeline-db] recordEvent warning:", (err as Error).message);
  }

  if (isPostgresConfigured()) {
    recordEventPg(event).catch((err) =>
      console.warn("[pipeline-db-pg] recordEvent error:", (err as Error).message)
    );
  }
}

export function getEvents(jobId?: string, limit = 100): AuditEvent[] {
  const db = getDatabase();
  try {
    let query = "SELECT * FROM events";
    const params: unknown[] = [];
    if (jobId) {
      query += " WHERE job_id = ?";
      params.push(jobId);
    }
    query += " ORDER BY ts DESC LIMIT ?";
    params.push(limit);

    const rows = db.prepare(query).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      schema_version: "1.0",
      event_id: r.event_id as string,
      ts: r.ts as string,
      job_id: (r.job_id as string) || undefined,
      profile_id: (r.profile_id as string) || undefined,
      service: r.service as any,
      type: r.type as any,
      ref: r.ref ? JSON.parse(r.ref as string) : undefined,
      actor: r.actor as any,
      payload: r.payload ? JSON.parse(r.payload as string) : {},
      error: r.error ? JSON.parse(r.error as string) : undefined,
    }));
  } catch {
    return [];
  }
}

export function getDetailedJob(jobId: string): DetailedPipelineJob | null {
  const pJob = getPipelineJob(jobId);
  if (!pJob) return null;

  const job = getJob(jobId);
  const events = getEvents(jobId);

  const db = getDatabase();
  let run: Record<string, unknown> | undefined;
  let draft: Record<string, unknown> | undefined;
  let ledger: Record<string, unknown> | undefined;

  if (pJob.run_id) {
    try {
      const runRow = db.prepare("SELECT * FROM tailoring_runs WHERE run_id = ?").get(pJob.run_id) as Record<string, unknown> | undefined;
      if (runRow) {
        run = {
          ...runRow,
          steps: runRow.steps ? JSON.parse(runRow.steps as string) : undefined,
          jd_profile: runRow.jd_profile ? JSON.parse(runRow.jd_profile as string) : undefined,
          original_score: runRow.original_score ? JSON.parse(runRow.original_score as string) : undefined,
          tailored_resume: runRow.tailored_resume ? JSON.parse(runRow.tailored_resume as string) : undefined,
          tailored_score: runRow.tailored_score ? JSON.parse(runRow.tailored_score as string) : undefined,
          gaps: runRow.gaps ? JSON.parse(runRow.gaps as string) : undefined,
          artifacts: runRow.artifacts ? JSON.parse(runRow.artifacts as string) : undefined,
        };
      }
    } catch {
      // Ignore
    }

    try {
      const ledgerRow = db.prepare("SELECT ledger FROM evidence_ledgers WHERE run_id = ?").get(pJob.run_id) as { ledger: string } | undefined;
      if (ledgerRow) {
        ledger = JSON.parse(ledgerRow.ledger);
      }
    } catch {
      // Ignore
    }
  }

  if (pJob.draft_id) {
    try {
      const draftRow = db.prepare("SELECT * FROM outreach_drafts WHERE draft_id = ?").get(pJob.draft_id) as Record<string, unknown> | undefined;
      if (draftRow) {
        draft = {
          ...draftRow,
          validation: draftRow.validation ? JSON.parse(draftRow.validation as string) : undefined,
          guards: draftRow.guards ? JSON.parse(draftRow.guards as string) : undefined,
        };
      }
    } catch {
      // Ignore
    }
  }

  return {
    ...pJob,
    job: job || undefined,
    run,
    draft,
    ledger,
    events,
  };
}

// ── PostgreSQL (Supabase) Async Storage Layer ─────────────────────────────────

async function upsertJobPg(job: Job): Promise<void> {
  const pool = getPgPool();
  const searchId = job.search_id ?? null;
  const now = job.scraped_at || new Date().toISOString();

  if (searchId) {
    try {
      await pool.query(
        `INSERT INTO searches (search_id, query) VALUES ($1, $2) ON CONFLICT (search_id) DO NOTHING;`,
        [searchId, job.title || "Job Search"]
      );
    } catch {
      // Safe ignore
    }
  }

  const query = `
    INSERT INTO jobs (
      job_id, search_id, title, company, location, description,
      description_html_removed, salary, url, apply_url, posted_date,
      job_type, tags, source, also_found_on, listing_contacts, scraped_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
    ON CONFLICT (job_id) DO UPDATE SET
      title = EXCLUDED.title,
      company = EXCLUDED.company,
      location = EXCLUDED.location,
      description = EXCLUDED.description,
      salary = EXCLUDED.salary,
      url = EXCLUDED.url,
      apply_url = EXCLUDED.apply_url,
      posted_date = EXCLUDED.posted_date,
      job_type = EXCLUDED.job_type,
      tags = EXCLUDED.tags,
      source = EXCLUDED.source,
      also_found_on = EXCLUDED.also_found_on,
      listing_contacts = EXCLUDED.listing_contacts;
  `;

  await pool.query(query, [
    job.job_id,
    searchId,
    job.title,
    job.company,
    job.location,
    job.description,
    job.description_html_removed ?? true,
    job.salary || "Not specified",
    job.url,
    job.apply_url ?? null,
    job.posted_date ?? null,
    job.job_type || "unknown",
    JSON.stringify(job.tags || []),
    job.source,
    JSON.stringify(job.also_found_on || []),
    JSON.stringify(job.listing_contacts || []),
    now,
  ]);
}

async function upsertPipelineJobPg(data: Partial<PipelineJobRecord> & { job_id: string }): Promise<PipelineJobRecord> {
  const pool = getPgPool();
  const now = new Date().toISOString();

  try {
    await pool.query(
      `INSERT INTO jobs (job_id, title, company, location, description, url, source, scraped_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (job_id) DO NOTHING;`,
      [data.job_id, "Discovered Role", "Company", "Remote", "", "", "discovery", now]
    );
  } catch {
    // Safe ignore
  }

  if (data.profile_id) {
    try {
      await pool.query(
        `INSERT INTO candidate_profiles (profile_id, candidate, resume_raw)
         VALUES ($1, $2, $3)
         ON CONFLICT (profile_id) DO NOTHING;`,
        [data.profile_id, JSON.stringify({ name: "Candidate" }), ""]
      );
    } catch {
      // Safe ignore
    }
  }

  const query = `
    INSERT INTO pipeline_jobs (job_id, profile_id, state, run_id, draft_id, match_score, last_error, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (job_id) DO UPDATE SET
      profile_id = COALESCE(EXCLUDED.profile_id, pipeline_jobs.profile_id),
      state = EXCLUDED.state,
      run_id = COALESCE(EXCLUDED.run_id, pipeline_jobs.run_id),
      draft_id = COALESCE(EXCLUDED.draft_id, pipeline_jobs.draft_id),
      match_score = COALESCE(EXCLUDED.match_score, pipeline_jobs.match_score),
      last_error = EXCLUDED.last_error,
      updated_at = EXCLUDED.updated_at
    RETURNING *;
  `;

  const res = await pool.query(query, [
    data.job_id,
    data.profile_id ?? null,
    data.state || "discovered",
    data.run_id ?? null,
    data.draft_id ?? null,
    data.match_score ?? null,
    data.last_error ?? null,
    now,
  ]);

  const row = res.rows[0];
  return {
    job_id: row.job_id,
    profile_id: row.profile_id,
    state: row.state,
    run_id: row.run_id,
    draft_id: row.draft_id,
    match_score: row.match_score,
    last_error: row.last_error,
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : now,
  };
}

async function recordEventPg(event: AuditEvent): Promise<void> {
  const pool = getPgPool();
  await pool.query(
    `INSERT INTO events (event_id, ts, job_id, profile_id, service, type, ref, actor, payload, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (event_id) DO NOTHING;`,
    [
      event.event_id,
      event.ts,
      event.job_id ?? null,
      event.profile_id ?? null,
      event.service,
      event.type,
      event.ref ? JSON.stringify(event.ref) : null,
      event.actor,
      JSON.stringify(event.payload || {}),
      event.error ? JSON.stringify(event.error) : null,
    ]
  );
}

export async function upsertPipelineJobAsync(data: Partial<PipelineJobRecord> & { job_id: string }): Promise<PipelineJobRecord> {
  const local = upsertPipelineJob(data);
  if (isPostgresConfigured()) {
    try {
      return await upsertPipelineJobPg(data);
    } catch (err) {
      console.warn("[pipeline-db-pg] upsertPipelineJobAsync error:", (err as Error).message);
    }
  }
  return local;
}

export async function upsertJobAsync(job: Job): Promise<void> {
  upsertJob(job);
  if (isPostgresConfigured()) {
    try {
      await upsertJobPg(job);
    } catch (err) {
      console.warn("[pipeline-db-pg] upsertJobAsync error:", (err as Error).message);
    }
  }
}

export async function recordEventAsync(event: AuditEvent): Promise<void> {
  recordEvent(event);
  if (isPostgresConfigured()) {
    try {
      await recordEventPg(event);
    } catch (err) {
      console.warn("[pipeline-db-pg] recordEventAsync error:", (err as Error).message);
    }
  }
}

export async function listPipelineJobsAsync(filter?: { state?: string; profileId?: string }): Promise<PipelineJobRecord[]> {
  if (!isPostgresConfigured()) {
    return listPipelineJobs(filter);
  }
  const pool = getPgPool();
  let query = "SELECT * FROM pipeline_jobs";
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filter?.state) {
    params.push(filter.state);
    conditions.push(`state = $${params.length}`);
  }
  if (filter?.profileId) {
    params.push(filter.profileId);
    conditions.push(`profile_id = $${params.length}`);
  }

  if (conditions.length > 0) {
    query += " WHERE " + conditions.join(" AND ");
  }
  query += " ORDER BY updated_at DESC";

  const res = await pool.query(query, params);
  return res.rows.map((row) => ({
    job_id: row.job_id,
    profile_id: row.profile_id,
    state: row.state,
    run_id: row.run_id,
    draft_id: row.draft_id,
    match_score: row.match_score,
    last_error: row.last_error,
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  }));
}

export async function getPipelineJobAsync(jobId: string): Promise<PipelineJobRecord | null> {
  if (!isPostgresConfigured()) {
    return getPipelineJob(jobId);
  }
  const pool = getPgPool();
  const res = await pool.query("SELECT * FROM pipeline_jobs WHERE job_id = $1 LIMIT 1;", [jobId]);
  if (!res.rows[0]) return null;
  const row = res.rows[0];
  return {
    job_id: row.job_id,
    profile_id: row.profile_id,
    state: row.state,
    run_id: row.run_id,
    draft_id: row.draft_id,
    match_score: row.match_score,
    last_error: row.last_error,
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

export async function getJobAsync(jobId: string): Promise<Job | null> {
  if (!isPostgresConfigured()) {
    return getJob(jobId);
  }
  const pool = getPgPool();
  const res = await pool.query("SELECT * FROM jobs WHERE job_id = $1 LIMIT 1;", [jobId]);
  const row = res.rows[0];
  if (!row) return null;
  return {
    job_id: row.job_id,
    search_id: row.search_id || undefined,
    title: row.title,
    company: row.company,
    location: row.location,
    description: row.description,
    description_html_removed: Boolean(row.description_html_removed),
    salary: row.salary || "Not specified",
    url: getSafeJobUrl({
      url: row.url,
      apply_url: row.apply_url || null,
      source: row.source,
      title: row.title,
      company: row.company,
    }),
    apply_url: row.apply_url || null,
    posted_date: row.posted_date || null,
    job_type: row.job_type || "unknown",
    tags: Array.isArray(row.tags) ? row.tags : (typeof row.tags === "string" ? JSON.parse(row.tags) : []),
    source: row.source,
    also_found_on: Array.isArray(row.also_found_on) ? row.also_found_on : (typeof row.also_found_on === "string" ? JSON.parse(row.also_found_on) : []),
    scraped_at: row.scraped_at ? new Date(row.scraped_at).toISOString() : new Date().toISOString(),
    listing_contacts: Array.isArray(row.listing_contacts) ? row.listing_contacts : (typeof row.listing_contacts === "string" ? JSON.parse(row.listing_contacts) : []),
  };
}

export async function getEventsAsync(jobId?: string, limit = 100): Promise<AuditEvent[]> {
  if (!isPostgresConfigured()) {
    return getEvents(jobId, limit);
  }
  const pool = getPgPool();
  let query = "SELECT * FROM events";
  const params: unknown[] = [];
  if (jobId) {
    params.push(jobId);
    query += ` WHERE job_id = $${params.length}`;
  }
  params.push(limit);
  query += ` ORDER BY ts DESC LIMIT $${params.length};`;

  const res = await pool.query(query, params);
  return res.rows.map((r) => ({
    schema_version: "1.0",
    event_id: r.event_id,
    ts: r.ts ? new Date(r.ts).toISOString() : new Date().toISOString(),
    job_id: r.job_id || undefined,
    profile_id: r.profile_id || undefined,
    service: r.service,
    type: r.type,
    ref: typeof r.ref === "string" ? JSON.parse(r.ref) : (r.ref || undefined),
    actor: r.actor,
    payload: typeof r.payload === "string" ? JSON.parse(r.payload) : (r.payload || {}),
    error: typeof r.error === "string" ? JSON.parse(r.error) : (r.error || undefined),
  }));
}

export async function getDetailedJobAsync(jobId: string): Promise<DetailedPipelineJob | null> {
  if (!isPostgresConfigured()) {
    return getDetailedJob(jobId);
  }
  const pJob = await getPipelineJobAsync(jobId);
  if (!pJob) return null;

  const job = await getJobAsync(jobId);
  const events = await getEventsAsync(jobId);

  const pool = getPgPool();
  let run: Record<string, unknown> | undefined;
  let draft: Record<string, unknown> | undefined;
  let ledger: Record<string, unknown> | undefined;

  if (pJob.run_id) {
    try {
      const runRes = await pool.query("SELECT * FROM tailoring_runs WHERE run_id = $1 LIMIT 1;", [pJob.run_id]);
      const runRow = runRes.rows[0];
      if (runRow) {
        run = {
          ...runRow,
          steps: typeof runRow.steps === "string" ? JSON.parse(runRow.steps) : runRow.steps,
          jd_profile: typeof runRow.jd_profile === "string" ? JSON.parse(runRow.jd_profile) : runRow.jd_profile,
          original_score: typeof runRow.original_score === "string" ? JSON.parse(runRow.original_score) : runRow.original_score,
          tailored_resume: typeof runRow.tailored_resume === "string" ? JSON.parse(runRow.tailored_resume) : runRow.tailored_resume,
          tailored_score: typeof runRow.tailored_score === "string" ? JSON.parse(runRow.tailored_score) : runRow.tailored_score,
          gaps: typeof runRow.gaps === "string" ? JSON.parse(runRow.gaps) : runRow.gaps,
          artifacts: typeof runRow.artifacts === "string" ? JSON.parse(runRow.artifacts) : runRow.artifacts,
        };
      }
    } catch {
      // Safe ignore
    }

    try {
      const ledgerRes = await pool.query("SELECT ledger FROM evidence_ledgers WHERE run_id = $1 LIMIT 1;", [pJob.run_id]);
      const ledgerRow = ledgerRes.rows[0];
      if (ledgerRow) {
        ledger = typeof ledgerRow.ledger === "string" ? JSON.parse(ledgerRow.ledger) : ledgerRow.ledger;
      }
    } catch {
      // Safe ignore
    }
  }

  if (pJob.draft_id) {
    try {
      const draftRes = await pool.query("SELECT * FROM outreach_drafts WHERE draft_id = $1 LIMIT 1;", [pJob.draft_id]);
      const draftRow = draftRes.rows[0];
      if (draftRow) {
        draft = {
          ...draftRow,
          validation: typeof draftRow.validation === "string" ? JSON.parse(draftRow.validation) : draftRow.validation,
          guards: typeof draftRow.guards === "string" ? JSON.parse(draftRow.guards) : draftRow.guards,
        };
      }
    } catch {
      // Safe ignore
    }
  }

  return {
    ...pJob,
    job: job || undefined,
    run,
    draft,
    ledger,
    events,
  };
}
