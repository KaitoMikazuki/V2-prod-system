"""Importing data (history CSV or a full database backup) and resetting everything."""
import csv
import io
import os
import sqlite3
import tempfile
from datetime import datetime

from . import achievements, db, migrations, points
from .errors import APIError
from .history import TYPES
from .timeutil import now_str

# Every table that holds user data, children before parents.
DATA_TABLES = ("achievements", "purchases", "rewards", "logs", "tasks", "sections", "labels")

DATE_FORMATS = (
    "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d",
    # What spreadsheet apps turn dates into when you re-save the CSV
    "%m/%d/%Y %H:%M:%S", "%m/%d/%Y %H:%M", "%m/%d/%Y", "%m/%d/%y %H:%M", "%m/%d/%y",
)
MAX_ERRORS_SHOWN = 5


def _parse_date(value) -> str | None:
    value = (value or "").strip()
    if not value:
        return None
    for fmt in DATE_FORMATS:
        try:
            return datetime.strptime(value, fmt).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
    return None


def _int(value, name) -> int:
    value = (value or "").strip()
    if not value:
        return 0
    try:
        n = float(value)
    except ValueError:
        raise ValueError(f"{name} must be a number")
    if n < 0 or n != int(n):
        raise ValueError(f"{name} must be a whole number, 0 or more")
    return int(n)


def balance_now() -> int:
    return points.balance()


def _counts(rows_by_type: dict) -> dict:
    return {t: rows_by_type.get(t, 0) for t in TYPES}


# ---------------------------------------------------------------- CSV import

def _read_rows(text: str):
    if text.startswith("﻿"):  # BOM from Excel
        text = text[1:]
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise APIError("The file is empty")
    reader.fieldnames = [(f or "").strip().lower() for f in reader.fieldnames]
    missing = {"date", "type", "points"} - set(reader.fieldnames)
    if missing:
        raise APIError(f"Missing column{'s' if len(missing) > 1 else ''}: {', '.join(sorted(missing))}. "
                       "Use a CSV exported from the History page.")
    return reader


def _existing_keys() -> tuple[set, set]:
    logs = {(r["work_type"], r["logged_at"], r["minutes"], r["seconds"], r["points"])
            for r in db.query("SELECT work_type, logged_at, minutes, seconds, points FROM logs")}
    buys = {(r["logged_at"], r["name"], r["price"]) for r in db.query("SELECT logged_at, name, price FROM purchases")}
    return logs, buys


def import_csv(text: str, mode: str, dry_run: bool) -> dict:
    """Import a history CSV. mode 'add' merges and skips exact duplicates; 'replace'
    clears sessions, tasks completions, adjustments and purchases first.
    Everything happens in one transaction; a dry run rolls it back and reports."""
    if mode not in ("add", "replace"):
        raise APIError("Choose whether to add to or replace your history")
    reader = _read_rows(text)
    conn = db.get()
    before = balance_now()

    if mode == "replace":
        db.execute("UPDATE tasks SET completion_log_id = NULL")
        db.execute("DELETE FROM purchases")
        db.execute("DELETE FROM logs")
    log_keys, buy_keys = _existing_keys()
    tasks_by_name = {}
    for r in db.query("SELECT id, content FROM tasks ORDER BY completed_at IS NULL, id"):
        tasks_by_name.setdefault(r["content"].strip().lower(), r["id"])
    rewards_by_name = {r["name"].strip().lower(): r["id"]
                       for r in db.query("SELECT id, name FROM rewards WHERE archived = 0")}

    added, skipped, errors = {}, 0, []
    first = last = None
    total_rows = 0
    for line, row in enumerate(reader, start=2):  # line 1 is the header
        if not any((v or "").strip() for v in row.values() if isinstance(v, str)):
            continue  # blank line
        total_rows += 1
        try:
            kind = (row.get("type") or "").strip().lower()
            if kind not in TYPES:
                raise ValueError(f"unknown type “{row.get('type')}”")
            when = _parse_date(row.get("date"))
            if not when:
                raise ValueError(f"can't read the date “{row.get('date')}”")
            first = min(first or when, when)
            last = max(last or when, when)
            try:
                pts = points.to_scaled((row.get("points") or "0").replace(",", "").strip() or "0")
            except APIError:
                raise ValueError(f"points “{row.get('points')}” isn't a number")
            notes = (row.get("notes") or "").strip() or None
            if notes and len(notes) > 400:
                raise ValueError("notes are longer than 400 characters")

            if kind == "purchase":
                name = (row.get("name") or "").strip() or "Imported purchase"
                price = abs(pts)
                if price == 0:
                    raise ValueError("a purchase needs a price")
                key = (when, name, price)
                if key in buy_keys:
                    skipped += 1
                    continue
                refunded = _parse_date(row.get("refunded_at"))
                db.execute("INSERT INTO purchases (reward_id, name, price, logged_at, refunded_at) VALUES (?, ?, ?, ?, ?)",
                           (rewards_by_name.get(name.lower()), name, price, when, refunded))
                buy_keys.add(key)
            else:
                minutes, seconds = _int(row.get("minutes"), "minutes"), _int(row.get("seconds"), "seconds")
                if seconds >= 60:
                    minutes, seconds = minutes + seconds // 60, seconds % 60
                rate = None
                if kind in points.FOCUS_TYPES:
                    if pts < 0:
                        raise ValueError("a focus session can't have negative points")
                    secs = minutes * 60 + seconds
                    if secs == 0:
                        raise ValueError("a focus session needs minutes or seconds")
                    rate = round(pts * 60 / secs)  # the rate it was earned at
                elif kind == "tdl" and pts < 0:
                    raise ValueError("task points can't be negative")
                elif kind == "adjustment":
                    if pts == 0:
                        raise ValueError("an adjustment can't be zero")
                    notes = notes or "Imported adjustment"
                key = (kind, when, minutes, seconds, pts)
                if key in log_keys:
                    skipped += 1
                    continue
                task_name = (row.get("task") or "").strip()
                task_id = tasks_by_name.get(task_name.lower()) if task_name else None
                if task_name and task_id is None:
                    # Task no longer exists here: keep its name with the entry.
                    notes = f"{task_name} · {notes}" if notes else task_name
                    notes = notes[:400]
                try:
                    label = points.clean_label(row.get("label"))
                except APIError as e:
                    raise ValueError(e.message[0].lower() + e.message[1:])
                db.execute(
                    "INSERT INTO logs (work_type, minutes, seconds, logged_at, points, rate, label, notes, task_id) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (kind, minutes, seconds, when, pts, rate, label, notes, task_id))
                log_keys.add(key)
            added[kind] = added.get(kind, 0) + 1
        except ValueError as e:
            errors.append(f"Row {line}: {e}")

    if errors:
        conn.rollback()
        more = len(errors) - MAX_ERRORS_SHOWN
        msg = " · ".join(errors[:MAX_ERRORS_SHOWN]) + (f" · and {more} more" if more > 0 else "")
        raise APIError(f"Nothing was imported. {msg}")
    if total_rows == 0:
        conn.rollback()
        raise APIError("The file has no entries")

    summary = {
        "mode": mode, "rows": total_rows, "added": _counts(added), "added_total": sum(added.values()),
        "skipped": skipped, "first": first, "last": last,
        "balance_before": points.to_points(before), "balance_after": points.to_points(balance_now()),
    }
    if dry_run:
        conn.rollback()
    else:
        achievements.check(silent=True)  # unlock quietly instead of a burst of pop-ups
    return summary


# ------------------------------------------------------- full backup restore

SQLITE_MAGIC = b"SQLite format 3\x00"


def _db_summary(conn) -> dict:
    one = lambda sql: conn.execute(sql).fetchone()[0]  # noqa: E731
    earned = one("SELECT COALESCE(SUM(points), 0) FROM logs")
    spent = one("SELECT COALESCE(SUM(price), 0) FROM purchases WHERE refunded_at IS NULL")
    return {
        "entries": one("SELECT COUNT(*) FROM logs"),
        "purchases": one("SELECT COUNT(*) FROM purchases"),
        "tasks": one("SELECT COUNT(*) FROM tasks"),
        "rewards": one("SELECT COUNT(*) FROM rewards WHERE archived = 0"),
        "first": one("SELECT MIN(logged_at) FROM logs"),
        "last": one("SELECT MAX(logged_at) FROM logs"),
        "balance": points.to_points(earned - spent),
    }


def restore_backup(data: bytes, dry_run: bool) -> dict:
    """Replace the whole database with an uploaded backup (.db from Settings).
    Older FOCI databases are upgraded first, on a temporary copy."""
    if not data.startswith(SQLITE_MAGIC):
        raise APIError("That isn't a database file. Choose a .db backup or a .csv export.")
    fd, path = tempfile.mkstemp(suffix=".db")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        try:
            probe = sqlite3.connect(path)
            ok = probe.execute("PRAGMA quick_check").fetchone()[0] == "ok"
            tables = {r[0] for r in probe.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            probe.close()
        except sqlite3.DatabaseError:
            raise APIError("The database file is damaged")
        if not ok:
            raise APIError("The database file is damaged")
        if "logs" not in tables:
            raise APIError("That database isn't a FOCI backup")
        try:
            migrations.migrate(path, now_str())
        except Exception:
            raise APIError("That database isn't a FOCI backup, or it's from a version this app can't read")

        src = sqlite3.connect(path)
        try:
            summary = _db_summary(src)
            summary["balance_before"] = points.to_points(balance_now())
            if not dry_run:
                conn = db.get()
                conn.commit()
                src.backup(conn)  # page-by-page copy over the live database
        finally:
            src.close()
        if not dry_run:
            achievements.check(silent=True)
        return summary
    finally:
        os.remove(path)


# ----------------------------------------------------------------------- reset

def reset(include_settings: bool):
    """Delete all user data. Settings are kept unless include_settings is set."""
    db.execute("UPDATE tasks SET completion_log_id = NULL")
    for table in DATA_TABLES:
        db.execute(f"DELETE FROM {table}")
    if include_settings:
        db.execute("DELETE FROM settings")
    if db.scalar("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'"):
        db.execute("DELETE FROM sqlite_sequence")
