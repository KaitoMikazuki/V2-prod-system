"""To-do list: sections, tasks, subtasks, recurrence and completion points."""
import json

from . import db, points, recurrence, settings
from .errors import APIError
from .timeutil import now_str, parse_date, today

FIELDS = ("id", "content", "description", "section_id", "parent_id", "priority", "due_date", "due_time",
          "recurrence", "recurrence_text", "points_override", "position", "collapsed", "completed_at",
          "created_at")


def serialize(row) -> dict:
    d = {k: row[k] for k in FIELDS}
    d["recurrence"] = json.loads(d["recurrence"]) if d["recurrence"] else None
    d["points"] = points.to_points(points.task_points(d["priority"], d["points_override"]))
    d["points_override"] = points.to_points(d["points_override"]) if d["points_override"] is not None else None
    d["collapsed"] = bool(d["collapsed"])
    return d


def get_task(task_id):
    row = db.query("SELECT * FROM tasks WHERE id = ?", (task_id,), one=True)
    if row is None:
        raise APIError("Task not found", 404)
    return row


def listing(include_completed=False) -> dict:
    sections = [dict(r) | {"collapsed": bool(r["collapsed"])}
                for r in db.query("SELECT * FROM sections ORDER BY position, id")]
    rows = db.query(
        """SELECT t.* FROM tasks t LEFT JOIN tasks p ON p.id = t.parent_id
           WHERE t.completed_at IS NULL OR (p.id IS NOT NULL AND p.completed_at IS NULL)
           ORDER BY t.position, t.id"""
    )
    tasks = [serialize(r) for r in rows]
    completed = []
    if include_completed:
        completed = [serialize(r) for r in db.query(
            "SELECT * FROM tasks WHERE completed_at IS NOT NULL ORDER BY completed_at DESC LIMIT 300")]
    return {"sections": sections, "tasks": tasks, "completed": completed}


# ---- validation -------------------------------------------------------------

def _clean(payload: dict, partial: bool) -> dict:
    out = {}
    if "content" in payload or not partial:
        content = " ".join(str(payload.get("content") or "").split())
        if not content:
            raise APIError("Task name can't be empty")
        if len(content) > 500:
            raise APIError("Task name is too long")
        out["content"] = content
    if "description" in payload:
        desc = str(payload["description"] or "").strip()
        if len(desc) > 5000:
            raise APIError("Description is too long")
        out["description"] = desc or None
    if "priority" in payload:
        try:
            p = int(payload["priority"] or 4)
        except (TypeError, ValueError):
            raise APIError("Invalid priority")
        if p not in (1, 2, 3, 4):
            raise APIError("Priority must be 1-4")
        out["priority"] = p
    if "due_date" in payload:
        d = parse_date(payload["due_date"], "due date")
        out["due_date"] = d.isoformat() if d else None
    if "due_time" in payload:
        t = payload["due_time"] or None
        if t is not None:
            t = str(t)[:5]
            try:
                hh, mm = int(t[:2]), int(t[3:5])
                assert t[2] == ":" and 0 <= hh < 24 and 0 <= mm < 60
            except Exception:
                raise APIError("Invalid due time")
        out["due_time"] = t
    if "recurrence" in payload:
        rule = recurrence.validate(payload["recurrence"])
        out["recurrence"] = json.dumps(rule) if rule else None
        out["recurrence_text"] = (str(payload.get("recurrence_text") or "").strip()[:60] or None) if rule else None
    if "points" in payload:
        v = payload["points"]
        if v in (None, ""):
            out["points_override"] = None
        else:
            s = points.to_scaled(v)
            if s < 0 or s > 10_000_000:
                raise APIError("Invalid points value")
            out["points_override"] = s
    if "collapsed" in payload:
        out["collapsed"] = 1 if payload["collapsed"] else 0
    # A time or repeat rule without a date gets today.
    if out.get("due_time") and not out.get("due_date") and "due_date" not in payload and not partial:
        out["due_date"] = today().isoformat()
    if out.get("recurrence") and not out.get("due_date") and "due_date" not in payload and not partial:
        out["due_date"] = today().isoformat()
    return out


def _section_exists(section_id):
    if section_id is None:
        return None
    if db.query("SELECT 1 FROM sections WHERE id = ?", (section_id,), one=True) is None:
        raise APIError("Section not found")
    return int(section_id)


def _descendant_ids(task_id) -> list[int]:
    rows = db.query(
        """WITH RECURSIVE d(id) AS (SELECT id FROM tasks WHERE parent_id = ?
                                    UNION ALL SELECT t.id FROM tasks t JOIN d ON t.parent_id = d.id)
           SELECT id FROM d""",
        (task_id,),
    )
    return [r["id"] for r in rows]


def _siblings(section_id, parent_id, exclude=None):
    rows = db.query(
        """SELECT id FROM tasks WHERE section_id IS ? AND parent_id IS ? AND id IS NOT ?
           ORDER BY position, id""",
        (section_id, parent_id, exclude),
    )
    return [r["id"] for r in rows]


def _renumber(ids):
    for i, tid in enumerate(ids):
        db.execute("UPDATE tasks SET position = ? WHERE id = ?", (i + 1, tid))


# ---- mutations ----------------------------------------------------------------

def create(payload: dict) -> dict:
    data = _clean(payload, partial=False)
    parent_id = payload.get("parent_id")
    section_id = _section_exists(payload.get("section_id"))
    if parent_id is not None:
        parent = get_task(parent_id)
        parent_id, section_id = parent["id"], parent["section_id"]
    sibs = _siblings(section_id, parent_id)
    pos = len(sibs) + 1
    if payload.get("position") == "top":
        _renumber(sibs)
        db.execute("UPDATE tasks SET position = position + 1 WHERE section_id IS ? AND parent_id IS ?",
                   (section_id, parent_id))
        pos = 1
    cols = ["content", "description", "priority", "due_date", "due_time", "recurrence",
            "recurrence_text", "points_override"]
    values = [data.get(c) for c in cols]
    values[2] = values[2] or 4
    task_id = db.execute(
        f"""INSERT INTO tasks ({', '.join(cols)}, section_id, parent_id, position, created_at)
            VALUES ({', '.join('?' * len(cols))}, ?, ?, ?, ?)""",
        (*values, section_id, parent_id, pos, now_str()),
    )
    return serialize(get_task(task_id))


def update(task_id, payload: dict) -> dict:
    task = get_task(task_id)
    data = _clean(payload, partial=True)
    if data:
        db.execute(f"UPDATE tasks SET {', '.join(f'{k} = ?' for k in data)} WHERE id = ?",
                   (*data.values(), task_id))
    if "section_id" in payload or "parent_id" in payload:
        move(task_id, {
            "section_id": payload.get("section_id", task["section_id"]),
            "parent_id": payload.get("parent_id", task["parent_id"]),
            "before_id": None,
        })
    return serialize(get_task(task_id))


def move(task_id, payload: dict) -> dict:
    """Move a task (with its subtasks) to a section/parent, before `before_id` or at the end."""
    task = get_task(task_id)
    parent_id = payload.get("parent_id")
    section_id = _section_exists(payload.get("section_id"))
    if parent_id is not None:
        parent_id = int(parent_id)
        if parent_id == task_id or parent_id in _descendant_ids(task_id):
            raise APIError("A task can't be moved inside itself")
        section_id = get_task(parent_id)["section_id"]
    before_id = payload.get("before_id")

    sibs = _siblings(section_id, parent_id, exclude=task_id)
    idx = sibs.index(int(before_id)) if before_id is not None and int(before_id) in sibs else len(sibs)
    sibs.insert(idx, task_id)
    db.execute("UPDATE tasks SET section_id = ?, parent_id = ? WHERE id = ?", (section_id, parent_id, task_id))
    _renumber(sibs)
    if task["section_id"] != section_id:
        for d in _descendant_ids(task_id):
            db.execute("UPDATE tasks SET section_id = ? WHERE id = ?", (section_id, d))
    return serialize(get_task(task_id))


def delete(task_id):
    get_task(task_id)
    db.execute("DELETE FROM tasks WHERE id = ?", (task_id,))


def _award(task) -> int:
    if task["parent_id"] is not None and not settings.get("subtask_points"):
        return 0
    return points.task_points(task["priority"], task["points_override"])


def complete(task_id) -> dict:
    task = get_task(task_id)
    if task["completed_at"]:
        raise APIError("Task is already completed")

    if task["recurrence"]:
        rule = json.loads(task["recurrence"])
        pts = _award(task)
        log_id = points.log_task(pts, task_id)
        prev_due = task["due_date"]
        due = recurrence.next_due(rule, parse_date(prev_due), today())
        db.execute("UPDATE tasks SET due_date = ? WHERE id = ?", (due.isoformat(), task_id))
        return {"recurring": True, "points": points.to_points(pts), "log_ids": [log_id],
                "previous_due": prev_due, "task": serialize(get_task(task_id))}

    total, log_ids, ts = 0, [], now_str()
    for tid in [task_id] + _descendant_ids(task_id):
        t = get_task(tid)
        if t["completed_at"]:
            continue
        pts = _award(t)
        log_id = points.log_task(pts, tid)
        db.execute("UPDATE tasks SET completed_at = ?, completion_log_id = ? WHERE id = ?", (ts, log_id, tid))
        total += pts
        log_ids.append(log_id)
    return {"recurring": False, "points": points.to_points(total), "log_ids": log_ids,
            "task": serialize(get_task(task_id))}


def uncomplete(task_id, payload: dict | None = None) -> dict:
    """Undo a completion and take its points back.

    For a recurring task pass {"log_ids": [...], "previous_due": "..."} from complete().
    """
    payload = payload or {}
    task = get_task(task_id)
    removed = 0
    if task["recurrence"] and not task["completed_at"]:
        for lid in payload.get("log_ids") or []:
            row = db.query("SELECT points FROM logs WHERE id = ? AND task_id = ? AND work_type = 'tdl'",
                           (lid, task_id), one=True)
            if row:
                removed += row["points"]
                db.execute("DELETE FROM logs WHERE id = ?", (lid,))
        if "previous_due" in payload:
            prev = parse_date(payload["previous_due"], "due date")
            db.execute("UPDATE tasks SET due_date = ? WHERE id = ?", (prev.isoformat() if prev else None, task_id))
        return {"points": points.to_points(-removed), "task": serialize(get_task(task_id))}

    if not task["completed_at"]:
        raise APIError("Task isn't completed")
    targets = [task_id] + (_descendant_ids(task_id) if payload.get("with_subtasks") else [])
    # Reopening a subtask reopens its completed ancestors too.
    parent = task["parent_id"]
    while parent is not None:
        p = get_task(parent)
        if p["completed_at"]:
            targets.append(p["id"])
        parent = p["parent_id"]
    for tid in targets:
        t = get_task(tid)
        if not t["completed_at"]:
            continue
        if t["completion_log_id"]:
            row = db.query("SELECT points FROM logs WHERE id = ?", (t["completion_log_id"],), one=True)
            if row:
                removed += row["points"]
                db.execute("DELETE FROM logs WHERE id = ?", (t["completion_log_id"],))
        db.execute("UPDATE tasks SET completed_at = NULL, completion_log_id = NULL WHERE id = ?", (tid,))
    return {"points": points.to_points(-removed), "task": serialize(get_task(task_id))}


# ---- sections -----------------------------------------------------------------

def _section_name(name):
    name = " ".join(str(name or "").split())
    if not name:
        raise APIError("Section name can't be empty")
    if len(name) > 80:
        raise APIError("Section name is too long")
    return name


def create_section(payload):
    name = _section_name(payload.get("name"))
    pos = db.scalar("SELECT MAX(position) FROM sections", default=0) + 1
    sid = db.execute("INSERT INTO sections (name, position) VALUES (?, ?)", (name, pos))
    return dict(db.query("SELECT * FROM sections WHERE id = ?", (sid,), one=True))


def update_section(section_id, payload):
    if db.query("SELECT 1 FROM sections WHERE id = ?", (section_id,), one=True) is None:
        raise APIError("Section not found", 404)
    if "name" in payload:
        db.execute("UPDATE sections SET name = ? WHERE id = ?", (_section_name(payload["name"]), section_id))
    if "collapsed" in payload:
        db.execute("UPDATE sections SET collapsed = ? WHERE id = ?", (1 if payload["collapsed"] else 0, section_id))
    if "direction" in payload:
        ids = [r["id"] for r in db.query("SELECT id FROM sections ORDER BY position, id")]
        i = ids.index(section_id)
        j = i - 1 if payload["direction"] == "up" else i + 1
        if 0 <= j < len(ids):
            ids[i], ids[j] = ids[j], ids[i]
        for n, sid in enumerate(ids):
            db.execute("UPDATE sections SET position = ? WHERE id = ?", (n + 1, sid))
    row = db.query("SELECT * FROM sections WHERE id = ?", (section_id,), one=True)
    return dict(row) | {"collapsed": bool(row["collapsed"])}


def delete_section(section_id):
    db.execute("DELETE FROM sections WHERE id = ?", (section_id,))
