"""
Per-organizer unsubscribe (suppression) list.

Stores only an organizer ID, a keyed hash of the recipient address and a
timestamp. Never the address itself. Unlike analytics, this module fails
closed: if the list cannot be read, callers must not send.
"""
import hashlib
import hmac
import os
import re
import sqlite3
import time
from contextlib import contextmanager

_TOKEN_RE = re.compile(r'v1\.([0-9a-f]{32})\.([0-9a-f]{64})\.([0-9a-f]{64})')

_TABLE = """CREATE TABLE IF NOT EXISTS email_suppressions (
    organizer_id   TEXT NOT NULL,
    recipient_hash TEXT NOT NULL,
    created_at     BIGINT NOT NULL,
    PRIMARY KEY (organizer_id, recipient_hash)
)"""


class SuppressionUnavailable(Exception):
    """The list or its secret is not available, so sending is not safe."""


def _in_production():
    if os.environ.get('FLASK_DEBUG') == '1':
        return False
    return os.environ.get('VERCEL') == '1' or os.environ.get('NODE_ENV') == 'production'


def _hmac(purpose, *parts):
    secret = os.environ.get('UNSUBSCRIBE_SECRET', '').strip()
    if not secret and not _in_production():
        secret = os.environ.get('FLASK_SECRET_KEY', '').strip()
    if not secret:
        raise SuppressionUnavailable('UNSUBSCRIBE_SECRET is not set')
    message = '\0'.join((purpose,) + parts).encode('utf-8')
    return hmac.new(secret.encode('utf-8'), message, hashlib.sha256).hexdigest()


def organizer_id(organizer_email):
    return _hmac('organizer', organizer_email.strip().lower())[:32]


def recipient_hash(organizer, recipient_email):
    # The organizer ID acts as a per-organizer salt.
    return _hmac('recipient', organizer, recipient_email.strip().lower())


def make_token(organizer, recipient_email):
    hashed = recipient_hash(organizer, recipient_email)
    return f"v1.{organizer}.{hashed}.{_hmac('token', organizer, hashed)}"


def verify_token(token):
    """Return (organizer_id, recipient_hash), or None if the token is not ours."""
    match = _TOKEN_RE.fullmatch(token or '')
    if not match:
        return None
    organizer, hashed, signature = match.groups()
    if not hmac.compare_digest(signature, _hmac('token', organizer, hashed)):
        return None
    return organizer, hashed


@contextmanager
def _cursor():
    """Yield (cursor, placeholder); commit on success, always close."""
    url = os.environ.get('DATABASE_URL', '').strip()
    if not url and _in_production():
        # SQLite on serverless is wiped between cold starts, which would
        # silently forget unsubscribes.
        raise SuppressionUnavailable('DATABASE_URL is not set')
    try:
        if url:
            import psycopg2
            conn, mark = psycopg2.connect(url, connect_timeout=5), '%s'
        else:
            path = os.environ.get('SUPPRESSION_DB_PATH', '/tmp/mmc_suppressions.db')
            conn, mark = sqlite3.connect(path, timeout=5), '?'
        try:
            cur = conn.cursor()
            cur.execute(_TABLE)
            yield cur, mark
            conn.commit()
        finally:
            conn.close()
    except Exception as error:
        raise SuppressionUnavailable(type(error).__name__) from error


def is_suppressed(organizer, recipient_email):
    hashed = recipient_hash(organizer, recipient_email)
    with _cursor() as (cur, mark):
        cur.execute(
            f'SELECT 1 FROM email_suppressions WHERE organizer_id={mark} AND recipient_hash={mark}',
            (organizer, hashed),
        )
        return cur.fetchone() is not None


def suppress(organizer, hashed):
    """Idempotent: repeating an unsubscribe changes nothing."""
    with _cursor() as (cur, mark):
        cur.execute(
            f'INSERT INTO email_suppressions (organizer_id, recipient_hash, created_at) '
            f'VALUES ({mark},{mark},{mark}) ON CONFLICT DO NOTHING',
            (organizer, hashed, int(time.time())),
        )
