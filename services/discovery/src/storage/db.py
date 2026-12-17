"""
services/discovery/src/storage/db.py

Database persistence for Discovery Service.
Persists searches and jobs into PostgreSQL or SQLite.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
import os
import sqlite3
from typing import Any, Dict, List, Optional

logger = logging.getLogger("discovery.db")


def _resolve_sqlite_path(db_url: Optional[str] = None) -> str:
    env_sqlite = os.environ.get("SQLITE_DB_PATH", "").strip()
    raw = (db_url or "").strip()
    if raw and not (raw.startswith("postgres://") or raw.startswith("postgresql://")):
        clean = raw.replace("file:", "").replace("sqlite:///", "").replace("sqlite://", "")
    elif env_sqlite:
        clean = env_sqlite.replace("file:", "").replace("sqlite:///", "").replace("sqlite://", "")
    else:
        clean = "db/dev.db"
    if not clean:
        clean = "db/dev.db"
    if clean != ":memory:" and not os.path.isabs(clean):
        here = os.path.abspath(os.path.dirname(__file__))
        cur = here
        root = os.path.abspath(os.path.join(here, "..", ".."))
        for _ in range(5):
            if os.path.isfile(os.path.join(cur, "db", "schema_sqlite.sql")) or os.path.isdir(os.path.join(cur, "packages", "contracts")):
                root = cur
                break
            parent = os.path.dirname(cur)
            if parent == cur:
                break
            cur = parent
        clean = os.path.join(root, clean)
    return clean


def _persist_to_sqlite(raw_path: str, search_id: str, query: str, parsed_json: str, status_json: str, jobs: List[Any]) -> None:
    os.makedirs(os.path.dirname(raw_path), exist_ok=True)
    conn = sqlite3.connect(raw_path)
    try:
        with conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS searches (
                    search_id TEXT PRIMARY KEY,
                    query TEXT NOT NULL,
                    parsed_query TEXT,
                    source_status TEXT,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                """
            )
            conn.execute(
                """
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
                """
            )
            conn.execute(
                """
                INSERT INTO searches (search_id, query, parsed_query, source_status)
                VALUES (?, ?, ?, ?)
                ON CONFLICT (search_id) DO UPDATE SET
                    parsed_query = excluded.parsed_query,
                    source_status = excluded.source_status;
                """,
                (search_id, query, parsed_json, status_json),
            )

            for job in jobs:
                job_dict = job.to_canonical_dict() if hasattr(job, "to_canonical_dict") else (job.to_dict(canonical=True) if hasattr(job, "to_dict") else job)
                conn.execute(
                    """
                    INSERT INTO jobs (
                        job_id, search_id, title, company, location, description,
                        description_html_removed, salary, url, apply_url, posted_date,
                        job_type, tags, source, also_found_on, listing_contacts, scraped_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT (job_id) DO UPDATE SET
                        search_id = COALESCE(excluded.search_id, jobs.search_id),
                        company = CASE WHEN excluded.company NOT IN ('', 'N/A', 'Startup (Wellfound)') THEN excluded.company ELSE jobs.company END,
                        location = CASE WHEN excluded.location != '' THEN excluded.location ELSE jobs.location END,
                        description = CASE WHEN length(excluded.description) >= length(jobs.description) THEN excluded.description ELSE jobs.description END,
                        salary = CASE WHEN excluded.salary != 'Not specified' THEN excluded.salary ELSE jobs.salary END,
                        url = COALESCE(excluded.url, jobs.url),
                        apply_url = COALESCE(excluded.apply_url, jobs.apply_url),
                        posted_date = COALESCE(excluded.posted_date, jobs.posted_date),
                        job_type = CASE WHEN excluded.job_type != 'unknown' THEN excluded.job_type ELSE jobs.job_type END,
                        tags = CASE WHEN excluded.tags != '[]' THEN excluded.tags ELSE jobs.tags END,
                        scraped_at = COALESCE(excluded.scraped_at, jobs.scraped_at),
                        also_found_on = excluded.also_found_on,
                        listing_contacts = excluded.listing_contacts;
                    """,
                    (
                        job_dict["job_id"],
                        search_id,
                        job_dict["title"],
                        job_dict["company"],
                        job_dict["location"],
                        job_dict["description"],
                        1 if job_dict.get("description_html_removed", True) else 0,
                        job_dict.get("salary", "Not specified"),
                        job_dict["url"],
                        job_dict.get("apply_url"),
                        job_dict.get("posted_date"),
                        job_dict.get("job_type", "unknown"),
                        json.dumps(job_dict.get("tags") or []),
                        job_dict.get("source", "unknown"),
                        json.dumps(job_dict.get("also_found_on") or []),
                        json.dumps(job_dict.get("listing_contacts") or []),
                        job_dict.get("scraped_at") or datetime.now(timezone.utc).isoformat(),
                    ),
                )
    finally:
        conn.close()


def persist_search_and_jobs(
    search_id: str,
    query: str,
    parsed_query: Dict[str, Any],
    source_status: Dict[str, Any],
    jobs: List[Dict[str, Any]],
) -> None:
    """Persists a completed or running search and its discovered jobs to the database."""
    db_url = os.environ.get("DATABASE_URL")
    parsed_json = json.dumps(parsed_query)
    status_json = json.dumps(source_status)

    if db_url and (db_url.startswith("postgres://") or db_url.startswith("postgresql://")):
        try:
            import psycopg

            with psycopg.connect(db_url, connect_timeout=10) as conn:
                with conn.cursor() as cur:
                    # Upsert search
                    cur.execute(
                        """
                        INSERT INTO searches (search_id, query, parsed_query, source_status)
                        VALUES (%s, %s, %s, %s)
                        ON CONFLICT (search_id) DO UPDATE SET
                            parsed_query = EXCLUDED.parsed_query,
                            source_status = EXCLUDED.source_status;
                        """,
                        (search_id, query, parsed_json, status_json),
                    )

                    # Upsert jobs
                    for job in jobs:
                        job_dict = job.to_canonical_dict() if hasattr(job, "to_canonical_dict") else (job.to_dict(canonical=True) if hasattr(job, "to_dict") else job)
                        cur.execute(
                            """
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
                                company = CASE WHEN EXCLUDED.company NOT IN ('', 'N/A', 'Startup (Wellfound)') THEN EXCLUDED.company ELSE jobs.company END,
                                location = CASE WHEN EXCLUDED.location != '' THEN EXCLUDED.location ELSE jobs.location END,
                                description = CASE WHEN length(EXCLUDED.description) >= length(jobs.description) THEN EXCLUDED.description ELSE jobs.description END,
                                salary = CASE WHEN EXCLUDED.salary != 'Not specified' THEN EXCLUDED.salary ELSE jobs.salary END,
                                url = COALESCE(EXCLUDED.url, jobs.url),
                                apply_url = COALESCE(EXCLUDED.apply_url, jobs.apply_url),
                                posted_date = COALESCE(EXCLUDED.posted_date, jobs.posted_date),
                                job_type = CASE WHEN EXCLUDED.job_type != 'unknown' THEN EXCLUDED.job_type ELSE jobs.job_type END,
                                tags = CASE WHEN EXCLUDED.tags::text != '[]' THEN EXCLUDED.tags ELSE jobs.tags END,
                                also_found_on = EXCLUDED.also_found_on,
                                listing_contacts = EXCLUDED.listing_contacts,
                                search_id = COALESCE(EXCLUDED.search_id, jobs.search_id),
                                scraped_at = COALESCE(EXCLUDED.scraped_at, jobs.scraped_at);
                            """,
                            (
                                job_dict["job_id"],
                                search_id,
                                job_dict["title"],
                                job_dict["company"],
                                job_dict["location"],
                                job_dict["description"],
                                job_dict.get("description_html_removed", True),
                                job_dict.get("salary", "Not specified"),
                                job_dict["url"],
                                job_dict.get("apply_url"),
                                job_dict.get("posted_date"),
                                job_dict.get("job_type", "unknown"),
                                json.dumps(job_dict.get("tags") or []),
                                job_dict.get("source", "unknown"),
                                json.dumps(job_dict.get("also_found_on") or []),
                                json.dumps(job_dict.get("listing_contacts") or []),
                                job_dict.get("scraped_at") or datetime.now(timezone.utc).isoformat(),
                            ),
                        )
            try:
                sqlite_path = _resolve_sqlite_path(db_url)
                _persist_to_sqlite(sqlite_path, search_id, query, parsed_json, status_json, jobs)
            except Exception:
                pass
            return
        except Exception as pg_err:
            logger.info("PostgreSQL unavailable (%s); persisting to local SQLite storage.", pg_err)

    # SQLite fallback
    try:
        sqlite_path = _resolve_sqlite_path(db_url)
        _persist_to_sqlite(sqlite_path, search_id, query, parsed_json, status_json, jobs)
    except Exception as exc:
        logger.warning("Database persistence error for search %s: %s", search_id, exc)


def _row_to_job_dict(row: Any, is_pg: bool = False) -> Dict[str, Any]:
    return {
        "job_id": row[0],
        "search_id": row[1],
        "title": row[2],
        "company": row[3],
        "location": row[4],
        "description": row[5],
        "description_html_removed": row[6] if is_pg else bool(row[6]),
        "salary": row[7],
        "url": row[8],
        "apply_url": row[9],
        "posted_date": row[10],
        "job_type": row[11],
        "tags": (row[12] if isinstance(row[12], list) else json.loads(row[12] or "[]")),
        "source": row[13],
        "also_found_on": (row[14] if isinstance(row[14], list) else json.loads(row[14] or "[]")),
        "listing_contacts": (row[15] if isinstance(row[15], list) else json.loads(row[15] or "[]")),
        "scraped_at": str(row[16]),
    }


def get_search_by_id(search_id: str) -> Optional[Dict[str, Any]]:
    """Retrieve a persisted search and its jobs from Postgres or SQLite fallback."""
    if not search_id:
        return None
    db_url = os.environ.get("DATABASE_URL", "")
    search_sql_pg = "SELECT search_id, query, parsed_query, source_status, created_at FROM searches WHERE search_id = %s;"
    jobs_sql_pg = """
        SELECT job_id, search_id, title, company, location, description,
               description_html_removed, salary, url, apply_url, posted_date,
               job_type, tags, source, also_found_on, listing_contacts, scraped_at
        FROM jobs WHERE search_id = %s ORDER BY scraped_at DESC;
    """
    if db_url.startswith("postgres://") or db_url.startswith("postgresql://"):
        try:
            import psycopg

            with psycopg.connect(db_url, connect_timeout=10) as conn:
                with conn.cursor() as cur:
                    cur.execute(search_sql_pg, (search_id,))
                    srow = cur.fetchone()
                    if srow:
                        cur.execute(jobs_sql_pg, (search_id,))
                        jrows = cur.fetchall()
                        parsed_q = srow[2] if isinstance(srow[2], dict) else json.loads(srow[2] or "{}")
                        src_status = srow[3] if isinstance(srow[3], dict) else json.loads(srow[3] or "{}")
                        return {
                            "search_id": srow[0],
                            "query": srow[1],
                            "parsed_query": parsed_q,
                            "source_status": src_status,
                            "jobs": [_row_to_job_dict(r, is_pg=True) for r in jrows],
                        }
        except Exception as pg_err:
            logger.info("PostgreSQL unavailable for search lookup (%s); checking SQLite.", pg_err)

    try:
        raw_path = _resolve_sqlite_path(db_url)
        if not os.path.exists(raw_path):
            return None
        conn = sqlite3.connect(raw_path)
        try:
            cur = conn.cursor()
            cur.execute(
                "SELECT search_id, query, parsed_query, source_status, created_at FROM searches WHERE search_id = ?;",
                (search_id,),
            )
            srow = cur.fetchone()
            if not srow:
                return None
            cur.execute(
                """
                SELECT job_id, search_id, title, company, location, description,
                       description_html_removed, salary, url, apply_url, posted_date,
                       job_type, tags, source, also_found_on, listing_contacts, scraped_at
                FROM jobs WHERE search_id = ? ORDER BY scraped_at DESC;
                """,
                (search_id,),
            )
            jrows = cur.fetchall()
            parsed_q = json.loads(srow[2] or "{}") if isinstance(srow[2], str) else (srow[2] or {})
            src_status = json.loads(srow[3] or "{}") if isinstance(srow[3], str) else (srow[3] or {})
            return {
                "search_id": srow[0],
                "query": srow[1],
                "parsed_query": parsed_q,
                "source_status": src_status,
                "jobs": [_row_to_job_dict(r, is_pg=False) for r in jrows],
            }
        finally:
            conn.close()
    except Exception as exc:
        logger.warning("Error fetching search %s from SQLite: %s", search_id, exc)
        return None


def get_job_by_id(job_id: str) -> Optional[Dict[str, Any]]:
    """Retrieves a single Job from database by job_id."""
    db_url = os.environ.get("DATABASE_URL", "")

    try:
        if db_url.startswith("postgres://") or db_url.startswith("postgresql://"):
            try:
                import psycopg

                with psycopg.connect(db_url, connect_timeout=10) as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            SELECT job_id, search_id, title, company, location, description,
                                   description_html_removed, salary, url, apply_url, posted_date,
                                   job_type, tags, source, also_found_on, listing_contacts, scraped_at
                            FROM jobs WHERE job_id = %s;
                            """,
                            (job_id,),
                        )
                        row = cur.fetchone()
                        if row:
                            return {
                                "job_id": row[0],
                                "search_id": row[1],
                                "title": row[2],
                                "company": row[3],
                                "location": row[4],
                                "description": row[5],
                                "description_html_removed": row[6],
                                "salary": row[7],
                                "url": row[8],
                                "apply_url": row[9],
                                "posted_date": row[10],
                                "job_type": row[11],
                                "tags": row[12] if isinstance(row[12], list) else json.loads(row[12] or "[]"),
                                "source": row[13],
                                "also_found_on": row[14] if isinstance(row[14], list) else json.loads(row[14] or "[]"),
                                "listing_contacts": row[15] if isinstance(row[15], list) else json.loads(row[15] or "[]"),
                                "scraped_at": str(row[16]),
                            }
            except Exception as pg_err:
                logger.info("PostgreSQL unavailable for job lookup (%s); checking SQLite.", pg_err)

        raw_path = _resolve_sqlite_path(db_url)
        if not os.path.exists(raw_path):
            return None

        conn = sqlite3.connect(raw_path)
        try:
            cur = conn.cursor()
            cur.execute(
                """
                SELECT job_id, search_id, title, company, location, description,
                       description_html_removed, salary, url, apply_url, posted_date,
                       job_type, tags, source, also_found_on, listing_contacts, scraped_at
                FROM jobs WHERE job_id = ?;
                """,
                (job_id,),
            )
            row = cur.fetchone()
        finally:
            conn.close()
        if not row:
            return None
        return {
            "job_id": row[0],
            "search_id": row[1],
            "title": row[2],
            "company": row[3],
            "location": row[4],
            "description": row[5],
            "description_html_removed": bool(row[6]),
            "salary": row[7],
            "url": row[8],
            "apply_url": row[9],
            "posted_date": row[10],
            "job_type": row[11],
            "tags": json.loads(row[12] or "[]"),
            "source": row[13],
            "also_found_on": json.loads(row[14] or "[]"),
            "listing_contacts": json.loads(row[15] or "[]"),
            "scraped_at": str(row[16]),
        }
    except Exception as exc:
        logger.warning("Error fetching job %s: %s", job_id, exc)
        return None
