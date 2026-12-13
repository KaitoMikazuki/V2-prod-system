from flask import Blueprint, Response, jsonify, request

from .. import history, shop
from ..timeutil import today
from . import body, done

bp = Blueprint("history", __name__)


@bp.get("/api/history")
def page():
    return jsonify(history.page(request.args))


@bp.get("/history/export.csv")
def export():
    return Response(history.export_csv(request.args), mimetype="text/csv",
                    headers={"Content-Disposition": f"attachment; filename=foci-history-{today().isoformat()}.csv"})


@bp.patch("/api/logs/<int:log_id>")
def update_log(log_id):
    history.update_log(log_id, body())
    return done()


@bp.delete("/api/logs/<int:log_id>")
def delete_log(log_id):
    history.delete_log(log_id)
    return done()


@bp.post("/api/adjustments")
def add_adjustment():
    return done({"id": history.add_adjustment(body())}, 201)


@bp.patch("/api/purchases/<int:pid>")
def update_purchase(pid):
    shop.update_purchase(pid, body())
    return done()


@bp.delete("/api/purchases/<int:pid>")
def delete_purchase(pid):
    shop.delete_purchase(pid)
    return done()


@bp.post("/api/purchases/<int:pid>/refund")
def refund(pid):
    shop.refund(pid, undo=bool(body().get("undo")))
    return done()
