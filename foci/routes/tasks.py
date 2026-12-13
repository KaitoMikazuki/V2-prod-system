from flask import Blueprint, jsonify, request

from .. import tasks
from . import body, done

bp = Blueprint("tasks", __name__, url_prefix="/api")


@bp.get("/tasks")
def listing():
    return jsonify(tasks.listing(include_completed=request.args.get("completed") == "1"))


@bp.post("/tasks")
def create():
    return done({"task": tasks.create(body())}, 201)


@bp.patch("/tasks/<int:task_id>")
def update(task_id):
    return done({"task": tasks.update(task_id, body())})


@bp.delete("/tasks/<int:task_id>")
def delete(task_id):
    tasks.delete(task_id)
    return done()


@bp.post("/tasks/<int:task_id>/move")
def move(task_id):
    return done({"task": tasks.move(task_id, body())})


@bp.post("/tasks/<int:task_id>/complete")
def complete(task_id):
    return done(tasks.complete(task_id))


@bp.post("/tasks/<int:task_id>/uncomplete")
def uncomplete(task_id):
    return done(tasks.uncomplete(task_id, body()))


@bp.post("/sections")
def create_section():
    return done({"section": tasks.create_section(body())}, 201)


@bp.patch("/sections/<int:section_id>")
def update_section(section_id):
    return done({"section": tasks.update_section(section_id, body())})


@bp.delete("/sections/<int:section_id>")
def delete_section(section_id):
    tasks.delete_section(section_id)
    return done()
