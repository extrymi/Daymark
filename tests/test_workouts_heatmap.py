"""Tests for exercises, workout logs, timezone boundaries, adaptive heatmap, and 1-day max freeze."""

import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from backend.auth import AuthService
from backend.db import Database
from backend.heatmap import compute_heatmap_and_summary, parse_performed_at
from backend.workouts import WorkoutError, WorkoutService


class TestWorkoutsAndHeatmap(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Database(Path(self.tmp.name) / "test.db", Path(self.tmp.name) / "backups")
        self.auth = AuthService(self.db, pbkdf2_iterations=5_000)
        self.workouts = WorkoutService(self.db)
        reg = self.auth.register(
            "athlete",
            "Password123!",
            display_name="Герой",
            tz_name="Europe/Samara",  # UTC+4
            tz_offset_minutes=240,
        )
        self.user = reg["user"]
        self.exercises = {e["slug"]: e for e in self.workouts.list_exercises(self.user["id"])}

    def tearDown(self):
        self.tmp.cleanup()

    def test_seeded_active_and_library_exercises(self):
        active_slugs = {e["slug"] for e in self.exercises.values() if e["is_active"]}
        self.assertEqual(active_slugs, {"pushups", "decline_pushups", "squats"})
        self.assertIn("pullups", self.exercises)
        self.assertIn("plank", self.exercises)
        self.assertIn("dips", self.exercises)
        self.assertIn("dead_hang", self.exercises)
        self.assertIn("gripper_ring", self.exercises)
        self.assertIn("gripper_spring", self.exercises)
        self.assertEqual(len(self.exercises), 16)

    def test_timezone_day_boundary_and_morning_backdating(self):
        # 2026-12-20 21:30 UTC is ALREADY 2026-12-21 01:30 in UTC+4!
        _, local_date, local_hour, tod = parse_performed_at(
            "2026-12-20T21:30:00Z", "Europe/Samara", 240
        )
        self.assertEqual(local_date, "2026-12-21")
        self.assertEqual(local_hour, 1)
        self.assertEqual(tod, "night")

        # Backdated local morning workout (no offset -> interpreted in user's timezone)
        log = self.workouts.create_log(
            self.user,
            {
                "exercise_id": self.exercises["pushups"]["id"],
                "value": 20,
                "performed_at": "2026-12-20T07:30",
                "rpe": "normal",
                "note": "Перед работой",
            },
        )
        self.assertEqual(log["local_date"], "2026-12-20")
        self.assertEqual(log["local_hour"], 7)
        self.assertEqual(log["time_of_day"], "morning")

    def test_typo_guard_and_pr_recalculation_on_edit_delete(self):
        push_id = self.exercises["pushups"]["id"]
        l1 = self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 20, "performed_at": "2026-12-18T08:00"})
        self.assertFalse(l1["was_pr"])  # First set establishes baseline

        # Suspicious spike triggers typo guard (422)
        with self.assertRaises(WorkoutError) as ctx:
            self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 2000, "performed_at": "2026-12-19T08:00"})
        self.assertEqual(ctx.exception.status, 422)
        self.assertEqual(ctx.exception.code, "typo_confirmation_required")

        # Legit new PR
        l2 = self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 25, "performed_at": "2026-12-19T08:00"})
        self.assertTrue(l2["was_pr"])

        # Third set equal to 22 is NOT a PR while 25 exists
        l3 = self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 22, "performed_at": "2026-12-20T08:00"})
        self.assertFalse(l3["was_pr"])

        # Deleting l2 (25) cleanly recalculates l3 (22) into a PR (> 20)!
        self.assertTrue(self.workouts.delete_log(self.user["id"], l2["id"]))
        logs_after = {l["id"]: l for l in self.workouts.list_logs(self.user["id"])}
        self.assertTrue(logs_after[l3["id"]]["was_pr"])

    def test_honest_streak_max_one_day_freeze_never_colors_skip(self):
        push_id = self.exercises["pushups"]["id"]
        # 2 active days (Dec 1..2) -> initial 1-day freeze shield is ready!
        for day in range(1, 3):
            self.workouts.create_log(self.user, {
                "exercise_id": push_id,
                "value": 20,
                "performed_at": f"2026-12-{day:02d}T08:00",
            })
        # Skip Dec 3 -> freeze automatically saves streak (max 1 day), enters 7-active-day recharge!
        # Active Dec 4 -> streak becomes 3 (Dec 3 stays honestly level 0 with shield!)
        self.workouts.create_log(self.user, {
            "exercise_id": push_id,
            "value": 20,
            "performed_at": "2026-12-04T08:00",
        })

        now_utc = datetime(2026, 12, 4, 12, 0, tzinfo=timezone.utc)
        hm = compute_heatmap_and_summary(
            logs=self.workouts.get_all_logs_for_engine(self.user["id"]),
            sick_dates=set(),
            user_created_at_iso="2026-12-01T00:00:00+00:00",
            tz_name="UTC",
            now_utc=now_utc,
        )
        self.assertEqual(hm["streak"]["current"], 3)
        self.assertFalse(hm["streak"]["freeze_available"])  # Shield was consumed!
        self.assertEqual(hm["streak"]["days_until_freeze"], 6)  # 1 of 7 recharge active days done
        self.assertEqual(hm["totals"]["total_reps"], 60)
        self.assertEqual(hm["totals"]["category_totals"]["pushups"], 60)
        self.assertEqual(hm["totals"]["most_popular_exercise"]["slug"], "pushups")
        cells = {c["date"]: c for c in hm["compact_month"]["cells"]}
        self.assertEqual(cells["2026-12-03"]["level"], 0)         # Honestly uncolored!
        self.assertTrue(cells["2026-12-03"]["freeze_used"])       # Shield marker shown!

        # 6 more active days (Dec 5..10 -> total 7 active days since skip) recharges the shield!
        for day in range(5, 11):
            self.workouts.create_log(self.user, {
                "exercise_id": push_id,
                "value": 20,
                "performed_at": f"2026-12-{day:02d}T08:00",
            })
        hm_recharged = compute_heatmap_and_summary(
            logs=self.workouts.get_all_logs_for_engine(self.user["id"]),
            sick_dates=set(),
            user_created_at_iso="2026-12-01T00:00:00+00:00",
            tz_name="UTC",
            now_utc=datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc),
        )
        self.assertTrue(hm_recharged["streak"]["freeze_available"])

        # Skip Dec 11 AND Dec 12 -> 2 consecutive skips ALWAYS break streak (max 1 day in a row!)
        self.workouts.create_log(self.user, {
            "exercise_id": push_id,
            "value": 20,
            "performed_at": "2026-12-13T08:00",
        })
        hm2 = compute_heatmap_and_summary(
            logs=self.workouts.get_all_logs_for_engine(self.user["id"]),
            sick_dates=set(),
            user_created_at_iso="2026-12-01T00:00:00+00:00",
            tz_name="UTC",
            now_utc=datetime(2026, 12, 13, 12, 0, tzinfo=timezone.utc),
        )
        self.assertEqual(hm2["streak"]["current"], 1)  # Streak honestly reset on Dec 12!

    def test_adaptive_intensity_levels_0_to_4_and_auto_span_growth(self):
        push_id = self.exercises["pushups"]["id"]
        # Establish a personal median of 60 load/day over 6 days
        for d in range(1, 7):
            self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 20, "performed_at": f"2026-11-{d:02d}T08:00"})
            self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 20, "performed_at": f"2026-11-{d:02d}T13:00"})
            self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 20, "performed_at": f"2026-11-{d:02d}T20:00"})

        # Day 7: small (15 < 50% of 60) -> level 1
        self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 15, "performed_at": "2026-11-07T08:00"})
        # Day 8: medium (40 = 66% of 60) -> level 2
        self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 20, "performed_at": "2026-11-08T08:00"})
        self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 20, "performed_at": "2026-11-08T20:00"})
        # Day 9: normal base (60 = 100%) -> level 3
        self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 20, "performed_at": "2026-11-09T08:00"})
        self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 20, "performed_at": "2026-11-09T13:00"})
        self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 20, "performed_at": "2026-11-09T20:00"})
        # Day 10: big push (90 > 125%) -> level 4
        self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 30, "performed_at": "2026-11-10T08:00"})
        self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 30, "performed_at": "2026-11-10T13:00"})
        self.workouts.create_log(self.user, {"exercise_id": push_id, "value": 30, "performed_at": "2026-11-10T20:00"})

        logs = self.workouts.get_all_logs_for_engine(self.user["id"])
        hm = compute_heatmap_and_summary(
            logs=logs,
            sick_dates=set(),
            user_created_at_iso="2026-11-01T00:00:00+00:00",
            tz_name="UTC",
            now_utc=datetime(2026, 11, 10, 22, 0, tzinfo=timezone.utc),
        )
        cells = {c["date"]: c for c in hm["compact_month"]["cells"]}
        self.assertEqual(cells["2026-11-07"]["level"], 1)
        self.assertEqual(cells["2026-11-08"]["level"], 2)
        self.assertEqual(cells["2026-11-09"]["level"], 3)
        self.assertEqual(cells["2026-11-10"]["level"], 4)
        self.assertTrue(hm["rhythm"]["full_cycle"])

        # Auto-growing expanded span thresholds
        for tenure, expected_span in [(4, "week"), (20, "month"), (60, "3m"), (120, "6m"), (240, "year")]:
            now_t = datetime(2026, 11, 1, 12, 0, tzinfo=timezone.utc) + timedelta(days=tenure - 1)
            res = compute_heatmap_and_summary(
                logs=[],
                sick_dates=set(),
                user_created_at_iso="2026-11-01T00:00:00+00:00",
                tz_name="UTC",
                now_utc=now_t,
            )
            self.assertEqual(res["expanded"]["auto_span"], expected_span)

    def test_snapshot_backup_creates_valid_sqlite_file(self):
        snap = self.db.create_snapshot("test")
        self.assertTrue(snap.exists())
        self.assertGreater(snap.stat().st_size, 0)


if __name__ == "__main__":
    unittest.main()
