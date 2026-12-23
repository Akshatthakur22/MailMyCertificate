"""
Analytics Database Layer for MailMyCertificate
===============================================
Provides a unified interface over two backends:
  - SQLite  (local development — db stored at /tmp/mmc_analytics.db)
  - PostgreSQL via DATABASE_URL env var (production — e.g. Neon free tier)

Usage:
    from analytics_db import get_db, record_event, get_overview, close_db

The DB is initialised lazily on first use.
If DATABASE_URL is not set AND SQLite is not available, every call
returns gracefully with empty/zero data so the app never breaks.
"""

import os
import json
import time
import uuid
import secrets
import hashlib
import logging
from datetime import datetime, timezone, timedelta
from contextlib import contextmanager
from typing import Optional

logger = logging.getLogger(__name__)

# ─────────────────────────────────────────────
# Backend detection
# ─────────────────────────────────────────────

DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()

_USE_POSTGRES = bool(DATABASE_URL)

# For local dev: write to /tmp which is writable even on Vercel (but ephemeral)
# For production: DATABASE_URL must point to Neon/Supabase/etc.
_SQLITE_PATH = os.environ.get("ANALYTICS_DB_PATH", "/tmp/mmc_analytics.db")

_db_available: Optional[bool] = None  # None = not yet probed


# ─────────────────────────────────────────────
# Schema DDL (shared between both backends)
# ─────────────────────────────────────────────

_SCHEMA_SQLITE = """
PRAGMA journal_mode=WAL;

CREATE TABLE IF NOT EXISTS events (
    id          TEXT PRIMARY KEY,
    ts          INTEGER NOT NULL,
    date        TEXT NOT NULL,
    event_name  TEXT NOT NULL,
    visitor_id  TEXT,
    user_id     TEXT,
    session_id  TEXT,
    source      TEXT DEFAULT 'frontend',
    success     INTEGER DEFAULT 1,
    error_code  TEXT,
    meta        TEXT
);

CREATE INDEX IF NOT EXISTS idx_events_date       ON events(date);
CREATE INDEX IF NOT EXISTS idx_events_name       ON events(event_name);
CREATE INDEX IF NOT EXISTS idx_events_visitor    ON events(visitor_id);
CREATE INDEX IF NOT EXISTS idx_events_user       ON events(user_id);

CREATE TABLE IF NOT EXISTS sessions (
    id              TEXT PRIMARY KEY,
    visitor_id      TEXT,
    user_id         TEXT,
    user_email      TEXT,
    started_at      INTEGER NOT NULL,
    last_active_at  INTEGER NOT NULL,
    date            TEXT NOT NULL,
    is_google_authed INTEGER DEFAULT 0,
    tool_opened     INTEGER DEFAULT 0,
    template_used   INTEGER DEFAULT 0,
    csv_imported    INTEGER DEFAULT 0,
    certs_generated INTEGER DEFAULT 0,
    emails_attempted INTEGER DEFAULT 0,
    emails_succeeded INTEGER DEFAULT 0,
    emails_failed   INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sessions_date     ON sessions(date);
CREATE INDEX IF NOT EXISTS idx_sessions_visitor  ON sessions(visitor_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user     ON sessions(user_id);

CREATE TABLE IF NOT EXISTS daily_stats (
    date                TEXT PRIMARY KEY,
    unique_visitors     INTEGER DEFAULT 0,
    tool_opens          INTEGER DEFAULT 0,
    templates_uploaded  INTEGER DEFAULT 0,
    csv_imports         INTEGER DEFAULT 0,
    certs_generated     INTEGER DEFAULT 0,
    cert_count          INTEGER DEFAULT 0,
    zip_downloads       INTEGER DEFAULT 0,
    oauth_started       INTEGER DEFAULT 0,
    oauth_success       INTEGER DEFAULT 0,
    oauth_failed        INTEGER DEFAULT 0,
    email_attempts      INTEGER DEFAULT 0,
    email_success       INTEGER DEFAULT 0,
    email_failed        INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS verification_certificates (
    certificate_id   TEXT PRIMARY KEY,
    client_key       TEXT NOT NULL UNIQUE,
    recipient_name   TEXT,
    certificate_title TEXT NOT NULL,
    issued_at        TEXT NOT NULL,
    issuer           TEXT NOT NULL,
    pdf_hash         TEXT,
    status           TEXT NOT NULL DEFAULT 'valid',
    created_at       INTEGER NOT NULL,
    revoked_at       INTEGER
);

CREATE INDEX IF NOT EXISTS idx_verification_status
    ON verification_certificates(status);

CREATE TABLE IF NOT EXISTS visitors (
    visitor_id    TEXT PRIMARY KEY,
    first_seen    INTEGER NOT NULL,
    first_date    TEXT NOT NULL,
    last_seen     INTEGER NOT NULL,
    source        TEXT,
    referrer_host TEXT,
    utm_source    TEXT,
    utm_medium    TEXT,
    utm_campaign  TEXT,
    landing_path  TEXT,
    country       TEXT
);

CREATE INDEX IF NOT EXISTS idx_visitors_first_date ON visitors(first_date);
CREATE INDEX IF NOT EXISTS idx_visitors_last_seen  ON visitors(last_seen);
"""

_SCHEMA_POSTGRES = """
CREATE TABLE IF NOT EXISTS events (
    id          TEXT PRIMARY KEY,
    ts          BIGINT NOT NULL,
    date        TEXT NOT NULL,
    event_name  TEXT NOT NULL,
    visitor_id  TEXT,
    user_id     TEXT,
    session_id  TEXT,
    source      TEXT DEFAULT 'frontend',
    success     INTEGER DEFAULT 1,
    error_code  TEXT,
    meta        TEXT
);

CREATE INDEX IF NOT EXISTS idx_events_date       ON events(date);
CREATE INDEX IF NOT EXISTS idx_events_name       ON events(event_name);
CREATE INDEX IF NOT EXISTS idx_events_visitor    ON events(visitor_id);
CREATE INDEX IF NOT EXISTS idx_events_user       ON events(user_id);

CREATE TABLE IF NOT EXISTS sessions (
    id              TEXT PRIMARY KEY,
    visitor_id      TEXT,
    user_id         TEXT,
    user_email      TEXT,
    started_at      BIGINT NOT NULL,
    last_active_at  BIGINT NOT NULL,
    date            TEXT NOT NULL,
    is_google_authed INTEGER DEFAULT 0,
    tool_opened     INTEGER DEFAULT 0,
    template_used   INTEGER DEFAULT 0,
    csv_imported    INTEGER DEFAULT 0,
    certs_generated INTEGER DEFAULT 0,
    emails_attempted INTEGER DEFAULT 0,
    emails_succeeded INTEGER DEFAULT 0,
    emails_failed   INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sessions_date     ON sessions(date);
CREATE INDEX IF NOT EXISTS idx_sessions_visitor  ON sessions(visitor_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user     ON sessions(user_id);

CREATE TABLE IF NOT EXISTS daily_stats (
    date                TEXT PRIMARY KEY,
    unique_visitors     INTEGER DEFAULT 0,
    tool_opens          INTEGER DEFAULT 0,
    templates_uploaded  INTEGER DEFAULT 0,
    csv_imports         INTEGER DEFAULT 0,
    certs_generated     INTEGER DEFAULT 0,
    cert_count          INTEGER DEFAULT 0,
    zip_downloads       INTEGER DEFAULT 0,
    oauth_started       INTEGER DEFAULT 0,
    oauth_success       INTEGER DEFAULT 0,
    oauth_failed        INTEGER DEFAULT 0,
    email_attempts      INTEGER DEFAULT 0,
    email_success       INTEGER DEFAULT 0,
    email_failed        INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS verification_certificates (
    certificate_id   TEXT PRIMARY KEY,
    client_key       TEXT NOT NULL UNIQUE,
    recipient_name   TEXT,
    certificate_title TEXT NOT NULL,
    issued_at        TEXT NOT NULL,
    issuer           TEXT NOT NULL,
    pdf_hash         TEXT,
    status           TEXT NOT NULL DEFAULT 'valid',
    created_at       BIGINT NOT NULL,
    revoked_at       BIGINT
);

CREATE INDEX IF NOT EXISTS idx_verification_status
    ON verification_certificates(status);

CREATE TABLE IF NOT EXISTS visitors (
    visitor_id    TEXT PRIMARY KEY,
    first_seen    BIGINT NOT NULL,
    first_date    TEXT NOT NULL,
    last_seen     BIGINT NOT NULL,
    source        TEXT,
    referrer_host TEXT,
    utm_source    TEXT,
    utm_medium    TEXT,
    utm_campaign  TEXT,
    landing_path  TEXT,
    country       TEXT
);

CREATE INDEX IF NOT EXISTS idx_visitors_first_date ON visitors(first_date);
CREATE INDEX IF NOT EXISTS idx_visitors_last_seen  ON visitors(last_seen);
"""

# ─────────────────────────────────────────────
# Connection helpers
# ─────────────────────────────────────────────

def _get_sqlite_conn():
    import sqlite3
    conn = sqlite3.connect(_SQLITE_PATH, timeout=5)
    conn.row_factory = sqlite3.Row
    return conn


def _get_pg_conn():
    import psycopg2
    import psycopg2.extras
    conn = psycopg2.connect(DATABASE_URL)
    conn.autocommit = False
    return conn


def _placeholder(use_pg: bool) -> str:
    """Return %s for Postgres, ? for SQLite."""
    return "%s" if use_pg else "?"


@contextmanager
def get_db():
    """
    Context manager that yields (conn, cursor, use_pg).
    Commits on success, rolls back on exception, always closes.
    Yields (None, None, False) when no DB is available — callers must guard.
    """
    global _db_available
    if _db_available is False:
        yield None, None, False
        return

    try:
        if _USE_POSTGRES:
            conn = _get_pg_conn()
            cur = conn.cursor()
            use_pg = True
        else:
            conn = _get_sqlite_conn()
            cur = conn.cursor()
            use_pg = False

        _db_available = True
        try:
            yield conn, cur, use_pg
            conn.commit()
        except Exception:
            try:
                conn.rollback()
            except Exception:
                pass
            raise
        finally:
            try:
                cur.close()
            except Exception:
                pass
            try:
                conn.close()
            except Exception:
                pass

    except Exception as e:
        logger.error("Analytics DB unavailable: %s", e)
        _db_available = False
        yield None, None, False


def init_db():
    """Create tables if they don't exist. Called once at startup."""
    global _db_available
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return False
            schema = _SCHEMA_POSTGRES if use_pg else _SCHEMA_SQLITE
            if use_pg:
                # Execute Postgres statements one at a time
                for stmt in schema.strip().split(";"):
                    s = stmt.strip()
                    if s:
                        cur.execute(s)
            else:
                cur.executescript(schema)
        _db_available = True
        logger.info("Analytics DB initialised (%s)", "postgres" if _USE_POSTGRES else "sqlite")
        return True
    except Exception as e:
        logger.error("Analytics DB init failed: %s", e)
        _db_available = False
        return False

# ─────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────

def _now_ts() -> int:
    return int(time.time() * 1000)


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _date_from_ts(ts_ms: int) -> str:
    return datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d")


def _new_id() -> str:
    return str(uuid.uuid4())


def _hash_id(value: str) -> str:
    """One-way hash for visitor/user IDs — never store raw emails in events table."""
    return hashlib.sha256(value.encode()).hexdigest()[:16]


def _safe_meta(meta: Optional[dict]) -> Optional[str]:
    if not meta:
        return None
    try:
        # Remove any keys that look like PII before persisting
        safe = {k: v for k, v in meta.items()
                if k not in ("email", "password", "token", "refresh_token", "recipient")}
        return json.dumps(safe)
    except Exception:
        return None


def register_verification_certificates(certificates: list[dict]) -> Optional[list[dict]]:
    """Create or return public verification records using stable client keys."""
    if not certificates or len(certificates) > 400:
        return None

    now = _now_ts()
    results: list[dict] = []
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return None
            ph = _placeholder(use_pg)

            for item in certificates:
                client_key = str(item.get("client_key", "")).strip()
                title = str(item.get("certificate_title", "")).strip()
                issued_at = str(item.get("issued_at", "")).strip()
                if not client_key or not title or not issued_at:
                    return None

                cur.execute(
                    f"""SELECT certificate_id, recipient_name, certificate_title,
                               issued_at, issuer, pdf_hash, status
                        FROM verification_certificates
                        WHERE client_key={ph}""",
                    (client_key,),
                )
                existing = cur.fetchone()
                if existing:
                    row = (
                        dict(existing)
                        if not use_pg
                        else dict(zip([column[0] for column in cur.description], existing))
                    )
                    results.append({
                        "client_key": client_key,
                        "certificate_id": row["certificate_id"],
                        "recipient_name": row["recipient_name"],
                        "certificate_title": row["certificate_title"],
                        "issued_at": row["issued_at"],
                        "issuer": row["issuer"],
                        "pdf_hash": row["pdf_hash"],
                        "status": row["status"],
                    })
                    continue

                certificate_id = f"MMC-{secrets.token_hex(5).upper()}"
                recipient_name = str(item.get("recipient_name", "")).strip() or None
                pdf_hash = str(item.get("pdf_hash", "")).strip() or None
                issuer = str(item.get("issuer", "MailMyCertificate")).strip()
                cur.execute(
                    f"""INSERT INTO verification_certificates
                        (certificate_id, client_key, recipient_name,
                         certificate_title, issued_at, issuer, pdf_hash,
                         status, created_at)
                        VALUES ({ph},{ph},{ph},{ph},{ph},{ph},{ph},{ph},{ph})""",
                    (
                        certificate_id,
                        client_key,
                        recipient_name,
                        title,
                        issued_at,
                        issuer,
                        pdf_hash,
                        "valid",
                        now,
                    ),
                )
                results.append({
                    "client_key": client_key,
                    "certificate_id": certificate_id,
                    "recipient_name": recipient_name,
                    "certificate_title": title,
                    "issued_at": issued_at,
                    "issuer": issuer,
                    "pdf_hash": pdf_hash,
                    "status": "valid",
                })
        return results
    except Exception as e:
        logger.error("register_verification_certificates failed: %s", e)
        return None


def get_verification_certificate(certificate_id: str) -> Optional[dict]:
    """Return a public verification record by certificate ID."""
    if not certificate_id:
        return None
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return None
            ph = _placeholder(use_pg)
            cur.execute(
                f"""SELECT certificate_id, recipient_name, certificate_title,
                           issued_at, issuer, pdf_hash, status, revoked_at
                    FROM verification_certificates
                    WHERE certificate_id={ph}""",
                (certificate_id.strip().upper(),),
            )
            row = cur.fetchone()
            if not row:
                return None
            return (
                dict(row)
                if not use_pg
                else dict(zip([column[0] for column in cur.description], row))
            )
    except Exception as e:
        logger.error("get_verification_certificate failed: %s", e)
        return None


# ─────────────────────────────────────────────
# Core write operations
# ─────────────────────────────────────────────

def record_event(
    event_name: str,
    visitor_id: Optional[str] = None,
    user_id: Optional[str] = None,
    session_id: Optional[str] = None,
    source: str = "frontend",
    success: bool = True,
    error_code: Optional[str] = None,
    meta: Optional[dict] = None,
) -> bool:
    """
    Insert one analytics event row.
    Also updates the daily_stats counter for the matching column.
    Never raises — returns False silently on failure.
    """
    ts = _now_ts()
    date = _today()
    event_id = _new_id()

    # Map event_name → daily_stats column
    _COUNTER_MAP = {
        "page_viewed":                    None,
        "tool_opened":                    "tool_opens",
        "template_selected":              "templates_uploaded",
        "csv_uploaded":                   "csv_imports",
        "certificate_generation_started": None,
        "certificate_generated":          "certs_generated",
        "certificate_downloaded":         "zip_downloads",
        "google_oauth_started":           "oauth_started",
        "google_oauth_success":           "oauth_success",
        "google_oauth_failed":            "oauth_failed",
        "email_send_started":             "email_attempts",
        "email_send_completed":           "email_success",
        "email_send_failed":              "email_failed",
    }
    counter_col = _COUNTER_MAP.get(event_name)

    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return False
            ph = _placeholder(use_pg)

            # Insert event
            cur.execute(
                f"""INSERT INTO events
                    (id, ts, date, event_name, visitor_id, user_id,
                     session_id, source, success, error_code, meta)
                    VALUES ({ph},{ph},{ph},{ph},{ph},{ph},{ph},{ph},{ph},{ph},{ph})""",
                (event_id, ts, date, event_name, visitor_id, user_id,
                 session_id, source, 1 if success else 0, error_code,
                 _safe_meta(meta))
            )

            # Upsert daily_stats counter
            if counter_col:
                if use_pg:
                    cur.execute(
                        f"""INSERT INTO daily_stats (date, {counter_col})
                            VALUES (%s, 1)
                            ON CONFLICT (date) DO UPDATE
                            SET {counter_col} = daily_stats.{counter_col} + 1""",
                        (date,)
                    )
                else:
                    cur.execute(
                        f"""INSERT INTO daily_stats (date, {counter_col})
                            VALUES (?, 1)
                            ON CONFLICT(date) DO UPDATE
                            SET {counter_col} = {counter_col} + 1""",
                        (date,)
                    )

            # cert_count is a sum, not a simple count
            if event_name == "certificate_generated" and meta and isinstance(meta.get("certificates_count"), int):
                cnt = meta["certificates_count"]
                if use_pg:
                    cur.execute(
                        """INSERT INTO daily_stats (date, cert_count)
                           VALUES (%s, %s)
                           ON CONFLICT (date) DO UPDATE
                           SET cert_count = daily_stats.cert_count + EXCLUDED.cert_count""",
                        (date, cnt)
                    )
                else:
                    cur.execute(
                        """INSERT INTO daily_stats (date, cert_count)
                           VALUES (?, ?)
                           ON CONFLICT(date) DO UPDATE
                           SET cert_count = cert_count + ?""",
                        (date, cnt, cnt)
                    )

        return True
    except Exception as e:
        logger.error("record_event failed (%s): %s", event_name, e)
        return False

def record_unique_visitor(
    visitor_id: str,
    date: Optional[str] = None,
    meta: Optional[dict] = None,
    attribution: Optional[dict] = None,
) -> bool:
    """
    Records a page_viewed event and increments unique_visitors in daily_stats
    only if this visitor_id has not been seen today (idempotent).

    attribution: first-touch traffic data (source, referrer_host, utm_*,
    landing_path, country). It is written only the first time a visitor is
    seen, so later visits never overwrite where they originally came from.
    """
    if not visitor_id:
        return False
    today = date or _today()
    ts = _now_ts()
    attribution = attribution or {}
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return False
            ph = _placeholder(use_pg)

            # Check if already seen today
            cur.execute(
                f"SELECT 1 FROM events WHERE visitor_id={ph} AND date={ph} AND event_name='page_viewed' LIMIT 1",
                (visitor_id, today)
            )
            already_seen = cur.fetchone() is not None

            # Insert the page_viewed event regardless
            cur.execute(
                f"""INSERT INTO events (id, ts, date, event_name, visitor_id, source, meta)
                    VALUES ({ph},{ph},{ph},'page_viewed',{ph},'frontend',{ph})""",
                (_new_id(), ts, today, visitor_id, _safe_meta(meta))
            )

            # First-touch attribution: insert once, then only bump last_seen
            conflict = "ON CONFLICT (visitor_id) DO NOTHING" if use_pg else ""
            verb = "INSERT" if use_pg else "INSERT OR IGNORE"
            cur.execute(
                f"""{verb} INTO visitors
                    (visitor_id, first_seen, first_date, last_seen, source,
                     referrer_host, utm_source, utm_medium, utm_campaign,
                     landing_path, country)
                    VALUES ({ph},{ph},{ph},{ph},{ph},{ph},{ph},{ph},{ph},{ph},{ph})
                    {conflict}""",
                (visitor_id, ts, today, ts,
                 attribution.get("source"), attribution.get("referrer_host"),
                 attribution.get("utm_source"), attribution.get("utm_medium"),
                 attribution.get("utm_campaign"), attribution.get("landing_path"),
                 attribution.get("country"))
            )
            cur.execute(
                f"UPDATE visitors SET last_seen={ph} WHERE visitor_id={ph}",
                (ts, visitor_id)
            )

            if not already_seen:
                if use_pg:
                    cur.execute(
                        """INSERT INTO daily_stats (date, unique_visitors)
                           VALUES (%s, 1)
                           ON CONFLICT (date) DO UPDATE
                           SET unique_visitors = daily_stats.unique_visitors + 1""",
                        (today,)
                    )
                else:
                    cur.execute(
                        """INSERT INTO daily_stats (date, unique_visitors)
                           VALUES (?, 1)
                           ON CONFLICT(date) DO UPDATE
                           SET unique_visitors = unique_visitors + 1""",
                        (today,)
                    )
        return True
    except Exception as e:
        logger.error("record_unique_visitor failed: %s", e)
        return False


def upsert_session(
    session_id: str,
    visitor_id: Optional[str] = None,
    user_id: Optional[str] = None,
    user_email: Optional[str] = None,
    updates: Optional[dict] = None,
) -> bool:
    """
    Create or update an analytics session row.
    'updates' is a dict of column_name -> value for integer increment columns.
    Supported increment keys: tool_opened, template_used, csv_imported,
    certs_generated, emails_attempted, emails_succeeded, emails_failed,
    is_google_authed.
    """
    ts = _now_ts()
    today = _today()
    updates = updates or {}

    allowed_cols = {
        "tool_opened", "template_used", "csv_imported",
        "certs_generated", "emails_attempted", "emails_succeeded",
        "emails_failed", "is_google_authed"
    }
    increment_cols = {k: v for k, v in updates.items() if k in allowed_cols}

    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return False
            ph = _placeholder(use_pg)

            # Check if session exists
            cur.execute(f"SELECT id FROM sessions WHERE id={ph}", (session_id,))
            exists = cur.fetchone() is not None

            if not exists:
                cur.execute(
                    f"""INSERT INTO sessions
                        (id, visitor_id, user_id, user_email,
                         started_at, last_active_at, date)
                        VALUES ({ph},{ph},{ph},{ph},{ph},{ph},{ph})""",
                    (session_id, visitor_id, user_id, user_email, ts, ts, today)
                )
            else:
                # Update user_id/email if now known
                set_parts = [f"last_active_at={ph}"]
                params = [ts]
                if user_id:
                    set_parts.append(f"user_id={ph}")
                    params.append(user_id)
                if user_email:
                    set_parts.append(f"user_email={ph}")
                    params.append(user_email)
                params.append(session_id)
                cur.execute(
                    f"UPDATE sessions SET {', '.join(set_parts)} WHERE id={ph}",
                    params
                )

            # Apply increments
            for col, val in increment_cols.items():
                if isinstance(val, int) and val > 0:
                    cur.execute(
                        f"UPDATE sessions SET {col}={col}+{ph} WHERE id={ph}",
                        (val, session_id)
                    )
                elif isinstance(val, bool) and val:
                    cur.execute(
                        f"UPDATE sessions SET {col}=1 WHERE id={ph}",
                        (session_id,)
                    )
        return True
    except Exception as e:
        logger.error("upsert_session failed: %s", e)
        return False

# ─────────────────────────────────────────────
# Admin read operations
# ─────────────────────────────────────────────

def _date_range_condition(use_pg: bool, range_type: str) -> tuple:
    """
    Returns (sql_condition_string, params_list) for WHERE clauses.
    range_type: 'today' | '7d' | '30d' | '90d' | 'all'
    """
    cutoff = _cutoff(range_type)
    if cutoff is None:
        return "1=1", []
    return f"date >= {_placeholder(use_pg)}", [cutoff]


def get_overview(range_type: str = "all") -> dict:
    """
    Returns aggregated KPI numbers for the overview section.
    """
    empty = {
        "unique_visitors": 0, "tool_opens": 0, "templates_uploaded": 0,
        "csv_imports": 0, "certs_generated": 0, "cert_count": 0,
        "zip_downloads": 0, "oauth_started": 0, "oauth_success": 0,
        "oauth_failed": 0, "email_attempts": 0, "email_success": 0,
        "email_failed": 0, "db_available": False,
    }
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return empty

            cond, params = _date_range_condition(use_pg, range_type)
            cur.execute(
                f"""SELECT
                    COALESCE(SUM(unique_visitors),0)    as unique_visitors,
                    COALESCE(SUM(tool_opens),0)         as tool_opens,
                    COALESCE(SUM(templates_uploaded),0) as templates_uploaded,
                    COALESCE(SUM(csv_imports),0)        as csv_imports,
                    COALESCE(SUM(certs_generated),0)    as certs_generated,
                    COALESCE(SUM(cert_count),0)         as cert_count,
                    COALESCE(SUM(zip_downloads),0)      as zip_downloads,
                    COALESCE(SUM(oauth_started),0)      as oauth_started,
                    COALESCE(SUM(oauth_success),0)      as oauth_success,
                    COALESCE(SUM(oauth_failed),0)       as oauth_failed,
                    COALESCE(SUM(email_attempts),0)     as email_attempts,
                    COALESCE(SUM(email_success),0)      as email_success,
                    COALESCE(SUM(email_failed),0)       as email_failed
                    FROM daily_stats WHERE {cond}""",
                params
            )
            row = cur.fetchone()
            if row is None:
                return {**empty, "db_available": True}

            if use_pg:
                keys = [desc[0] for desc in cur.description]
                result = dict(zip(keys, row))
            else:
                result = dict(row)

            result["db_available"] = True
            return result
    except Exception as e:
        logger.error("get_overview failed: %s", e)
        return empty


# ─────────────────────────────────────────────
# Traffic attribution (first touch)
# ─────────────────────────────────────────────
# Only coarse, non-identifying values are kept: the referring site's
# hostname (never the full URL), whitelisted UTM tags, the landing path
# without its query string, and a two-letter country code supplied by the
# hosting platform. IP addresses are never stored.

import re as _re

_HOST_RE = _re.compile(r"^[a-z0-9.-]{1,100}$")
_TAG_RE = _re.compile(r"[^a-z0-9 ._+-]")
# Exact domains (and their subdomains) checked first, then brand names
# appearing as a whole label of the hostname, e.g. google.co.in → Google.
_SOURCE_DOMAINS = [
    ("gemini.google.com", "Gemini"), ("chatgpt.com", "ChatGPT"),
    ("chat.openai.com", "ChatGPT"), ("perplexity.ai", "Perplexity"),
    ("claude.ai", "Claude"), ("copilot.microsoft.com", "Copilot"),
    ("lnkd.in", "LinkedIn"), ("t.co", "X / Twitter"), ("x.com", "X / Twitter"),
    ("t.me", "Telegram"), ("news.ycombinator.com", "Hacker News"),
    ("dev.to", "DEV"), ("medium.com", "Medium"), ("fb.me", "Facebook"),
]
_SOURCE_LABELS = {
    "google": "Google", "bing": "Bing", "duckduckgo": "DuckDuckGo",
    "yahoo": "Yahoo", "yandex": "Yandex", "ecosia": "Ecosia",
    "linkedin": "LinkedIn", "twitter": "X / Twitter", "x": "X / Twitter",
    "facebook": "Facebook", "fb": "Facebook", "instagram": "Instagram",
    "ig": "Instagram", "reddit": "Reddit", "youtube": "YouTube",
    "github": "GitHub", "producthunt": "Product Hunt", "whatsapp": "WhatsApp",
    "telegram": "Telegram", "chatgpt": "ChatGPT", "perplexity": "Perplexity",
}


def _clean_tag(value, max_len: int = 80) -> Optional[str]:
    if not isinstance(value, str):
        return None
    v = _TAG_RE.sub("", value.strip().lower())[:max_len]
    return v or None


def _clean_host(value) -> Optional[str]:
    if not isinstance(value, str):
        return None
    v = value.strip().lower()
    if v.startswith("www."):
        v = v[4:]
    return v if _HOST_RE.match(v) else None


def _clean_path(value) -> Optional[str]:
    if not isinstance(value, str) or not value.startswith("/"):
        return None
    v = value.split("?", 1)[0].split("#", 1)[0][:120]
    return v if _re.fullmatch(r"[A-Za-z0-9/_.\-\[\]]*", v) else None


def _classify_source(host: Optional[str], utm_source: Optional[str]) -> str:
    if utm_source:
        return _SOURCE_LABELS.get(utm_source, utm_source)
    if not host:
        return "Direct"
    for domain, name in _SOURCE_DOMAINS:
        if host == domain or host.endswith("." + domain):
            return name
    for label in host.split(".")[:-1]:
        if label in _SOURCE_LABELS and label not in ("x", "fb", "ig"):
            return _SOURCE_LABELS[label]
    return host


def build_attribution(meta: dict, country_header: Optional[str], own_host: Optional[str]) -> dict:
    """Turn the page-view meta sent by the browser into clean attribution fields."""
    meta = meta if isinstance(meta, dict) else {}
    host = _clean_host(meta.get("referrer_host"))
    if host and own_host and (host == own_host or host.endswith("." + own_host)):
        host = None  # internal navigation is not a traffic source
    utm_source = _clean_tag(meta.get("utm_source"))
    country = (country_header or "").strip().upper()
    return {
        "source": _classify_source(host, utm_source),
        "referrer_host": host,
        "utm_source": utm_source,
        "utm_medium": _clean_tag(meta.get("utm_medium")),
        "utm_campaign": _clean_tag(meta.get("utm_campaign")),
        "landing_path": _clean_path(meta.get("path")),
        "country": country if _re.fullmatch(r"[A-Z]{2}", country) else None,
    }


# ─────────────────────────────────────────────
# People-based reporting (admin dashboard)
# ─────────────────────────────────────────────
# Every number below counts distinct visitor_ids (one per browser), not
# events, so one person clicking 40 times still counts once.

RANGE_DAYS = {"today": 1, "7d": 7, "30d": 30, "90d": 90}

# Funnel steps: (key, label, SQL condition on an events row)
_FUNNEL_STEPS = [
    ("visited",   "Visited the site",         "1=1"),
    ("tool",      "Opened the tool",          "event_name='tool_opened'"),
    ("data",      "Imported participant data", "event_name='csv_uploaded'"),
    ("generated", "Generated certificates",   "event_name='certificate_generated'"),
    ("signed_in", "Signed in with Google",    "event_name='google_oauth_success'"),
    ("sent",      "Sent certificate emails",  "event_name='email_send_completed' AND source='backend'"),
]

_BREAKDOWN_COLUMNS = {
    "source": "source",
    "campaign": "utm_campaign",
    "landing": "landing_path",
    "country": "country",
}


def _cutoff(range_type: str) -> Optional[str]:
    """First date (inclusive) of a range, or None for all time."""
    days = RANGE_DAYS.get(range_type)
    if days is None:
        return None
    return (datetime.now(timezone.utc) - timedelta(days=days - 1)).strftime("%Y-%m-%d")


def _dicts(cur, rows, use_pg) -> list:
    if use_pg:
        keys = [d[0] for d in cur.description]
        return [dict(zip(keys, r)) for r in rows]
    return [dict(r) for r in rows]


def _parse_meta(raw) -> dict:
    if not raw:
        return {}
    try:
        value = json.loads(raw)
        return value if isinstance(value, dict) else {}
    except Exception:
        return {}


def _flags_subquery() -> str:
    """One row per visitor with 0/1 flags for each funnel step reached."""
    cols = ",\n".join(
        f"MAX(CASE WHEN {cond} THEN 1 ELSE 0 END) AS {key}"
        for key, _, cond in _FUNNEL_STEPS[1:]
    )
    return f"""SELECT visitor_id, {cols}, MAX(ts) AS last_ts
               FROM events WHERE visitor_id IS NOT NULL GROUP BY visitor_id"""


def get_active_users() -> dict:
    """Distinct visitors today / last 7 / last 30 days / all time, plus new ones."""
    empty = {"db_available": False}
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return empty
            ph = _placeholder(use_pg)
            d1, d7, d30 = _cutoff("today"), _cutoff("7d"), _cutoff("30d")
            cur.execute(
                f"""SELECT
                    COUNT(DISTINCT CASE WHEN date >= {ph} THEN visitor_id END),
                    COUNT(DISTINCT CASE WHEN date >= {ph} THEN visitor_id END),
                    COUNT(DISTINCT CASE WHEN date >= {ph} THEN visitor_id END),
                    COUNT(DISTINCT visitor_id)
                    FROM events WHERE visitor_id IS NOT NULL""",
                (d1, d7, d30),
            )
            dau, wau, mau, total = cur.fetchone()
            cur.execute(
                f"""SELECT
                    SUM(CASE WHEN first_date >= {ph} THEN 1 ELSE 0 END),
                    SUM(CASE WHEN first_date >= {ph} THEN 1 ELSE 0 END),
                    SUM(CASE WHEN first_date >= {ph} THEN 1 ELSE 0 END)
                    FROM (SELECT visitor_id, MIN(date) AS first_date FROM events
                          WHERE visitor_id IS NOT NULL GROUP BY visitor_id) t""",
                (d1, d7, d30),
            )
            n1, n7, n30 = cur.fetchone()
            cur.execute("SELECT COUNT(DISTINCT user_id) FROM sessions WHERE user_id IS NOT NULL")
            signed_in = cur.fetchone()[0]
            return {
                "db_available": True,
                "today": int(dau or 0), "last_7_days": int(wau or 0),
                "last_30_days": int(mau or 0), "all_time": int(total or 0),
                "new_today": int(n1 or 0), "new_7_days": int(n7 or 0),
                "new_30_days": int(n30 or 0),
                "signed_in_users": int(signed_in or 0),
            }
    except Exception as e:
        logger.error("get_active_users failed: %s", e)
        return empty


def get_daily_active(days: int = 30) -> list:
    """Per-day distinct visitors, split into new and returning."""
    try:
        start = (datetime.now(timezone.utc) - timedelta(days=days - 1)).date()
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return []
            ph = _placeholder(use_pg)
            cur.execute(
                f"""SELECT date, COUNT(DISTINCT visitor_id) FROM events
                    WHERE visitor_id IS NOT NULL AND date >= {ph} GROUP BY date""",
                (start.isoformat(),),
            )
            active = {r[0]: int(r[1]) for r in cur.fetchall()}
            cur.execute(
                f"""SELECT first_date, COUNT(*) FROM
                    (SELECT visitor_id, MIN(date) AS first_date FROM events
                     WHERE visitor_id IS NOT NULL GROUP BY visitor_id) t
                    WHERE first_date >= {ph} GROUP BY first_date""",
                (start.isoformat(),),
            )
            new = {r[0]: int(r[1]) for r in cur.fetchall()}
        out = []
        for i in range(days):
            d = (start + timedelta(days=i)).isoformat()
            a, n = active.get(d, 0), new.get(d, 0)
            out.append({"date": d, "active": a, "new": n, "returning": max(a - n, 0)})
        return out
    except Exception as e:
        logger.error("get_daily_active failed: %s", e)
        return []


def get_people_funnel(range_type: str = "30d") -> list:
    """How many distinct people reached each product step in the range."""
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return []
            ph = _placeholder(use_pg)
            cutoff = _cutoff(range_type)
            cols = ", ".join(
                f"COUNT(DISTINCT CASE WHEN {cond} THEN visitor_id END)"
                for _, _, cond in _FUNNEL_STEPS
            )
            where = "visitor_id IS NOT NULL" + (f" AND date >= {ph}" if cutoff else "")
            cur.execute(f"SELECT {cols} FROM events WHERE {where}", (cutoff,) if cutoff else ())
            row = cur.fetchone()
            return [
                {"key": key, "label": label, "people": int(row[i] or 0)}
                for i, (key, label, _) in enumerate(_FUNNEL_STEPS)
            ]
    except Exception as e:
        logger.error("get_people_funnel failed: %s", e)
        return []


def get_breakdown(dimension: str, range_type: str = "30d", limit: int = 25) -> list:
    """
    Visitors first seen in the range, grouped by source / campaign / landing
    page / country, with how far each group got in the funnel.
    """
    column = _BREAKDOWN_COLUMNS.get(dimension)
    if not column:
        return []
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return []
            ph = _placeholder(use_pg)
            cutoff = _cutoff(range_type)
            sums = ", ".join(
                f"COALESCE(SUM(f.{key}), 0) AS {key}" for key, _, _ in _FUNNEL_STEPS[1:]
            )
            where = f"WHERE v.first_date >= {ph}" if cutoff else ""
            params = ((cutoff,) if cutoff else ()) + (limit,)
            cur.execute(
                f"""SELECT COALESCE(NULLIF(v.{column}, ''), '(not set)') AS label,
                           COUNT(*) AS visitors, {sums}
                    FROM visitors v
                    LEFT JOIN ({_flags_subquery()}) f ON f.visitor_id = v.visitor_id
                    {where}
                    GROUP BY COALESCE(NULLIF(v.{column}, ''), '(not set)')
                    ORDER BY COUNT(*) DESC
                    LIMIT {ph}""",
                params,
            )
            return [
                {k: (int(v) if k != "label" else v) for k, v in row.items()}
                for row in _dicts(cur, cur.fetchall(), use_pg)
            ]
    except Exception as e:
        logger.error("get_breakdown failed: %s", e)
        return []


def _like(q: str) -> str:
    return "%" + q.lower().replace("\\", "").replace("%", "").replace("_", "") + "%"


def search_users(q: str = "", limit: int = 50, offset: int = 0) -> dict:
    """
    People who signed in with Google, newest activity first. q matches the
    account email or user id. Totals cover everything their browsers did.
    """
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return {"users": [], "total": 0}
            ph = _placeholder(use_pg)
            where, params = "user_id IS NOT NULL", []
            if q:
                # user_id is sha256(email)[:16], so a full email also finds users
                # whose email was never stored on a session row.
                full = q.strip()
                ids = {full}
                if "@" in full:
                    ids |= {hashlib.sha256(v.encode()).hexdigest()[:16] for v in (full, full.lower())}
                id_marks = ",".join([ph] * len(ids))
                where += (f" AND (LOWER(COALESCE(user_email, '')) LIKE {ph}"
                          f" OR user_id IN ({id_marks}))")
                params += [_like(q), *sorted(ids)]

            cur.execute(f"SELECT COUNT(DISTINCT user_id) FROM sessions WHERE {where}", params)
            total = int(cur.fetchone()[0] or 0)
            cur.execute(
                f"""SELECT user_id, MAX(user_email) AS user_email,
                           MIN(started_at) AS first_seen, MAX(last_active_at) AS last_active
                    FROM sessions WHERE {where}
                    GROUP BY user_id ORDER BY MAX(last_active_at) DESC
                    LIMIT {ph} OFFSET {ph}""",
                params + [limit, offset],
            )
            users = _dicts(cur, cur.fetchall(), use_pg)
            if not users:
                return {"users": [], "total": total}

            ids = [u["user_id"] for u in users]
            visitors_of = _visitor_ids_for_users(cur, ph, ids)
            all_vids = sorted({v for vs in visitors_of.values() for v in vs})
            owner = {v: uid for uid, vs in visitors_of.items() for v in vs}
            stats = {uid: {"certificates": 0, "emails_sent": 0, "emails_failed": 0,
                           "first_event": None, "last_event": None} for uid in ids}

            cond = f"user_id IN ({','.join([ph] * len(ids))})"
            args = list(ids)
            if all_vids:
                cond += f" OR visitor_id IN ({','.join([ph] * len(all_vids))})"
                args += all_vids
            cur.execute(
                f"""SELECT user_id, visitor_id, event_name, source, ts, meta
                    FROM events WHERE {cond}""",
                args,
            )
            for row in _dicts(cur, cur.fetchall(), use_pg):
                uid = row["user_id"] if row["user_id"] in stats else owner.get(row["visitor_id"])
                if uid is None:
                    continue
                st = stats[uid]
                ts = row["ts"]
                st["first_event"] = ts if st["first_event"] is None else min(st["first_event"], ts)
                st["last_event"] = ts if st["last_event"] is None else max(st["last_event"], ts)
                name = row["event_name"]
                if name == "certificate_generated":
                    count = _parse_meta(row["meta"]).get("certificates_count")
                    st["certificates"] += count if isinstance(count, int) and count > 0 else 1
                elif name == "email_send_completed" and row["source"] == "backend":
                    st["emails_sent"] += 1
                elif name == "email_send_failed":
                    st["emails_failed"] += 1

            attribution = _first_attribution(cur, ph, use_pg, visitors_of)
            for u in users:
                st = stats[u["user_id"]]
                u.update({
                    "certificates": st["certificates"],
                    "emails_sent": st["emails_sent"],
                    "emails_failed": st["emails_failed"],
                    "devices": len(visitors_of.get(u["user_id"], [])),
                    "first_seen": min(x for x in (u["first_seen"], st["first_event"]) if x),
                    "last_active": max(x for x in (u["last_active"], st["last_event"]) if x),
                    **attribution.get(u["user_id"], {}),
                })
            return {"users": users, "total": total}
    except Exception as e:
        logger.error("search_users failed: %s", e)
        return {"users": [], "total": 0}


def _visitor_ids_for_users(cur, ph, user_ids: list) -> dict:
    """Map user_id → browser visitor_ids, from sessions and sign-in events."""
    if not user_ids:
        return {}
    marks = ",".join([ph] * len(user_ids))
    cur.execute(
        f"""SELECT DISTINCT user_id, visitor_id FROM sessions
            WHERE user_id IN ({marks}) AND visitor_id IS NOT NULL
            UNION
            SELECT DISTINCT user_id, visitor_id FROM events
            WHERE user_id IN ({marks}) AND visitor_id IS NOT NULL""",
        list(user_ids) * 2,
    )
    out: dict = {}
    for uid, vid in cur.fetchall():
        out.setdefault(uid, set()).add(vid)
    return {k: sorted(v) for k, v in out.items()}


_ATTRIBUTION_FIELDS = ("source", "referrer_host", "utm_source", "utm_medium",
                       "utm_campaign", "landing_path", "country")


def _first_attribution(cur, ph, use_pg, visitors_of: dict) -> dict:
    """For each user, the attribution of their earliest-seen browser."""
    vids = sorted({v for vs in visitors_of.values() for v in vs})
    if not vids:
        return {}
    cur.execute(
        f"""SELECT visitor_id, first_seen, {', '.join(_ATTRIBUTION_FIELDS)}
            FROM visitors WHERE visitor_id IN ({','.join([ph] * len(vids))})""",
        vids,
    )
    rows = {r["visitor_id"]: r for r in _dicts(cur, cur.fetchall(), use_pg)}
    out = {}
    for uid, vs in visitors_of.items():
        known = [rows[v] for v in vs if v in rows]
        if known:
            first = min(known, key=lambda r: r["first_seen"])
            out[uid] = {k: first[k] for k in _ATTRIBUTION_FIELDS}
    return out


def search_visitors(q: str = "", limit: int = 50, offset: int = 0) -> dict:
    """
    Every browser seen since source tracking started, newest first, with the
    furthest funnel step reached and the account email if they signed in.
    q matches visitor id, source, campaign, country, landing page or email.
    """
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return {"visitors": [], "total": 0}
            ph = _placeholder(use_pg)
            linked = """SELECT visitor_id, MAX(user_id) AS user_id, MAX(user_email) AS user_email
                        FROM sessions WHERE user_id IS NOT NULL AND visitor_id IS NOT NULL
                        GROUP BY visitor_id"""
            where, params = "", []
            if q:
                like = _like(q)
                fields = ["v.visitor_id", "v.source", "v.utm_campaign", "v.country",
                          "v.landing_path", "s.user_email"]
                where = "WHERE " + " OR ".join(
                    f"LOWER(COALESCE({f}, '')) LIKE {ph}" for f in fields)
                params = [like] * len(fields)
            base = f"""FROM visitors v
                       LEFT JOIN ({_flags_subquery()}) f ON f.visitor_id = v.visitor_id
                       LEFT JOIN ({linked}) s ON s.visitor_id = v.visitor_id
                       {where}"""
            cur.execute(f"SELECT COUNT(*) {base}", params)
            total = int(cur.fetchone()[0] or 0)
            steps = ", ".join(f"COALESCE(f.{k}, 0) AS {k}" for k, _, _ in _FUNNEL_STEPS[1:])
            cur.execute(
                f"""SELECT v.visitor_id, v.first_seen, v.last_seen,
                           {', '.join('v.' + c for c in _ATTRIBUTION_FIELDS)},
                           {steps}, s.user_id, s.user_email
                    {base}
                    ORDER BY v.last_seen DESC LIMIT {ph} OFFSET {ph}""",
                params + [limit, offset],
            )
            return {"visitors": _dicts(cur, cur.fetchall(), use_pg), "total": total}
    except Exception as e:
        logger.error("search_visitors failed: %s", e)
        return {"visitors": [], "total": 0}


def get_journey(user_id: Optional[str] = None, visitor_id: Optional[str] = None,
                limit: int = 500) -> dict:
    """
    Full timeline for one person: every event from every browser they used,
    including what they did before signing in. Newest `limit` events, oldest first.
    """
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return {"events": []}
            ph = _placeholder(use_pg)
            email = None
            if user_id:
                vids = _visitor_ids_for_users(cur, ph, [user_id]).get(user_id, [])
                cur.execute(
                    f"SELECT MAX(user_email) FROM sessions WHERE user_id={ph}", (user_id,))
                email = cur.fetchone()[0]
            elif visitor_id:
                vids = [visitor_id]
                cur.execute(
                    f"""SELECT MAX(user_id), MAX(user_email) FROM sessions
                        WHERE visitor_id={ph} AND user_id IS NOT NULL""",
                    (visitor_id,),
                )
                row = cur.fetchone()
                if row and row[0]:
                    user_id, email = row[0], row[1]
                    vids = _visitor_ids_for_users(cur, ph, [user_id]).get(user_id, [visitor_id])
            else:
                return {"events": []}

            cond, args = [], []
            if user_id:
                cond.append(f"user_id={ph}")
                args.append(user_id)
            if vids:
                cond.append(f"visitor_id IN ({','.join([ph] * len(vids))})")
                args += vids
            cur.execute(
                f"""SELECT ts, event_name, visitor_id, source, success, error_code, meta
                    FROM events WHERE {' OR '.join(cond)}
                    ORDER BY ts DESC LIMIT {ph}""",
                args + [limit],
            )
            events = _dicts(cur, cur.fetchall(), use_pg)
            events.reverse()
            for ev in events:
                ev["meta"] = _parse_meta(ev["meta"])

            attribution = _first_attribution(cur, ph, use_pg, {"_": vids}).get("_", {})
            return {
                "user_id": user_id, "user_email": email, "visitor_ids": vids,
                "attribution": attribution, "events": events,
            }
    except Exception as e:
        logger.error("get_journey failed: %s", e)
        return {"events": []}


def get_health() -> dict:
    """Quick health/diagnostics check."""
    try:
        with get_db() as (conn, cur, use_pg):
            if conn is None:
                return {"db_available": False, "backend": "none"}
            cur.execute("SELECT COUNT(*) FROM events")
            row = cur.fetchone()
            total = row[0] if row else 0
            return {
                "db_available": True,
                "backend": "postgres" if use_pg else "sqlite",
                "total_events": total,
            }
    except Exception as e:
        return {"db_available": False, "backend": "error", "error": str(e)}
