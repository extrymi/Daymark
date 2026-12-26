"""Tests for period comparisons (week/month) and exercise progression chart series."""

import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from backend.api import DaymarkAPI
from backend.db import Database
from backend.stats import compute_exercise_series, compute_period_comparisons


class TestStatsAndCharts(unittest.TestCase):
    def test_empty_logs_no_zero_division(self):
        now = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
        comp = compute_period_comparisons([], now_utc=now)
        self.assertEqual(comp["week"]["current"]["sets"], 0)
        self.assertIsNone(comp["week"]["delta_load_pct"])
        self.assertEqual(comp["month"]["delta_sets"], 0)

        series = compute_exercise_series([], exercise_id=1, range_days=90, now_utc=now)
        self.assertEqual(series["points"], [])
        self.assertEqual(series["summary"]["total_sets"], 0)

    def test_week_and_month_comparisons_exact_deltas(self):
        now = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
        # Current 7d window: Dec 14..20; Prev 7d window: Dec 7..13
        logs = [
            # Previous week: 2 sets of 20 push-ups = 40 load
            {"exercise_id": 1, "exercise_name": "Отжимания", "value": 20, "unit": "reps", "load_factor": 1.0, "local_date": "2026-12-08", "was_pr": 0},
            {"exercise_id": 1, "exercise_name": "Отжимания", "value": 20, "unit": "reps", "load_factor": 1.0, "local_date": "2026-12-10", "was_pr": 0},
            # Current week: 3 sets of 20 push-ups = 60 load (+50% load, +1 set, +1 active day)
            {"exercise_id": 1, "exercise_name": "Отжимания", "value": 20, "unit": "reps", "load_factor": 1.0, "local_date": "2026-12-15", "was_pr": 0},
            {"exercise_id": 1, "exercise_name": "Отжимания", "value": 20, "unit": "reps", "load_factor": 1.0, "local_date": "2026-12-17", "was_pr": 0},
            {"exercise_id": 1, "exercise_name": "Отжимания", "value": 20, "unit": "reps", "load_factor": 1.0, "local_date": "2026-12-20", "was_pr": 1},
        ]
        comp = compute_period_comparisons(logs, tz_name="UTC", now_utc=now)
        self.assertEqual(comp["week"]["current"]["sets"], 3)
        self.assertEqual(comp["week"]["previous"]["sets"], 2)
        self.assertEqual(comp["week"]["delta_sets"], 1)
        self.assertEqual(comp["week"]["delta_load_pct"], 50.0)
        self.assertEqual(comp["week"]["delta_days"], 1)
        self.assertEqual(comp["week"]["current"]["prs"], 1)

    def test_exercise_series_daily_best_avg_volume_and_range_filter(self):
        now = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
        logs = [
            # Old point (>30 days ago)
            {"exercise_id": 1, "exercise_name": "Отжимания", "value": 15, "unit": "reps", "local_date": "2026-10-01"},
            # Same day: 20, 24, 16 -> best=24, total=60, avg=20.0
            {"exercise_id": 1, "exercise_name": "Отжимания", "value": 20, "unit": "reps", "local_date": "2026-12-18"},
            {"exercise_id": 1, "exercise_name": "Отжимания", "value": 24, "unit": "reps", "local_date": "2026-12-18"},
            {"exercise_id": 1, "exercise_name": "Отжимания", "value": 16, "unit": "reps", "local_date": "2026-12-18"},
            # Different exercise ignored
            {"exercise_id": 2, "exercise_name": "Приседания", "value": 99, "unit": "reps", "local_date": "2026-12-18"},
        ]
        s30 = compute_exercise_series(logs, exercise_id=1, range_days=30, now_utc=now)
        self.assertEqual(len(s30["points"]), 1)
        pt = s30["points"][0]
        self.assertEqual(pt["best_set"], 24)
        self.assertEqual(pt["avg_set"], 20.0)
        self.assertEqual(pt["daily_total"], 60)
        self.assertEqual(pt["sets"], 3)
        # All-time summary still reflects all logs of exercise 1
        self.assertEqual(s30["summary"]["total_sets"], 4)
        self.assertEqual(s30["summary"]["total_volume"], 75)

        s_all = compute_exercise_series(logs, exercise_id=1, range_days=0, now_utc=now)
        self.assertEqual(len(s_all["points"]), 2)

    def test_api_stats_exercise_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Database(Path(tmp) / "t.db")
            api = DaymarkAPI(db, pbkdf2_iterations=5_000)
            reg = api.dispatch("POST", "/api/auth/register", "", json.dumps({"username": "stats_user", "password": "Password123!"}).encode(), {}, {}, "127.0.0.1")
            self.assertEqual(reg.status, 201)
            tok = reg.set_cookie
            bad = api.dispatch("GET", "/api/stats/exercise", "exercise_id=abc", b"", {}, {"daymark_session": tok}, "127.0.0.1")
            self.assertEqual(bad.status, 400)


if __name__ == "__main__":
    unittest.main()
