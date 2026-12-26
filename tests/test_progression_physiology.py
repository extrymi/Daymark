"""Intensive biomechanical physiology, XP/Level, Tonus, and Muscle Memory tests."""

import json
import unittest
from datetime import date, datetime, timedelta, timezone

from backend.catalog import BUILTIN_EXERCISES, STAGE_SUBRANKS
from backend.progression import (
    compute_progression,
    level_from_total_xp,
    score_to_subrank,
    xp_for_next_level,
)

EX_BY_SLUG = {e["slug"]: e for e in BUILTIN_EXERCISES}


def make_log(slug: str, value: float, day: date, hour: int = 8, was_pr: bool = False) -> dict:
    ex = EX_BY_SLUG[slug]
    tod = "morning" if 5 <= hour <= 10 else ("afternoon" if 11 <= hour <= 17 else "evening")
    return {
        "exercise_id": 1,
        "exercise_slug": slug,
        "exercise_name": ex["name"],
        "exercise_category": ex["category"],
        "value": value,
        "unit": ex["unit"],
        "difficulty": ex["difficulty"],
        "load_factor": ex["load_factor"],
        "muscle_weights_json": json.dumps(ex["muscle_weights"]),
        "muscle_power_json": json.dumps(ex["muscle_power"]),
        "local_date": day.isoformat(),
        "local_hour": hour,
        "time_of_day": tod,
        "was_pr": 1 if was_pr else 0,
    }


class TestProgressionAndPhysiology(unittest.TestCase):
    def test_xp_curve_strictly_increasing_and_unlocks(self):
        prev = 0
        for lv in range(1, 100):
            req = xp_for_next_level(lv)
            self.assertGreater(req, prev)
            prev = req

        lv1 = level_from_total_xp(0)
        self.assertEqual(lv1["level"], 1)
        self.assertTrue(lv1["unlocks"]["locations"]["room"])
        self.assertFalse(lv1["unlocks"]["locations"]["yard"])
        self.assertFalse(lv1["unlocks"]["locations"]["hill"])
        self.assertEqual(lv1["unlocks"]["showcase_slots"], 1)

        # Accumulate XP to exact Level 5 and Level 10
        xp_to_5 = sum(xp_for_next_level(l) for l in range(1, 5))
        lv5 = level_from_total_xp(xp_to_5)
        self.assertEqual(lv5["level"], 5)
        self.assertTrue(lv5["unlocks"]["locations"]["yard"])
        self.assertFalse(lv5["unlocks"]["locations"]["hill"])
        self.assertEqual(lv5["unlocks"]["showcase_slots"], 2)
        self.assertIn("ember", lv5["unlocks"]["heatmap_palettes"])

        xp_to_10 = sum(xp_for_next_level(l) for l in range(1, 10))
        lv10 = level_from_total_xp(xp_to_10)
        self.assertEqual(lv10["level"], 10)
        self.assertTrue(lv10["unlocks"]["locations"]["hill"])
        self.assertEqual(lv10["unlocks"]["showcase_slots"], 3)

    def test_all_15_russian_subranks_mapped_cleanly(self):
        seen_titles = set()
        for i in range(15):
            # Sample midpoint of each sub-rank slice
            score = (i + 0.5) / 3.0
            r = score_to_subrank(score)
            self.assertEqual(r["rank_index"], i)
            self.assertEqual(r["title"], STAGE_SUBRANKS[i]["title"])
            self.assertGreaterEqual(r["sub_progress_pct"], 0.0)
            self.assertLessEqual(r["sub_progress_pct"], 100.0)
            seen_titles.add(r["title"])
        self.assertEqual(len(seen_titles), 15)
        self.assertEqual(score_to_subrank(0.0)["title"], "Новичок I")
        self.assertEqual(score_to_subrank(5.0)["title"], "Атлет III")

    def test_maintenance_20x3_for_365_days_never_fakes_stage_3_or_4(self):
        """Doing 20 push-ups x 3/day for an ENTIRE YEAR must stay honestly at Stage 1 (maintenance), NOT Athlete!"""
        start = date(2026, 1, 1)
        logs = []
        for i in range(365):
            d = start + timedelta(days=i)
            logs.append(make_log("pushups", 20, d, 8))
            logs.append(make_log("pushups", 20, d, 13))
            logs.append(make_log("pushups", 20, d, 20))

        now_utc = datetime(2026, 12, 31, 22, 0, tzinfo=timezone.utc)
        prog = compute_progression(logs, tz_name="UTC", now_utc=now_utc)

        # Level & XP grow substantially for 1 year of iron discipline
        self.assertGreaterEqual(prog["level"]["level"], 15)
        self.assertGreaterEqual(prog["tonus"]["value"], 90)
        # Chest honestly reaches Stage 1 (Практик) and DOES NOT falsely inflate to Stage 2/3/4!
        chest = prog["muscles"]["chest"]
        self.assertEqual(chest["stage"], 1)
        self.assertIn("практик", chest["title"].lower())
        self.assertEqual(chest["status"], "maintenance")
        # Untrained Back stays honestly at Stage 0!
        self.assertEqual(prog["muscles"]["back"]["stage"], 0)
        self.assertEqual(prog["muscles"]["legs"]["stage"], 0)

    def test_strong_50x3_for_60_days_reaches_stage_3(self):
        """Someone genuinely doing 50 push-ups x 3/day for 2 months MUST reach Stage 3 (Рельеф)!"""
        start = date(2026, 10, 1)
        logs = []
        for i in range(60):
            d = start + timedelta(days=i)
            logs.append(make_log("pushups", 50, d, 8))
            logs.append(make_log("pushups", 50, d, 13))
            logs.append(make_log("pushups", 50, d, 20))

        now_utc = datetime(2026, 11, 29, 22, 0, tzinfo=timezone.utc)
        prog = compute_progression(logs, tz_name="UTC", now_utc=now_utc)
        chest = prog["muscles"]["chest"]
        self.assertEqual(chest["stage"], 3)
        self.assertIn("мастер", chest["title"].lower())

    def test_single_lucky_spike_cannot_spoof_body_stage(self):
        """Logging ONE set of 80 push-ups on Day 1 must NOT jump Chest to Stage 3 or 4."""
        d = date(2026, 12, 20)
        logs = [make_log("pushups", 80, d, 10)]
        prog = compute_progression(logs, tz_name="UTC", now_utc=datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc))
        self.assertEqual(prog["muscles"]["chest"]["stage"], 0)

    def test_plank_5_minutes_is_stage_3_not_athlete(self):
        """User calibration check: confirmed 5-min (300s) plank = Stage 3.I/3.II, NOT Stage 4 Athlete!"""
        start = date(2026, 9, 1)
        logs = []
        for i in range(75):
            d = start + timedelta(days=i)
            # 1x 5-minute plank every day = 2100s/week -> solid Stage 3 volume & power
            logs.append(make_log("plank", 300, d, 19))

        now_utc = datetime(2026, 11, 14, 22, 0, tzinfo=timezone.utc)
        prog = compute_progression(logs, tz_name="UTC", now_utc=now_utc)
        core = prog["muscles"]["core"]
        self.assertEqual(core["stage"], 3)
        self.assertIn(core["sub"], (1, 2))  # Early-mid Stage 3, NOT Stage 4!

        # By contrast, 32 hanging leg raises x 3/day IS true Stage 4 Athlete core!
        logs_elite = []
        for i in range(90):
            d = start + timedelta(days=i)
            logs_elite.append(make_log("hanging_leg_raises", 32, d, 8))
            logs_elite.append(make_log("hanging_leg_raises", 32, d, 19))
        prog_elite = compute_progression(logs_elite, tz_name="UTC", now_utc=datetime(2026, 11, 29, 22, 0, tzinfo=timezone.utc))
        self.assertEqual(prog_elite["muscles"]["core"]["stage"], 4)

    def test_pullups_build_back_independently(self):
        start = date(2026, 9, 1)
        logs = []
        for i in range(70):
            d = start + timedelta(days=i)
            logs.append(make_log("pullups", 20, d, 9))
            logs.append(make_log("pullups", 20, d, 19))
        prog = compute_progression(logs, tz_name="UTC", now_utc=datetime(2026, 11, 9, 22, 0, tzinfo=timezone.utc))
        self.assertEqual(prog["muscles"]["back"]["stage"], 3)
        self.assertEqual(prog["muscles"]["legs"]["stage"], 0)

    def test_tonus_grace_decay_and_fast_recovery(self):
        start = date(2026, 12, 1)
        logs = [make_log("pushups", 20, start + timedelta(days=i), 9) for i in range(10)]
        # On day 10 -> high tonus
        p10 = compute_progression(logs, now_utc=datetime(2026, 12, 10, 18, 0, tzinfo=timezone.utc))
        self.assertGreaterEqual(p10["tonus"]["value"], 90)
        # 1 missed day (Dec 11 skipped, checking Dec 12 before workout) -> barely drops
        p12 = compute_progression(logs, now_utc=datetime(2026, 12, 12, 10, 0, tzinfo=timezone.utc))
        self.assertGreaterEqual(p12["tonus"]["value"], 88)
        # 7 days completely off -> noticeable drop
        p18 = compute_progression(logs, now_utc=datetime(2026, 12, 18, 10, 0, tzinfo=timezone.utc))
        self.assertLess(p18["tonus"]["value"], 50)
        # 3 active days back -> rapid recovery above 80%
        logs_back = logs + [
            make_log("pushups", 20, date(2026, 12, 18), 9),
            make_log("pushups", 20, date(2026, 12, 19), 9),
            make_log("pushups", 20, date(2026, 12, 20), 9),
        ]
        p20 = compute_progression(logs_back, now_utc=datetime(2026, 12, 20, 18, 0, tzinfo=timezone.utc))
        self.assertGreaterEqual(p20["tonus"]["value"], 80)

    def test_21_day_grace_detraining_and_muscle_memory_2_5x(self):
        """
        1) Build Chest to Stage 3 via 60 days of 52x3.
        2) Check after 14 days idle -> ZERO muscle stage loss (21-day grace period!).
        3) Check after 90 days idle -> soft detraining occurs, while Level & XP NEVER drop!
        4) Return for 10 days -> muscle memory recovers much faster than building from scratch!
        """
        start = date(2026, 1, 1)
        build_logs = []
        for i in range(60):
            d = start + timedelta(days=i)
            build_logs.append(make_log("pushups", 52, d, 8))
            build_logs.append(make_log("pushups", 52, d, 13))
            build_logs.append(make_log("pushups", 52, d, 20))

        day_60 = start + timedelta(days=59)
        p_peak = compute_progression(build_logs, now_utc=datetime(day_60.year, day_60.month, day_60.day, 22, 0, tzinfo=timezone.utc))
        peak_score = p_peak["muscles"]["chest"]["score"]
        peak_xp = p_peak["level"]["total_xp"]
        peak_lv = p_peak["level"]["level"]
        self.assertGreaterEqual(peak_score, 3.0)

        # 14 days idle -> strictly inside 21-day grace period -> ZERO muscle loss!
        day_grace = day_60 + timedelta(days=14)
        p_grace = compute_progression(build_logs, now_utc=datetime(day_grace.year, day_grace.month, day_grace.day, 12, 0, tzinfo=timezone.utc))
        self.assertAlmostEqual(p_grace["muscles"]["chest"]["score"], peak_score, places=3)

        # 90 days idle -> soft detraining occurs, Level & XP NEVER drop!
        day_detrain = day_60 + timedelta(days=90)
        p_detrain = compute_progression(build_logs, now_utc=datetime(day_detrain.year, day_detrain.month, day_detrain.day, 12, 0, tzinfo=timezone.utc))
        detrained_score = p_detrain["muscles"]["chest"]["score"]
        self.assertLess(detrained_score, peak_score - 0.5)
        self.assertEqual(p_detrain["level"]["total_xp"], peak_xp)
        self.assertEqual(p_detrain["level"]["level"], peak_lv)

        # Return for 10 days -> muscle memory recovers most of the lost score (much faster than initial build!)
        return_logs = list(build_logs)
        for j in range(1, 11):
            d = day_detrain + timedelta(days=j)
            return_logs.append(make_log("pushups", 52, d, 8))
            return_logs.append(make_log("pushups", 52, d, 13))
            return_logs.append(make_log("pushups", 52, d, 20))
        day_ret = day_detrain + timedelta(days=10)
        p_ret = compute_progression(return_logs, now_utc=datetime(day_ret.year, day_ret.month, day_ret.day, 22, 0, tzinfo=timezone.utc))
        recovered_score = p_ret["muscles"]["chest"]["score"]
        lost_gap = peak_score - detrained_score
        recovered_ratio = (recovered_score - detrained_score) / max(lost_gap, 1e-6)
        # Muscle memory (2.5x) should recover >80% of the 90-day detraining loss in just 10 active days!
        self.assertGreater(recovered_ratio, 0.80)
        self.assertGreaterEqual(p_ret["muscles"]["chest"]["stage"], 3)

    def test_empty_logs_safe_defaults(self):
        prog = compute_progression([], tz_name="UTC", now_utc=datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc))
        self.assertEqual(prog["level"]["level"], 1)
        self.assertEqual(prog["level"]["total_xp"], 0)
        self.assertEqual(prog["tonus"]["value"], 0)
        self.assertEqual(len(prog["muscles"]), 6)
        for m in prog["muscles"].values():
            self.assertEqual(m["stage"], 0)
            self.assertEqual(m["title"], "Новичок I")
            self.assertEqual(m["local_tonus"], 0)
        self.assertIsNone(prog["balance_reminder"])
        self.assertEqual(prog["grip"]["total_reps"], 0)

    def test_smart_physiology_v2_stabilizer_never_levels_core_and_triggers_balance_reminder(self):
        """
        Daily heavy push-ups + squats for 60 days with ZERO plank/abs (or only 1 plank a month ago):
        - Chest & Legs reach high stage and high local_tonus (>=85%).
        - Core is only a STABILIZER -> MUST stay in Stage 0 (Новичок, <=0.85), NEVER Практик!
        - Core local_tonus MUST stay low (<=30%) and balance_reminder MUST gently suggest Core!
        - Muting 'core' suppresses core reminder cleanly.
        """
        start = date(2026, 10, 1)
        logs = [make_log("plank", 60, start, 18)]  # Only 1 plank 60 days ago!
        for i in range(60):
            d = start + timedelta(days=i)
            logs.append(make_log("pushups", 45, d, 8))
            logs.append(make_log("pushups", 45, d, 19))
            logs.append(make_log("squats", 60, d, 13))

        now_utc = datetime(2026, 11, 29, 22, 0, tzinfo=timezone.utc)
        prog = compute_progression(logs, tz_name="UTC", now_utc=now_utc)

        self.assertGreaterEqual(prog["muscles"]["chest"]["stage"], 2)
        self.assertGreaterEqual(prog["muscles"]["chest"]["local_tonus"], 85)
        self.assertGreaterEqual(prog["muscles"]["legs"]["local_tonus"], 85)

        core = prog["muscles"]["core"]
        self.assertEqual(core["stage"], 0)
        self.assertLessEqual(core["score"], 0.86)
        self.assertLessEqual(core["local_tonus"], 30)
        self.assertGreaterEqual(core["target_days_idle"], 55)

        rem = prog["balance_reminder"]
        self.assertIsNotNone(rem)
        self.assertEqual(rem["muscle_id"], "core")
        self.assertEqual(rem["suggested_slug"], "plank")

        # Muting 'core' and disabling pullup_bar everywhere respects user preferences
        prog_muted = compute_progression(
            logs,
            tz_name="UTC",
            now_utc=now_utc,
            muted_reminder_muscles={"core"},
            location_equipment={"room": {"pullup_bar": False}, "yard": {"pullup_bar": False}, "hill": {"pullup_bar": False}},
        )
        self.assertTrue(prog_muted["balance_reminder"] is None or prog_muted["balance_reminder"]["muscle_id"] != "core")

    def test_grip_expanders_track_kg_left_right_and_grip_rank(self):
        """Both Ring and Spring expanders track resistance_kg, L/R reps, and grip strength rank."""
        start = date(2026, 11, 1)
        logs = []
        for i in range(15):
            d = start + timedelta(days=i)
            lg = make_log("gripper_spring", 40, d, 18)
            lg["meta_json"] = json.dumps({"resistance_kg": 50, "reps_left": 20, "reps_right": 20})
            logs.append(lg)
            lg2 = make_log("gripper_ring", 80, d, 12)
            lg2["meta_json"] = json.dumps({"resistance_kg": 30, "reps_left": 40, "reps_right": 40})
            logs.append(lg2)

        prog = compute_progression(logs, tz_name="UTC", now_utc=datetime(2026, 11, 15, 22, 0, tzinfo=timezone.utc))
        grip = prog["grip"]
        self.assertEqual(grip["total_sets"], 30)
        self.assertEqual(grip["ring_reps"], 1200)
        self.assertEqual(grip["spring_reps"], 600)
        self.assertEqual(grip["max_kg"], 50)
        self.assertEqual(grip["best_hand_reps"], 40)
        self.assertGreaterEqual(grip["stage"], 2)
        # Arms received secondary synergist stimulus (capped honestly, not Athlete!)
        self.assertLessEqual(prog["muscles"]["arms"]["score"], 2.34)


if __name__ == "__main__":
    unittest.main()
