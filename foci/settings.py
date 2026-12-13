"""User-editable settings, stored as JSON values in the `settings` table."""
import json

from . import db
from .errors import APIError

# Points are scaled by 100 (see db.py).
DEFAULTS = {
    # Points
    "deep_rate": 200,             # per minute
    "shallow_rate": 100,          # per minute
    "tdl_value": 400,             # the "Completed a task" button
    "task_points_p1": 1000,
    "task_points_p2": 700,
    "task_points_p3": 500,
    "task_points_p4": 400,
    "subtask_points": True,       # do subtasks award points when completed
    "task_minutes_equiv": 2,      # minutes a completed task counts as in charts
    # Goals
    "daily_goal_minutes": 240,
    # Timer
    "timer_presets": [25, 50, 90],
    "alarm_sound": "chime",       # chime | bell | digital | none
    "alarm_volume": 0.6,
    "alarm_repeat": True,         # keep ringing until dismissed
    "notifications": True,
    # Misc
    "timezone": "Asia/Manila",
    "stats_preset": "30d",
    "stats_start": None,
    "stats_end": None,
    "goal_reward_id": None,
    "achievement_toasts": True,
}

ALARM_SOUNDS = ("chime", "bell", "digital", "none")
STATS_PRESETS = ("7d", "30d", "90d", "week", "month", "year", "all", "custom")


def get(key):
    row = db.query("SELECT value FROM settings WHERE key = ?", (key,), one=True)
    if row is None:
        return DEFAULTS[key]
    return json.loads(row["value"])


def all_settings() -> dict:
    out = dict(DEFAULTS)
    for row in db.query("SELECT key, value FROM settings"):
        if row["key"] in DEFAULTS:
            out[row["key"]] = json.loads(row["value"])
    return out


def put(key, value):
    if key not in DEFAULTS:
        raise APIError(f"Unknown setting: {key}")
    db.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (key, json.dumps(value)))


def _num(value, name, lo, hi, integer=False):
    try:
        v = float(value)
    except (TypeError, ValueError):
        raise APIError(f"{name} must be a number")
    if not (lo <= v <= hi):
        raise APIError(f"{name} must be between {lo} and {hi}")
    return int(round(v)) if integer else v


def validate(payload: dict) -> dict:
    """Validate a partial settings update coming from the settings page.

    Point values arrive unscaled (e.g. 2.5) and are stored scaled.
    """
    clean = {}
    scaled_keys = ("deep_rate", "shallow_rate", "tdl_value",
                   "task_points_p1", "task_points_p2", "task_points_p3", "task_points_p4")
    for k, v in payload.items():
        if k not in DEFAULTS:
            raise APIError(f"Unknown setting: {k}")
        if k in scaled_keys:
            clean[k] = int(round(_num(v, k, 0, 100000) * 100))
        elif k in ("subtask_points", "alarm_repeat", "notifications", "achievement_toasts"):
            clean[k] = bool(v)
        elif k == "task_minutes_equiv":
            clean[k] = _num(v, "Minutes per task", 0, 600, integer=True)
        elif k == "daily_goal_minutes":
            clean[k] = _num(v, "Daily goal", 1, 1440, integer=True)
        elif k == "timer_presets":
            if isinstance(v, str):
                v = [p for p in v.replace(" ", "").split(",") if p]
            presets = sorted({_num(p, "Timer preset", 1, 600, integer=True) for p in v})
            if not presets or len(presets) > 6:
                raise APIError("Give between 1 and 6 timer presets")
            clean[k] = presets
        elif k == "alarm_sound":
            if v not in ALARM_SOUNDS:
                raise APIError("Unknown alarm sound")
            clean[k] = v
        elif k == "alarm_volume":
            clean[k] = _num(v, "Volume", 0, 1)
        elif k == "timezone":
            from zoneinfo import ZoneInfo
            try:
                ZoneInfo(str(v))
            except Exception:
                raise APIError("Unknown timezone")
            clean[k] = str(v)
        elif k == "stats_preset":
            if v not in STATS_PRESETS:
                raise APIError("Unknown period")
            clean[k] = v
        else:
            clean[k] = v
    return clean
