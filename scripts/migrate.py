#!/usr/bin/env python3
"""
scripts/migrate.py

Applies migrations from db/migrations/ in sorted order.
Tracks applied versions in schema_version table.
Supports PostgreSQL (default) and SQLite (for unit tests / dev).
"""

import argparse
import glob
import os
import sys

# Ensure repository root is on sys.path
repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if repo_root not in sys.path:
    sys.path.insert(0, repo_root)


def migrate_postgres(database_url: str, migrations_dir: str) -> None:
    import psycopg

    print(f"[migrate] Connecting to PostgreSQL...")
    with psycopg.connect(database_url, autocommit=True) as conn:
        with conn.cursor() as cur:
            app_db_password = os.getenv("APP_DB_PASSWORD", "").strip()
            if app_db_password:
                cur.execute("SELECT set_config('app.role_password', %s, false);", (app_db_password,))

            # Ensure schema_version exists first
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS schema_version (
                    version INT PRIMARY KEY,
                    name TEXT NOT NULL,
                    applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                """
            )

            # Get applied versions
            cur.execute("SELECT version FROM schema_version;")
            applied_versions = {row[0] for row in cur.fetchall()}

            # Find all .sql migrations in migrations_dir
            migration_files = sorted(glob.glob(os.path.join(migrations_dir, "*.sql")))
            if not migration_files:
                print(f"[migrate] No migration files found in {migrations_dir}")
                return

            for filepath in migration_files:
                filename = os.path.basename(filepath)
                # Parse leading integer e.g. 001_init.sql -> 1
                prefix = filename.split("_")[0]
                try:
                    version = int(prefix)
                except ValueError:
                    print(f"[migrate] Skipping non-versioned file: {filename}")
                    continue

                if version in applied_versions:
                    print(f"[migrate] Version {version} ({filename}) already applied.")
                    continue

                print(f"[migrate] Applying {filename}...")
                with open(filepath, "r", encoding="utf-8") as f:
                    sql_content = f.read()

                cur.execute(sql_content)
                # Record in schema_version if not already recorded by the script
                cur.execute(
                    """
                    INSERT INTO schema_version (version, name)
                    VALUES (%s, %s)
                    ON CONFLICT (version) DO NOTHING;
                    """,
                    (version, filename),
                )
                print(f"[migrate] Successfully applied {filename}.")


def migrate_sqlite(database_path: str, schema_file: str) -> None:
    import sqlite3

    print(f"[migrate] Initializing SQLite database at: {database_path}...")
    if not os.path.exists(schema_file):
        raise FileNotFoundError(f"SQLite schema file not found: {schema_file}")

    with open(schema_file, "r", encoding="utf-8") as f:
        sql_content = f.read()

    conn = sqlite3.connect(database_path)
    with conn:
        conn.executescript(sql_content)
    conn.close()
    print(f"[migrate] Successfully initialized SQLite schema.")


def main():
    default_sqlite = os.path.join("db", "dev.db")
    parser = argparse.ArgumentParser(description="Run database migrations")
    parser.add_argument("--url", default=os.environ.get("DATABASE_URL"), help="Database connection URL")
    parser.add_argument("--sqlite", action="store_true", help="Force SQLite mode")
    parser.add_argument("--sqlite-path", default=default_sqlite, help="Path to SQLite DB file")
    args = parser.parse_args()

    migrations_dir = os.path.join(repo_root, "db", "migrations")
    sqlite_schema = os.path.join(repo_root, "db", "schema_sqlite.sql")

    db_url = args.url or ""
    if args.sqlite or db_url.startswith("sqlite") or db_url.startswith("file:"):
        path = args.sqlite_path
        if db_url:
            path = db_url.replace("file:", "").replace("sqlite:///", "").replace("sqlite://", "")
        migrate_sqlite(path, sqlite_schema)
    elif db_url.startswith("postgres://") or db_url.startswith("postgresql://"):
        migrate_postgres(db_url, migrations_dir)
    else:
        print(f"[migrate] No PostgreSQL DATABASE_URL detected. Falling back to SQLite {default_sqlite}.")
        migrate_sqlite(default_sqlite, sqlite_schema)


if __name__ == "__main__":
    main()
