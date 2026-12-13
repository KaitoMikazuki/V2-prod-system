"""Statistics computations for the Statistics and In-depth pages."""
from collections import defaultdict
from datetime import date, datetime, timedelta

from . import db, settings
from .filters import Filters
from .points import to_points
from .timeutil import day_bounds, today

FOCUS = "work_type IN ('deep', 'shallow')"


def _secs(row_minutes, row_seconds):
    return (row_minutes or 0) * 60 + (row_seconds or 0)


def daily_minutes(f: Filters) -> list[dict]:
    """Minutes per day per work type, for the stacked overview chart."""
    where, args = f.where()
    rows = db.query(
        f"""SELECT date(logged_at) AS day, work_type,
                   SUM(minutes * 60 + seconds) AS secs, COUNT(*) AS n, SUM(points) AS pts
            FROM logs WHERE {where} AND work_type != 'adjustment'
            GROUP BY day, work_type ORDER BY day""",
        args,
    )
    return [{"day": r["day"], "work_type": r["work_type"], "minutes": round(r["secs"] / 60, 2),
             "count": r["n"], "points": to_points(r["pts"])} for r in rows]


def totals(start: date, end: date, f: Filters | None = None) -> dict:
    f = f or Filters()
    f = Filters(work_types=f.work_types, labels=f.labels, start=start, end=end)
    where, args = f.where()
    r = db.query(
        f"""SELECT
              COALESCE(SUM(CASE WHEN {FOCUS} THEN minutes * 60 + seconds END), 0) AS focus_secs,
              COALESCE(SUM(CASE WHEN work_type = 'deep' THEN minutes * 60 + seconds END), 0) AS deep_secs,
              COALESCE(SUM(CASE WHEN work_type = 'shallow' THEN minutes * 60 + seconds END), 0) AS shallow_secs,
              COALESCE(SUM(CASE WHEN {FOCUS} THEN 1 END), 0) AS sessions,
              COALESCE(SUM(CASE WHEN work_type = 'tdl' THEN 1 END), 0) AS tasks,
              COALESCE(SUM(CASE WHEN work_type != 'adjustment' THEN points END), 0) AS earned
            FROM logs WHERE {where}""",
        args, one=True,
    )
    s, e = day_bounds(start, end)
    spent = db.scalar(
        "SELECT SUM(price) FROM purchases WHERE refunded_at IS NULL AND logged_at >= ? AND logged_at < ?",
        (s, e), default=0,
    )
    days = (end - start).days + 1
    focus_min = r["focus_secs"] / 60
    return {
        "days": days,
        "focus_minutes": round(focus_min, 1),
        "deep_minutes": round(r["deep_secs"] / 60, 1),
        "shallow_minutes": round(r["shallow_secs"] / 60, 1),
        "sessions": r["sessions"],
        "tasks": r["tasks"],
        "earned": to_points(r["earned"]),
        "spent": to_points(spent),
        "avg_points_day": round(to_points(r["earned"]) / days, 2),
        "avg_spent_day": round(to_points(spent) / days, 2),
        "avg_minutes_day": round(focus_min / days, 1),
        "avg_session": round(focus_min / r["sessions"], 1) if r["sessions"] else 0,
        "deep_pct": round(100 * r["deep_secs"] / r["focus_secs"], 1) if r["focus_secs"] else 0,
        "shallow_pct": round(100 * r["shallow_secs"] / r["focus_secs"], 1) if r["focus_secs"] else 0,
    }


def active_days() -> set[date]:
    rows = db.query("SELECT DISTINCT date(logged_at) AS d FROM logs WHERE work_type IN ('deep','shallow','tdl')")
    return {date.fromisoformat(r["d"]) for r in rows}


def streaks(days: set[date] | None = None) -> dict:
    days = active_days() if days is None else days
    if not days:
        return {"current": 0, "longest": 0, "longest_end": None}
    longest, run, longest_end, prev = 0, 0, None, None
    for d in sorted(days):
        run = run + 1 if prev and (d - prev).days == 1 else 1
        if run > longest:
            longest, longest_end = run, d
        prev = d
    t = today()
    cur = 0
    d = t if t in days else t - timedelta(days=1)   # today not over yet
    while d in days:
        cur += 1
        d -= timedelta(days=1)
    return {"current": cur, "longest": longest, "longest_end": longest_end.isoformat() if longest_end else None}


def focus_by_day(start: date, end: date) -> dict[str, float]:
    s, e = day_bounds(start, end)
    rows = db.query(
        f"""SELECT date(logged_at) AS d, SUM(minutes * 60 + seconds) AS secs
            FROM logs WHERE {FOCUS} AND logged_at >= ? AND logged_at < ? GROUP BY d""",
        (s, e),
    )
    return {r["d"]: round(r["secs"] / 60, 1) for r in rows}


def heatmap(end: date) -> dict:
    """53 weeks of daily focus minutes ending on `end` (GitHub style)."""
    last = end
    first = last - timedelta(days=7 * 52 + last.weekday())   # start on a Monday
    by_day = focus_by_day(first, last)
    tasks = db.query(
        """SELECT date(logged_at) AS d, COUNT(*) AS n FROM logs
           WHERE work_type = 'tdl' AND logged_at >= ? AND logged_at < ? GROUP BY d""",
        day_bounds(first, last),
    )
    task_map = {r["d"]: r["n"] for r in tasks}
    days = []
    d = first
    while d <= last:
        k = d.isoformat()
        days.append({"date": k, "minutes": by_day.get(k, 0), "tasks": task_map.get(k, 0)})
        d += timedelta(days=1)
    return {"start": first.isoformat(), "end": last.isoformat(), "days": days}


def by_weekday(start: date, end: date) -> list[dict]:
    by_day = focus_by_day(start, end)
    sums, counts = [0.0] * 7, [0] * 7
    d = start
    while d <= end:
        counts[d.weekday()] += 1
        sums[d.weekday()] += by_day.get(d.isoformat(), 0)
        d += timedelta(days=1)
    names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    return [{"day": names[i], "avg_minutes": round(sums[i] / counts[i], 1) if counts[i] else 0,
             "total_minutes": round(sums[i], 1)} for i in range(7)]


def by_hour(start: date, end: date) -> dict:
    """Focus minutes spread over the clock hours each session covered.

    logged_at is when the session was logged (its end). Entries logged at exactly
    00:00:00 are back-dated entries without a real time, so they're excluded.
    """
    s, e = day_bounds(start, end)
    rows = db.query(
        f"""SELECT logged_at, minutes, seconds FROM logs
            WHERE {FOCUS} AND logged_at >= ? AND logged_at < ?""",
        (s, e),
    )
    hours = [0.0] * 24
    skipped = 0
    for r in rows:
        if r["logged_at"][11:19] == "00:00:00":
            skipped += 1
            continue
        stop = datetime.fromisoformat(r["logged_at"])
        cur = stop - timedelta(seconds=_secs(r["minutes"], r["seconds"]))
        while cur < stop:
            nxt = min(stop, cur.replace(minute=0, second=0) + timedelta(hours=1))
            hours[cur.hour] += (nxt - cur).total_seconds() / 60
            cur = nxt
    return {"hours": [round(h, 1) for h in hours], "skipped": skipped}


def by_label(start: date, end: date, limit=8) -> list[dict]:
    s, e = day_bounds(start, end)
    rows = db.query(
        f"""SELECT COALESCE(label, '') AS label,
                   SUM(minutes * 60 + seconds) AS secs, COUNT(*) AS n
            FROM logs WHERE {FOCUS} AND logged_at >= ? AND logged_at < ?
            GROUP BY COALESCE(label, '') ORDER BY secs DESC""",
        (s, e),
    )
    out = [{"label": r["label"] or "No label", "minutes": round(r["secs"] / 60, 1), "sessions": r["n"]}
           for r in rows]
    if len(out) > limit:
        rest = out[limit - 1:]
        out = out[:limit - 1] + [{"label": "Other", "minutes": round(sum(x["minutes"] for x in rest), 1),
                                  "sessions": sum(x["sessions"] for x in rest)}]
    return out


def by_task(start: date, end: date, limit=10) -> list[dict]:
    s, e = day_bounds(start, end)
    rows = db.query(
        f"""SELECT t.id, t.content, t.completed_at, SUM(l.minutes * 60 + l.seconds) AS secs, COUNT(*) AS n
            FROM logs l JOIN tasks t ON t.id = l.task_id
            WHERE l.work_type IN ('deep', 'shallow') AND l.logged_at >= ? AND l.logged_at < ?
            GROUP BY t.id ORDER BY secs DESC LIMIT ?""",
        (s, e, limit),
    )
    return [{"id": r["id"], "content": r["content"], "done": r["completed_at"] is not None,
             "minutes": round(r["secs"] / 60, 1), "sessions": r["n"]} for r in rows]


def _bucket(d: date, size: str) -> date:
    if size == "day":
        return d
    if size == "week":
        return d - timedelta(days=d.weekday())
    return d.replace(day=1)


def _next_bucket(d: date, size: str) -> date:
    if size == "day":
        return d + timedelta(days=1)
    if size == "week":
        return d + timedelta(weeks=1)
    return (d.replace(day=28) + timedelta(days=4)).replace(day=1)


def ledger(start: date, end: date) -> dict:
    """Points earned vs spent per bucket, plus the balance at the end of each bucket."""
    days = (end - start).days + 1
    size = "day" if days <= 45 else "week" if days <= 400 else "month"
    s, e = day_bounds(start, end)

    earned, spent, adjusted = defaultdict(int), defaultdict(int), defaultdict(int)
    for r in db.query("SELECT date(logged_at) AS d, work_type, SUM(points) AS p FROM logs "
                      "WHERE logged_at >= ? AND logged_at < ? GROUP BY d, work_type", (s, e)):
        b = _bucket(date.fromisoformat(r["d"]), size)
        if r["work_type"] == "adjustment":
            adjusted[b] += r["p"]
        else:
            earned[b] += r["p"]
    for r in db.query("SELECT date(logged_at) AS d, SUM(price) AS p FROM purchases "
                      "WHERE refunded_at IS NULL AND logged_at >= ? AND logged_at < ? GROUP BY d", (s, e)):
        spent[_bucket(date.fromisoformat(r["d"]), size)] += r["p"]

    opening = (db.scalar("SELECT SUM(points) FROM logs WHERE logged_at < ?", (s,), default=0)
               - db.scalar("SELECT SUM(price) FROM purchases WHERE refunded_at IS NULL AND logged_at < ?",
                           (s,), default=0))
    out, bal = [], opening
    b = _bucket(start, size)
    while b <= end:
        bal += earned[b] + adjusted[b] - spent[b]
        out.append({"bucket": b.isoformat(), "earned": to_points(earned[b]), "spent": to_points(spent[b]),
                    "adjusted": to_points(adjusted[b]), "balance": to_points(bal)})
        b = _next_bucket(b, size)
    return {"size": size, "opening": to_points(opening), "rows": out}


def goal_days(start: date, end: date) -> int:
    goal = settings.get("daily_goal_minutes")
    return sum(1 for m in focus_by_day(start, end).values() if m >= goal)


def insights(start: date, end: date) -> dict:
    span = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=span - 1)
    all_active = active_days()
    in_range_active = sum(1 for d in all_active if start <= d <= end)
    return {
        "start": start.isoformat(),
        "end": end.isoformat(),
        "previous": {"start": prev_start.isoformat(), "end": prev_end.isoformat()},
        "totals": totals(start, end),
        "prev_totals": totals(prev_start, prev_end),
        "streaks": {**streaks(all_active), "active_days": in_range_active, "days": span,
                    "goal_days": goal_days(start, end), "goal_minutes": settings.get("daily_goal_minutes")},
        "heatmap": heatmap(end),
        "weekday": by_weekday(start, end),
        "hours": by_hour(start, end),
        "labels": by_label(start, end),
        "tasks": by_task(start, end),
        "ledger": ledger(start, end),
    }
