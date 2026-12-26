"""
Intensive Stage 3 Tests:
- ~160+ Achievements across 5 categories, 5 rarities, Mythic ceilings, secret (???), Top-3 Almost Ready
- 4-Slot Honest Equipment (no combat gear in shop, nothing legendary/epic in Week 1, spoiler guard)
- Coins & Cozy Shop (calibrated prices, level shelves, no negative balance, no double purchase)
- Gentle Weekly Mini-Quests & Sick/Recovery Mode ("Тёплый привал" + honest paused streak)
- Full JSON Backup round-trip including Stage 3 tables
"""

import json
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from backend.achievements import (
    ACHIEVEMENTS_BY_ID,
    ACHIEVEMENTS_CATALOG,
    EQUIPMENT_BY_ID,
    EQUIPMENT_CATALOG,
    RELICS_BY_ID,
    SHOP_BY_ID,
    SHOP_ITEMS,
)
from backend.api import DaymarkAPI
from backend.db import Database


class TestAchievementsShopAndQuests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "stage3.db"
        self.db = Database(self.db_path)
        self.api = DaymarkAPI(self.db, pbkdf2_iterations=10_000, rate_limit_max=50, rate_limit_window=60)

    def tearDown(self):
        self.tmp.cleanup()

    def _call(self, method, path, body=None, token=None, csrf=None):
        body_bytes = json.dumps(body).encode("utf-8") if body is not None else b""
        headers = {"user-agent": "unittest-stage3"}
        if csrf:
            headers["x-csrf-token"] = csrf
        cookies = {"daymark_session": token} if token else {}
        return self.api.dispatch(method, path, "", body_bytes, headers, cookies, "127.0.0.1")

    def _register(self, username="hero"):
        res = self._call(
            "POST",
            "/api/auth/register",
            {"username": username, "password": "Password123!", "timezone": "UTC", "tz_offset_minutes": 0},
        )
        self.assertEqual(res.status, 201)
        return res.data["user"], res.set_cookie, res.data["csrf_token"]

    def _ex_map(self, token):
        dash = self._call("GET", "/api/dashboard", token=token)
        self.assertEqual(dash.status, 200)
        return {e["slug"]: e["id"] for e in dash.data["exercises"]}, dash.data

    def test_catalog_integrity_and_no_combat_items_in_shop(self):
        # At least 85+ achievements across all 5 categories and 5 rarity grades
        self.assertGreaterEqual(len(ACHIEVEMENTS_CATALOG), 100)
        cats = {a["category"] for a in ACHIEVEMENTS_CATALOG}
        self.assertEqual(cats, {"volume", "consistency", "strength", "body", "character"})
        rarities = {a["rarity"] for a in ACHIEVEMENTS_CATALOG}
        self.assertEqual(rarities, {"common", "rare", "epic", "legendary", "mythic"})
        self.assertIn("vol_pushups_1000000", ACHIEVEMENTS_BY_ID)
        self.assertIn("vol_squats_1000000", ACHIEVEMENTS_BY_ID)
        self.assertIn("vol_plank_360000", ACHIEVEMENTS_BY_ID)  # 100 hours

        # Strict separation: ZERO weapons, cloaks, or combat relics in Cozy Shop!
        shop_ids = set(SHOP_BY_ID.keys())
        self.assertTrue(shop_ids.isdisjoint(set(EQUIPMENT_BY_ID.keys())))
        self.assertTrue(shop_ids.isdisjoint(set(RELICS_BY_ID.keys())))
        for it in SHOP_ITEMS:
            self.assertIn(it["category"], ("color", "decor", "pet"))

        # Calibrated higher price check: Cat (pet_cat) is Level 7 and >= 1500 coins
        self.assertGreaterEqual(SHOP_BY_ID["pet_cat"]["unlock_level"], 7)
        self.assertGreaterEqual(SHOP_BY_ID["pet_cat"]["price"], 1500)

        # Attempting to buy combat equipment via shop endpoint is strictly 403
        _, tok, csrf = self._register("honest_shop")
        for forbidden_id in ("dragon_slayer", "berserk_cloak", "steel_sword", "wooden_sword", "star_altar"):
            r = self._call("POST", "/api/shop/buy", {"item_id": forbidden_id}, token=tok, csrf=csrf)
            self.assertEqual(r.status, 403)

    def test_week_one_honesty_never_grants_weapons_or_cat(self):
        """7 days of steady normal workouts (3 sets/day = 21 sets, 420 pushups) must NOT unlock weapons or afford Cat!"""
        _, tok, csrf = self._register("week1_hero")
        ex_map, _ = self._ex_map(tok)
        today = datetime.now(timezone.utc).date()

        for offset in range(6, -1, -1):
            d = (today - timedelta(days=offset)).isoformat()
            for hh in ("08:00", "13:30", "20:00"):
                r = self._call(
                    "POST",
                    "/api/logs",
                    {"exercise_id": ex_map["pushups"], "value": 20, "performed_at": f"{d}T{hh}"},
                    token=tok,
                    csrf=csrf,
                )
                self.assertEqual(r.status, 201)

        dash = self._call("GET", "/api/dashboard", token=tok).data
        gam = dash["gamification"]

        # ZERO equipment unlocked in Week 1!
        unlocked_gear = [g for g in gam["equipment"]["items"] if g["unlocked"]]
        self.assertEqual(len(unlocked_gear), 0)

        # Cannot buy Cat in Week 1 (neither level nor coins suffice!)
        cat = next(i for i in gam["shop"]["items"] if i["id"] == "pet_cat")
        self.assertFalse(cat["can_buy"])
        self.assertLess(gam["shop"]["balance"], cat["price"])

    def test_secrets_phoenix_night_architect_pinning_and_no_double_xp(self):
        _, tok, csrf = self._register("secret_hero")
        ex_map, initial_dash = self._ex_map(tok)

        # Secret achievements are hidden as '???' before unlock
        ladders_by_id = {ld["id"]: ld for ld in initial_dash["gamification"]["ladders"]}
        self.assertEqual(ladders_by_id["char_night_watch"]["active_step"]["title"], "???")
        self.assertEqual(ladders_by_id["char_phoenix"]["active_step"]["title"], "???")
        self.assertEqual(ladders_by_id["char_architect"]["active_step"]["title"], "???")

        # 1) Create a custom exercise -> unlocks secret "Свой маршрут" (char_architect)
        r_ex = self._call(
            "POST",
            "/api/exercises",
            {"name": "Берпи", "unit": "reps", "difficulty": 1.5, "muscles": ["legs", "stamina"]},
            token=tok,
            csrf=csrf,
        )
        self.assertEqual(r_ex.status, 201)
        self.assertIn("char_architect", [a["id"] for a in r_ex.data["newly_unlocked"]])

        # 2) Log a set 10 days ago, then a set today at 02:30 -> unlocks Phoenix + Midnight Watch!
        today = datetime.now(timezone.utc).date()
        old_day = (today - timedelta(days=10)).isoformat()
        r_old = self._call(
            "POST",
            "/api/logs",
            {"exercise_id": ex_map["pushups"], "value": 15, "performed_at": f"{old_day}T09:00"},
            token=tok,
            csrf=csrf,
        )
        self.assertEqual(r_old.status, 201)

        r_night = self._call(
            "POST",
            "/api/logs",
            {"exercise_id": ex_map["pushups"], "value": 18, "performed_at": f"{today.isoformat()}T02:30"},
            token=tok,
            csrf=csrf,
        )
        self.assertEqual(r_night.status, 201)
        unlocked_ids = {a["id"] for a in r_night.data["newly_unlocked"]}
        self.assertIn("char_phoenix", unlocked_ids)
        self.assertIn("char_night_watch", unlocked_ids)

        # Repeated dashboard calls NEVER duplicate bonus XP or re-emit already unlocked achievements
        d1 = self._call("GET", "/api/dashboard", token=tok).data
        d2 = self._call("GET", "/api/dashboard", token=tok).data
        self.assertEqual(d1["progression"]["level"]["total_xp"], d2["progression"]["level"]["total_xp"])
        self.assertEqual(d2["gamification"]["newly_unlocked"], [])

        # Secret titles are now revealed with unlock dates
        ladders_now = {ld["id"]: ld for ld in d1["gamification"]["ladders"]}
        self.assertEqual(ladders_now["char_phoenix"]["active_step"]["title"], "Феникс")
        self.assertIsNotNone(ladders_now["char_phoenix"]["active_step"]["unlocked_at"])

        # Showcase pinning: Level 1 allows 1 slot; pinning 2nd fails (if still < L5)
        max_slots = d1["progression"]["level"]["unlocks"]["showcase_slots"]
        p1 = self._call("POST", "/api/achievements/pin", {"achievement_id": "char_phoenix", "pin": True}, token=tok, csrf=csrf)
        self.assertEqual(p1.status, 200)
        if max_slots == 1:
            p2 = self._call("POST", "/api/achievements/pin", {"achievement_id": "char_night_watch", "pin": True}, token=tok, csrf=csrf)
            self.assertEqual(p2.status, 400)
        # Cannot pin locked achievement
        p_lock = self._call("POST", "/api/achievements/pin", {"achievement_id": "vol_pushups_1000000", "pin": True}, token=tok, csrf=csrf)
        self.assertEqual(p_lock.status, 400)
        # Unpin works cleanly
        p_un = self._call("POST", "/api/achievements/pin", {"achievement_id": "char_phoenix", "pin": False}, token=tok, csrf=csrf)
        self.assertEqual(p_un.status, 200)
        self.assertEqual(p_un.data["pinned"], [])

    def test_wardrobe_4_slots_spoiler_guard_wall_relic_and_shop_economy(self):
        _, tok, csrf = self._register("veteran_hero")
        ex_map, _ = self._ex_map(tok)
        today = datetime.now(timezone.utc).date()

        # Log 20 days x 3 sets/day of 25 pushups = 60 sets, 1500 pushups, 20-day streak
        for offset in range(19, -1, -1):
            d = (today - timedelta(days=offset)).isoformat()
            for hh in ("08:00", "13:30", "20:00"):
                self._call(
                    "POST",
                    "/api/logs",
                    {"exercise_id": ex_map["pushups"], "value": 25, "performed_at": f"{d}T{hh}"},
                    token=tok,
                    csrf=csrf,
                )

        # Ensure >=2 current-ISO-week quests complete deterministically on all 7 weekdays (including Monday!):
        # - weekly_sets_12 (>= 12 sets in current ISO week)
        # - weekly_core_3 (>= 3 core/plank sets in current ISO week)
        today_iso = today.isoformat()
        for idx in range(9):
            self._call(
                "POST",
                "/api/logs",
                {"exercise_id": ex_map["pushups"], "value": 10, "performed_at": f"{today_iso}T{10 + (idx // 2):02d}:{(idx % 2) * 20:02d}"},
                token=tok,
                csrf=csrf,
            )
        for idx in range(3):
            self._call(
                "POST",
                "/api/logs",
                {"exercise_id": ex_map["plank"], "value": 30, "performed_at": f"{today_iso}T16:{idx * 10:02d}"},
                token=tok,
                csrf=csrf,
            )

        dash = self._call("GET", "/api/dashboard", token=tok).data
        gam = dash["gamification"]
        gear_by_id = {g["id"]: g for g in gam["equipment"]["items"]}
        relics_by_id = {r["id"]: r for r in gam["relics"]["items"]}

        # Unlocked honest early-mid items: wooden_sword (50 sets), apprentice_band (14d streak), blade_rack (1000 pushups)
        self.assertTrue(gear_by_id["wooden_sword"]["unlocked"])
        self.assertTrue(gear_by_id["apprentice_band"]["unlocked"])
        self.assertTrue(relics_by_id["blade_rack"]["unlocked"])
        self.assertTrue(relics_by_id["resilience_shield"]["unlocked"])

        # High-tier locked gear is STILL locked AND spoiler-masked while spoiler_guard=True!
        self.assertFalse(gear_by_id["dragon_slayer"]["unlocked"])
        self.assertTrue(gear_by_id["dragon_slayer"]["spoiler_masked"])
        self.assertEqual(gear_by_id["dragon_slayer"]["name"], "Скрытая награда")

        # Equipping unlocked wooden_sword succeeds; equipping locked dragon_slayer -> 403
        eq_ok = self._call(
            "PATCH",
            "/api/equipment",
            {"slot": "weapon", "item_id": "wooden_sword", "training_view": True, "wall_relic_id": "blade_rack"},
            token=tok,
            csrf=csrf,
        )
        self.assertEqual(eq_ok.status, 200)
        eq_deny = self._call(
            "PATCH",
            "/api/equipment",
            {"slot": "weapon", "item_id": "dragon_slayer"},
            token=tok,
            csrf=csrf,
        )
        self.assertEqual(eq_deny.status, 403)

        # Cozy Shop purchase, anti-double-buy, and anti-negative-balance checks
        bal_before = gam["shop"]["balance"]
        self.assertGreaterEqual(bal_before, SHOP_BY_ID["shirt_graphite"]["price"])

        buy1 = self._call("POST", "/api/shop/buy", {"item_id": "shirt_graphite"}, token=tok, csrf=csrf)
        self.assertEqual(buy1.status, 201)
        self.assertEqual(buy1.data["balance"], bal_before - SHOP_BY_ID["shirt_graphite"]["price"])

        # Double purchase rejected (409)
        buy_dup = self._call("POST", "/api/shop/buy", {"item_id": "shirt_graphite"}, token=tok, csrf=csrf)
        self.assertEqual(buy_dup.status, 409)

        # Level-locked pet_dog (L40) rejected (403)
        buy_lv = self._call("POST", "/api/shop/buy", {"item_id": "pet_dog"}, token=tok, csrf=csrf)
        self.assertEqual(buy_lv.status, 403)

        # Toggle owned item off & back on
        tog_off = self._call("PATCH", "/api/shop/toggle", {"item_id": "shirt_graphite", "equipped": False}, token=tok, csrf=csrf)
        self.assertEqual(tog_off.status, 200)
        self.assertFalse(tog_off.data["equipped"])

        # Top-3 Almost Ready is sorted descending by progress_pct and excludes secret/unlocked
        ar = gam["almost_ready"]
        self.assertEqual(len(ar), 3)
        self.assertGreaterEqual(ar[0]["progress_pct"], ar[1]["progress_pct"])
        self.assertGreaterEqual(ar[1]["progress_pct"], ar[2]["progress_pct"])
        for a in ar:
            self.assertFalse(a["unlocked"])
            self.assertFalse(a["secret"])

        # Weekly quests were completed during these active days
        self.assertGreaterEqual(gam["quests"]["total_completed"], 2)

        # JSON backup round-trip preserves achievements, shop items, equipment, and weekly quests
        exported = self._call("GET", "/api/backup/export", token=tok).data
        self.assertGreater(len(exported["achievements"]), 5)
        self.assertEqual(len(exported["shop_items"]), 1)
        self.assertGreaterEqual(len(exported["weekly_quests"]), 2)

        _, tok2, csrf2 = self._register("restored_hero")
        imp = self._call("POST", "/api/backup/import", exported, token=tok2, csrf=csrf2)
        self.assertEqual(imp.status, 200)
        d2 = self._call("GET", "/api/dashboard", token=tok2).data
        self.assertEqual(d2["gamification"]["shop"]["balance"], buy1.data["balance"])
        self.assertEqual(d2["gamification"]["equipment"]["active"]["weapon"]["id"], "wooden_sword")
        self.assertTrue(d2["gamification"]["equipment"]["training_view"])
        self.assertEqual(d2["gamification"]["relics"]["wall_relic_id"], "blade_rack")

    def test_sick_mode_pauses_streak_honestly_and_unlocks_warm_rest(self):
        _, tok, csrf = self._register("tea_hero")
        ex_map, _ = self._ex_map(tok)
        today = datetime.now(timezone.utc).date()

        # Workout 3 days ago and 2 days ago
        for offset in (3, 2):
            d = (today - timedelta(days=offset)).isoformat()
            self._call(
                "POST",
                "/api/logs",
                {"exercise_id": ex_map["pushups"], "value": 20, "performed_at": f"{d}T10:00"},
                token=tok,
                csrf=csrf,
            )

        # Mark yesterday as sick recovery day directly in daily_flags (simulating resting yesterday)
        yesterday = (today - timedelta(days=1)).isoformat()
        with self.db.connect() as conn:
            uid = conn.execute("SELECT id FROM users WHERE username = 'tea_hero'").fetchone()["id"]
            conn.execute(
                "INSERT OR REPLACE INTO daily_flags (user_id, local_date, sick_day, note) VALUES (?, ?, 1, 'Tea')",
                (uid, yesterday),
            )

        # Toggle sick mode on today via API
        r_sick = self._call("POST", "/api/sick-mode", {"active": True}, token=tok, csrf=csrf)
        self.assertEqual(r_sick.status, 200)
        d_sick = self._call("GET", "/api/dashboard", token=tok).data
        self.assertTrue(d_sick["gamification"]["sick_mode"]["active"])
        # Streak stays honestly at 2 (paused, NOT incremented, NOT broken!)
        self.assertEqual(d_sick["heatmap"]["streak"]["current"], 2)
        self.assertFalse(d_sick["heatmap"]["streak"]["at_risk"])
        # Yesterday cell is level 0 + sick_day=True (honest uncolored rest day)
        cells = {c["date"]: c for c in d_sick["heatmap"]["expanded"]["cells"]}
        self.assertEqual(cells[yesterday]["level"], 0)
        self.assertTrue(cells[yesterday]["sick_day"])

        # Returning to training today auto-clears sick_mode and unlocks "Тёплый привал" (char_warm_rest)!
        r_back = self._call(
            "POST",
            "/api/logs",
            {"exercise_id": ex_map["pushups"], "value": 20, "performed_at": f"{today.isoformat()}T11:00"},
            token=tok,
            csrf=csrf,
        )
        self.assertEqual(r_back.status, 201)
        self.assertIn("char_warm_rest", [a["id"] for a in r_back.data["newly_unlocked"]])
        d_after = self._call("GET", "/api/dashboard", token=tok).data
        self.assertFalse(d_after["gamification"]["sick_mode"]["active"])
        self.assertEqual(d_after["heatmap"]["streak"]["current"], 3)


if __name__ == "__main__":
    unittest.main()
