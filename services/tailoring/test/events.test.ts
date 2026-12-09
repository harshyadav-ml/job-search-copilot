import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { emit, sanitizePayload, mintEventId } from "../lib/events.js";

const repoRoot = fs.existsSync(path.resolve(process.cwd(), "db", "schema_sqlite.sql"))
  ? process.cwd()
  : path.resolve(process.cwd(), "../..");
const schemaSqlPath = path.join(repoRoot, "db", "schema_sqlite.sql");

test("mintEventId returns canonical event_id matching ^[a-zA-Z0-9_-]+$", () => {
  const eventId = mintEventId();
  assert.match(eventId, /^[a-zA-Z0-9_-]+$/);
  assert.ok(eventId.startsWith("evt_"));
});

test("sanitizePayload replaces raw resume and JD texts with length and sha256 hash", () => {
  const rawResume = "Alex Chen\nSenior Software Engineer\nExperience at Google...";
  const rawJd = "Looking for a Machine Learning Engineer with Python & Docker...";

  const payload = {
    job_title: "ML Engineer",
    resume_raw: rawResume,
    description: rawJd,
    nested: {
      job_description: rawJd,
      count: 5,
    },
    long_string: "x".repeat(600),
  };

  const sanitized = sanitizePayload(payload) as any;

  // resume_raw sanitized
  assert.equal(typeof sanitized.resume_raw, "object");
  assert.equal(sanitized.resume_raw.length, rawResume.length);
  assert.equal(typeof sanitized.resume_raw.sha256, "string");
  assert.equal(sanitized.resume_raw.sha256.length, 64);

  // description sanitized
  assert.equal(typeof sanitized.description, "object");
  assert.equal(sanitized.description.length, rawJd.length);
  assert.equal(typeof sanitized.description.sha256, "string");

  // nested sanitized
  assert.equal(sanitized.nested.job_description.length, rawJd.length);
  assert.equal(sanitized.nested.count, 5);

  // arbitrary long string (>500 chars) sanitized
  assert.equal(typeof sanitized.long_string, "object");
  assert.equal(sanitized.long_string.length, 600);

  // scalar preserved
  assert.equal(sanitized.job_title, "ML Engineer");
});

test("emit produces a valid AuditEvent and records it to SQLite DB", async () => {
  const tmpDbPath = path.join(process.cwd(), "test_events.tmp.db");
  if (fs.existsSync(tmpDbPath)) {
    fs.unlinkSync(tmpDbPath);
  }

  // Setup test DB with SQLite schema and prerequisite job
  const db = new Database(tmpDbPath);
  const schemaSql = fs.readFileSync(schemaSqlPath, "utf-8");
  db.exec(schemaSql);
  db.prepare(`
    INSERT INTO jobs (job_id, title, company, location, description, url, source)
    VALUES ('job_0123456789abcdef', 'ML Engineer', 'Acme AI', 'Remote', 'JD text', 'https://example.com/job', 'remoteok')
  `).run();
  db.close();

  process.env.DATABASE_URL = `file:${tmpDbPath}`;

  const event = await emit(
    "tailor.started",
    "job_0123456789abcdef",
    { run_id: "run_test123" },
    {
      resume_raw: "My resume contents...",
      company: "Acme AI",
    },
    "system"
  );

  assert.equal(event.service, "tailoring");
  assert.equal(event.type, "tailor.started");
  assert.equal(event.job_id, "job_0123456789abcdef");
  assert.equal(event.ref?.run_id, "run_test123");
  assert.equal((event.payload as any).company, "Acme AI");
  assert.equal(typeof (event.payload as any).resume_raw.sha256, "string");

  // Verify inserted in DB
  const verifyDb = new Database(tmpDbPath);
  const row = verifyDb.prepare("SELECT * FROM events WHERE event_id = ?").get(event.event_id) as any;
  assert.ok(row);
  assert.equal(row.event_id, event.event_id);
  assert.equal(row.service, "tailoring");
  assert.equal(row.type, "tailor.started");
  const storedPayload = JSON.parse(row.payload);
  assert.equal(storedPayload.company, "Acme AI");
  assert.ok(storedPayload.resume_raw.sha256);

  verifyDb.close();
  if (fs.existsSync(tmpDbPath)) {
    fs.unlinkSync(tmpDbPath);
  }
});

test("emit handles DB write failure gracefully without throwing", async () => {
  process.env.DATABASE_URL = "file:/unwritable_dir/nonexistent.db";

  const event = await emit(
    "tailor.completed",
    "job_0123456789abcdef",
    { run_id: "run_test456" },
    { score: 85 }
  );

  assert.equal(event.service, "tailoring");
  assert.equal(event.type, "tailor.completed");
  assert.equal((event.payload as any).score, 85);
});
