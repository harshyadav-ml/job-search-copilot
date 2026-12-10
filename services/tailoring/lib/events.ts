/**
 * services/tailoring/lib/events.ts
 *
 * Audit Event Emitter for Tailoring Service.
 * Implements Step 1.3 of Unified Job Search & Outreach Pipeline.
 *
 * Rule: Payloads contain lengths and hashes, NEVER raw resume or JD text.
 */

import crypto from "crypto";
import path from "path";
import fs from "fs";
import Database from "better-sqlite3";
import {
  AuditEventSchema,
  type AuditEvent,
  type EventType,
  type AuditEventRef,
  type ErrorDetail,
} from "@copilot/contracts";

const SENSITIVE_KEY_PATTERN = /(resume|jd_text|jd_raw|raw_resume|job_description|^description$|^resume_raw$|^jd$)/i;

/**
 * Computes sha256 hex digest of string or buffer.
 */
function sha256(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Sanitizes an event payload so that raw resume and JD text are never stored.
 * Any sensitive fields or overly long texts are replaced with length and sha256 hash.
 */
export function sanitizePayload<T>(input: T): T {
  if (input === null || input === undefined) {
    return input;
  }

  if (typeof input === "string") {
    // Truncate excessively long arbitrary string values
    if (input.length > 500) {
      return {
        length: input.length,
        sha256: sha256(input),
        note: "sanitized_for_audit",
      } as unknown as T;
    }
    return input;
  }

  if (Array.isArray(input)) {
    return input.map((item) => sanitizePayload(item)) as unknown as T;
  }

  if (typeof input === "object") {
    const sanitizedObj: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        if (typeof value === "string") {
          sanitizedObj[key] = {
            length: value.length,
            sha256: sha256(value),
          };
        } else if (value !== null && value !== undefined) {
          const strVal = typeof value === "object" ? JSON.stringify(value) : String(value);
          sanitizedObj[key] = {
            length: strVal.length,
            sha256: sha256(strVal),
          };
        } else {
          sanitizedObj[key] = value;
        }
      } else {
        sanitizedObj[key] = sanitizePayload(value);
      }
    }
    return sanitizedObj as T;
  }

  return input;
}

/**
 * Generates canonical event_id matching ^[a-zA-Z0-9_-]+$
 */
export function mintEventId(): string {
  const tsHex = Date.now().toString(36);
  const randHex = crypto.randomBytes(6).toString("hex");
  return `evt_${tsHex}_${randHex}`;
}

interface PgPoolLike {
  query(text: string, values?: unknown[]): Promise<unknown>;
  on(event: string, listener: (err: Error) => void): void;
}
let _pgPool: PgPoolLike | null = null;
let _pgDisabledUntil = 0;
let _sqliteDb: Database.Database | null = null;
let _sqliteDbPath: string | null = null;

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

function resolveSqlitePath(): string {
  const dbUrl = (process.env.DATABASE_URL || "").trim();
  const fileFromUrl = dbUrl.startsWith("file:") || dbUrl.startsWith("sqlite:") ? dbUrl : "";
  const envUrl = (process.env.SQLITE_DB_PATH || fileFromUrl || "db/dev.db").trim();
  const clean = envUrl.replace(/^(sqlite:\/\/\/|file:)/, "");
  if (clean === ":memory:" || path.isAbsolute(clean)) {
    return clean;
  }
  return path.resolve(findMonorepoRoot(process.cwd()), clean);
}

function persistToSqlite(event: AuditEvent): void {
  try {
    const dbPath = resolveSqlitePath();
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    if (!_sqliteDb || _sqliteDbPath !== dbPath) {
      if (_sqliteDb) {
        try { _sqliteDb.close(); } catch {}
      }
      _sqliteDb = new Database(dbPath);
      _sqliteDbPath = dbPath;
      _sqliteDb.exec(`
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

    const stmt = _sqliteDb.prepare(`
      INSERT INTO events (event_id, ts, job_id, profile_id, service, type, ref, actor, payload, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      event.event_id,
      event.ts,
      event.job_id ?? null,
      event.profile_id ?? null,
      event.service,
      event.type,
      event.ref ? JSON.stringify(event.ref) : null,
      event.actor,
      JSON.stringify(event.payload ?? {}),
      event.error ? JSON.stringify(event.error) : null
    );
  } catch {
    // Non-fatal fallback
  }
}

async function persistEventToDatabase(event: AuditEvent): Promise<void> {
  const dbUrl = process.env.DATABASE_URL;

  if (dbUrl && (dbUrl.startsWith("postgres://") || dbUrl.startsWith("postgresql://")) && Date.now() >= _pgDisabledUntil) {
    try {
      if (!_pgPool) {
        const pgModule = await import("pg");
        const Pool = pgModule.default?.Pool ?? pgModule.Pool;
        const caCertEnv = process.env.DB_CA_CERT?.trim();
        let ca: string | undefined;
        if (caCertEnv) {
          ca = caCertEnv.includes("-----BEGIN")
            ? caCertEnv.replace(/\\n/g, "\n")
            : fs.existsSync(caCertEnv)
              ? fs.readFileSync(caCertEnv, "utf8")
              : undefined;
        } else {
          const rootCertPath = process.env.PGSSLROOTCERT?.trim();
          if (rootCertPath && fs.existsSync(rootCertPath)) {
            ca = fs.readFileSync(rootCertPath, "utf8");
          }
        }
        const isLocalHost = /@(localhost|127\.0\.0\.1|postgres)(:|\/|$)/i.test(dbUrl);
        const requestsSsl = /sslmode=(require|verify-ca|verify-full|prefer)/i.test(dbUrl);
        const ssl = ca
          ? { rejectUnauthorized: true, ca }
          : /sslmode=disable/i.test(dbUrl) || (isLocalHost && !requestsSsl)
            ? undefined
            : { rejectUnauthorized: true };
        _pgPool = new Pool({
          connectionString: dbUrl,
          ...(ssl ? { ssl } : {}),
          connectionTimeoutMillis: 15000,
          query_timeout: 15000,
          statement_timeout: 15000,
          idleTimeoutMillis: 20000,
          max: 3,
          keepAlive: true,
          keepAliveInitialDelayMillis: 10000,
        });
        _pgPool.on("error", (err: Error) => {
          console.warn("[events:tailoring] PostgreSQL pool error:", err.message);
        });
      }

      const query = `
        INSERT INTO events (event_id, ts, job_id, profile_id, service, type, ref, actor, payload, error)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `;
      const values = [
        event.event_id,
        event.ts,
        event.job_id ?? null,
        event.profile_id ?? null,
        event.service,
        event.type,
        event.ref ? JSON.stringify(event.ref) : null,
        event.actor,
        JSON.stringify(event.payload ?? {}),
        event.error ? JSON.stringify(event.error) : null,
      ];
      await _pgPool.query(query, values);
      return;
    } catch (err: unknown) {
      _pgDisabledUntil = Date.now() + 30000;
      const pgErr = err as { code?: string; message?: string };
      console.warn(
        `[events:tailoring] PostgreSQL unreachable (${pgErr?.code || pgErr?.message || String(err)}); persisting audit events to local SQLite.`
      );
      // Fall through to SQLite persistence
    }
  }

  // SQLite fallback
  persistToSqlite(event);
}

/**
 * Emits an audit event for tailoring service.
 * Supports both emit(type, job_id, ref, payload, actor, error, profile_id)
 * and emit({ type, jobId, ref, payload, actor, error, profileId })
 */
export async function emit(
  typeOrOptions:
    | EventType
    | {
        type: EventType;
        jobId?: string | null;
        job_id?: string | null;
        ref?: AuditEventRef | null;
        payload?: Record<string, unknown> | null;
        actor?: "user" | "system" | "worker";
        error?: ErrorDetail | null;
        profileId?: string | null;
        profile_id?: string | null;
      },
  job_id: string | null = null,
  ref: AuditEventRef | null = null,
  payload: Record<string, unknown> | null = null,
  actor: "user" | "system" | "worker" = "system",
  error: ErrorDetail | null = null,
  profile_id: string | null = null
): Promise<AuditEvent> {
  let eventType: EventType;
  let targetJobId = job_id;
  let targetProfileId = profile_id;
  let targetRef = ref;
  let targetPayload = payload;
  let targetActor = actor;
  let targetError = error;

  if (typeof typeOrOptions === "object" && typeOrOptions !== null) {
    eventType = typeOrOptions.type;
    targetJobId = typeOrOptions.job_id ?? typeOrOptions.jobId ?? null;
    targetProfileId = typeOrOptions.profile_id ?? typeOrOptions.profileId ?? null;
    targetRef = typeOrOptions.ref ?? null;
    targetPayload = typeOrOptions.payload ?? null;
    targetActor = typeOrOptions.actor ?? "system";
    targetError = typeOrOptions.error ?? null;
  } else {
    eventType = typeOrOptions;
  }

  const sanitized = sanitizePayload(targetPayload ?? {});
  const rawEvent = {
    event_id: mintEventId(),
    ts: new Date().toISOString(),
    job_id: targetJobId || null,
    profile_id: targetProfileId || null,
    service: "tailoring" as const,
    type: eventType,
    ref: targetRef || undefined,
    actor: targetActor || "system",
    payload: sanitized,
    error: targetError || null,
  };

  const validatedEvent = AuditEventSchema.parse(rawEvent);
  await persistEventToDatabase(validatedEvent);
  return validatedEvent;
}
