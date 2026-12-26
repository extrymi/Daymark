"""
Stage 4 Tests:
- Appearance editor validation & persistence
- Active location level gating (Room L1 -> Yard L5 -> Hilltop L10)
- World palette & sound settings persistence
- PWA manifest, pixel icons, HD assets & /api/health stage=4 over live HTTP
- Dockerfile & docker-compose.yml integrity checks
"""

import http.client
import json
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from backend.api import DaymarkAPI
from backend.config import BASE_DIR, FRONTEND_DIR
from backend.db import Database
from server import create_server


class TestStage4WorldAndPWA(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "stage4.db"
        self.db = Database(self.db_path)
        self.api = DaymarkAPI(self.db, pbkdf2_iterations=10_000, rate_limit_max=50, rate_limit_window=60)

    def tearDown(self):
        self.tmp.cleanup()

    def _call(self, method, path, body=None, token=None, csrf=None):
        body_bytes = json.dumps(body).encode("utf-8") if body is not None else b""
        headers = {"user-agent": "unittest-stage4"}
        if csrf:
            headers["x-csrf-token"] = csrf
        cookies = {"daymark_session": token} if token else {}
        return self.api.dispatch(method, path, "", body_bytes, headers, cookies, "127.0.0.1")

    def test_appearance_palette_and_location_level_gating(self):
        r = self._call(
            "POST",
            "/api/auth/register",
            {"username": "world_hero", "password": "Password123!", "timezone": "UTC"},
        )
        self.assertEqual(r.status, 201)
        tok, csrf = r.set_cookie, r.data["csrf_token"]

        # Level 1 hero cannot jump to Yard (L5) or Hill (L10)
        r_yard_denied = self._call("PATCH", "/api/settings", {"active_location": "yard"}, token=tok, csrf=csrf)
        self.assertEqual(r_yard_denied.status, 403)
        r_hill_denied = self._call("PATCH", "/api/settings", {"active_location": "hill"}, token=tok, csrf=csrf)
        self.assertEqual(r_hill_denied.status, 403)

        # Appearance update accepts valid hex and safely ignores malicious/invalid values
        r_app = self._call(
            "PATCH",
            "/api/settings",
            {
                "world_palette": "dark_fantasy",
                "sound_enabled": False,
                "appearance": {
                    "shirt_color": "#5E2A35",
                    "hair_color": "<script>alert(1)</script>",
                },
            },
            token=tok,
            csrf=csrf,
        )
        self.assertEqual(r_app.status, 200)
        st = r_app.data["settings"]
        self.assertEqual(st["world_palette"], "dark_fantasy")
        self.assertFalse(st["sound_enabled"])
        self.assertEqual(st["appearance"]["shirt_color"], "#5e2a35")
        self.assertNotIn("<script>", st["appearance"].get("hair_color", ""))

        # Reach Level 10+ via honest workout history -> Yard & Hill unlock!
        dash0 = self._call("GET", "/api/dashboard", token=tok).data
        pushup_id = next(e["id"] for e in dash0["exercises"] if e["slug"] == "pushups")
        today = datetime.now(timezone.utc).date()
        for off in range(44, -1, -1):
            d = (today - timedelta(days=off)).isoformat()
            for hh in ("08:00", "13:00", "20:00"):
                self._call(
                    "POST",
                    "/api/logs",
                    {"exercise_id": pushup_id, "value": 35, "performed_at": f"{d}T{hh}"},
                    token=tok,
                    csrf=csrf,
                )

        dash10 = self._call("GET", "/api/dashboard", token=tok).data
        self.assertGreaterEqual(dash10["progression"]["level"]["level"], 10)
        self.assertEqual(
            self._call("PATCH", "/api/settings", {"active_location": "yard"}, token=tok, csrf=csrf).status,
            200,
        )
        self.assertEqual(
            self._call("PATCH", "/api/settings", {"active_location": "hill"}, token=tok, csrf=csrf).status,
            200,
        )

        # Stage 4C: Per-location modular equipment + muted reminder muscles persistence
        r_eq = self._call(
            "PATCH",
            "/api/settings",
            {
                "location_equipment": {"room": {"pullup_bar": True, "dip_bars": True}},
                "muted_reminder_muscles": ["back"],
            },
            token=tok,
            csrf=csrf,
        )
        self.assertEqual(r_eq.status, 200)
        self.assertTrue(r_eq.data["settings"]["location_equipment"]["room"]["pullup_bar"])
        self.assertTrue(r_eq.data["settings"]["location_equipment"]["room"]["dip_bars"])
        self.assertEqual(r_eq.data["settings"]["muted_reminder_muscles"], ["back"])

        # Stage 4C: Grip Expander logging with resistance_kg + reps_left + reps_right auto-sum
        spring_id = next(e["id"] for e in dash10["exercises"] if e["slug"] == "gripper_spring")
        r_grip = self._call(
            "POST",
            "/api/logs",
            {"exercise_id": spring_id, "resistance_kg": 50, "reps_left": 18, "reps_right": 20},
            token=tok,
            csrf=csrf,
        )
        self.assertEqual(r_grip.status, 201)
        self.assertEqual(r_grip.data["log"]["value"], 38)
        self.assertEqual(r_grip.data["log"]["meta"]["resistance_kg"], 50)
        self.assertEqual(r_grip.data["log"]["meta"]["reps_left"], 18)
        self.assertEqual(r_grip.data["log"]["meta"]["reps_right"], 20)
        dash_grip = self._call("GET", "/api/dashboard", token=tok).data
        self.assertEqual(dash_grip["progression"]["grip"]["max_kg"], 50)
        self.assertEqual(dash_grip["progression"]["grip"]["spring_reps"], 38)

    def test_pwa_manifest_hd_assets_and_health_live_http(self):
        cfg = {
            "host": "127.0.0.1",
            "port": 0,
            "data_dir": Path(self.tmp.name),
            "db_path": self.db_path,
            "backup_dir": Path(self.tmp.name) / "backups",
            "secure_cookies": "auto",
            "trust_proxy": True,
            "session_days": 30,
            "pbkdf2_iterations": 10_000,
        }
        srv = create_server(cfg, api=self.api)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            conn.request("GET", "/api/health")
            r = conn.getresponse()
            health = json.loads(r.read().decode("utf-8"))
            self.assertEqual(r.status, 200)
            self.assertEqual(health["stage"], 4)

            conn.request("GET", "/manifest.json")
            rm = conn.getresponse()
            manifest = json.loads(rm.read().decode("utf-8"))
            self.assertEqual(rm.status, 200)
            self.assertEqual(manifest["short_name"], "Daymark")
            self.assertEqual(len(manifest["icons"]), 2)

            for asset_path in (
                "/assets/icon-192.png",
                "/assets/icon-512.png",
                "/assets/cabin_room_hd.png",
                "/assets/char_v1_stage0_hd.png",
                "/assets/char_v1_stage3_hd.png",
                "/assets/hero/hero_meta.json",
                "/assets/props/yard_bar_front_winter.png",
                "/assets/props/room_win_summer.png",
                "/assets/props/hill_campfire_flames.png",
                "/assets/props/room_pullup_bar_back.png",
                "/assets/props/room_pullup_bar_front.png",
                "/assets/props/room_wall_dips_back.png",
                "/assets/props/room_wall_dips_front.png",
                "/assets/props/prop_dip_bars_back.png",
                "/assets/props/prop_dip_bars_front.png",
                "/assets/props/prop_dip_bars_winter.png",
                "/assets/props/prop_dip_bars_winter_back.png",
                "/assets/props/prop_dip_bars_winter_front.png",
                "/assets/props/hill_pullup_summer.png",
                "/assets/props/hill_pullup_winter.png",
                "/assets/props/hill_pullup_front_summer.png",
                "/assets/props/hill_pullup_front_winter.png",
                "/assets/hero/decline_pushup_up_s2.png",
                "/assets/hero/decline_pushup_down_s2.png",
                "/assets/hero/pullup_back_down_s2.png",
                "/assets/hero/pullup_back_up_s2.png",
                "/assets/hero/grip_ring_open_s2.png",
                "/assets/hero/grip_ring_squeeze_s2.png",
                "/assets/hero/grip_spring_open_s2.png",
                "/assets/hero/grip_spring_squeeze_s2.png",
                "/assets/hero/dip_34_up_s2.png",
                "/assets/hero/dip_34_down_s2.png",
                "/assets/hero/dip_34_up_hand_s2.png",
                "/assets/hero/dip_34_down_hand_s2.png",
                "/js/scene.js",
                "/js/weather.js",
                "/js/sound.js",
            ):
                conn.request("GET", asset_path)
                ra = conn.getresponse()
                data = ra.read()
                self.assertEqual(ra.status, 200, f"Missing {asset_path}")
                self.assertGreater(len(data), 100)

            # Verify hero_meta.json contains all 22 prefixes x 5 stages = 110 calibrated 2x sprites
            meta_json = json.loads((FRONTEND_DIR / "assets" / "hero" / "hero_meta.json").read_text(encoding="utf-8"))
            self.assertEqual(meta_json["canvas"], [1920, 1080])
            for pref in (
                "idle", "squat", "pushup_up", "pushup_down", "plank",
                "pullup_down", "pullup_up", "crunch_down", "crunch_up",
                "dip_up", "dip_down", "tea_down", "tea_up", "celebrate",
                "dip_front_up", "dip_front_down",
                "dip_34_up", "dip_34_down",
                "dip_34_up_hand", "dip_34_down_hand",
                "decline_pushup_up", "decline_pushup_down",
                "pullup_back_down", "pullup_back_up",
                "grip_ring_open", "grip_ring_squeeze",
                "grip_spring_open", "grip_spring_squeeze",
            ):
                for st in range(5):
                    k = f"{pref}_s{st}"
                    self.assertIn(k, meta_json["sprites"], f"Missing meta for {k}")
                    self.assertTrue((FRONTEND_DIR / "assets" / "hero" / f"{k}.png").is_file(), f"Missing PNG {k}")
            conn.close()
        finally:
            srv.shutdown()
            srv.server_close()

    def test_docker_and_pwa_files_present_and_hardened(self):
        dockerfile = (BASE_DIR / "Dockerfile").read_text(encoding="utf-8")
        compose = (BASE_DIR / "docker-compose.yml").read_text(encoding="utf-8")
        readme = (BASE_DIR / "README.md").read_text(encoding="utf-8")
        entrypoint = (BASE_DIR / "docker-entrypoint.sh").read_text(encoding="utf-8")
        self.assertIn("python:3.12-alpine", dockerfile)
        self.assertIn("adduser -u 1000 -S -G daymark daymark", dockerfile)
        self.assertIn("su-exec", dockerfile)
        self.assertIn("tzdata", dockerfile)
        self.assertIn("exec su-exec", entrypoint)
        self.assertIn("HEALTHCHECK", dockerfile)
        self.assertIn("./data:/app/data", compose)
        self.assertIn("DAYMARK_SECURE_COOKIES", compose)
        self.assertIn("docker compose up", readme)
        self.assertTrue((FRONTEND_DIR / "manifest.json").is_file())


if __name__ == "__main__":
    unittest.main()
