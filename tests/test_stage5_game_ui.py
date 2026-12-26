"""
Stage 5 tests: Game-First UI Mode ('game' default) & Extended Mode ('extended')
persistence in SQLite, API validation, and JSON backup/restore parity.
"""

import json
import tempfile
import unittest
from pathlib import Path

from backend.api import DaymarkAPI
from backend.db import Database


class Stage5GameUiTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_stage5.db"
        self.db = Database(self.db_path)
        self.api = DaymarkAPI(self.db, pbkdf2_iterations=10_000, rate_limit_max=100, rate_limit_window=60)

        reg = self._call(
            "POST",
            "/api/auth/register",
            {
                "username": "rpg_hero",
                "password": "StrongPassword123!",
                "display_name": "RPG Hero",
                "timezone": "UTC",
                "tz_offset_minutes": 0,
            },
        )
        self.assertEqual(reg.status, 201)
        self.token = reg.set_cookie
        self.csrf = reg.data["csrf_token"]

    def tearDown(self):
        self.tmpdir.cleanup()

    def _call(self, method, path, body=None, token=None, csrf=None):
        body_bytes = json.dumps(body).encode("utf-8") if body is not None else b""
        headers = {"user-agent": "unittest-stage5"}
        if csrf:
            headers["x-csrf-token"] = csrf
        cookies = {"daymark_session": token} if token else {}
        return self.api.dispatch(method, path, "", body_bytes, headers, cookies, "127.0.0.1")

    def test_default_ui_mode_is_game(self):
        dash = self._call("GET", "/api/dashboard", token=self.token)
        self.assertEqual(dash.status, 200)
        self.assertEqual(dash.data["settings"]["ui_mode"], "game")

    def test_switch_ui_mode_persists_and_validates(self):
        res = self._call("PATCH", "/api/settings", {"ui_mode": "extended"}, token=self.token, csrf=self.csrf)
        self.assertEqual(res.status, 200)
        self.assertEqual(res.data["settings"]["ui_mode"], "extended")

        dash = self._call("GET", "/api/dashboard", token=self.token)
        self.assertEqual(dash.data["settings"]["ui_mode"], "extended")

        bad = self._call("PATCH", "/api/settings", {"ui_mode": "invalid_mode"}, token=self.token, csrf=self.csrf)
        self.assertEqual(bad.status, 400)

        dash2 = self._call("GET", "/api/dashboard", token=self.token)
        self.assertEqual(dash2.data["settings"]["ui_mode"], "extended")

        res2 = self._call("PATCH", "/api/settings", {"ui_mode": "game"}, token=self.token, csrf=self.csrf)
        self.assertEqual(res2.status, 200)
        self.assertEqual(res2.data["settings"]["ui_mode"], "game")

    def test_backup_export_import_preserves_ui_mode(self):
        self._call("PATCH", "/api/settings", {"ui_mode": "extended"}, token=self.token, csrf=self.csrf)
        exp = self._call("GET", "/api/backup/export", token=self.token)
        self.assertEqual(exp.status, 200)
        self.assertEqual(exp.data["settings"]["ui_mode"], "extended")

        self._call("PATCH", "/api/settings", {"ui_mode": "game"}, token=self.token, csrf=self.csrf)
        imp = self._call("POST", "/api/backup/import", exp.data, token=self.token, csrf=self.csrf)
        self.assertEqual(imp.status, 200)
        dash = self._call("GET", "/api/dashboard", token=self.token)
        self.assertEqual(dash.data["settings"]["ui_mode"], "extended")

        # Legacy backup without ui_mode falls back cleanly to 'game'
        legacy = dict(exp.data)
        legacy["settings"] = dict(exp.data["settings"])
        legacy["settings"].pop("ui_mode", None)
        imp2 = self._call("POST", "/api/backup/import", legacy, token=self.token, csrf=self.csrf)
        self.assertEqual(imp2.status, 200)
        dash2 = self._call("GET", "/api/dashboard", token=self.token)
        self.assertEqual(dash2.data["settings"]["ui_mode"], "game")

    def test_stage5_frontend_module_present(self):
        root = Path(__file__).resolve().parent.parent
        hud_js = root / "frontend" / "js" / "game_hud.js"
        self.assertTrue(hud_js.is_file())
        content = hud_js.read_text(encoding="utf-8")
        self.assertIn("renderGameShell", content)
        self.assertIn("renderGameDrawer", content)


if __name__ == "__main__":
    unittest.main()
