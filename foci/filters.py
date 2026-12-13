"""Query filters shared by statistics and history."""
from dataclasses import dataclass, field
from datetime import date, timedelta

from . import db, settings
from .errors import APIError
from .timeutil import day_bounds, parse_date, today

VALID_WORK_TYPES = ("deep", "shallow", "tdl", "adjustment")
NO_LABEL = "__none__"   # sentinel for "entries without a label"


@dataclass
class Filters:
    work_types: tuple = ()          # () = any
    labels: tuple = ()              # () = any; may contain NO_LABEL
    start: date | None = None       # inclusive
    end: date | None = None         # inclusive

    def __post_init__(self):
        bad = set(self.work_types) - set(VALID_WORK_TYPES)
        if bad:
            raise APIError(f"Invalid work type: {', '.join(sorted(bad))}")
        if self.start and self.end and self.start > self.end:
            raise APIError("Start date must be before end date")

    @classmethod
    def from_args(cls, args):
        """From request.args (multi-valued work_type / label)."""
        return cls(
            work_types=tuple(args.getlist("work_type")),
            labels=tuple(args.getlist("label")),
            start=parse_date(args.get("start"), "start date"),
            end=parse_date(args.get("end"), "end date"),
        )

    def where(self, alias="") -> tuple[str, list]:
        p = f"{alias}." if alias else ""
        parts, args = [], []
        if self.work_types:
            parts.append(f"{p}work_type IN ({', '.join('?' * len(self.work_types))})")
            args.extend(self.work_types)
        if self.labels:
            named = [l for l in self.labels if l != NO_LABEL]
            sub = []
            if named:
                sub.append(f"{p}label IN ({', '.join('?' * len(named))})")
                args.extend(named)
            if NO_LABEL in self.labels:
                sub.append(f"{p}label IS NULL")
            parts.append("(" + " OR ".join(sub) + ")")
        s, e = day_bounds(self.start, self.end)
        if s:
            parts.append(f"{p}logged_at >= ?")
            args.append(s)
        if e:
            parts.append(f"{p}logged_at < ?")
            args.append(e)
        return (" AND ".join(parts) or "1=1"), args


def first_log_date() -> date | None:
    v = db.scalar("SELECT MIN(logged_at) FROM logs WHERE work_type != 'adjustment'")
    return date.fromisoformat(v[:10]) if v else None


def resolve_period(preset: str | None, start=None, end=None) -> tuple[date, date, str]:
    """Turn a preset name (or a custom range) into concrete inclusive dates."""
    t = today()
    preset = preset or "30d"
    if preset == "custom":
        s = parse_date(start, "start date") or first_log_date() or t
        e = parse_date(end, "end date") or t
        if s > e:
            raise APIError("Start date must be before end date")
        return s, e, preset
    if preset == "7d":
        return t - timedelta(days=6), t, preset
    if preset == "30d":
        return t - timedelta(days=29), t, preset
    if preset == "90d":
        return t - timedelta(days=89), t, preset
    if preset == "week":
        return t - timedelta(days=t.weekday()), t, preset
    if preset == "month":
        return t.replace(day=1), t, preset
    if preset == "year":
        return t.replace(month=1, day=1), t, preset
    if preset == "all":
        return (first_log_date() or t), t, preset
    raise APIError("Unknown period")


def saved_period() -> tuple[date, date, str]:
    try:
        return resolve_period(settings.get("stats_preset"), settings.get("stats_start"), settings.get("stats_end"))
    except APIError:
        return resolve_period("30d")
