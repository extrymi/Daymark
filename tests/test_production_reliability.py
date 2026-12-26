"""
Production Reliability, Data Durability & Upgrade Safety Test Suite:
- Legacy v0 SQLite schema upgrade -> automatic pre-migration backup + 100% data preservation
- 24-thread concurrent write/read/snapshot stress test (zero SQLITE_BUSY locks, zero lost sets)
- Transaction atomicity & full rollback on mid-transaction failure
- Multi-tier snapshot retention pools (manual/import snapshots NEVER purge 30-day daily backups)
- Automatic daily rolling SQLite snapshot creation on workout write
- Unified effective load parity (grip kg/L/R) across logs, heatmap, period stats, XP, and edit
- Multi-day sick mode protection without opening the app
- Live HTTP /api/health DB verification + graceful WAL checkpointing
"""

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
import http.client
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest

from backend.api import DaymarkAPI
from backend.db import CURRENT_SCHEMA_VERSION, Database
from server import create_server


class TestProductionReliability(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def _call(self, api: DaymarkAPI, method: str, path: str, body=None, token=None, csrf=None):
        body_bytes = json.dumps(body).encode("utf-8") if body is not None else b""
        headers = {"user-agent": "unittest-reliability"}
        if csrf:
            headers["x-csrf-token"] = csrf
        cookies = {"daymark_session": token} if token else {}
        return api.dispatch(method, path, "", body_bytes, headers, cookies, "127.0.0.1")

    def test_legacy_v0_schema_upgrade_creates_backup_and_preserves_all_data(self):
        legacy_db = self.base / "legacy_v0.db"
        backup_dir = self.base / "backups"

        # Build an authentic Stage-1 v0 database (missing avatar_filename, location_equipment_json,
        # muted_reminder_muscles_json, ui_mode, and workout_logs.meta_json; user_version = 0)
        raw = sqlite3.connect(str(legacy_db))
        try:
            raw.executescript(
                """
                CREATE TABLE users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    display_name TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    is_admin INTEGER NOT NULL DEFAULT 0,
                    is_test_account INTEGER NOT NULL DEFAULT 0,
                    timezone TEXT NOT NULL DEFAULT 'UTC',
                    tz_offset_minutes INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE user_settings (
                    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                    appearance_json TEXT NOT NULL,
                    equipment_json TEXT NOT NULL,
                    world_palette TEXT NOT NULL DEFAULT 'cozy',
                    heatmap_palette TEXT NOT NULL DEFAULT 'emerald',
                    active_location TEXT NOT NULL DEFAULT 'room',
                    active_title TEXT NOT NULL DEFAULT 'novice',
                    active_frame TEXT NOT NULL DEFAULT 'default',
                    pinned_achievements_json TEXT NOT NULL DEFAULT '[]',
                    wall_relic_id TEXT,
                    training_view INTEGER NOT NULL DEFAULT 0,
                    sound_enabled INTEGER NOT NULL DEFAULT 1,
                    sick_mode INTEGER NOT NULL DEFAULT 0,
                    spoiler_guard INTEGER NOT NULL DEFAULT 1,
                    coins_spent INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE exercises (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    slug TEXT NOT NULL,
                    name TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'custom',
                    unit TEXT NOT NULL DEFAULT 'reps',
                    difficulty REAL NOT NULL DEFAULT 1.0,
                    load_factor REAL NOT NULL DEFAULT 1.0,
                    anim TEXT NOT NULL DEFAULT 'pushup',
                    description TEXT NOT NULL DEFAULT '',
                    muscle_weights_json TEXT NOT NULL DEFAULT '{}',
                    muscle_power_json TEXT NOT NULL DEFAULT '{}',
                    sanity_max INTEGER NOT NULL DEFAULT 500,
                    is_builtin INTEGER NOT NULL DEFAULT 0,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    is_archived INTEGER NOT NULL DEFAULT 0,
                    sort_order INTEGER NOT NULL DEFAULT 100,
                    created_at TEXT NOT NULL,
                    UNIQUE(user_id, slug)
                );
                CREATE TABLE workout_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    exercise_id INTEGER NOT NULL REFERENCES exercises(id) ON DELETE RESTRICT,
                    value REAL NOT NULL,
                    unit TEXT NOT NULL DEFAULT 'reps',
                    performed_at TEXT NOT NULL,
                    local_date TEXT NOT NULL,
                    local_hour INTEGER NOT NULL,
                    time_of_day TEXT NOT NULL,
                    rpe TEXT NOT NULL DEFAULT '',
                    note TEXT NOT NULL DEFAULT '',
                    weather_code TEXT NOT NULL DEFAULT 'clear',
                    season TEXT NOT NULL DEFAULT 'autumn',
                    location TEXT NOT NULL DEFAULT 'room',
                    was_pr INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );
                INSERT INTO users VALUES (1, 'veteran', 'Ветеран', 'pbkdf2_sha256$1$aa$bb', 1, 0, 'Europe/Moscow', 180, '2026-01-01T10:00:00+00:00');
                INSERT INTO user_settings(user_id, appearance_json, equipment_json) VALUES (1, '{}', '{}');
                INSERT INTO exercises(id, user_id, slug, name, category, unit, difficulty, load_factor, is_builtin, is_active, created_at)
                  VALUES (1, 1, 'pushups', 'Отжимания с пола', 'pushups', 'reps', 1.0, 1.0, 1, 1, '2026-01-01T10:00:00+00:00');
                INSERT INTO workout_logs(user_id, exercise_id, value, unit, performed_at, local_date, local_hour, time_of_day, note, created_at)
                  VALUES (1, 1, 42, 'reps', '2026-01-02T08:00:00+00:00', '2026-01-02', 11, 'afternoon', 'Старый важный подход', '2026-01-02T08:00:00+00:00');
                """
            )
            raw.commit()
        finally:
            raw.close()

        # Boot Database on legacy v0 DB -> must auto-snapshot BEFORE migrating and upgrade to CURRENT_SCHEMA_VERSION
        db = Database(legacy_db, backup_dir=backup_dir)
        self.assertEqual(db.get_schema_version(), CURRENT_SCHEMA_VERSION)

        pre_mig_snaps = list(backup_dir.glob(f"daymark_pre_migrate_v0_to_v{CURRENT_SCHEMA_VERSION}_*.db"))
        self.assertEqual(len(pre_mig_snaps), 1)
        chk_conn = sqlite3.connect(str(pre_mig_snaps[0]))
        try:
            self.assertEqual(chk_conn.execute("PRAGMA quick_check;").fetchone()[0], "ok")
        finally:
            chk_conn.close()

        with db.connect(readonly=True) as conn:
            log = conn.execute("SELECT value, note, meta_json FROM workout_logs WHERE user_id = 1").fetchone()
            self.assertEqual(log["value"], 42.0)
            self.assertEqual(log["note"], "Старый важный подход")
            self.assertEqual(log["meta_json"], "{}")
            st = conn.execute("SELECT ui_mode FROM user_settings WHERE user_id = 1").fetchone()
            self.assertEqual(st["ui_mode"], "game")
            # Newly added built-in grip expanders must be seeded for existing user too
            grip = conn.execute(
                "SELECT COUNT(*) FROM exercises WHERE user_id = 1 AND slug IN ('gripper_ring', 'gripper_spring')"
            ).fetchone()[0]
            self.assertEqual(grip, 2)

    def test_concurrent_24_threads_stress_writes_reads_and_snapshots(self):
        db = Database(self.base / "stress.db", backup_dir=self.base / "stress_backups")
        api = DaymarkAPI(db, pbkdf2_iterations=10_000, rate_limit_max=200, rate_limit_window=60)

        reg = self._call(
            api,
            "POST",
            "/api/auth/register",
            {"username": "stress_user", "password": "StrongPassword123!", "timezone": "UTC"},
        )
        self.assertEqual(reg.status, 201)
        token = reg.set_cookie
        csrf = reg.data["csrf_token"]

        dash0 = self._call(api, "GET", "/api/dashboard", token=token)
        pushup_id = next(e["id"] for e in dash0.data["exercises"] if e["slug"] == "pushups")

        # Verify FULL synchronous durability pragma on connections
        with db.connect(readonly=True) as conn:
            sync_mode = int(conn.execute("PRAGMA synchronous;").fetchone()[0])
            j_mode = str(conn.execute("PRAGMA journal_mode;").fetchone()[0]).lower()
            fk_mode = int(conn.execute("PRAGMA foreign_keys;").fetchone()[0])
        self.assertEqual(sync_mode, 2)  # 2 == FULL in SQLite
        self.assertEqual(j_mode, "wal")
        self.assertEqual(fk_mode, 1)

        total_writes = 60

        def worker(idx: int):
            if idx < total_writes:
                r = self._call(
                    api,
                    "POST",
                    "/api/logs",
                    {"exercise_id": pushup_id, "value": 15 + (idx % 20), "note": f"set-{idx}"},
                    token=token,
                    csrf=csrf,
                )
                if r.status != 201:
                    raise AssertionError(f"Write {idx} failed: {r.status} {r.data}")
            elif idx % 3 == 0:
                r = self._call(
                    api,
                    "PATCH",
                    "/api/settings",
                    {"ui_mode": "extended" if idx % 2 == 0 else "game"},
                    token=token,
                    csrf=csrf,
                )
                if r.status != 200:
                    raise AssertionError(f"Settings {idx} failed: {r.status} {r.data}")
            elif idx % 3 == 1:
                r = self._call(api, "GET", "/api/dashboard", token=token)
                if r.status != 200:
                    raise AssertionError(f"Dashboard {idx} failed: {r.status}")
            else:
                snap = db.create_snapshot("concurrent")
                if not snap.is_file():
                    raise AssertionError("Snapshot missing")
            return idx

        with ThreadPoolExecutor(max_workers=24) as pool:
            futures = [pool.submit(worker, i) for i in range(90)]
            for f in as_completed(futures):
                f.result()

        dash_end = self._call(api, "GET", "/api/dashboard", token=token)
        self.assertEqual(dash_end.status, 200)
        self.assertEqual(dash_end.data["heatmap"]["totals"]["total_sets"], total_writes)

        with db.connect(readonly=True) as conn:
            self.assertEqual(conn.execute("PRAGMA integrity_check;").fetchone()[0], "ok")
            self.assertEqual(conn.execute("PRAGMA foreign_key_check;").fetchall(), [])

    def test_transaction_rollback_atomicity_and_snapshot_retention_pools(self):
        backup_dir = self.base / "pool_backups"
        db = Database(self.base / "atomic.db", backup_dir=backup_dir)
        api = DaymarkAPI(db, pbkdf2_iterations=10_000)

        reg = self._call(
            api,
            "POST",
            "/api/auth/register",
            {"username": "atomic_hero", "password": "StrongPassword123!"},
        )
        token = reg.set_cookie
        csrf = reg.data["csrf_token"]
        uid = reg.data["user"]["id"]

        # Mid-transaction failure MUST roll back earlier statement in same block
        with self.assertRaises(RuntimeError):
            with db.connect() as conn:
                conn.execute("UPDATE users SET display_name = 'BROKEN_PARTIAL' WHERE id = ?", (uid,))
                raise RuntimeError("Simulated power/application fault mid-transaction")

        dash = self._call(api, "GET", "/api/dashboard", token=token)
        self.assertNotEqual(dash.data["user"]["display_name"], "BROKEN_PARTIAL")

        # Logging a workout automatically creates today's daily snapshot
        ex_id = dash.data["exercises"][0]["id"]
        lg = self._call(api, "POST", "/api/logs", {"exercise_id": ex_id, "value": 20}, token=token, csrf=csrf)
        self.assertEqual(lg.status, 201)

        # Seed 4 past daily snapshots + flood 20 manual snapshots -> daily snapshots MUST survive!
        for d_name in ("20261201", "20261202", "20261203", "20261204"):
            db.create_snapshot("daily", fixed_filename=f"daymark_daily_{d_name}.db")
        for _ in range(20):
            db.create_snapshot("manual")

        summary = db.list_snapshots_summary()
        self.assertGreaterEqual(summary["daily_count"], 5)
        manual_files = [p for p in backup_dir.glob("daymark_manual_*.db")]
        self.assertEqual(len(manual_files), 15)

    def test_grip_load_parity_and_multiday_sick_mode_streak_protection(self):
        db = Database(self.base / "parity.db", backup_dir=self.base / "parity_backups")
        api = DaymarkAPI(db, pbkdf2_iterations=10_000)

        reg = self._call(
            api,
            "POST",
            "/api/auth/register",
            {"username": "grip_hero", "password": "StrongPassword123!", "timezone": "UTC"},
        )
        token = reg.set_cookie
        csrf = reg.data["csrf_token"]

        dash0 = self._call(api, "GET", "/api/dashboard", token=token)
        spring_ex = next(e for e in dash0.data["exercises"] if e["slug"] == "gripper_spring")
        pushup_ex = next(e for e in dash0.data["exercises"] if e["slug"] == "pushups")

        # 1) Build a 5-day streak ending 4 days ago, then activate sick_mode 3 days ago
        now_utc = datetime.now(timezone.utc)
        for days_ago in (8, 7, 6, 5, 4):
            dt_iso = (now_utc - timedelta(days=days_ago)).replace(hour=12, minute=0, second=0, microsecond=0).isoformat()
            r = self._call(
                api,
                "POST",
                "/api/logs",
                {"exercise_id": pushup_ex["id"], "value": 25, "performed_at": dt_iso},
                token=token,
                csrf=csrf,
            )
            self.assertEqual(r.status, 201)

        # Simulate user having turned on sick_mode 3 days ago and NOT opening the app until today
        three_days_ago = (now_utc - timedelta(days=3)).date().isoformat()
        with db.connect() as conn:
            conn.execute("UPDATE user_settings SET sick_mode = 1 WHERE user_id = ?", (reg.data["user"]["id"],))
            conn.execute(
                "INSERT INTO daily_flags(user_id, local_date, sick_day, note) VALUES (?, ?, 1, 'Болею')",
                (reg.data["user"]["id"], three_days_ago),
            )

        dash_sick = self._call(api, "GET", "/api/dashboard", token=token)
        self.assertEqual(dash_sick.status, 200)
        # Streak of 5 days MUST still be alive!
        self.assertEqual(dash_sick.data["heatmap"]["streak"]["current"], 5)

        # 2) Log heavy 80 kg spring gripper (baseline 40 kg => 2.0x load multiplier!)
        # Note: logging a workout automatically exits sick_mode!
        g_res = self._call(
            api,
            "POST",
            "/api/logs",
            {"exercise_id": spring_ex["id"], "resistance_kg": 80, "reps_left": 20, "reps_right": 20},
            token=token,
            csrf=csrf,
        )
        self.assertEqual(g_res.status, 201)
        logged = g_res.data["log"]
        expected_load = round(40 * float(spring_ex["load_factor"]) * 2.0, 1)
        self.assertEqual(logged["value"], 40)
        self.assertEqual(logged["load"], expected_load)

        dash_after = self._call(api, "GET", "/api/dashboard", token=token)
        self.assertEqual(dash_after.data["heatmap"]["rhythm"]["today_load"], expected_load)
        self.assertEqual(dash_after.data["heatmap"]["totals"]["category_totals"]["grip"], 40)

        # Edit grip log resistance_kg and L/R reps via PATCH /api/logs/{id}
        upd = self._call(
            api,
            "PATCH",
            f"/api/logs/{logged['id']}",
            {"value": 50, "resistance_kg": 60, "reps_left": 25, "reps_right": 25},
            token=token,
            csrf=csrf,
        )
        self.assertEqual(upd.status, 200)
        self.assertAlmostEqual(upd.data["log"]["load"], round(50 * float(spring_ex["load_factor"]) * 1.5, 1))
        self.assertEqual(upd.data["log"]["meta"]["resistance_kg"], 60)
        self.assertEqual(upd.data["log"]["meta"]["reps_left"], 25)

    def test_live_http_healthcheck_and_graceful_wal_checkpoint(self):
        db_file = self.base / "live.db"
        cfg = {
            "host": "127.0.0.1",
            "port": 0,
            "data_dir": self.base,
            "db_path": db_file,
            "backup_dir": self.base / "live_backups",
            "secure_cookies": "auto",
            "trust_proxy": True,
            "session_days": 30,
            "pbkdf2_iterations": 10_000,
            "default_tz": "UTC",
        }
        srv = create_server(cfg)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            try:
                conn.request("GET", "/api/health")
                resp = conn.getresponse()
                data = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(resp.status, 200)
                self.assertEqual(data["status"], "ok")
                self.assertTrue(data["db_ok"])
                self.assertEqual(data["schema_version"], CURRENT_SCHEMA_VERSION)
            finally:
                conn.close()
        finally:
            srv.shutdown()
            srv.server_close()
            srv.daymark_api.db.checkpoint()
            t.join(timeout=5)

        # After checkpoint(TRUNCATE), WAL file should be 0 bytes or absent and main DB 100% intact
        wal_file = Path(f"{db_file}-wal")
        if wal_file.exists():
            self.assertEqual(wal_file.stat().st_size, 0)
        c = sqlite3.connect(str(db_file))
        try:
            self.assertEqual(c.execute("PRAGMA integrity_check;").fetchone()[0], "ok")
        finally:
            c.close()


if __name__ == "__main__":
    unittest.main()
