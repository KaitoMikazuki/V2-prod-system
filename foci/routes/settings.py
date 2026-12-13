import os
import sqlite3
import tempfile

from flask import Blueprint, current_app, jsonify, request, send_file

from .. import data, db, settings
from ..errors import APIError
from ..points import clean_label, to_points
from ..timeutil import today
from . import body, done

bp = Blueprint("settings_api", __name__)

SCALED = ("deep_rate", "shallow_rate", "tdl_value",
          "task_points_p1", "task_points_p2", "task_points_p3", "task_points_p4")


@bp.get("/api/settings")
def get_settings():
    s = settings.all_settings()
    for k in SCALED:
        s[k] = to_points(s[k])
    return jsonify(s)


@bp.put("/api/settings")
def put_settings():
    for k, v in settings.validate(body()).items():
        settings.put(k, v)
    return done()


@bp.post("/api/labels")
def add_label():
    label = clean_label(body().get("label"))
    if not label:
        raise APIError("Label can't be empty")
    return done({"label": label}, 201)


@bp.patch("/api/labels/<int:label_id>")
def rename_label(label_id):
    row = db.query("SELECT label FROM labels WHERE id = ?", (label_id,), one=True)
    if row is None:
        raise APIError("Label not found", 404)
    new = " ".join(str(body().get("label") or "").split()).lower()
    if not new or len(new) > 40:
        raise APIError("Labels must be 1-40 characters")
    if new != row["label"]:
        # Renaming onto an existing label merges the two.
        db.execute("UPDATE logs SET label = ? WHERE label = ?", (new, row["label"]))
        db.execute("DELETE FROM labels WHERE id = ?", (label_id,))
        db.execute("INSERT OR IGNORE INTO labels (label) VALUES (?)", (new,))
    return done({"label": new})


@bp.delete("/api/labels/<int:label_id>")
def delete_label(label_id):
    row = db.query("SELECT label FROM labels WHERE id = ?", (label_id,), one=True)
    if row is None:
        raise APIError("Label not found", 404)
    db.execute("UPDATE logs SET label = NULL WHERE label = ?", (row["label"],))
    db.execute("DELETE FROM labels WHERE id = ?", (label_id,))
    return done()


@bp.get("/settings/backup")
def backup():
    """Download a consistent snapshot of the database."""
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    dest = sqlite3.connect(path)
    db.get().backup(dest)
    dest.close()
    resp = send_file(path, as_attachment=True, download_name=f"foci-backup-{today().isoformat()}.db")
    resp.call_on_close(lambda: os.remove(path))
    return resp


@bp.post("/api/import/csv")
def import_csv():
    """Body: {csv: text, mode: 'add' | 'replace', dry_run: bool}."""
    b = body()
    text = b.get("csv")
    if not isinstance(text, str) or not text.strip():
        raise APIError("The file is empty")
    summary = data.import_csv(text, b.get("mode", "add"), bool(b.get("dry_run")))
    if b.get("dry_run"):
        return jsonify(summary)
    return done(summary)


@bp.post("/api/import/backup")
def import_backup():
    """Body: the raw bytes of a .db backup. ?dry_run=1 only reports what's inside."""
    dry = request.args.get("dry_run") == "1"
    summary = data.restore_backup(request.get_data(cache=False), dry)
    if dry:
        return jsonify(summary)
    return done(summary)


@bp.post("/api/reset")
def reset():
    b = body()
    if b.get("confirm") != "RESET":
        raise APIError("Type RESET to confirm")
    data.reset(bool(b.get("settings")))
    return done()
