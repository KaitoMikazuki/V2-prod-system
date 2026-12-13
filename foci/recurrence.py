"""Recurring task rules.

A rule is a dict produced by the quick-add parser in static/js/nlp.js:
    {"freq": "day" | "week" | "month" | "year",
     "interval": int >= 1,
     "days": [0..6]        # weekly only, Monday = 0 (optional)
     "monthday": 1..31}    # monthly only (optional)
"""
import calendar
from datetime import date, timedelta

from .errors import APIError

FREQS = ("day", "week", "month", "year")


def validate(rule):
    if rule in (None, "", {}):
        return None
    if not isinstance(rule, dict) or rule.get("freq") not in FREQS:
        raise APIError("Invalid repeat rule")
    try:
        interval = int(rule.get("interval", 1))
    except (TypeError, ValueError):
        raise APIError("Invalid repeat interval")
    if not 1 <= interval <= 365:
        raise APIError("Invalid repeat interval")
    clean = {"freq": rule["freq"], "interval": interval}
    if rule["freq"] == "week" and rule.get("days"):
        days = sorted({int(d) for d in rule["days"]})
        if any(d < 0 or d > 6 for d in days):
            raise APIError("Invalid repeat weekday")
        clean["days"] = days
    if rule["freq"] == "month" and rule.get("monthday"):
        md = int(rule["monthday"])
        if not 1 <= md <= 31:
            raise APIError("Invalid day of month")
        clean["monthday"] = md
    return clean


def _add_months(d: date, months: int, day: int | None = None) -> date:
    m = d.month - 1 + months
    y = d.year + m // 12
    m = m % 12 + 1
    target = day or d.day
    return date(y, m, min(target, calendar.monthrange(y, m)[1]))


def step(rule: dict, d: date) -> date:
    """The occurrence right after `d`."""
    n = rule.get("interval", 1)
    freq = rule["freq"]
    if freq == "day":
        return d + timedelta(days=n)
    if freq == "week":
        days = rule.get("days")
        if not days:
            return d + timedelta(weeks=n)
        # Next listed weekday later in the same week, else first listed day `n` weeks on.
        later = [x for x in days if x > d.weekday()]
        if later:
            return d + timedelta(days=later[0] - d.weekday())
        week_start = d - timedelta(days=d.weekday())
        return week_start + timedelta(weeks=n, days=days[0])
    if freq == "month":
        return _add_months(d, n, rule.get("monthday"))
    if freq == "year":
        try:
            return d.replace(year=d.year + n)
        except ValueError:  # Feb 29
            return d.replace(year=d.year + n, day=28)
    raise APIError("Invalid repeat rule")


def next_due(rule: dict, due: date | None, today: date) -> date:
    """Next due date after completing an occurrence: later than both the
    current due date and today (so overdue daily tasks land on tomorrow)."""
    d = step(rule, due or today)
    guard = 0
    while d <= today and guard < 5000:
        d = step(rule, d)
        guard += 1
    return d
