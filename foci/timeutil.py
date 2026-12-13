"""Local-time helpers. Timestamps are stored as naive local time strings."""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from .errors import APIError

FMT = "%Y-%m-%d %H:%M:%S"


def _tz():
    from . import settings  # local import: settings needs an app context
    try:
        return ZoneInfo(settings.get("timezone"))
    except Exception:
        return ZoneInfo("Asia/Manila")


def now() -> datetime:
    return datetime.now(_tz()).replace(tzinfo=None, microsecond=0)


def now_str() -> str:
    return now().strftime(FMT)


def today() -> date:
    return now().date()


def parse_date(value, name="date"):
    if value in (None, ""):
        return None
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        raise APIError(f"Invalid {name}")


def parse_datetime(value, name="date and time"):
    """Accepts 'YYYY-MM-DD', 'YYYY-MM-DDTHH:MM' or 'YYYY-MM-DD HH:MM:SS'."""
    if value in (None, ""):
        return None
    try:
        return datetime.fromisoformat(str(value).replace("T", " ")).replace(tzinfo=None, microsecond=0)
    except ValueError:
        raise APIError(f"Invalid {name}")


def day_bounds(start: date | None, end: date | None):
    """Inclusive date range -> (start_str, end_exclusive_str) for logged_at comparisons."""
    s = start.strftime("%Y-%m-%d 00:00:00") if start else None
    e = (end + timedelta(days=1)).strftime("%Y-%m-%d 00:00:00") if end else None
    return s, e
