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

export interface BulletDecisionRecord {
  bullet_id: string;
  action: "accept" | "revert" | "edit";
  final_text?: string | null;
  decided_at?: string;
}

export interface DetailedPipelineJob extends PipelineJobRecord {
  job?: Job;
  run?: Record<string, unknown>;
  draft?: Record<string, unknown>;
  ledger?: Record<string, unknown> | null;
  bullet_decisions?: BulletDecisionRecord[];
  events?: AuditEvent[];
}

let _db: Database.Database | null = null;
let _isTestDb = false;
const PG_COOLDOWN_MS = 60_000;
let _pgCooldownUntil = 0;
const globalForPg = globalThis as typeof globalThis & { __pipelinePgPool?: pg.Pool };

export function tripPgCooldown(err: unknown): void {
  const msg = ((err as Error)?.message || "").toLowerCase();
  const code = String((err as { code?: unknown })?.code || "");
  if (
    msg.includes("certificate") ||
    msg.includes("self-signed") ||
    msg.includes("econnrefused") ||
    msg.includes("enotfound") ||
    msg.includes("etimedout") ||
    msg.includes("connection timeout") ||
    msg.includes("timeout expired") ||
    msg.includes("connection terminated") ||
    msg.includes("terminated") ||
    msg.includes("ssl") ||
    code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    code === "SELF_SIGNED_CERT_IN_CHAIN" ||
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "ETIMEDOUT"
  ) {
    _pgCooldownUntil = Date.now() + PG_COOLDOWN_MS;
  }
}

export function resetPgCooldown(): void {
  _pgCooldownUntil = 0;
}

export function isPgCooldownActive(): boolean {
  return Date.now() < _pgCooldownUntil;
}

export function isPostgresConfigured(): boolean {
  if (_isTestDb) return false; // If test DB was explicitly set via setTestDatabase, stay in SQLite test mode
  if (Date.now() < _pgCooldownUntil) return false; // Circuit-breaker cooldown after TLS/connect failure
  const envUrl = process.env.DATABASE_URL || "";
  return envUrl.startsWith("postgres://") || envUrl.startsWith("postgresql://");
}

const _warnedCertPaths = new Set<string>();

function readCertFileSafe(filePath: string, logPrefix = "[pipeline-db-pg]"): string | undefined {
  try {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, "utf8");
    }
  } catch (err) {
    if (!_warnedCertPaths.has(filePath)) {
      _warnedCertPaths.add(filePath);
      console.warn(`${logPrefix} Unable to read CA cert at "${filePath}": ${(err as Error).message}`);
    }
  }
  return undefined;
}

function resolvePgCaCert(): string | undefined {
  const caCert = process.env.DB_CA_CERT?.trim().replace(/^["']|["']$/g, "").trim();
  if (caCert) {
    if (caCert.includes("-----BEGIN")) {
      return caCert.replace(/\\n/g, "\n");
    }
    const directCa = readCertFileSafe(caCert);
    if (directCa) return directCa;
    const repoRelative = path.resolve(findMonorepoRoot(process.cwd()), caCert);
    const relativeCa = readCertFileSafe(repoRelative);
    if (relativeCa) return relativeCa;
  }
  const rootCertPath = process.env.PGSSLROOTCERT?.trim().replace(/^["']|["']$/g, "").trim();
  if (rootCertPath) {
    const directRoot = readCertFileSafe(rootCertPath);
    if (directRoot) return directRoot;
    const repoRelativeRoot = path.resolve(findMonorepoRoot(process.cwd()), rootCertPath);
    const relativeRoot = readCertFileSafe(repoRelativeRoot);
    if (relativeRoot) return relativeRoot;
  }
  return undefined;
}

/**
 * Removes `sslmode` from a Postgres connectionString when an explicit `ssl`
 * object is supplied to pg.Pool, preventing pg-connection-string from overriding
 * `{ rejectUnauthorized: true, ca }` with `{}`.
 */
export function preparePgConnectionString(databaseUrl: string, stripSslMode = true): string {
  if (!stripSslMode || !databaseUrl) return databaseUrl;
  try {
    const parsed = new URL(databaseUrl);
    let modified = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (key.toLowerCase() === "sslmode") {
        parsed.searchParams.delete(key);
        modified = true;
      }
    }
    return modified ? parsed.toString() : databaseUrl;
  } catch {
    return databaseUrl.replace(/([?&])sslmode=[^&]*&?/gi, "$1").replace(/[?&]$/, "");
  }
}

export function resolvePgSslConfig(
  databaseUrl: string
): { rejectUnauthorized: boolean; ca?: string } | undefined {
  const ca = resolvePgCaCert();
  if (ca) {
    return { rejectUnauthorized: true, ca };
  }
  if (/sslmode=disable/i.test(databaseUrl)) {
    return undefined;
  }
  const isLocalHost = /@(localhost|127\.0\.0\.1|postgres)(:|\/|$)/i.test(databaseUrl);
  const requestsSsl = /sslmode=(require|verify-ca|verify-full|prefer)/i.test(databaseUrl);
  if (isLocalHost && !requestsSsl) {
    return undefined;
  }
  return { rejectUnauthorized: true };
}

export function getPgPool(): pg.Pool {
  if (globalForPg.__pipelinePgPool) return globalForPg.__pipelinePgPool;
  const databaseUrl = process.env.DATABASE_URL || "";
  const ssl = resolvePgSslConfig(databaseUrl);
  const connectionString = preparePgConnectionString(databaseUrl, Boolean(ssl));
  const pool = new pg.Pool({
    connectionString,
    ...(ssl ? { ssl } : {}),
    connectionTimeoutMillis: 15000,
    query_timeout: 15000,
    statement_timeout: 15000,
    max: 5,
    idleTimeoutMillis: 20000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  });
  pool.on("error", (err: Error) => {
    tripPgCooldown(err);
    console.warn("[pipeline-db-pg] Unexpected idle PostgreSQL pool error:", err.message);
  });
  const rawQuery = pool.query.bind(pool);
  pool.query = (async (...args: unknown[]) => {
    try {
      return await rawQuery(...(args as [string]));
    } catch (err) {
      tripPgCooldown(err);
      throw err;
    }
  }) as typeof pool.query;
  globalForPg.__pipelinePgPool = pool;
  return globalForPg.__pipelinePgPool;
}

export class EventsImmutableError extends Error {
  readonly code = "events_immutable";
  readonly statusCode = 409;

  constructor(message = "Audit events are append-only and cannot be deleted.") {
    super(message);
    this.name = "EventsImmutableError";
  }
}

function isImmutableEventsError(err: unknown): boolean {
  const msg = ((err as Error)?.message || "").toLowerCase();
  const code = String((err as { code?: unknown })?.code || "");
  return (
    msg.includes("prevent_events_delete") ||
    msg.includes("append-only") ||
    msg.includes("constraint failed") ||
    msg.includes("permission denied") ||
    code === "SQLITE_CONSTRAINT_TRIGGER" ||
    code === "42501"
  );
}

function findMonorepoRoot(startDir: string): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 5; i++) {
    if (
      fs.existsSync(path.join(current, "db", "schema_sqlite.sql")) ||
      fs.existsSync(path.join(current, "db", "migrations"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(startDir);
}

export function resolveDbPath(): string {
  const envUrl = (process.env.SQLITE_DB_PATH || process.env.DATABASE_URL || "").trim();
  let clean = envUrl;
  if (!clean || clean.startsWith("postgres://") || clean.startsWith("postgresql://")) {
    clean = (process.env.SQLITE_DB_PATH || "db/dev.db").trim();
  }
  clean = clean.replace(/^(sqlite:\/\/\/|file:)/, "");
  if (clean === ":memory:") {
    return clean;
  }
  if (!path.isAbsolute(clean)) {
    const repoRoot = findMonorepoRoot(process.cwd());
    return path.resolve(repoRoot, clean);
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
  _isTestDb = true;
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
    db.exec(`
      CREATE TABLE IF NOT EXISTS searches (
        search_id TEXT PRIMARY KEY,
        query TEXT NOT NULL,
        parsed_query TEXT,
        source_status TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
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
      CREATE TABLE IF NOT EXISTS bullet_decisions (
        run_id TEXT NOT NULL,
        bullet_id TEXT NOT NULL,
        action TEXT NOT NULL,
        final_text TEXT,
        decided_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (run_id, bullet_id)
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
      CREATE TABLE IF NOT EXISTS outreach_attempts (
        attempt_id TEXT PRIMARY KEY,
        draft_id TEXT NOT NULL,
        status TEXT NOT NULL,
        provider TEXT,
        provider_message_id TEXT,
        provider_draft_id TEXT,
        dry_run BOOLEAN NOT NULL DEFAULT 1,
        sender_alignment TEXT,
        error TEXT,
        idempotency_key TEXT,
        timestamp TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS optouts (
        email TEXT PRIMARY KEY,
        reason TEXT,
        added_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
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

  // Ensure candidate profile exists with valid JSON if profile_id is provided
  if (data.profile_id) {
    try {
      db.prepare(`
        INSERT OR IGNORE INTO candidate_profiles (profile_id, candidate, resume_raw)
        VALUES (?, ?, ?)
      `).run(data.profile_id, JSON.stringify({ name: "Candidate" }), "");
    } catch {
      // Safe ignore
    }
  }

  if (existing) {
    const normalizedLastError =
      data.last_error === "" ? null : data.last_error !== undefined ? data.last_error : existing.last_error;
    const updated: PipelineJobRecord = {
      ...existing,
      ...data,
      last_error: normalizedLastError,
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
      job_type: (row.job_type as Job["job_type"]) || "unknown",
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
          search_id=COALESCE(excluded.search_id, jobs.search_id),
          scraped_at=COALESCE(excluded.scraped_at, jobs.scraped_at),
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
      service: r.service as AuditEvent["service"],
      type: r.type as AuditEvent["type"],
      ref: r.ref ? JSON.parse(r.ref as string) : undefined,
      actor: r.actor as AuditEvent["actor"],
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
  let bulletDecisions: BulletDecisionRecord[] = [];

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

    try {
      bulletDecisions = db
        .prepare("SELECT bullet_id, action, final_text, decided_at FROM bullet_decisions WHERE run_id = ?")
        .all(pJob.run_id) as BulletDecisionRecord[];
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
    bullet_decisions: bulletDecisions,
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
      search_id = COALESCE(EXCLUDED.search_id, jobs.search_id),
      scraped_at = COALESCE(EXCLUDED.scraped_at, jobs.scraped_at),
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

function safePgJsonb(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "string") {
    try {
      JSON.parse(val);
      return val;
    } catch {
      return JSON.stringify(val);
    }
  }
  return JSON.stringify(val);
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

  const hasLastError = data.last_error !== undefined;
  const normalizedLastError =
    data.last_error === "" || data.last_error === null ? null : safePgJsonb(data.last_error);

  const query = `
    INSERT INTO pipeline_jobs (job_id, profile_id, state, run_id, draft_id, match_score, last_error, updated_at)
    VALUES ($1, $2, COALESCE($3, 'discovered'), $4, $5, $6, $7, $8)
    ON CONFLICT (job_id) DO UPDATE SET
      profile_id = COALESCE(EXCLUDED.profile_id, pipeline_jobs.profile_id),
      state = COALESCE($3, pipeline_jobs.state),
      run_id = COALESCE(EXCLUDED.run_id, pipeline_jobs.run_id),
      draft_id = COALESCE(EXCLUDED.draft_id, pipeline_jobs.draft_id),
      match_score = COALESCE(EXCLUDED.match_score, pipeline_jobs.match_score),
      last_error = CASE WHEN $9 THEN EXCLUDED.last_error ELSE pipeline_jobs.last_error END,
      updated_at = EXCLUDED.updated_at
    RETURNING *;
  `;

  const values = [
    data.job_id,
    data.profile_id ?? null,
    data.state ?? null,
    data.run_id ?? null,
    data.draft_id ?? null,
    data.match_score ?? null,
    normalizedLastError,
    now,
    hasLastError,
  ];

  let res;
  try {
    res = await pool.query(query, values);
  } catch (err: unknown) {
    const pgErr = err as { code?: string; message?: string };
    const msg = String(pgErr?.message || "");
    if (pgErr?.code === "23503" || msg.toLowerCase().includes("foreign key")) {
      // Sub-service run_id/draft_id may live only in SQLite fallback; retry clearing unresolvable FK refs
      let safeProfileId = data.profile_id ?? null;
      let safeRunId = data.run_id ?? null;
      let safeDraftId = data.draft_id ?? null;
      if (safeRunId) {
        const r = await pool.query("SELECT 1 FROM tailoring_runs WHERE run_id = $1 LIMIT 1;", [safeRunId]).catch(() => null);
        if (!r || r.rows.length === 0) safeRunId = null;
      }
      if (safeDraftId) {
        const d = await pool.query("SELECT 1 FROM outreach_drafts WHERE draft_id = $1 LIMIT 1;", [safeDraftId]).catch(() => null);
        if (!d || d.rows.length === 0) safeDraftId = null;
      }
      if (safeProfileId) {
        const p = await pool.query("SELECT 1 FROM candidate_profiles WHERE profile_id = $1 LIMIT 1;", [safeProfileId]).catch(() => null);
        if (!p || p.rows.length === 0) safeProfileId = null;
      }
      res = await pool.query(query, [
        data.job_id,
        safeProfileId,
        data.state ?? null,
        safeRunId,
        safeDraftId,
        data.match_score ?? null,
        normalizedLastError,
        now,
        hasLastError,
      ]);
    } else {
      throw err;
    }
  }

  const row = res.rows[0];
  return {
    job_id: row.job_id,
    profile_id: row.profile_id,
    state: row.state,
    run_id: row.run_id,
    draft_id: row.draft_id,
    match_score: row.match_score,
    last_error: typeof row.last_error === "string" ? row.last_error : (row.last_error ? JSON.stringify(row.last_error) : null),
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
  try {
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
    const pgRows: PipelineJobRecord[] = res.rows.map((row) => ({
      job_id: row.job_id,
      profile_id: row.profile_id,
      state: row.state,
      run_id: row.run_id,
      draft_id: row.draft_id,
      match_score: row.match_score,
      last_error: typeof row.last_error === "string" ? row.last_error : (row.last_error ? JSON.stringify(row.last_error) : null),
      updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
    }));

    // Merge newer local SQLite rows so hybrid fallback updates (e.g. sent/tailored) are never lost
    const localRows = listPipelineJobs(filter);
    const merged = new Map<string, PipelineJobRecord>();
    for (const r of pgRows) merged.set(r.job_id, r);
    for (const lr of localRows) {
      const existing = merged.get(lr.job_id);
      if (!existing) {
        merged.set(lr.job_id, lr);
      } else {
        const pgTs = existing.updated_at ? Date.parse(existing.updated_at) : 0;
        const localTs = lr.updated_at ? Date.parse(lr.updated_at) : 0;
        if (localTs > pgTs) {
          merged.set(lr.job_id, {
            ...existing,
            ...lr,
            run_id: lr.run_id || existing.run_id,
            draft_id: lr.draft_id || existing.draft_id,
          });
        }
      }
    }
    return Array.from(merged.values()).sort((a, b) => {
      const tA = a.updated_at ? Date.parse(a.updated_at) : 0;
      const tB = b.updated_at ? Date.parse(b.updated_at) : 0;
      return tB - tA;
    });
  } catch (err) {
    console.warn("[pipeline-db-pg] listPipelineJobsAsync fallback to SQLite:", (err as Error).message);
    return listPipelineJobs(filter);
  }
}

export async function getPipelineJobAsync(jobId: string): Promise<PipelineJobRecord | null> {
  const local = getPipelineJob(jobId);
  if (!isPostgresConfigured()) {
    return local;
  }
  try {
    const pool = getPgPool();
    const res = await pool.query("SELECT * FROM pipeline_jobs WHERE job_id = $1 LIMIT 1;", [jobId]);
    if (!res.rows[0]) return local;
    const row = res.rows[0];
    const pgRecord: PipelineJobRecord = {
      job_id: row.job_id,
      profile_id: row.profile_id,
      state: row.state,
      run_id: row.run_id,
      draft_id: row.draft_id,
      match_score: row.match_score,
      last_error: typeof row.last_error === "string" ? row.last_error : (row.last_error ? JSON.stringify(row.last_error) : null),
      updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
    };
    const localTs = local?.updated_at ? Date.parse(local.updated_at) : 0;
    const pgTs = pgRecord.updated_at ? Date.parse(pgRecord.updated_at) : 0;
    if (local && localTs > pgTs) {
      return local;
    }
    return {
      ...pgRecord,
      profile_id: pgRecord.profile_id || local?.profile_id || null,
      run_id: pgRecord.run_id || local?.run_id || null,
      draft_id: pgRecord.draft_id || local?.draft_id || null,
    };
  } catch (err) {
    console.warn("[pipeline-db-pg] getPipelineJobAsync fallback to SQLite:", (err as Error).message);
    return local;
  }
}

export async function getJobAsync(jobId: string): Promise<Job | null> {
  if (!isPostgresConfigured()) {
    return getJob(jobId);
  }
  try {
    const pool = getPgPool();
    const res = await pool.query("SELECT * FROM jobs WHERE job_id = $1 LIMIT 1;", [jobId]);
    const row = res.rows[0];
    if (!row) return getJob(jobId);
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
  } catch (err) {
    console.warn("[pipeline-db-pg] getJobAsync fallback to SQLite:", (err as Error).message);
    return getJob(jobId);
  }
}

function mapJobRow(row: Record<string, unknown>): Job {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const parseList = <T,>(v: unknown): T[] => {
    if (Array.isArray(v)) return v as T[];
    if (typeof v === "string") {
      try {
        return JSON.parse(v) as T[];
      } catch {
        return [];
      }
    }
    return [];
  };
  const title = str(row.title);
  const company = str(row.company);
  const source = str(row.source);
  const url = str(row.url);
  const applyUrl = typeof row.apply_url === "string" ? row.apply_url : null;
  const scrapedRaw = row.scraped_at;
  return {
    job_id: str(row.job_id),
    search_id: typeof row.search_id === "string" ? row.search_id : undefined,
    title,
    company,
    location: str(row.location),
    description: str(row.description),
    description_html_removed: Boolean(row.description_html_removed),
    salary: str(row.salary) || "Not specified",
    url: getSafeJobUrl({
      url,
      apply_url: applyUrl,
      source,
      title,
      company,
    }),
    apply_url: applyUrl,
    posted_date: typeof row.posted_date === "string" ? row.posted_date : null,
    job_type: (typeof row.job_type === "string" ? row.job_type : "unknown") as Job["job_type"],
    tags: parseList<string>(row.tags),
    source,
    also_found_on: parseList<string>(row.also_found_on),
    scraped_at: scrapedRaw ? new Date(String(scrapedRaw)).toISOString() : new Date().toISOString(),
    listing_contacts: parseList<Job["listing_contacts"][number]>(row.listing_contacts),
  };
}

export async function getJobsMapAsync(jobIds: string[]): Promise<Map<string, Job>> {
  const result = new Map<string, Job>();
  const cleanIds = Array.from(new Set(jobIds.filter(Boolean)));
  if (cleanIds.length === 0) return result;

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      const res = await pool.query("SELECT * FROM jobs WHERE job_id = ANY($1::text[]);", [cleanIds]);
      for (const row of res.rows) {
        result.set(String(row.job_id), mapJobRow(row));
      }
    } catch (err) {
      console.warn("[pipeline-db-pg] getJobsMapAsync error:", (err as Error).message);
    }
  }

  const missing = cleanIds.filter((id) => !result.has(id));
  if (missing.length > 0) {
    try {
      const db = getDatabase();
      const placeholders = missing.map(() => "?").join(",");
      const rows = db
        .prepare(`SELECT * FROM jobs WHERE job_id IN (${placeholders})`)
        .all(...missing) as Array<Record<string, unknown>>;
      for (const row of rows) {
        result.set(String(row.job_id), mapJobRow(row));
      }
    } catch {
      // Safe fallback
    }
  }

  return result;
}

export async function getJobIdsBySearchIdAsync(searchId: string): Promise<Set<string>> {
  const result = new Set<string>();
  const cleanSearchId = searchId.trim();
  if (!cleanSearchId) return result;

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      const res = await pool.query("SELECT job_id FROM jobs WHERE search_id = $1;", [cleanSearchId]);
      for (const row of res.rows) {
        if (row.job_id) result.add(String(row.job_id));
      }
    } catch (err) {
      console.warn("[pipeline-db-pg] getJobIdsBySearchIdAsync error:", (err as Error).message);
    }
  }

  try {
    const db = getDatabase();
    const rows = db
      .prepare("SELECT job_id FROM jobs WHERE search_id = ?")
      .all(cleanSearchId) as Array<{ job_id?: string }>;
    for (const row of rows) {
      if (row.job_id) result.add(String(row.job_id));
    }
  } catch {
    // Safe fallback
  }

  return result;
}

export async function upsertSearchRecordAsync(searchId: string, query: string): Promise<void> {
  const cleanId = searchId?.trim();
  if (!cleanId) return;
  const now = new Date().toISOString();
  try {
    const db = getDatabase();
    db.prepare(
      `INSERT INTO searches (search_id, query, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(search_id) DO UPDATE SET query = excluded.query, created_at = excluded.created_at;`
    ).run(cleanId, query, now);
  } catch {
    // Safe fallback
  }

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      await pool.query(
        `INSERT INTO searches (search_id, query, created_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (search_id) DO UPDATE SET query = EXCLUDED.query, created_at = EXCLUDED.created_at;`,
        [cleanId, query, now]
      );
    } catch {
      // Safe fallback
    }
  }
}

export async function getLatestSearchAsync(): Promise<{
  search_id: string;
  query: string;
  created_at: string | null;
} | null> {
  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      const res = await pool.query(
        "SELECT search_id, query, created_at FROM searches ORDER BY created_at DESC LIMIT 1;"
      );
      const row = res.rows[0];
      if (row) {
        return {
          search_id: row.search_id,
          query: row.query,
          created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
        };
      }
    } catch {
      // Fall back to SQLite
    }
  }

  try {
    const db = getDatabase();
    const row = db
      .prepare("SELECT search_id, query, created_at FROM searches ORDER BY created_at DESC LIMIT 1;")
      .get() as { search_id: string; query: string; created_at?: string } | undefined;
    if (!row) return null;
    return {
      search_id: row.search_id,
      query: row.query,
      created_at: row.created_at || null,
    };
  } catch {
    return null;
  }
}

export async function ingestDiscoveredJobsAsync(
  jobs: Job[],
  searchId: string,
  profileId?: string
): Promise<string[]> {
  if (!jobs || jobs.length === 0) return [];
  const now = new Date().toISOString();
  const newlyAddedIds: string[] = [];

  // 1. Local SQLite batch transaction
  try {
    const db = getDatabase();
    try {
      db.prepare("INSERT OR IGNORE INTO searches (search_id, query, created_at) VALUES (?, ?, ?)").run(
        searchId,
        jobs[0]?.title || "Job Search",
        now
      );
    } catch {}
    if (profileId) {
      try {
        db.prepare(
          "INSERT OR IGNORE INTO candidate_profiles (profile_id, candidate, resume_raw) VALUES (?, ?, ?)"
        ).run(profileId, JSON.stringify({ name: "Candidate" }), "");
      } catch {}
    }
    const upsertJobStmt = db.prepare(`
      INSERT INTO jobs (
        job_id, search_id, title, company, location, description,
        description_html_removed, salary, url, apply_url, posted_date,
        job_type, tags, source, also_found_on, listing_contacts, scraped_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        search_id = COALESCE(excluded.search_id, jobs.search_id),
        scraped_at = COALESCE(excluded.scraped_at, jobs.scraped_at),
        title = excluded.title,
        company = CASE WHEN excluded.company NOT IN ('', 'N/A', 'Startup (Wellfound)') THEN excluded.company ELSE jobs.company END,
        location = CASE WHEN excluded.location != '' THEN excluded.location ELSE jobs.location END,
        description = CASE WHEN length(excluded.description) >= length(jobs.description) THEN excluded.description ELSE jobs.description END,
        salary = CASE WHEN excluded.salary != 'Not specified' THEN excluded.salary ELSE jobs.salary END,
        url = COALESCE(excluded.url, jobs.url),
        apply_url = COALESCE(excluded.apply_url, jobs.apply_url),
        posted_date = COALESCE(excluded.posted_date, jobs.posted_date),
        job_type = CASE WHEN excluded.job_type != 'unknown' THEN excluded.job_type ELSE jobs.job_type END,
        tags = CASE WHEN excluded.tags != '[]' THEN excluded.tags ELSE jobs.tags END,
        source = excluded.source,
        also_found_on = CASE WHEN excluded.also_found_on != '[]' THEN excluded.also_found_on ELSE jobs.also_found_on END,
        listing_contacts = CASE WHEN excluded.listing_contacts != '[]' THEN excluded.listing_contacts ELSE jobs.listing_contacts END
    `);
    const checkPjStmt = db.prepare("SELECT job_id FROM pipeline_jobs WHERE job_id = ?");
    const insertPjStmt = db.prepare(
      "INSERT OR IGNORE INTO pipeline_jobs (job_id, profile_id, state, updated_at) VALUES (?, ?, 'discovered', ?)"
    );

    const tx = db.transaction((batch: Job[]) => {
      for (const rawJob of batch) {
        const sId = rawJob.search_id || searchId;
        upsertJobStmt.run(
          rawJob.job_id,
          sId,
          rawJob.title,
          rawJob.company,
          rawJob.location,
          rawJob.description,
          rawJob.description_html_removed ? 1 : 0,
          rawJob.salary || "Not specified",
          rawJob.url,
          rawJob.apply_url ?? null,
          rawJob.posted_date ?? null,
          rawJob.job_type || "unknown",
          JSON.stringify(rawJob.tags || []),
          rawJob.source,
          JSON.stringify(rawJob.also_found_on || []),
          JSON.stringify(rawJob.listing_contacts || []),
          rawJob.scraped_at || now
        );
        const existing = checkPjStmt.get(rawJob.job_id);
        if (!existing) {
          insertPjStmt.run(rawJob.job_id, profileId ?? null, now);
          newlyAddedIds.push(rawJob.job_id);
        }
      }
    });
    tx(jobs);
  } catch (err) {
    console.warn("[pipeline-db] ingestDiscoveredJobsAsync SQLite error:", (err as Error).message);
  }

  // 2. PostgreSQL batch upsert (2 queries instead of 4N queries)
  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      await pool.query(
        `INSERT INTO searches (search_id, query, created_at) VALUES ($1, $2, $3) ON CONFLICT (search_id) DO NOTHING;`,
        [searchId, jobs[0]?.title || "Job Search", now]
      ).catch(() => {});

      const jobIds = jobs.map((j) => j.job_id);
      const searchIds = jobs.map((j) => j.search_id || searchId);
      const titles = jobs.map((j) => j.title);
      const companies = jobs.map((j) => j.company);
      const locations = jobs.map((j) => j.location);
      const descriptions = jobs.map((j) => j.description);
      const htmlRemoved = jobs.map((j) => j.description_html_removed ?? true);
      const salaries = jobs.map((j) => j.salary || "Not specified");
      const urls = jobs.map((j) => j.url);
      const applyUrls = jobs.map((j) => j.apply_url ?? null);
      const postedDates = jobs.map((j) => j.posted_date ?? null);
      const jobTypes = jobs.map((j) => j.job_type || "unknown");
      const tagsJson = jobs.map((j) => JSON.stringify(j.tags || []));
      const sources = jobs.map((j) => j.source);
      const alsoFoundOnJson = jobs.map((j) => JSON.stringify(j.also_found_on || []));
      const contactsJson = jobs.map((j) => JSON.stringify(j.listing_contacts || []));
      const scrapedAts = jobs.map((j) => j.scraped_at || now);

      await pool.query(
        `INSERT INTO jobs (
          job_id, search_id, title, company, location, description,
          description_html_removed, salary, url, apply_url, posted_date,
          job_type, tags, source, also_found_on, listing_contacts, scraped_at
        )
        SELECT * FROM unnest(
          $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
          $7::boolean[], $8::text[], $9::text[], $10::text[], $11::text[],
          $12::text[], $13::jsonb[], $14::text[], $15::jsonb[], $16::jsonb[], $17::timestamptz[]
        )
        ON CONFLICT (job_id) DO UPDATE SET
          search_id = COALESCE(EXCLUDED.search_id, jobs.search_id),
          scraped_at = COALESCE(EXCLUDED.scraped_at, jobs.scraped_at),
          title = EXCLUDED.title,
          company = CASE WHEN EXCLUDED.company NOT IN ('', 'N/A', 'Startup (Wellfound)') THEN EXCLUDED.company ELSE jobs.company END,
          location = CASE WHEN EXCLUDED.location != '' THEN EXCLUDED.location ELSE jobs.location END,
          description = CASE WHEN length(EXCLUDED.description) >= length(jobs.description) THEN EXCLUDED.description ELSE jobs.description END,
          salary = CASE WHEN EXCLUDED.salary != 'Not specified' THEN EXCLUDED.salary ELSE jobs.salary END,
          url = COALESCE(EXCLUDED.url, jobs.url),
          apply_url = COALESCE(EXCLUDED.apply_url, jobs.apply_url),
          posted_date = COALESCE(EXCLUDED.posted_date, jobs.posted_date),
          job_type = CASE WHEN EXCLUDED.job_type != 'unknown' THEN EXCLUDED.job_type ELSE jobs.job_type END,
          tags = CASE WHEN EXCLUDED.tags::text != '[]' THEN EXCLUDED.tags ELSE jobs.tags END,
          source = EXCLUDED.source,
          also_found_on = CASE WHEN EXCLUDED.also_found_on::text != '[]' THEN EXCLUDED.also_found_on ELSE jobs.also_found_on END,
          listing_contacts = CASE WHEN EXCLUDED.listing_contacts::text != '[]' THEN EXCLUDED.listing_contacts ELSE jobs.listing_contacts END;`,
        [
          jobIds, searchIds, titles, companies, locations, descriptions,
          htmlRemoved, salaries, urls, applyUrls, postedDates,
          jobTypes, tagsJson, sources, alsoFoundOnJson, contactsJson, scrapedAts,
        ]
      );

      if (profileId) {
        await pool.query(
          `INSERT INTO candidate_profiles (profile_id, candidate, resume_raw)
           VALUES ($1, $2, $3) ON CONFLICT (profile_id) DO NOTHING;`,
          [profileId, JSON.stringify({ name: "Candidate" }), ""]
        ).catch(() => {});
      }

      await pool.query(
        `INSERT INTO pipeline_jobs (job_id, profile_id, state, updated_at)
         SELECT jid, $2::text, 'discovered', $3::timestamptz
         FROM unnest($1::text[]) AS jid
         ON CONFLICT (job_id) DO NOTHING;`,
        [jobIds, profileId ?? null, now]
      );
    } catch (err) {
      console.warn("[pipeline-db-pg] ingestDiscoveredJobsAsync error:", (err as Error).message);
    }
  }

  return newlyAddedIds;
}

export async function syncSearchJobsToPipelineAsync(searchId?: string): Promise<void> {
  if (!searchId) return;
  const now = new Date().toISOString();
  try {
    const db = getDatabase();
    db.prepare(
      `INSERT OR IGNORE INTO pipeline_jobs (job_id, state, updated_at)
       SELECT job_id, 'discovered', ? FROM jobs WHERE search_id = ?;`
    ).run(now, searchId);
  } catch {}

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      await pool.query(
        `INSERT INTO pipeline_jobs (job_id, state, updated_at)
         SELECT job_id, 'discovered', $2::timestamptz FROM jobs WHERE search_id = $1
         ON CONFLICT (job_id) DO NOTHING;`,
        [searchId, now]
      );
    } catch {}
  }
}

export async function batchUpdateMatchScoresAsync(
  updates: Array<{ job_id: string; match_score: number }>
): Promise<void> {
  if (updates.length === 0) return;

  try {
    const db = getDatabase();
    const stmt = db.prepare("UPDATE pipeline_jobs SET match_score = ?, updated_at = ? WHERE job_id = ?");
    const now = new Date().toISOString();
    const tx = db.transaction((items: Array<{ job_id: string; match_score: number }>) => {
      for (const item of items) {
        stmt.run(item.match_score, now, item.job_id);
      }
    });
    tx(updates);
  } catch {
    // Safe ignore
  }

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      const ids = updates.map((u) => u.job_id);
      const scores = updates.map((u) => Math.round(u.match_score));
      await pool.query(
        `UPDATE pipeline_jobs AS pj
         SET match_score = v.score, updated_at = CURRENT_TIMESTAMP
         FROM UNNEST($1::text[], $2::int[]) AS v(job_id, score)
         WHERE pj.job_id = v.job_id;`,
        [ids, scores]
      );
    } catch (err) {
      console.warn("[pipeline-db-pg] batchUpdateMatchScoresAsync error:", (err as Error).message);
    }
  }
}

export async function getJobsMetaMapAsync(
  jobIds: string[]
): Promise<Map<string, { title: string; company: string; location: string; source: string; url: string }>> {
  const result = new Map<string, { title: string; company: string; location: string; source: string; url: string }>();
  const cleanIds = Array.from(new Set(jobIds.filter(Boolean)));
  if (cleanIds.length === 0) return result;

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      const res = await pool.query(
        "SELECT job_id, title, company, location, source, url FROM jobs WHERE job_id = ANY($1::text[]);",
        [cleanIds]
      );
      for (const row of res.rows) {
        result.set(row.job_id, {
          title: row.title,
          company: row.company,
          location: row.location,
          source: row.source,
          url: row.url || "",
        });
      }
    } catch (err) {
      console.warn("[pipeline-db-pg] getJobsMetaMapAsync error:", (err as Error).message);
    }
  }

  // Fill any missing entries from local SQLite
  const missing = cleanIds.filter((id) => !result.has(id));
  if (missing.length > 0) {
    try {
      const db = getDatabase();
      const placeholders = missing.map(() => "?").join(",");
      const rows = db
        .prepare(`SELECT job_id, title, company, location, source, url FROM jobs WHERE job_id IN (${placeholders})`)
        .all(...missing) as Array<{ job_id: string; title: string; company: string; location: string; source: string; url: string }>;
      for (const row of rows) {
        result.set(row.job_id, {
          title: row.title,
          company: row.company,
          location: row.location,
          source: row.source,
          url: row.url || "",
        });
      }
    } catch {
      // Safe fallback
    }
  }

  return result;
}

export async function deleteJobPermanentlyAsync(jobId: string): Promise<void> {
  const db = getDatabase();
  try {
    db.prepare("DELETE FROM events WHERE job_id = ?").run(jobId);
  } catch (err) {
    if (isImmutableEventsError(err)) {
      throw new EventsImmutableError(
        "Cannot delete audit events for this job because the events table is append-only (prevent_events_delete)."
      );
    }
    throw err;
  }
  db.prepare("DELETE FROM outreach_drafts WHERE job_id = ?").run(jobId);
  db.prepare("DELETE FROM evidence_ledgers WHERE job_id = ?").run(jobId);
  db.prepare("DELETE FROM tailoring_runs WHERE job_id = ?").run(jobId);
  db.prepare("DELETE FROM pipeline_jobs WHERE job_id = ?").run(jobId);
  db.prepare("DELETE FROM jobs WHERE job_id = ?").run(jobId);

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      await pool.query("DELETE FROM events WHERE job_id = $1;", [jobId]);
      await pool.query("DELETE FROM outreach_drafts WHERE job_id = $1;", [jobId]);
      await pool.query("DELETE FROM evidence_ledgers WHERE job_id = $1;", [jobId]);
      await pool.query("DELETE FROM tailoring_runs WHERE job_id = $1;", [jobId]);
      await pool.query("DELETE FROM pipeline_jobs WHERE job_id = $1;", [jobId]);
      await pool.query("DELETE FROM jobs WHERE job_id = $1;", [jobId]);
    } catch (err) {
      if (isImmutableEventsError(err)) {
        throw new EventsImmutableError(
          "Cannot delete audit events for this job because Postgres events are append-only."
        );
      }
      throw err;
    }
  }
}

export async function updateJobEnrichmentAsync(
  jobId: string,
  updates: {
    description: string;
    tags?: string[];
    company?: string;
    listing_contacts?: Array<{ kind: string; value: string; origin: string }>;
  }
): Promise<void> {
  if (!jobId || !updates.description) return;
  const existing = getJob(jobId) || (await getJobAsync(jobId).catch(() => null));
  const mergedTags = Array.from(
    new Set([
      ...((existing?.tags as string[] | undefined) || []).map((t) => String(t).toLowerCase()),
      ...(updates.tags || []).map((t) => String(t).toLowerCase()),
    ].filter(Boolean))
  );
  const cleanCompany =
    updates.company && (!existing?.company || existing.company === "Startup (Wellfound)" || existing.company === "N/A")
      ? updates.company
      : existing?.company;
  const contacts =
    updates.listing_contacts && updates.listing_contacts.length > 0
      ? updates.listing_contacts
      : existing?.listing_contacts || [];

  try {
    const db = getDatabase();
    db.prepare(
      `UPDATE jobs
       SET description = ?, tags = ?, company = COALESCE(?, company), listing_contacts = ?
       WHERE job_id = ?`
    ).run(
      updates.description,
      JSON.stringify(mergedTags),
      cleanCompany || null,
      JSON.stringify(contacts),
      jobId
    );
  } catch {}

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      await pool.query(
        `UPDATE jobs
         SET description = $2,
             tags = $3::jsonb,
             company = COALESCE($4, company),
             listing_contacts = $5::jsonb
         WHERE job_id = $1;`,
        [jobId, updates.description, JSON.stringify(mergedTags), cleanCompany || null, JSON.stringify(contacts)]
      );
    } catch (err) {
      console.warn("[pipeline-db-pg] updateJobEnrichmentAsync error:", (err as Error).message);
    }
  }
}

export async function deleteEventsAsync(eventIds: string[]): Promise<void> {
  const cleanIds = Array.from(new Set(eventIds.filter(Boolean)));
  if (cleanIds.length === 0) return;

  try {
    const db = getDatabase();
    const placeholders = cleanIds.map(() => "?").join(",");
    db.prepare(`DELETE FROM events WHERE event_id IN (${placeholders})`).run(...cleanIds);
  } catch (err) {
    if (isImmutableEventsError(err)) {
      throw new EventsImmutableError(
        "Audit events are append-only and cannot be deleted (prevent_events_delete trigger)."
      );
    }
    throw err;
  }

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      await pool.query("DELETE FROM events WHERE event_id = ANY($1::text[]);", [cleanIds]);
    } catch (err) {
      if (isImmutableEventsError(err)) {
        throw new EventsImmutableError(
          "Audit events are append-only and cannot be deleted from PostgreSQL."
        );
      }
      throw err;
    }
  }
}

export async function getEventsAsync(jobId?: string, limit = 100): Promise<AuditEvent[]> {
  if (!isPostgresConfigured()) {
    return getEvents(jobId, limit);
  }
  try {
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
  } catch (err) {
    console.warn("[pipeline-db-pg] getEventsAsync fallback to SQLite:", (err as Error).message);
    return getEvents(jobId, limit);
  }
}

export async function getDetailedJobAsync(jobId: string): Promise<DetailedPipelineJob | null> {
  if (!isPostgresConfigured()) {
    return getDetailedJob(jobId);
  }
  const pJob = await getPipelineJobAsync(jobId);
  if (!pJob) return null;

  const localDetailed = getDetailedJob(jobId);
  try {
    const pool = getPgPool();
    const [job, events, run, ledger, draft, bulletDecisions] = await Promise.all([
      getJobAsync(jobId),
      getEventsAsync(jobId),
      pJob.run_id
        ? pool
            .query("SELECT * FROM tailoring_runs WHERE run_id = $1 LIMIT 1;", [pJob.run_id])
            .then((runRes) => {
              const runRow = runRes.rows[0];
              if (!runRow) return undefined;
              return {
                ...runRow,
                steps: typeof runRow.steps === "string" ? JSON.parse(runRow.steps) : runRow.steps,
                jd_profile: typeof runRow.jd_profile === "string" ? JSON.parse(runRow.jd_profile) : runRow.jd_profile,
                original_score: typeof runRow.original_score === "string" ? JSON.parse(runRow.original_score) : runRow.original_score,
                tailored_resume: typeof runRow.tailored_resume === "string" ? JSON.parse(runRow.tailored_resume) : runRow.tailored_resume,
                tailored_score: typeof runRow.tailored_score === "string" ? JSON.parse(runRow.tailored_score) : runRow.tailored_score,
                gaps: typeof runRow.gaps === "string" ? JSON.parse(runRow.gaps) : runRow.gaps,
                artifacts: typeof runRow.artifacts === "string" ? JSON.parse(runRow.artifacts) : runRow.artifacts,
              } as Record<string, unknown>;
            })
            .catch(() => undefined)
        : Promise.resolve(undefined),
      pJob.run_id
        ? pool
            .query("SELECT ledger FROM evidence_ledgers WHERE run_id = $1 LIMIT 1;", [pJob.run_id])
            .then((ledgerRes) => {
              const ledgerRow = ledgerRes.rows[0];
              if (!ledgerRow) return undefined;
              return (
                typeof ledgerRow.ledger === "string" ? JSON.parse(ledgerRow.ledger) : ledgerRow.ledger
              ) as Record<string, unknown>;
            })
            .catch(() => undefined)
        : Promise.resolve(undefined),
      pJob.draft_id
        ? pool
            .query("SELECT * FROM outreach_drafts WHERE draft_id = $1 LIMIT 1;", [pJob.draft_id])
            .then((draftRes) => {
              const draftRow = draftRes.rows[0];
              if (!draftRow) return undefined;
              return {
                ...draftRow,
                validation: typeof draftRow.validation === "string" ? JSON.parse(draftRow.validation) : draftRow.validation,
                guards: typeof draftRow.guards === "string" ? JSON.parse(draftRow.guards) : draftRow.guards,
              } as Record<string, unknown>;
            })
            .catch(() => undefined)
        : Promise.resolve(undefined),
      pJob.run_id
        ? pool
            .query("SELECT bullet_id, action, final_text, decided_at FROM bullet_decisions WHERE run_id = $1;", [pJob.run_id])
            .then((bdRes) => bdRes.rows as BulletDecisionRecord[])
            .catch(() => [] as BulletDecisionRecord[])
        : Promise.resolve([] as BulletDecisionRecord[]),
    ]);

    // Merge SQLite run/ledger/draft if Postgres lacked them (e.g. local hybrid runs)
    const resolvedLedger =
      ledger ||
      localDetailed?.ledger ||
      (await getEvidenceLedgerAsync(pJob.run_id, jobId).catch(() => null)) ||
      undefined;
    const resolvedDecisions =
      bulletDecisions.length > 0 ? bulletDecisions : localDetailed?.bullet_decisions || [];
    return {
      ...pJob,
      job: job || localDetailed?.job || undefined,
      run: run || localDetailed?.run,
      draft: draft || localDetailed?.draft,
      ledger: resolvedLedger,
      bullet_decisions: resolvedDecisions,
      events: events.length > 0 ? events : localDetailed?.events || [],
    };
  } catch (err) {
    tripPgCooldown(err);
    console.warn("[pipeline-db-pg] getDetailedJobAsync fallback to SQLite:", (err as Error).message);
    return localDetailed || { ...pJob };
  }
}

export interface StoredCandidateProfile {
  profile_id: string;
  candidate: { name?: string; email?: string; portfolio_url?: string | null; linkedin_url?: string | null };
  resume_raw: string;
  resume_format: string;
  resume_profile?: Record<string, unknown> | null;
  target_roles: string[];
  target_locations: string[];
}

export function getCandidateProfileSync(profileId = "prof_default"): StoredCandidateProfile | null {
  try {
    const db = getDatabase();
    const row = db.prepare(
      "SELECT profile_id, candidate, resume_raw, resume_format, resume_profile, target_roles, target_locations FROM candidate_profiles WHERE profile_id = ?"
    ).get(profileId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const parseJson = <T,>(v: unknown, fallback: T): T => {
      if (!v) return fallback;
      if (typeof v !== "string") return v as T;
      try { return JSON.parse(v) as T; } catch { return fallback; }
    };
    return {
      profile_id: row.profile_id as string,
      candidate: parseJson(row.candidate, {}),
      resume_raw: (row.resume_raw as string) || "",
      resume_format: (row.resume_format as string) || "text",
      resume_profile: parseJson(row.resume_profile, null),
      target_roles: parseJson(row.target_roles, []),
      target_locations: parseJson(row.target_locations, []),
    };
  } catch {
    return null;
  }
}

export async function getCandidateProfileAsync(profileId = "prof_default"): Promise<StoredCandidateProfile | null> {
  if (!isPostgresConfigured()) {
    return getCandidateProfileSync(profileId);
  }
  try {
    const pool = getPgPool();
    const res = await pool.query(
      "SELECT profile_id, candidate, resume_raw, resume_format, resume_profile, target_roles, target_locations FROM candidate_profiles WHERE profile_id = $1 LIMIT 1;",
      [profileId]
    );
    const row = res.rows[0];
    if (!row) {
      return getCandidateProfileSync(profileId);
    }
    const parseJson = <T,>(v: unknown, fallback: T): T => {
      if (!v) return fallback;
      if (typeof v !== "string") return v as T;
      try { return JSON.parse(v) as T; } catch { return fallback; }
    };
    return {
      profile_id: row.profile_id,
      candidate: parseJson(row.candidate, {}),
      resume_raw: row.resume_raw || "",
      resume_format: row.resume_format || "text",
      resume_profile: parseJson(row.resume_profile, null),
      target_roles: parseJson(row.target_roles, []),
      target_locations: parseJson(row.target_locations, []),
    };
  } catch (err) {
    console.warn("[pipeline-db-pg] getCandidateProfileAsync fallback to SQLite:", (err as Error).message);
    return getCandidateProfileSync(profileId);
  }
}

export async function upsertCandidateProfileAsync(params: {
  profile_id: string;
  candidate: { name: string; email: string };
  resume_raw: string;
  target_roles?: string[];
}): Promise<void> {
  const db = getDatabase();
  const rolesJson = JSON.stringify(params.target_roles || []);
  const candJson = JSON.stringify(params.candidate);

  db.prepare(`
    INSERT INTO candidate_profiles (profile_id, candidate, resume_raw, resume_format, resume_profile, target_roles, target_locations, updated_at)
    VALUES (?, ?, ?, 'text', NULL, ?, '[]', CURRENT_TIMESTAMP)
    ON CONFLICT(profile_id) DO UPDATE SET
      candidate = excluded.candidate,
      resume_raw = excluded.resume_raw,
      resume_format = excluded.resume_format,
      resume_profile = NULL,
      target_roles = excluded.target_roles,
      updated_at = CURRENT_TIMESTAMP
  `).run(params.profile_id, candJson, params.resume_raw, rolesJson);

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      await pool.query(
        `INSERT INTO candidate_profiles (profile_id, candidate, resume_raw, resume_format, resume_profile, target_roles, target_locations, updated_at)
         VALUES ($1, $2::jsonb, $3, 'text', NULL, $4::jsonb, '[]'::jsonb, CURRENT_TIMESTAMP)
         ON CONFLICT (profile_id) DO UPDATE SET
           candidate = EXCLUDED.candidate,
           resume_raw = EXCLUDED.resume_raw,
           resume_format = EXCLUDED.resume_format,
           resume_profile = NULL,
           target_roles = EXCLUDED.target_roles,
           updated_at = CURRENT_TIMESTAMP;`,
        [params.profile_id, candJson, params.resume_raw, rolesJson]
      );
    } catch (err) {
      console.warn("[pipeline-db-pg] upsertCandidateProfileAsync error:", (err as Error).message);
    }
  }
}

export async function resetUnreviewedMatchScoresAsync(): Promise<void> {
  try {
    const db = getDatabase();
    db.prepare(`UPDATE pipeline_jobs SET match_score = NULL WHERE state IN ('discovered', 'matched', 'shortlisted')`).run();
  } catch {}

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      await pool.query(`UPDATE pipeline_jobs SET match_score = NULL WHERE state IN ('discovered', 'matched', 'shortlisted');`);
    } catch (err) {
      console.warn("[pipeline-db-pg] resetUnreviewedMatchScoresAsync error:", (err as Error).message);
    }
  }
}

/**
 * Clears stale pre-scores AND stale un-composed tailoring runs when the user uploads
 * an updated resume, so previously tailored roles use the new resume instead of
 * showing outdated bullets/summary from a prior resume.
 */
export async function resetStaleTailoringOnResumeChangeAsync(): Promise<void> {
  await resetUnreviewedMatchScoresAsync();
  try {
    const db = getDatabase();
    db.prepare(`
      UPDATE pipeline_jobs
      SET state = 'matched', match_score = NULL, run_id = NULL, draft_id = NULL, last_error = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE state IN ('tailor_failed', 'tailored', 'review_complete', 'composed', 'compose_blocked')
    `).run();
  } catch (err) {
    console.warn("[pipeline-db-sqlite] resetStaleTailoringOnResumeChangeAsync error:", (err as Error).message);
  }

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      await pool.query(`
        UPDATE pipeline_jobs
        SET state = 'matched', match_score = NULL, run_id = NULL, draft_id = NULL, last_error = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE state IN ('tailor_failed', 'tailored', 'review_complete', 'composed', 'compose_blocked');
      `);
    } catch (err) {
      console.warn("[pipeline-db-pg] resetStaleTailoringOnResumeChangeAsync error:", (err as Error).message);
    }
  }
}

export async function upsertEvidenceLedgerAsync(runId: string, jobId: string, ledger: unknown): Promise<void> {
  const ledgerJson = JSON.stringify(ledger);
  try {
    getDatabase().prepare(`
      INSERT INTO evidence_ledgers (run_id, job_id, ledger)
      VALUES (?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET ledger = excluded.ledger
    `).run(runId, jobId, ledgerJson);
  } catch (err) {
    console.warn("[pipeline-db-sqlite] upsertEvidenceLedgerAsync error:", (err as Error).message);
  }

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      await pool.query(
        `INSERT INTO evidence_ledgers (run_id, job_id, ledger)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (run_id) DO UPDATE SET ledger = EXCLUDED.ledger;`,
        [runId, jobId, ledgerJson]
      );
    } catch (err) {
      console.warn("[pipeline-db-pg] upsertEvidenceLedgerAsync error:", (err as Error).message);
    }
  }
}

export async function getEvidenceLedgerAsync(
  runId?: string | null,
  jobId?: string | null
): Promise<Record<string, unknown> | null> {
  const parseLedger = (val: unknown) => {
    if (!val) return null;
    if (typeof val === "string") {
      try { return JSON.parse(val); } catch { return null; }
    }
    return val;
  };

  // 1. Check SQLite by run_id
  if (runId) {
    try {
      const row = getDatabase()
        .prepare("SELECT ledger FROM evidence_ledgers WHERE run_id = ?")
        .get(runId) as { ledger: string } | undefined;
      if (row?.ledger) return parseLedger(row.ledger);
    } catch {}
  }

  // 2. Check Postgres by run_id
  if (runId && isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      const res = await pool.query("SELECT ledger FROM evidence_ledgers WHERE run_id = $1 LIMIT 1;", [runId]);
      if (res.rows[0]?.ledger) return parseLedger(res.rows[0].ledger);
    } catch {}
  }

  // 3. Fallback: latest ledger for this job_id (in case run_id drifted between PG and SQLite)
  if (jobId) {
    try {
      const row = getDatabase()
        .prepare("SELECT ledger FROM evidence_ledgers WHERE job_id = ? ORDER BY created_at DESC LIMIT 1")
        .get(jobId) as { ledger: string } | undefined;
      if (row?.ledger) return parseLedger(row.ledger);
    } catch {}

    if (isPostgresConfigured()) {
      try {
        const pool = getPgPool();
        const res = await pool.query(
          "SELECT ledger FROM evidence_ledgers WHERE job_id = $1 ORDER BY created_at DESC LIMIT 1;",
          [jobId]
        );
        if (res.rows[0]?.ledger) return parseLedger(res.rows[0].ledger);
      } catch {}
    }
  }

  return null;
}

export async function upsertBulletDecisionsAsync(
  runId: string,
  decisions: Array<{ bullet_id: string; action: "accept" | "revert" | "edit"; final_text?: string | null }>
): Promise<void> {
  if (!runId || decisions.length === 0) return;
  try {
    const db = getDatabase();
    const stmt = db.prepare(`
      INSERT INTO bullet_decisions (run_id, bullet_id, action, final_text, decided_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(run_id, bullet_id) DO UPDATE SET
        action = excluded.action,
        final_text = excluded.final_text,
        decided_at = CURRENT_TIMESTAMP
    `);
    const tx = db.transaction(() => {
      for (const d of decisions) {
        stmt.run(runId, d.bullet_id, d.action, d.final_text ?? null);
      }
    });
    tx();
  } catch {
    // Ignore if tailoring_runs FK isn't in SQLite yet
  }

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      for (const d of decisions) {
        await pool.query(
          `INSERT INTO bullet_decisions (run_id, bullet_id, action, final_text, decided_at)
           VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
           ON CONFLICT (run_id, bullet_id) DO UPDATE SET
             action = EXCLUDED.action,
             final_text = EXCLUDED.final_text,
             decided_at = CURRENT_TIMESTAMP;`,
          [runId, d.bullet_id, d.action, d.final_text ?? null]
        );
      }
    } catch {
      // Non-fatal mirror
    }
  }
}

export async function getOutreachDraftsMapAsync(
  draftIds: string[]
): Promise<Map<string, { recipient_email: string; subject: string; word_count: number }>> {
  const map = new Map<string, { recipient_email: string; subject: string; word_count: number }>();
  const cleanIds = Array.from(new Set(draftIds.filter(Boolean)));
  if (cleanIds.length === 0) return map;

  try {
    const db = getDatabase();
    const placeholders = cleanIds.map(() => "?").join(",");
    const rows = db
      .prepare(`SELECT draft_id, recipient_email, subject, word_count FROM outreach_drafts WHERE draft_id IN (${placeholders})`)
      .all(...cleanIds) as Array<{ draft_id: string; recipient_email: string; subject: string; word_count: number }>;
    for (const r of rows) {
      map.set(r.draft_id, {
        recipient_email: r.recipient_email || "",
        subject: r.subject || "",
        word_count: r.word_count ?? 0,
      });
    }
  } catch {}

  if (isPostgresConfigured()) {
    try {
      const pool = getPgPool();
      const res = await pool.query(
        "SELECT draft_id, recipient_email, subject, word_count FROM outreach_drafts WHERE draft_id = ANY($1::text[]);",
        [cleanIds]
      );
      for (const r of res.rows) {
        if (!map.has(r.draft_id)) {
          map.set(r.draft_id, {
            recipient_email: r.recipient_email || "",
            subject: r.subject || "",
            word_count: Number(r.word_count ?? 0),
          });
        }
      }
    } catch {}
  }

  return map;
}
