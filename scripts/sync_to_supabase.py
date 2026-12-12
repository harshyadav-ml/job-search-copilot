#!/usr/bin/env python3
"""
scripts/sync_to_supabase.py

1. Migrates the PostgreSQL schema to Supabase.
2. Synchronizes existing local SQLite data (db/dev.db) into Supabase.
3. Automatically updates service .env files with the Supabase connection string.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
from typing import Any, Dict, List, Optional

# Ensure repository root is on sys.path
repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if repo_root not in sys.path:
    sys.path.insert(0, repo_root)

ENV_FILES = [
    "services/discovery/.env",
    "services/tailoring/.env",
    "services/outreach/.env",
    "apps/web/.env",
]


def load_env_value(file_path: str, key: str) -> Optional[str]:
    """Reads a key from a .env file if it exists."""
    full_path = os.path.join(repo_root, file_path)
    if not os.path.exists(full_path):
        return None
    with open(full_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line.startswith(f"{key}=") or line.startswith(f"export {key}="):
                val = line.split("=", 1)[1].strip()
                if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                    val = val[1:-1]
                return val
    return None


def update_env_file(file_path: str, key: str, value: str) -> None:
    """Updates or appends a key=value pair in a .env file."""
    full_path = os.path.join(repo_root, file_path)
    lines: List[str] = []
    found = False

    if os.path.exists(full_path):
        with open(full_path, "r", encoding="utf-8") as f:
            for line in f:
                stripped = line.strip()
                if stripped.startswith(f"{key}=") or stripped.startswith(f"export {key}="):
                    lines.append(f"{key}={value}\n")
                    found = True
                else:
                    lines.append(line)

    if not found:
        lines.append(f"{key}={value}\n")

    os.makedirs(os.path.dirname(full_path), exist_ok=True)
    with open(full_path, "w", encoding="utf-8") as f:
        f.writelines(lines)


def get_supabase_url(override_url: Optional[str] = None) -> str:
    """Finds the Supabase connection string from cli, .env.migrator, or env vars."""
    if override_url:
        return override_url

    # Check .env.migrator
    url = load_env_value(".env.migrator", "DATABASE_URL_MIGRATOR")
    if url:
        return url

    # Check process env
    url = os.environ.get("DATABASE_URL_MIGRATOR") or os.environ.get("DATABASE_URL")
    if url and ("supabase.com" in url or "pooler.supabase.com" in url):
        return url

    # Check services .env
    for ef in ENV_FILES:
        cand = load_env_value(ef, "DATABASE_URL")
        if cand and ("supabase.com" in cand or "pooler.supabase.com" in cand):
            return cand

    raise ValueError(
        "Could not find a Supabase connection URL. "
        "Please provide one via --url 'postgresql://...' or set DATABASE_URL_MIGRATOR in .env.migrator"
    )


def apply_migrations(pg_url: str) -> None:
    """Runs all ordered db/migrations/*.sql files against Supabase idempotently."""
    import glob
    import psycopg

    migrations_dir = os.path.join(repo_root, "db", "migrations")
    migration_files = sorted(glob.glob(os.path.join(migrations_dir, "*.sql")))
    if not migration_files:
        raise FileNotFoundError(f"No migration files found in: {migrations_dir}")

    print("\n📦 [1/3] Applying schema migrations to Supabase...")
    with psycopg.connect(pg_url, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute("""
                CREATE TABLE IF NOT EXISTS schema_version (
                    version INT PRIMARY KEY,
                    name TEXT NOT NULL,
                    applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
            """)
            cur.execute("SELECT version FROM schema_version;")
            applied_versions = {row[0] for row in cur.fetchall()}

            for filepath in migration_files:
                filename = os.path.basename(filepath)
                try:
                    version = int(filename.split("_")[0])
                except ValueError:
                    continue
                if version in applied_versions:
                    print(f"   • {filename} already applied.")
                    continue
                with open(filepath, "r", encoding="utf-8") as f:
                    sql = f.read()
                cur.execute(sql)
                cur.execute("""
                    INSERT INTO schema_version (version, name)
                    VALUES (%s, %s)
                    ON CONFLICT (version) DO NOTHING;
                """, (version, filename))
                print(f"   ✓ Applied {filename}")
    print("✅ Schema migrations applied successfully.")


def safe_json(val: Any) -> Any:
    """Helper to ensure valid jsonb objects for PostgreSQL."""
    if val is None:
        return None
    from psycopg.types.json import Jsonb
    if isinstance(val, (dict, list)):
        return Jsonb(val)
    if isinstance(val, str):
        val_strip = val.strip()
        if (val_strip.startswith("{") and val_strip.endswith("}")) or (val_strip.startswith("[") and val_strip.endswith("]")):
            try:
                parsed = json.loads(val_strip)
                return Jsonb(parsed)
            except Exception:
                return Jsonb(val)
        return Jsonb(val)
    return Jsonb(val)


def sync_sqlite_data(pg_url: str) -> Dict[str, int]:
    """Syncs existing rows from db/dev.db to Supabase PostgreSQL."""
    import psycopg
    from psycopg.types.json import Jsonb

    sqlite_path = os.path.join(repo_root, "db", "dev.db")
    if not os.path.exists(sqlite_path):
        print(f"ℹ️ No local SQLite database found at {sqlite_path}. Skipping data sync.")
        return {}

    print("\n🚚 [2/3] Syncing local SQLite data (db/dev.db) to Supabase...")
    sconn = sqlite3.connect(sqlite_path)
    sconn.row_factory = sqlite3.Row

    counts: Dict[str, int] = {}

    with psycopg.connect(pg_url, autocommit=True) as pconn:
        with pconn.cursor() as pcur:
            # 1. Searches
            try:
                rows = sconn.execute("SELECT * FROM searches").fetchall()
                for r in rows:
                    pcur.execute("""
                        INSERT INTO searches (search_id, query, parsed_query, source_status, created_at)
                        VALUES (%s, %s, %s, %s, %s)
                        ON CONFLICT (search_id) DO UPDATE SET
                            parsed_query = EXCLUDED.parsed_query,
                            source_status = EXCLUDED.source_status;
                    """, (
                        r["search_id"],
                        r["query"],
                        safe_json(r["parsed_query"]) if r["parsed_query"] else None,
                        safe_json(r["source_status"]) if r["source_status"] else None,
                        r["created_at"],
                    ))
                counts["searches"] = len(rows)
            except Exception as e:
                print(f"⚠️ Searches sync warning: {e}")

            # 2. Jobs
            try:
                rows = sconn.execute("SELECT * FROM jobs").fetchall()
                for r in rows:
                    pcur.execute("""
                        INSERT INTO jobs (
                            job_id, search_id, title, company, location, description,
                            description_html_removed, salary, url, apply_url, posted_date,
                            job_type, tags, source, also_found_on, listing_contacts, scraped_at
                        ) VALUES (
                            %s, %s, %s, %s, %s, %s,
                            %s, %s, %s, %s, %s,
                            %s, %s, %s, %s, %s, %s
                        )
                        ON CONFLICT (job_id) DO UPDATE SET
                            description = EXCLUDED.description,
                            salary = EXCLUDED.salary,
                            tags = EXCLUDED.tags,
                            also_found_on = EXCLUDED.also_found_on,
                            listing_contacts = EXCLUDED.listing_contacts,
                            search_id = COALESCE(jobs.search_id, EXCLUDED.search_id);
                    """, (
                        r["job_id"],
                        r["search_id"] if "search_id" in r.keys() else None,
                        r["title"],
                        r["company"],
                        r["location"] or "Unknown",
                        r["description"] or "",
                        bool(r["description_html_removed"]) if "description_html_removed" in r.keys() else True,
                        r["salary"] if "salary" in r.keys() and r["salary"] else "Not specified",
                        r["url"] or "",
                        r["apply_url"] if "apply_url" in r.keys() else None,
                        r["posted_date"] if "posted_date" in r.keys() else None,
                        r["job_type"] if "job_type" in r.keys() and r["job_type"] else "unknown",
                        safe_json(r["tags"]) if "tags" in r.keys() and r["tags"] else "[]",
                        r["source"] if "source" in r.keys() and r["source"] else "direct",
                        safe_json(r["also_found_on"]) if "also_found_on" in r.keys() and r["also_found_on"] else "[]",
                        safe_json(r["listing_contacts"]) if "listing_contacts" in r.keys() and r["listing_contacts"] else "[]",
                        r["scraped_at"] if "scraped_at" in r.keys() and r["scraped_at"] else "NOW()",
                    ))
                counts["jobs"] = len(rows)
            except Exception as e:
                print(f"⚠️ Jobs sync warning: {e}")

            # 3. Candidate Profiles
            try:
                rows = sconn.execute("SELECT * FROM candidate_profiles").fetchall()
                for r in rows:
                    pcur.execute("""
                        INSERT INTO candidate_profiles (
                            profile_id, candidate, resume_raw, resume_format, resume_profile,
                            target_roles, target_locations, created_at, updated_at
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (profile_id) DO UPDATE SET
                            candidate = EXCLUDED.candidate,
                            resume_profile = EXCLUDED.resume_profile;
                    """, (
                        r["profile_id"],
                        safe_json(r["candidate"]) if r["candidate"] else "{}",
                        r["resume_raw"] or "",
                        r["resume_format"] if "resume_format" in r.keys() else "text",
                        safe_json(r["resume_profile"]) if "resume_profile" in r.keys() and r["resume_profile"] else None,
                        safe_json(r["target_roles"]) if "target_roles" in r.keys() and r["target_roles"] else "[]",
                        safe_json(r["target_locations"]) if "target_locations" in r.keys() and r["target_locations"] else "[]",
                        r["created_at"] if "created_at" in r.keys() else "NOW()",
                        r["updated_at"] if "updated_at" in r.keys() else "NOW()",
                    ))
                counts["candidate_profiles"] = len(rows)
            except Exception as e:
                print(f"⚠️ Candidate profiles sync warning: {e}")

            # 4. Tailoring Runs
            try:
                rows = sconn.execute("SELECT * FROM tailoring_runs").fetchall()
                for r in rows:
                    pcur.execute("""
                        INSERT INTO tailoring_runs (
                            run_id, job_id, profile_id, status, steps, jd_profile,
                            original_score, tailored_resume, tailored_score, gaps, artifacts,
                            created_at, updated_at
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (run_id) DO UPDATE SET
                            status = EXCLUDED.status,
                            steps = EXCLUDED.steps,
                            jd_profile = EXCLUDED.jd_profile,
                            original_score = EXCLUDED.original_score,
                            tailored_resume = EXCLUDED.tailored_resume,
                            tailored_score = EXCLUDED.tailored_score,
                            gaps = EXCLUDED.gaps,
                            artifacts = EXCLUDED.artifacts;
                    """, (
                        r["run_id"],
                        r["job_id"],
                        r["profile_id"],
                        r["status"],
                        safe_json(r["steps"]) if r["steps"] else None,
                        safe_json(r["jd_profile"]) if r["jd_profile"] else None,
                        safe_json(r["original_score"]) if r["original_score"] else None,
                        safe_json(r["tailored_resume"]) if r["tailored_resume"] else None,
                        safe_json(r["tailored_score"]) if r["tailored_score"] else None,
                        safe_json(r["gaps"]) if "gaps" in r.keys() and r["gaps"] else "[]",
                        safe_json(r["artifacts"]) if "artifacts" in r.keys() and r["artifacts"] else "{}",
                        r["created_at"] if "created_at" in r.keys() else "NOW()",
                        r["updated_at"] if "updated_at" in r.keys() else "NOW()",
                    ))
                counts["tailoring_runs"] = len(rows)
            except Exception as e:
                print(f"⚠️ Tailoring runs sync warning: {e}")

            # 5. Bullet Decisions
            try:
                rows = sconn.execute("SELECT * FROM bullet_decisions").fetchall()
                for r in rows:
                    pcur.execute("""
                        INSERT INTO bullet_decisions (run_id, bullet_id, action, final_text, decided_at)
                        VALUES (%s, %s, %s, %s, %s)
                        ON CONFLICT (run_id, bullet_id) DO UPDATE SET
                            action = EXCLUDED.action,
                            final_text = EXCLUDED.final_text,
                            decided_at = EXCLUDED.decided_at;
                    """, (
                        r["run_id"],
                        r["bullet_id"],
                        r["action"],
                        r["final_text"],
                        r["decided_at"] if "decided_at" in r.keys() else "NOW()",
                    ))
                counts["bullet_decisions"] = len(rows)
            except Exception as e:
                print(f"⚠️ Bullet decisions sync warning: {e}")

            # 6. Evidence Ledgers
            try:
                rows = sconn.execute("SELECT * FROM evidence_ledgers").fetchall()
                for r in rows:
                    pcur.execute("""
                        INSERT INTO evidence_ledgers (run_id, job_id, ledger, created_at)
                        VALUES (%s, %s, %s, %s)
                        ON CONFLICT (run_id) DO UPDATE SET
                            ledger = EXCLUDED.ledger;
                    """, (
                        r["run_id"],
                        r["job_id"],
                        safe_json(r["ledger"]),
                        r["created_at"] if "created_at" in r.keys() else "NOW()",
                    ))
                counts["evidence_ledgers"] = len(rows)
            except Exception as e:
                print(f"⚠️ Evidence ledgers sync warning: {e}")

            # 7. Outreach Drafts (must precede outreach_attempts & pipeline_jobs)
            try:
                rows = sconn.execute("SELECT * FROM outreach_drafts").fetchall()
                for r in rows:
                    pcur.execute("""
                        INSERT INTO outreach_drafts (
                            draft_id, job_id, run_id, recipient_email, recipient_name,
                            recipient_origin, subject, body, word_count, generation_mode,
                            fallback_used, validation, guards, generation_count,
                            created_at, updated_at
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (draft_id) DO UPDATE SET
                            subject = EXCLUDED.subject,
                            body = EXCLUDED.body,
                            word_count = EXCLUDED.word_count,
                            validation = EXCLUDED.validation,
                            guards = EXCLUDED.guards,
                            generation_count = EXCLUDED.generation_count,
                            updated_at = EXCLUDED.updated_at;
                    """, (
                        r["draft_id"],
                        r["job_id"],
                        r["run_id"],
                        r["recipient_email"],
                        r["recipient_name"],
                        r["recipient_origin"],
                        r["subject"],
                        r["body"],
                        r["word_count"],
                        r["generation_mode"],
                        bool(r["fallback_used"]),
                        safe_json(r["validation"]),
                        safe_json(r["guards"]) if r["guards"] else None,
                        r["generation_count"] if "generation_count" in r.keys() else 1,
                        r["created_at"] if "created_at" in r.keys() else "NOW()",
                        r["updated_at"] if "updated_at" in r.keys() else "NOW()",
                    ))
                counts["outreach_drafts"] = len(rows)
            except Exception as e:
                print(f"⚠️ Outreach drafts sync warning: {e}")

            # 8. Outreach Attempts
            try:
                rows = sconn.execute("SELECT * FROM outreach_attempts").fetchall()
                for r in rows:
                    pcur.execute("""
                        INSERT INTO outreach_attempts (
                            attempt_id, draft_id, status, provider, provider_message_id,
                            provider_draft_id, dry_run, sender_alignment, error,
                            idempotency_key, timestamp
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (attempt_id) DO UPDATE SET
                            status = EXCLUDED.status,
                            provider_message_id = EXCLUDED.provider_message_id,
                            provider_draft_id = EXCLUDED.provider_draft_id,
                            error = EXCLUDED.error;
                    """, (
                        r["attempt_id"],
                        r["draft_id"],
                        r["status"],
                        r["provider"],
                        r["provider_message_id"],
                        r["provider_draft_id"],
                        bool(r["dry_run"]),
                        safe_json(r["sender_alignment"]) if r["sender_alignment"] else None,
                        safe_json(r["error"]) if r["error"] else None,
                        r["idempotency_key"],
                        r["timestamp"] if "timestamp" in r.keys() else "NOW()",
                    ))
                counts["outreach_attempts"] = len(rows)
            except Exception as e:
                print(f"⚠️ Outreach attempts sync warning: {e}")

            # 9. Opt-outs
            try:
                rows = sconn.execute("SELECT * FROM optouts").fetchall()
                for r in rows:
                    pcur.execute("""
                        INSERT INTO optouts (email, reason, added_at)
                        VALUES (%s, %s, %s)
                        ON CONFLICT (email) DO UPDATE SET reason = EXCLUDED.reason;
                    """, (
                        r["email"],
                        r["reason"],
                        r["added_at"] if "added_at" in r.keys() else "NOW()",
                    ))
                counts["optouts"] = len(rows)
            except Exception as e:
                print(f"⚠️ Optouts sync warning: {e}")

            # 10. Events
            try:
                pcur.execute("SELECT job_id FROM jobs")
                valid_job_ids = {row[0] for row in pcur.fetchall()}
                pcur.execute("SELECT profile_id FROM candidate_profiles")
                valid_profile_ids = {row[0] for row in pcur.fetchall()}

                rows = sconn.execute("SELECT * FROM events").fetchall()
                synced_events = 0
                for r in rows:
                    jid = r["job_id"] if "job_id" in r.keys() else None
                    if jid and jid not in valid_job_ids:
                        jid = None
                    pid = r["profile_id"] if "profile_id" in r.keys() else None
                    if pid and pid not in valid_profile_ids:
                        pid = None

                    pcur.execute("""
                        INSERT INTO events (
                            event_id, ts, job_id, profile_id, service, type, ref, actor, payload, error
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (event_id) DO NOTHING;
                    """, (
                        r["event_id"],
                        r["ts"] if "ts" in r.keys() else "NOW()",
                        jid,
                        pid,
                        r["service"] if "service" in r.keys() else "gateway",
                        r["type"] if "type" in r.keys() else "unknown",
                        safe_json(r["ref"]) if "ref" in r.keys() and r["ref"] else None,
                        r["actor"] if "actor" in r.keys() else "system",
                        safe_json(r["payload"]) if "payload" in r.keys() and r["payload"] else "{}",
                        safe_json(r["error"]) if "error" in r.keys() and r["error"] else None,
                    ))
                    synced_events += 1
                counts["events"] = synced_events
            except Exception as e:
                print(f"⚠️ Events sync warning: {e}")

            # 11. Pipeline Jobs
            try:
                rows = sconn.execute("SELECT * FROM pipeline_jobs").fetchall()
                for r in rows:
                    pcur.execute("""
                        INSERT INTO pipeline_jobs (
                            job_id, profile_id, state, run_id, draft_id, match_score, last_error, updated_at
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (job_id) DO UPDATE SET
                            state = EXCLUDED.state,
                            run_id = EXCLUDED.run_id,
                            draft_id = EXCLUDED.draft_id,
                            match_score = EXCLUDED.match_score,
                            updated_at = EXCLUDED.updated_at;
                    """, (
                        r["job_id"],
                        r["profile_id"] if "profile_id" in r.keys() else None,
                        r["state"],
                        r["run_id"] if "run_id" in r.keys() else None,
                        r["draft_id"] if "draft_id" in r.keys() else None,
                        r["match_score"] if "match_score" in r.keys() else None,
                        safe_json(r["last_error"]) if "last_error" in r.keys() and r["last_error"] else None,
                        r["updated_at"] if "updated_at" in r.keys() else "NOW()",
                    ))
                counts["pipeline_jobs"] = len(rows)
            except Exception as e:
                print(f"⚠️ Pipeline jobs sync warning: {e}")

    sconn.close()
    return counts


def update_all_env_files(pg_url: str) -> None:
    """Configures DATABASE_URL across all 4 services to use Supabase."""
    print("\n⚙️ [3/3] Updating service environment files...")
    for rel_path in ENV_FILES:
        update_env_file(rel_path, "DATABASE_URL", pg_url)
        print(f"   ✓ Configured {rel_path} -> Supabase")


def main():
    parser = argparse.ArgumentParser(description="Connect & Sync Job Search Copilot to Supabase")
    parser.add_argument("--url", help="Supabase PostgreSQL connection string", default=None)
    parser.add_argument("--no-env-update", action="store_true", help="Do not update .env files")
    args = parser.parse_args()

    try:
        supabase_url = get_supabase_url(args.url)
    except Exception as e:
        print(f"❌ Error: {e}")
        sys.exit(1)

    # Obfuscate password in print
    safe_display = re.sub(r":([^@]+)@", ":****@", supabase_url)
    print("=" * 60)
    print("🚀 Connecting Job Search Copilot to Supabase")
    print(f"🔗 Target: {safe_display}")
    print("=" * 60)

    try:
        # Step 1: Run migrations
        apply_migrations(supabase_url)

        # Step 2: Sync existing data
        counts = sync_sqlite_data(supabase_url)

        # Step 3: Update env files
        if not args.no_env_update:
            update_all_env_files(supabase_url)

        print("\n" + "=" * 60)
        print("🎉 SUCCESS! Supabase is fully connected & synced!")
        print("=" * 60)
        if counts:
            print("📊 Summary of Synced Records:")
            for table, count in counts.items():
                print(f"   • {table}: {count} records")
        print("\n👉 Now you can start your stack normally:")
        print("   npm run dev")
        print("All searches, jobs, tailoring runs, and audit logs will live in your Supabase dashboard.")
        print("=" * 60)

    except Exception as exc:
        print(f"\n❌ Connection failed: {exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()
