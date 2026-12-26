"""Tests for JSON backup/restore integrity and strict Admin Sandbox isolation."""

import json
import tempfile
import unittest
from pathlib import Path

from backend.api import DaymarkAPI
from backend.db import Database


class TestBackupAndSandbox(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test.db"
        self.backup_dir = Path(self.tmp.name) / "backups"
        self.db = Database(self.db_path, self.backup_dir)
        self.api = DaymarkAPI(self.db, pbkdf2_iterations=5_000, rate_limit_max=50)

        # Register main admin account
        r = self._call("POST", "/api/auth/register", {
            "username": "main_admin",
            "password": "Password123!",
            "display_name": "Основной Герой",
            "timezone": "UTC",
        })
        self.admin_id = r.data["user"]["id"]
        self.admin_tok = r.set_cookie
        self.admin_csrf = r.data["csrf_token"]

        # Register a second non-admin user
        r2 = self._call("POST", "/api/auth/register", {
            "username": "regular_user",
            "password": "Password123!",
            "display_name": "Обычный Пользователь",
            "timezone": "UTC",
        }, ip="10.0.0.2")
        self.user_tok = r2.set_cookie
        self.user_csrf = r2.data["csrf_token"]

    def tearDown(self):
        self.tmp.cleanup()

    def _call(self, method, path, body=None, token=None, csrf=None, ip="127.0.0.1", qs=""):
        body_bytes = json.dumps(body).encode("utf-8") if body is not None else b""
        headers = {"user-agent": "unittest"}
        if csrf:
            headers["x-csrf-token"] = csrf
        cookies = {"daymark_session": token} if token else {}
        return self.api.dispatch(method, path, qs, body_bytes, headers, cookies, ip)

    def test_json_backup_export_and_import_full_roundtrip(self):
        # Create a custom exercise + several workout logs on main account
        ce = self._call("POST", "/api/exercises", {
            "name": "Отжимания на кулаках",
            "unit": "reps",
            "difficulty": 1.25,
            "muscles": ["chest", "arms"],
        }, token=self.admin_tok, csrf=self.admin_csrf)
        self.assertEqual(ce.status, 201)
        custom_id = ce.data["exercise"]["id"]

        for day, val in [("2026-12-15T08:00", 20), ("2026-12-16T08:00", 24), ("2026-12-17T08:00", 28)]:
            res = self._call("POST", "/api/logs", {
                "exercise_id": custom_id,
                "value": val,
                "performed_at": day,
                "note": f"День {day}",
            }, token=self.admin_tok, csrf=self.admin_csrf)
            self.assertEqual(res.status, 201)

        dash_before = self._call("GET", "/api/dashboard", token=self.admin_tok).data
        exported = self._call("GET", "/api/backup/export", token=self.admin_tok)
        self.assertEqual(exported.status, 200)
        self.assertEqual(exported.data["format"], "daymark_backup")
        self.assertEqual(len(exported.data["workout_logs"]), 3)

        # Import that exact backup into the second account and verify 100% identical progression!
        imp = self._call("POST", "/api/backup/import", exported.data, token=self.user_tok, csrf=self.user_csrf)
        self.assertEqual(imp.status, 200)
        self.assertEqual(imp.data["imported_logs"], 3)
        # Verify automatic pre-import SQLite snapshot was created!
        snaps = list(self.backup_dir.glob("daymark_pre_import_*.db"))
        self.assertGreaterEqual(len(snaps), 1)

        dash_after = self._call("GET", "/api/dashboard", token=self.user_tok).data
        self.assertEqual(dash_after["progression"]["level"]["total_xp"], dash_before["progression"]["level"]["total_xp"])
        self.assertEqual(dash_after["progression"]["level"]["level"], dash_before["progression"]["level"]["level"])
        self.assertEqual(dash_after["progression"]["muscles"]["chest"]["score"], dash_before["progression"]["muscles"]["chest"]["score"])
        self.assertEqual(dash_after["heatmap"]["totals"]["total_sets"], 3)

    def test_corrupt_backup_rejected_without_touching_existing_data(self):
        dash0 = self._call("GET", "/api/dashboard", token=self.admin_tok).data
        push_id = next(e["id"] for e in dash0["exercises"] if e["slug"] == "pushups")
        self._call("POST", "/api/logs", {"exercise_id": push_id, "value": 25}, token=self.admin_tok, csrf=self.admin_csrf)

        bad1 = self._call("POST", "/api/backup/import", {"format": "wrong"}, token=self.admin_tok, csrf=self.admin_csrf)
        self.assertEqual(bad1.status, 400)

        bad2 = self._call("POST", "/api/backup/import", {
            "format": "daymark_backup",
            "version": 1,
            "exercises": [],
            "workout_logs": [{"exercise_slug": "pushups", "value": -50, "local_date": "2026-12-20"}],
        }, token=self.admin_tok, csrf=self.admin_csrf)
        self.assertEqual(bad2.status, 400)

        # Existing log is still completely intact!
        dash1 = self._call("GET", "/api/dashboard", token=self.admin_tok).data
        self.assertEqual(dash1["heatmap"]["totals"]["total_sets"], 1)

    def test_sandbox_strict_isolation_and_scenarios(self):
        # 1) Non-admin is blocked from all sandbox endpoints (403)
        for method, path, body in [
            ("GET", "/api/admin/sandbox/status", None),
            ("POST", "/api/admin/sandbox/create-test-account", {}),
            ("POST", "/api/admin/sandbox/reset", {"target_user_id": self.admin_id}),
        ]:
            resp = self._call(method, path, body, token=self.user_tok, csrf=self.user_csrf)
            self.assertEqual(resp.status, 403)

        # Log 1 real workout on main admin account so we can prove it is NEVER touched
        dash_main = self._call("GET", "/api/dashboard", token=self.admin_tok).data
        push_id = next(e["id"] for e in dash_main["exercises"] if e["slug"] == "pushups")
        self._call("POST", "/api/logs", {"exercise_id": push_id, "value": 21}, token=self.admin_tok, csrf=self.admin_csrf)

        # 2) Admin CANNOT reset or simulate on their OWN main account (403!)
        forbid_reset = self._call(
            "POST", "/api/admin/sandbox/reset", {"target_user_id": self.admin_id},
            token=self.admin_tok, csrf=self.admin_csrf,
        )
        self.assertEqual(forbid_reset.status, 403)

        forbid_sim = self._call(
            "POST", "/api/admin/sandbox/simulate", {"target_user_id": self.admin_id, "scenario": "50x3_2m"},
            token=self.admin_tok, csrf=self.admin_csrf,
        )
        self.assertEqual(forbid_sim.status, 403)

        # 3) Create dedicated test account and run scenarios cleanly
        created = self._call("POST", "/api/admin/sandbox/create-test-account", {}, token=self.admin_tok, csrf=self.admin_csrf)
        self.assertEqual(created.status, 201)
        test_id = created.data["test_account"]["id"]
        self.assertNotEqual(test_id, self.admin_id)
        gen_pw = created.data.get("generated_password")
        self.assertIsInstance(gen_pw, str)
        self.assertGreaterEqual(len(gen_pw), 16)

        # Scenario 50x3_2m -> test hero reaches Stage 3 chest!
        sim = self._call(
            "POST", "/api/admin/sandbox/simulate", {"target_user_id": test_id, "scenario": "50x3_2m"},
            token=self.admin_tok, csrf=self.admin_csrf,
        )
        self.assertEqual(sim.status, 200)
        self.assertGreater(sim.data["inserted_sets"], 300)

        prev = self._call("GET", "/api/admin/sandbox/preview", token=self.admin_tok)
        self.assertEqual(prev.status, 200)
        self.assertEqual(prev.data["progression"]["muscles"]["chest"]["stage"], 3)
        self.assertGreaterEqual(prev.data["progression"]["level"]["level"], 10)

        # Scenario detrain_return -> muscle memory active!
        sim_mem = self._call(
            "POST", "/api/admin/sandbox/simulate", {"target_user_id": test_id, "scenario": "detrain_return"},
            token=self.admin_tok, csrf=self.admin_csrf,
        )
        self.assertEqual(sim_mem.status, 200)

        # Reset test account -> 0 sets on test account
        rst = self._call(
            "POST", "/api/admin/sandbox/reset", {"target_user_id": test_id},
            token=self.admin_tok, csrf=self.admin_csrf,
        )
        self.assertEqual(rst.status, 200)
        prev_after = self._call("GET", "/api/admin/sandbox/preview", token=self.admin_tok)
        self.assertEqual(prev_after.data["heatmap_summary"]["totals"]["total_sets"], 0)

        # Admin CANNOT delete their own real account via sandbox delete (403)
        forbid_del = self._call(
            "POST", "/api/admin/sandbox/delete", {"target_user_id": self.admin_id},
            token=self.admin_tok, csrf=self.admin_csrf,
        )
        self.assertEqual(forbid_del.status, 403)

        # Admin CAN delete the sandbox test account cleanly
        del_res = self._call(
            "POST", "/api/admin/sandbox/delete", {"target_user_id": test_id},
            token=self.admin_tok, csrf=self.admin_csrf,
        )
        self.assertEqual(del_res.status, 200)
        st_after = self._call("GET", "/api/admin/sandbox/status", token=self.admin_tok)
        self.assertIsNone(st_after.data["test_account"])

        # 4) Main admin account still has its exact 1 untouched workout log!
        dash_main_after = self._call("GET", "/api/dashboard", token=self.admin_tok).data
        self.assertEqual(dash_main_after["heatmap"]["totals"]["total_sets"], 1)


if __name__ == "__main__":
    unittest.main()
