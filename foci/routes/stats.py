from flask import Blueprint, jsonify, request

from .. import achievements, db, settings, stats
from ..filters import Filters, resolve_period, saved_period
from . import body

bp = Blueprint("stats", __name__, url_prefix="/api/stats")


def _period():
    """Period from the query string, or the saved one. Saves it when asked."""
    preset = request.args.get("preset")
    if preset:
        start, end, preset = resolve_period(preset, request.args.get("start"), request.args.get("end"))
        if request.args.get("save") == "1":
            settings.put("stats_preset", preset)
            settings.put("stats_start", start.isoformat() if preset == "custom" else None)
            settings.put("stats_end", end.isoformat() if preset == "custom" else None)
            db.commit()
        return start, end, preset
    return saved_period()


@bp.get("/overview")
def overview():
    start, end, preset = _period()
    f = Filters(work_types=tuple(request.args.getlist("work_type")),
                labels=tuple(request.args.getlist("label")), start=start, end=end)
    return jsonify({
        "start": start.isoformat(), "end": end.isoformat(), "preset": preset,
        "daily": stats.daily_minutes(f),
        "totals": stats.totals(start, end, f),
    })


@bp.get("/insights")
def insights():
    start, end, preset = _period()
    data = stats.insights(start, end)
    data["preset"] = preset
    data["achievements"] = achievements.listing()
    return jsonify(data)
