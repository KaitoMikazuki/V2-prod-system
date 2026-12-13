"""Run with:  venv/bin/python -m unittest discover tests"""
import os
import sqlite3
import tempfile
import unittest
from datetime import date

from foci import create_app, recurrence
from foci.points import focus_points

LEGACY_SCHEMA = """
CREATE TABLE state (id INTEGER PRIMARY KEY, current_points INTEGER DEFAULT 0, deep_value INTEGER DEFAULT 200,
    shallow_value INTEGER DEFAULT 100, tdl_value INTEGER DEFAULT 400, period_start TEXT, period_end TEXT);
CREATE TABLE logs (id INTEGER PRIMARY KEY, work_type TEXT CHECK(work_type IN('deep','shallow','tdl')), minutes INTEGER,
    seconds INTEGER, logged_at TEXT DEFAULT(datetime('now')), points INTEGER, label TEXT DEFAULT NULL, notes TEXT DEFAULT NULL);
CREATE TABLE labels (id INTEGER PRIMARY KEY, label TEXT);
CREATE TABLE items (id INTEGER PRIMARY KEY, item TEXT, price INTEGER);
CREATE TABLE purchases (id INTEGER PRIMARY KEY, purchase TEXT, logged_at TEXT DEFAULT(datetime('now')), price INTEGER);
"""


class Base(unittest.TestCase):
    legacy = False

    def setUp(self):
        fd, self.path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        os.remove(self.path)
        if self.legacy:
            conn = sqlite3.connect(self.path)
            conn.executescript(LEGACY_SCHEMA)
            conn.execute("INSERT INTO state (current_points) VALUES (5000)")      # 50 pts
            conn.execute("INSERT INTO logs (work_type, minutes, seconds, logged_at, points) VALUES ('deep', 30, 0, '2026-01-01 10:00:00', 6000)")
            conn.execute("INSERT INTO logs (work_type, minutes, logged_at, points) VALUES ('tdl', 2, '2026-01-01 11:00:00', 400)")
            conn.commit()
            conn.close()
        self.app = create_app({"DATABASE": self.path, "TESTING": True})
        self.c = self.app.test_client()

    def tearDown(self):
        os.remove(self.path)

    def balance(self):
        return self.c.get("/api/summary").get_json()["balance"]


class LegacyMigrationTest(Base):
    legacy = True

    def test_rows_kept_and_balance_preserved(self):
        conn = sqlite3.connect(self.path)
        self.assertEqual(conn.execute("PRAGMA user_version").fetchone()[0], 1)
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM logs WHERE work_type != 'adjustment'").fetchone()[0], 2)
        rate = conn.execute("SELECT rate FROM logs WHERE work_type = 'deep'").fetchone()[0]
        self.assertEqual(rate, 200)
        conn.close()
        # Old balance was 50 even though logs add to 64: the difference is reconciled.
        self.assertEqual(self.balance(), 50.0)

    def test_migration_is_idempotent(self):
        create_app({"DATABASE": self.path})
        self.assertEqual(self.balance(), 50.0)


class PointsTest(Base):
    def test_focus_points_scaled(self):
        self.assertEqual(focus_points(200, 25, 30), 5100)   # 25.5 min * 2 pts
        r = self.c.post("/api/focus", json={"work_type": "deep", "minutes": 10, "seconds": 0, "label": "  Coding "})
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.get_json()["points"], 20.0)
        self.assertEqual(self.c.get("/api/labels").get_json()[0]["label"], "coding")

    def test_bad_input_rejected(self):
        for body in ({"work_type": "deep", "minutes": 0}, {"work_type": "deep", "minutes": -5},
                     {"work_type": "nap", "minutes": 5}, {"work_type": "deep", "minutes": "x"}):
            self.assertEqual(self.c.post("/api/focus", json=body).status_code, 400, body)

    def test_edit_keeps_original_rate(self):
        self.c.post("/api/focus", json={"work_type": "deep", "minutes": 10})
        self.c.put("/api/settings", json={"deep_rate": 5})
        log_id = self.c.get("/api/history").get_json()["entries"][0]["id"]
        self.c.patch(f"/api/logs/{log_id}", json={"minutes": 20})
        self.assertEqual(self.balance(), 40.0)          # 20 min at the original 2/min
        self.c.delete(f"/api/logs/{log_id}")
        self.assertEqual(self.balance(), 0.0)


class RecurrenceTest(unittest.TestCase):
    def test_weekly_days(self):
        rule = {"freq": "week", "interval": 1, "days": [0, 2, 4]}     # Mon, Wed, Fri
        self.assertEqual(recurrence.step(rule, date(2026, 12, 14)), date(2026, 12, 16))
        self.assertEqual(recurrence.step(rule, date(2026, 12, 18)), date(2026, 12, 21))

    def test_overdue_daily_lands_after_today(self):
        rule = {"freq": "day", "interval": 1}
        self.assertEqual(recurrence.next_due(rule, date(2026, 12, 1), date(2026, 12, 13)), date(2026, 12, 14))

    def test_monthly_clamps(self):
        rule = {"freq": "month", "interval": 1, "monthday": 31}
        self.assertEqual(recurrence.step(rule, date(2027, 1, 31)), date(2027, 2, 28))


class TasksTest(Base):
    def test_complete_with_subtasks_and_undo(self):
        parent = self.c.post("/api/tasks", json={"content": "Essay", "priority": 1}).get_json()["task"]
        self.c.post("/api/tasks", json={"content": "Outline", "parent_id": parent["id"]})
        res = self.c.post(f"/api/tasks/{parent['id']}/complete").get_json()
        self.assertEqual(res["points"], 14.0)            # p1 = 10, p4 subtask = 4
        self.assertEqual(self.balance(), 14.0)
        self.c.post(f"/api/tasks/{parent['id']}/uncomplete", json={"with_subtasks": True})
        self.assertEqual(self.balance(), 0.0)

    def test_recurring_advances(self):
        t = self.c.post("/api/tasks", json={"content": "Gym", "due_date": "2026-01-01",
                                            "recurrence": {"freq": "day", "interval": 1}}).get_json()["task"]
        res = self.c.post(f"/api/tasks/{t['id']}/complete").get_json()
        self.assertTrue(res["recurring"])
        self.assertGreater(res["task"]["due_date"], "2026-01-01")
        self.assertIsNone(res["task"]["completed_at"])
        self.c.post(f"/api/tasks/{t['id']}/uncomplete", json={"log_ids": res["log_ids"], "previous_due": "2026-01-01"})
        self.assertEqual(self.balance(), 0.0)

    def test_cannot_nest_in_own_child(self):
        a = self.c.post("/api/tasks", json={"content": "A"}).get_json()["task"]
        b = self.c.post("/api/tasks", json={"content": "B", "parent_id": a["id"]}).get_json()["task"]
        r = self.c.post(f"/api/tasks/{a['id']}/move", json={"parent_id": b["id"]})
        self.assertEqual(r.status_code, 400)


class ShopTest(Base):
    def test_no_credit_and_limits(self):
        rid = self.c.post("/api/rewards", json={"name": "Movie", "price": 10, "limit_count": 1,
                                                "limit_period": "day"}).get_json()["reward"]["id"]
        self.assertEqual(self.c.post(f"/api/rewards/{rid}/buy").status_code, 400)   # balance 0
        self.c.post("/api/adjustments", json={"points": 100, "notes": "gift"})
        self.assertEqual(self.c.post(f"/api/rewards/{rid}/buy").status_code, 201)
        self.assertEqual(self.c.post(f"/api/rewards/{rid}/buy").status_code, 400)   # limit
        self.assertEqual(self.balance(), 90.0)
        pid = self.c.get("/api/rewards").get_json()["recent"][0]["id"]
        self.c.post(f"/api/purchases/{pid}/refund", json={})
        self.assertEqual(self.balance(), 100.0)

    def test_one_time(self):
        self.c.post("/api/adjustments", json={"points": 100, "notes": "gift"})
        rid = self.c.post("/api/rewards", json={"name": "Book", "price": 10, "one_time": True}).get_json()["reward"]["id"]
        self.assertEqual(self.c.post(f"/api/rewards/{rid}/buy").status_code, 201)
        self.assertEqual(self.c.post(f"/api/rewards/{rid}/buy").status_code, 400)


class StatsTest(Base):
    def test_endpoints(self):
        self.c.post("/api/focus", json={"work_type": "deep", "minutes": 45})
        for url in ("/api/stats/overview?preset=7d", "/api/stats/insights?preset=all",
                    "/api/stats/insights?preset=custom&start=2026-01-01&end=2026-02-01", "/api/history",
                    "/history/export.csv", "/", "/tasks", "/statistics", "/statistics/in-depth", "/history",
                    "/purchase", "/settings"):
            self.assertEqual(self.c.get(url).status_code, 200, url)
        self.assertEqual(self.c.get("/api/stats/overview?preset=custom&start=2026-02-01&end=2026-01-01").status_code, 400)


if __name__ == "__main__":
    unittest.main()


class ImportResetTest(Base):
    def seed(self):
        self.c.post("/api/focus", json={"work_type": "deep", "minutes": 30, "seconds": 0, "label": "coding"})
        self.c.post("/api/adjustments", json={"points": 100, "notes": "bonus"})
        rid = self.c.post("/api/rewards", json={"name": "Movie", "price": 50}).get_json()["reward"]["id"]
        self.c.post(f"/api/rewards/{rid}/buy")

    def export(self):
        return self.c.get("/history/export.csv").get_data(as_text=True)

    def test_csv_round_trip_replace(self):
        self.seed()
        before = self.balance()
        csv_text = self.export()
        r = self.c.post("/api/import/csv", json={"csv": csv_text, "mode": "replace", "dry_run": True}).get_json()
        self.assertEqual(r["added_total"], 3)
        self.assertEqual(r["balance_after"], before)
        self.assertEqual(self.balance(), before)          # dry run changed nothing
        r = self.c.post("/api/import/csv", json={"csv": csv_text, "mode": "replace"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.balance(), before)
        conn = sqlite3.connect(self.path)
        self.assertEqual(conn.execute("SELECT COUNT(*) FROM logs").fetchone()[0], 2)
        self.assertEqual(conn.execute("SELECT rate FROM logs WHERE work_type = 'deep'").fetchone()[0], 200)
        conn.close()

    def test_csv_add_skips_duplicates(self):
        self.seed()
        before = self.balance()
        r = self.c.post("/api/import/csv", json={"csv": self.export(), "mode": "add"}).get_json()
        self.assertEqual(r["added_total"], 0)
        self.assertEqual(r["skipped"], 3)
        self.assertEqual(self.balance(), before)

    def test_csv_bad_rows_import_nothing(self):
        bad = "date,type,minutes,seconds,points\n2026-01-01 10:00:00,deep,10,0,20\nnot a date,deep,10,0,20\n2026-01-02,lunch,0,0,5\n"
        r = self.c.post("/api/import/csv", json={"csv": bad, "mode": "add"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Row 3", r.get_json()["error"])
        self.assertIn("Row 4", r.get_json()["error"])
        self.assertEqual(self.balance(), 0)

    def test_csv_spreadsheet_dates_and_missing_columns(self):
        ok = "﻿Date,Type,Minutes,Seconds,Points\n12/01/2026 9:30,shallow,15,0,15\n"
        self.c.post("/api/import/csv", json={"csv": ok, "mode": "add"})
        self.assertEqual(self.balance(), 15)
        r = self.c.post("/api/import/csv", json={"csv": "date,minutes\n2026-01-01,5\n", "mode": "add"})
        self.assertIn("Missing column", r.get_json()["error"])

    def test_backup_restore(self):
        self.seed()
        backup = self.c.get("/settings/backup").get_data()
        saved = self.balance()
        self.c.post("/api/reset", json={"confirm": "RESET"})
        self.assertEqual(self.balance(), 0)
        peek = self.c.post("/api/import/backup?dry_run=1", data=backup).get_json()
        self.assertEqual(peek["balance"], saved)
        self.assertEqual(self.balance(), 0)
        self.c.post("/api/import/backup", data=backup)
        self.assertEqual(self.balance(), saved)
        r = self.c.post("/api/import/backup", data=b"definitely not sqlite")
        self.assertEqual(r.status_code, 400)

    def test_reset(self):
        self.seed()
        self.c.put("/api/settings", json={"deep_rate": 5})
        self.assertEqual(self.c.post("/api/reset", json={"confirm": "nope"}).status_code, 400)
        self.c.post("/api/reset", json={"confirm": "RESET"})
        self.assertEqual(self.balance(), 0)
        self.assertEqual(self.c.get("/api/settings").get_json()["deep_rate"], 5)   # kept
        self.c.post("/api/reset", json={"confirm": "RESET", "settings": True})
        self.assertEqual(self.c.get("/api/settings").get_json()["deep_rate"], 2)   # default
        conn = sqlite3.connect(self.path)
        for t in ("logs", "purchases", "rewards", "tasks", "achievements"):
            self.assertEqual(conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0], 0, t)
        conn.close()
