"""Schema creation and non-destructive migrations.

The schema version lives in `PRAGMA user_version`. Version 0 is either an empty
file or the original V2 database (tables: state, logs, labels, items, purchases).
Running `migrate()` repeatedly is safe.
"""
import json
import sqlite3

SCHEMA_V1 = """
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL              -- JSON encoded
);

CREATE TABLE IF NOT EXISTS sections (
    id        INTEGER PRIMARY KEY,
    name      TEXT NOT NULL,
    position  INTEGER NOT NULL DEFAULT 0,
    collapsed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tasks (
    id                INTEGER PRIMARY KEY,
    content           TEXT NOT NULL,
    description       TEXT,
    section_id        INTEGER REFERENCES sections(id) ON DELETE CASCADE,
    parent_id         INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    priority          INTEGER NOT NULL DEFAULT 4 CHECK (priority BETWEEN 1 AND 4),
    due_date          TEXT,          -- YYYY-MM-DD
    due_time          TEXT,          -- HH:MM
    recurrence        TEXT,          -- JSON rule, see recurrence.py
    recurrence_text   TEXT,          -- what the user typed, e.g. "every monday"
    points_override   INTEGER,       -- scaled; NULL = use priority setting
    position          REAL NOT NULL DEFAULT 0,
    collapsed         INTEGER NOT NULL DEFAULT 0,
    completed_at      TEXT,
    completion_log_id INTEGER,
    created_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS logs (
    id        INTEGER PRIMARY KEY,
    work_type TEXT NOT NULL CHECK (work_type IN ('deep', 'shallow', 'tdl', 'adjustment')),
    minutes   INTEGER NOT NULL DEFAULT 0,
    seconds   INTEGER NOT NULL DEFAULT 0,
    logged_at TEXT NOT NULL,         -- local time, YYYY-MM-DD HH:MM:SS
    points    INTEGER NOT NULL DEFAULT 0,   -- scaled, may be negative for adjustments
    rate      INTEGER,               -- scaled points per minute at time of logging
    label     TEXT,
    notes     TEXT,
    task_id   INTEGER REFERENCES tasks(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_logged_at ON logs(logged_at);

CREATE TABLE IF NOT EXISTS labels (
    id    INTEGER PRIMARY KEY,
    label TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS rewards (
    id           INTEGER PRIMARY KEY,
    name         TEXT NOT NULL,
    price        INTEGER NOT NULL CHECK (price > 0),       -- scaled
    one_time     INTEGER NOT NULL DEFAULT 0,
    limit_count  INTEGER,                                 -- NULL = unlimited
    limit_period TEXT CHECK (limit_period IN ('day', 'week', 'month')),
    archived     INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS purchases (
    id          INTEGER PRIMARY KEY,
    reward_id   INTEGER REFERENCES rewards(id) ON DELETE SET NULL,
    name        TEXT NOT NULL,
    price       INTEGER NOT NULL,     -- scaled
    logged_at   TEXT NOT NULL,
    refunded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_purchases_logged_at ON purchases(logged_at);

CREATE TABLE IF NOT EXISTS achievements (
    key         TEXT PRIMARY KEY,
    unlocked_at TEXT NOT NULL
);
"""


def create_schema(conn):
    # executescript() would COMMIT the surrounding transaction, so run statements one by one.
    no_comments = "\n".join(line.split("--")[0] for line in SCHEMA_V1.splitlines())
    for stmt in no_comments.split(";"):
        if stmt.strip():
            conn.execute(stmt)


def _tables(conn):
    return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def _migrate_legacy(conn: sqlite3.Connection, now_str: str):
    """Convert the original V2 schema into V1 without losing any rows."""
    tables = _tables(conn)

    legacy_state = None
    if "state" in tables:
        legacy_state = conn.execute("SELECT * FROM state LIMIT 1").fetchone()

    legacy_labels = []
    if "labels" in tables:
        legacy_labels = [r[0] for r in conn.execute("SELECT label FROM labels WHERE label IS NOT NULL")]

    legacy_purchases = []
    if "purchases" in tables:
        legacy_purchases = conn.execute("SELECT * FROM purchases").fetchall()

    conn.execute("ALTER TABLE logs RENAME TO logs_legacy")
    for t in ("labels", "purchases", "items"):
        if t in tables:
            conn.execute(f"DROP TABLE {t}")

    create_schema(conn)

    # Copy logs. Rate is derived from what was actually awarded so that later
    # edits to duration keep the original per-minute value.
    conn.execute("""
        INSERT INTO logs (id, work_type, minutes, seconds, logged_at, points, rate, label, notes)
        SELECT id, work_type, COALESCE(minutes, 0), COALESCE(seconds, 0),
               COALESCE(logged_at, datetime('now')), COALESCE(points, 0),
               CASE WHEN work_type IN ('deep', 'shallow')
                         AND (COALESCE(minutes, 0) * 60 + COALESCE(seconds, 0)) > 0
                    THEN CAST(ROUND(points * 60.0 / (COALESCE(minutes, 0) * 60 + COALESCE(seconds, 0))) AS INTEGER)
               END,
               NULLIF(LOWER(TRIM(label)), ''), NULLIF(notes, '')
        FROM logs_legacy
    """)
    conn.execute("DROP TABLE logs_legacy")

    for lbl in legacy_labels:
        conn.execute("INSERT OR IGNORE INTO labels (label) VALUES (?)", (lbl.strip().lower(),))
    conn.execute("""INSERT OR IGNORE INTO labels (label)
                    SELECT DISTINCT label FROM logs WHERE label IS NOT NULL""")

    for p in legacy_purchases:
        keys = p.keys()
        conn.execute(
            "INSERT INTO purchases (name, price, logged_at) VALUES (?, ?, ?)",
            (p["purchase"] if "purchase" in keys else "Purchase",
             p["price"] or 0,
             (p["logged_at"] if "logged_at" in keys else None) or now_str),
        )

    if legacy_state is not None:
        keys = legacy_state.keys()
        carry = {
            "deep_rate": legacy_state["deep_value"] if "deep_value" in keys else None,
            "shallow_rate": legacy_state["shallow_value"] if "shallow_value" in keys else None,
            "tdl_value": legacy_state["tdl_value"] if "tdl_value" in keys else None,
            "stats_start": legacy_state["period_start"] if "period_start" in keys else None,
            "stats_end": legacy_state["period_end"] if "period_end" in keys else None,
        }
        for k, v in carry.items():
            if v is not None:
                conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (k, json.dumps(v)))

        # The old app kept a running balance in state.current_points. The new app
        # derives the balance from the ledger; reconcile any difference so the
        # balance you had before the upgrade is exactly preserved.
        if "current_points" in keys and legacy_state["current_points"] is not None:
            earned = conn.execute("SELECT COALESCE(SUM(points), 0) FROM logs").fetchone()[0]
            spent = conn.execute("SELECT COALESCE(SUM(price), 0) FROM purchases").fetchone()[0]
            diff = legacy_state["current_points"] - (earned - spent)
            if diff != 0:
                # Date it at your last old entry: the gap built up while using the old version.
                last = conn.execute("SELECT MAX(logged_at) FROM logs").fetchone()[0] or now_str
                conn.execute(
                    "INSERT INTO logs (work_type, logged_at, points, notes) VALUES ('adjustment', ?, ?, ?)",
                    (last, diff, "Balance carried over from the previous version"),
                )
        conn.execute("DROP TABLE state")


def migrate(path: str, now_str: str):
    conn = sqlite3.connect(path, isolation_level=None)  # explicit transactions
    conn.row_factory = sqlite3.Row
    try:
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        if version < 1:
            conn.execute("BEGIN")
            if "logs" in _tables(conn):
                _migrate_legacy(conn, now_str)
            else:
                create_schema(conn)
            conn.execute("PRAGMA user_version = 1")
            conn.execute("COMMIT")
        # Future migrations: `if version < 2: ...`
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()
