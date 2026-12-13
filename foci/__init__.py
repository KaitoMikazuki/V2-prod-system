"""FOCI - a gamified productivity tracker."""
import os
from datetime import datetime
from zoneinfo import ZoneInfo

from flask import Flask, jsonify, request

from . import db, migrations
from .errors import APIError


def create_app(test_config=None):
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    app = Flask(__name__, root_path=root, template_folder="templates", static_folder="static")
    app.config.update(DATABASE=db.default_path(), SQL_ECHO=bool(os.environ.get("FOCI_SQL_ECHO")),
                      MAX_CONTENT_LENGTH=64 * 1024 * 1024)  # imports: CSV or .db backup
    if test_config:
        app.config.update(test_config)

    # Schema is created/upgraded on startup; existing rows are never dropped.
    migrations.migrate(app.config["DATABASE"], datetime.now(ZoneInfo("Asia/Manila")).strftime("%Y-%m-%d %H:%M:%S"))
    with app.app_context():
        from . import achievements
        achievements.check(silent=True)   # don't toast for history you already have
        db.commit()

    app.teardown_appcontext(db.close)

    @app.errorhandler(APIError)
    def handle_api_error(err):
        db.get().rollback()
        return jsonify(error=err.message), err.status

    @app.errorhandler(413)
    def too_large(err):
        return jsonify(error="That file is too big (the limit is 64 MB)"), 413

    @app.errorhandler(404)
    def not_found(err):
        if request.path.startswith("/api/"):
            return jsonify(error="Not found"), 404
        return err

    @app.context_processor
    def inject_globals():
        from .points import balance, to_points
        from . import settings
        return {"nav_balance": to_points(balance()), "settings_all": settings.all_settings()}

    from .routes import focus, history, pages, settings as settings_routes, shop, stats, tasks
    for bp in (pages.bp, focus.bp, tasks.bp, stats.bp, history.bp, shop.bp, settings_routes.bp):
        app.register_blueprint(bp)

    @app.cli.command("init-db")
    def init_db_command():
        """Create or upgrade the database schema (safe to run on existing data)."""
        print("Database is up to date:", app.config["DATABASE"])

    return app
