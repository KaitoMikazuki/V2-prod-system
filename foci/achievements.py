"""Achievements: computed from the data, remembered once unlocked."""
from . import db, settings
from .stats import active_days, streaks
from .timeutil import now_str


def _focus_hours():
    return db.scalar("SELECT SUM(minutes * 60 + seconds) FROM logs WHERE work_type IN ('deep','shallow')",
                     default=0) / 3600


def _tasks():
    return db.scalar("SELECT COUNT(*) FROM logs WHERE work_type = 'tdl'", default=0)


def _best_deep_day_minutes():
    return db.scalar("""SELECT MAX(s) FROM (SELECT SUM(minutes * 60 + seconds) / 60.0 AS s FROM logs
                        WHERE work_type = 'deep' GROUP BY date(logged_at))""", default=0)


def _earned():
    return db.scalar("SELECT SUM(points) FROM logs WHERE work_type != 'adjustment'", default=0) / 100


def _spent():
    return db.scalar("SELECT SUM(price) FROM purchases WHERE refunded_at IS NULL", default=0) / 100


def _purchases():
    return db.scalar("SELECT COUNT(*) FROM purchases WHERE refunded_at IS NULL", default=0)


def _goal_days():
    goal = settings.get("daily_goal_minutes")
    return db.scalar("""SELECT COUNT(*) FROM (SELECT SUM(minutes * 60 + seconds) / 60.0 AS m FROM logs
                        WHERE work_type IN ('deep','shallow') GROUP BY date(logged_at)) WHERE m >= ?""",
                     (goal,), default=0)


def _longest_streak():
    return streaks(active_days())["longest"]


# key, name, description, metric function, target
DEFINITIONS = [
    ("first_light", "First Light", "Log your first focus session", _focus_hours, 0.0001),
    ("hours_10", "Warming Up", "10 hours of focus", _focus_hours, 10),
    ("hours_50", "In the Zone", "50 hours of focus", _focus_hours, 50),
    ("hours_100", "Centurion", "100 hours of focus", _focus_hours, 100),
    ("hours_500", "Monk Mode", "500 hours of focus", _focus_hours, 500),
    ("deep_diver", "Deep Diver", "4 hours of deep work in a single day", _best_deep_day_minutes, 240),
    ("abyss", "The Abyss", "8 hours of deep work in a single day", _best_deep_day_minutes, 480),
    ("tasks_10", "Checklist", "Complete 10 tasks", _tasks, 10),
    ("tasks_100", "Taskmaster", "Complete 100 tasks", _tasks, 100),
    ("tasks_500", "Unstoppable", "Complete 500 tasks", _tasks, 500),
    ("streak_7", "Week Warrior", "Be active 7 days in a row", _longest_streak, 7),
    ("streak_30", "Unbroken", "Be active 30 days in a row", _longest_streak, 30),
    ("goal_10", "On Target", "Hit your daily focus goal on 10 days", _goal_days, 10),
    ("points_10k", "Five Digits", "Earn 10,000 points", _earned, 10000),
    ("points_50k", "Hoarder", "Earn 50,000 points", _earned, 50000),
    ("first_purchase", "Treat Yourself", "Buy your first reward", _purchases, 1),
    ("spent_5k", "Big Spender", "Spend 5,000 points", _spent, 5000),
]


def check(silent=False) -> list[dict]:
    """Unlock anything newly earned. Returns the newly unlocked achievements."""
    have = {r["key"] for r in db.query("SELECT key FROM achievements")}
    cache, new = {}, []
    for key, name, desc, fn, target in DEFINITIONS:
        if key in have:
            continue
        if fn not in cache:
            cache[fn] = fn()
        if cache[fn] >= target:
            db.execute("INSERT INTO achievements (key, unlocked_at) VALUES (?, ?)", (key, now_str()))
            new.append({"key": key, "name": name, "description": desc})
    if silent or not settings.get("achievement_toasts"):
        return []
    return new


def listing() -> list[dict]:
    unlocked = {r["key"]: r["unlocked_at"] for r in db.query("SELECT key, unlocked_at FROM achievements")}
    cache, out = {}, []
    for key, name, desc, fn, target in DEFINITIONS:
        if fn not in cache:
            cache[fn] = fn()
        progress = min(1.0, cache[fn] / target) if target else 1.0
        out.append({"key": key, "name": name, "description": desc,
                    "unlocked_at": unlocked.get(key), "progress": round(progress, 3)})
    return out
