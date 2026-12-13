"""Unified history: focus sessions, tasks, adjustments and purchases."""
import csv
import io

from . import db, points
from .errors import APIError
from .timeutil import day_bounds, now_str, parse_date, parse_datetime

TYPES = ("deep", "shallow", "tdl", "adjustment", "purchase")
PAGE = 60

TIMELINE = """
SELECT 'log' AS kind, l.id, l.work_type AS type, l.logged_at, l.minutes, l.seconds,
       l.points, l.rate, l.label, l.notes, l.task_id, t.content AS task, NULL AS refunded_at, NULL AS name
FROM logs l LEFT JOIN tasks t ON t.id = l.task_id
UNION ALL
SELECT 'purchase', p.id, 'purchase', p.logged_at, 0, 0,
       -p.price, NULL, NULL, NULL, NULL, NULL, p.refunded_at, p.name
FROM purchases p
"""


def _where(args) -> tuple[str, list]:
    parts, params = [], []
    types = [t for t in args.getlist("type") if t]
    bad = set(types) - set(TYPES)
    if bad:
        raise APIError("Invalid type filter")
    if types:
        parts.append(f"type IN ({', '.join('?' * len(types))})")
        params += types
    labels = [l for l in args.getlist("label") if l]
    if labels:
        named = [l for l in labels if l != "__none__"]
        sub = []
        if named:
            sub.append(f"label IN ({', '.join('?' * len(named))})")
            params += named
        if "__none__" in labels:
            sub.append("(label IS NULL AND kind = 'log')")
        parts.append("(" + " OR ".join(sub) + ")")
    s, e = day_bounds(parse_date(args.get("start"), "start date"), parse_date(args.get("end"), "end date"))
    if s:
        parts.append("logged_at >= ?")
        params.append(s)
    if e:
        parts.append("logged_at < ?")
        params.append(e)
    q = (args.get("q") or "").strip()
    if q:
        like = f"%{q}%"
        parts.append("(label LIKE ? OR notes LIKE ? OR task LIKE ? OR name LIKE ?)")
        params += [like] * 4
    return (" AND ".join(parts) or "1=1"), params


def _entry(r) -> dict:
    return {
        "kind": r["kind"], "id": r["id"], "type": r["type"], "logged_at": r["logged_at"],
        "minutes": r["minutes"], "seconds": r["seconds"], "points": points.to_points(r["points"]),
        "rate": points.to_points(r["rate"]) if r["rate"] is not None else None,
        "label": r["label"], "notes": r["notes"], "task_id": r["task_id"], "task": r["task"],
        "name": r["name"], "refunded_at": r["refunded_at"],
    }


def page(args) -> dict:
    where, params = _where(args)
    try:
        offset = max(0, int(args.get("offset", 0)))
    except ValueError:
        offset = 0
    rows = db.query(f"SELECT * FROM ({TIMELINE}) WHERE {where} ORDER BY logged_at DESC, id DESC LIMIT ? OFFSET ?",
                    (*params, PAGE + 1, offset))
    agg = db.query(
        f"""SELECT COUNT(*) AS n,
                   COALESCE(SUM(CASE WHEN points > 0 AND refunded_at IS NULL THEN points END), 0) AS plus,
                   COALESCE(SUM(CASE WHEN points < 0 AND refunded_at IS NULL THEN points END), 0) AS minus,
                   COALESCE(SUM(CASE WHEN type IN ('deep','shallow') THEN minutes * 60 + seconds END), 0) AS secs
            FROM ({TIMELINE}) WHERE {where}""",
        params, one=True,
    )
    return {
        "entries": [_entry(r) for r in rows[:PAGE]],
        "has_more": len(rows) > PAGE,
        "next_offset": offset + PAGE,
        "summary": {"count": agg["n"], "earned": points.to_points(agg["plus"]),
                    "spent": points.to_points(-agg["minus"]), "minutes": round(agg["secs"] / 60, 1)},
    }


def get_log(log_id):
    row = db.query("SELECT * FROM logs WHERE id = ?", (log_id,), one=True)
    if row is None:
        raise APIError("Entry not found", 404)
    return row


def update_log(log_id, payload: dict) -> dict:
    row = get_log(log_id)
    data = {}
    wt = row["work_type"]
    if "logged_at" in payload:
        dt = parse_datetime(payload["logged_at"])
        if dt is None:
            raise APIError("Date is required")
        data["logged_at"] = dt.strftime("%Y-%m-%d %H:%M:%S")
    if "notes" in payload:
        data["notes"] = points.validate_notes(payload["notes"])
    if "label" in payload:
        data["label"] = points.clean_label(payload["label"])

    if wt in points.FOCUS_TYPES:
        new_wt = payload.get("work_type", wt)
        if new_wt not in points.FOCUS_TYPES:
            raise APIError("A focus session can only be deep or shallow")
        minutes, seconds = points.validate_duration(payload.get("minutes", row["minutes"]),
                                                    payload.get("seconds", row["seconds"]))
        # Keep the rate the session was logged at, unless its type changes.
        rate = row["rate"] if new_wt == wt and row["rate"] is not None else points.rate_for(new_wt)
        data.update(work_type=new_wt, minutes=minutes, seconds=seconds, rate=rate,
                    points=points.focus_points(rate, minutes, seconds))
    elif "points" in payload:
        pts = points.to_scaled(payload["points"])
        if wt == "tdl" and pts < 0:
            raise APIError("Task points can't be negative")
        data["points"] = pts

    if data:
        db.execute(f"UPDATE logs SET {', '.join(f'{k} = ?' for k in data)} WHERE id = ?", (*data.values(), log_id))
    return dict(get_log(log_id))


def delete_log(log_id):
    get_log(log_id)
    db.execute("UPDATE tasks SET completion_log_id = NULL WHERE completion_log_id = ?", (log_id,))
    db.execute("DELETE FROM logs WHERE id = ?", (log_id,))


def add_adjustment(payload) -> int:
    pts = points.to_scaled(payload.get("points"))
    if pts == 0:
        raise APIError("Adjustment can't be zero")
    reason = points.validate_notes(payload.get("notes"))
    if not reason:
        raise APIError("Give a reason for the adjustment")
    dt = parse_datetime(payload.get("logged_at"))
    return db.execute(
        "INSERT INTO logs (work_type, logged_at, points, notes, label) VALUES ('adjustment', ?, ?, ?, ?)",
        (dt.strftime("%Y-%m-%d %H:%M:%S") if dt else now_str(), pts, reason, points.clean_label(payload.get("label"))),
    )


def export_csv(args) -> str:
    where, params = _where(args)
    rows = db.query(f"SELECT * FROM ({TIMELINE}) WHERE {where} ORDER BY logged_at, id", params)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["date", "type", "minutes", "seconds", "points", "label", "task", "name", "notes", "refunded_at"])
    for r in rows:
        w.writerow([r["logged_at"], r["type"], r["minutes"], r["seconds"], points.to_points(r["points"]),
                    r["label"] or "", r["task"] or "", r["name"] or "", r["notes"] or "", r["refunded_at"] or ""])
    return buf.getvalue()
