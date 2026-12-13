from flask import jsonify, request

from .. import achievements, db
from ..errors import APIError
from ..points import balance, to_points


def body() -> dict:
    data = request.get_json(silent=True)
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise APIError("Expected a JSON object")
    return data


def done(payload=None, status=200):
    """Commit, then attach the new balance and any newly unlocked achievements."""
    new = achievements.check()
    db.commit()
    out = dict(payload or {})
    out["balance"] = to_points(balance())
    out["achievements"] = new
    return jsonify(out), status
