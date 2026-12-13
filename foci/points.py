"""Point maths and the ledger. Balance = all log points - non-refunded purchases."""
from decimal import ROUND_HALF_UP, Decimal

from . import db, settings
from .errors import APIError
from .timeutil import now_str, today

FOCUS_TYPES = ("deep", "shallow")


def to_points(scaled) -> float:
    """Scaled int -> display number (float with at most 2 decimals)."""
    return float(Decimal(scaled or 0) / 100)


def to_scaled(value) -> int:
    try:
        return int((Decimal(str(value)) * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    except Exception:
        raise APIError("Invalid points value")


def rate_for(work_type: str) -> int:
    if work_type not in FOCUS_TYPES:
        raise APIError("Invalid work type")
    return settings.get(f"{work_type}_rate")


def focus_points(rate: int, minutes: int, seconds: int) -> int:
    """Scaled points for a session given a scaled per-minute rate."""
    total = Decimal(rate) * (Decimal(minutes) + Decimal(seconds) / 60)
    return int(total.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def task_points(priority: int, override: int | None) -> int:
    if override is not None:
        return override
    return settings.get(f"task_points_p{priority}")


def balance() -> int:
    earned = db.scalar("SELECT SUM(points) FROM logs", default=0)
    spent = db.scalar("SELECT SUM(price) FROM purchases WHERE refunded_at IS NULL", default=0)
    return earned - spent


def clean_label(label):
    if label is None:
        return None
    label = " ".join(str(label).split()).lower()
    if not label:
        return None
    if len(label) > 40:
        raise APIError("Labels can be at most 40 characters")
    db.execute("INSERT OR IGNORE INTO labels (label) VALUES (?)", (label,))
    return label


def validate_duration(minutes, seconds):
    try:
        minutes = int(minutes or 0)
        seconds = int(seconds or 0)
    except (TypeError, ValueError):
        raise APIError("Minutes and seconds must be whole numbers")
    if minutes < 0 or seconds < 0:
        raise APIError("Duration can't be negative")
    if seconds >= 60:
        minutes, seconds = minutes + seconds // 60, seconds % 60
    if minutes == 0 and seconds == 0:
        raise APIError("Duration must be more than zero")
    if minutes > 24 * 60:
        raise APIError("A session can't be longer than 24 hours")
    return minutes, seconds


def validate_notes(notes):
    if notes is None:
        return None
    notes = str(notes).strip()
    if len(notes) > 400:
        raise APIError("Notes can be at most 400 characters")
    return notes or None


def log_focus(work_type, minutes, seconds, label=None, notes=None, task_id=None, logged_at=None) -> dict:
    minutes, seconds = validate_duration(minutes, seconds)
    rate = rate_for(work_type)
    pts = focus_points(rate, minutes, seconds)
    if task_id is not None:
        if db.query("SELECT 1 FROM tasks WHERE id = ?", (task_id,), one=True) is None:
            task_id = None
    log_id = db.execute(
        """INSERT INTO logs (work_type, minutes, seconds, logged_at, points, rate, label, notes, task_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (work_type, minutes, seconds, logged_at or now_str(), pts, rate,
         clean_label(label), validate_notes(notes), task_id),
    )
    return {"id": log_id, "points": pts}


def log_task(points: int, task_id=None, label=None) -> int:
    return db.execute(
        "INSERT INTO logs (work_type, minutes, logged_at, points, task_id, label) VALUES ('tdl', ?, ?, ?, ?, ?)",
        (settings.get("task_minutes_equiv"), now_str(), points, task_id, label),
    )


def today_summary() -> dict:
    d = today().isoformat()
    row = db.query(
        """SELECT
             COALESCE(SUM(CASE WHEN work_type IN ('deep','shallow') THEN minutes * 60 + seconds END), 0) AS secs,
             COALESCE(SUM(CASE WHEN work_type = 'deep' THEN minutes * 60 + seconds END), 0) AS deep_secs,
             COALESCE(SUM(CASE WHEN work_type = 'tdl' THEN 1 END), 0) AS tasks,
             COALESCE(SUM(CASE WHEN work_type != 'adjustment' THEN points END), 0) AS points
           FROM logs WHERE date(logged_at) = ?""",
        (d,), one=True,
    )
    total_tasks = db.scalar("SELECT COUNT(*) FROM logs WHERE work_type = 'tdl'", default=0)
    return {
        "minutes": round(row["secs"] / 60, 1),
        "deep_minutes": round(row["deep_secs"] / 60, 1),
        "tasks": row["tasks"],
        "tasks_all_time": total_tasks,
        "points": to_points(row["points"]),
        "goal_minutes": settings.get("daily_goal_minutes"),
        "balance": to_points(balance()),
    }
