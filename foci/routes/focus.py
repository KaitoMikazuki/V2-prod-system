"""Focus sessions, the "Completed a task" button, labels and today's summary."""
from flask import Blueprint, jsonify

from .. import db, points, settings
from . import body, done

bp = Blueprint("focus", __name__, url_prefix="/api")


@bp.get("/summary")
def summary():
    return jsonify(points.today_summary())


@bp.post("/focus")
def log_focus():
    data = body()
    work_type = data.get("work_type")
    task_id = data.get("task_id") or None
    res = points.log_focus(work_type, data.get("minutes"), data.get("seconds"),
                           data.get("label"), data.get("notes"), int(task_id) if task_id else None)
    return done({"points": points.to_points(res["points"]), "id": res["id"]}, 201)


@bp.post("/tdl")
def complete_generic_task():
    pts = settings.get("tdl_value")
    log_id = points.log_task(pts)
    return done({"points": points.to_points(pts), "id": log_id}, 201)


@bp.get("/labels")
def labels():
    rows = db.query(
        """SELECT lb.id, lb.label, COUNT(l.id) AS uses, MAX(l.logged_at) AS last_used
           FROM labels lb LEFT JOIN logs l ON l.label = lb.label
           GROUP BY lb.id ORDER BY last_used IS NULL, last_used DESC, lb.label"""
    )
    return jsonify([dict(r) for r in rows])


@bp.get("/open-tasks")
def open_tasks():
    """Incomplete tasks for the optional 'link to task' picker."""
    rows = db.query("""SELECT id, content, due_date, priority FROM tasks WHERE completed_at IS NULL
                       ORDER BY due_date IS NULL, due_date, priority, position LIMIT 200""")
    return jsonify([dict(r) for r in rows])
