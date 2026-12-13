"""SQLite connection handling and small query helpers.

All point values are stored as integers scaled by 100 (e.g. 2.5 pts -> 250),
so arithmetic never touches floats.
"""
import os
import sqlite3

from flask import current_app, g


def connect(path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def get() -> sqlite3.Connection:
    conn = getattr(g, "_database", None)
    if conn is None:
        conn = g._database = connect(current_app.config["DATABASE"])
        if current_app.config.get("SQL_ECHO"):
            conn.set_trace_callback(lambda q: print(f"\033[92m{q}\033[0m"))
    return conn


def close(_exc=None):
    conn = g.pop("_database", None)
    if conn is not None:
        conn.close()


def query(sql, args=(), one=False):
    cur = get().execute(sql, args)
    rows = cur.fetchall()
    cur.close()
    return (rows[0] if rows else None) if one else rows


def scalar(sql, args=(), default=None):
    row = get().execute(sql, args).fetchone()
    if row is None or row[0] is None:
        return default
    return row[0]


def execute(sql, args=()) -> int:
    """Run a write statement and return lastrowid."""
    cur = get().execute(sql, args)
    return cur.lastrowid


def commit():
    get().commit()


def default_path() -> str:
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.environ.get("FOCI_DB", os.path.join(root, "productivity.db"))
