"""HTML pages. Data is loaded by each page's script from the JSON API."""
from flask import Blueprint, render_template

bp = Blueprint("pages", __name__)


@bp.route("/")
def index():
    return render_template("index.html", page="home")


@bp.route("/tasks")
def tasks():
    return render_template("tasks.html", page="tasks")


@bp.route("/statistics")
def statistics():
    return render_template("statistics.html", page="statistics")


@bp.route("/statistics/in-depth")
def insights():
    return render_template("insights.html", page="statistics")


@bp.route("/history")
def history():
    return render_template("history.html", page="history")


@bp.route("/purchase")
def purchase():
    return render_template("purchase.html", page="purchase")


@bp.route("/settings")
def settings():
    return render_template("settings.html", page="settings")
