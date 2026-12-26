"""
JSON Character Backup / Restore + Strictly Isolated Admin Sandbox / Test Account.

Safety guarantees:
- Pre-import automatic SQLite snapshot before overwriting a user's data.
- Strict schema validation on JSON import (rejects corrupt / malicious payloads).
- Sandbox reset & workout simulation ONLY operate on accounts with `is_test_account = 1`!
  Attempting to reset or simulate on a real user account raises SandboxError(403).
"""

import json
import os
import re
import secrets
from datetime import datetime, timedelta, timezone

from backend.auth import AuthService
from backend.catalog import (
    DEFAULT_APPEARANCE,
    DEFAULT_EQUIPMENT,
    DEFAULT_LOCATION_EQUIPMENT,
    HEATMAP_PALETTES,
    MUSCLE_GROUPS,
)
from backend.db import Database, utc_now_iso
from backend.heatmap import parse_performed_at, resolve_user_tz
from backend.workouts import WorkoutService


class BackupError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


class SandboxError(Exception):
    def __init__(self, message: str, status: int = 403):
        super().__init__(message)
        self.message = message
        self.status = status


class BackupService:
    FORMAT_VERSION = 1

    def __init__(self, db: Database):
        self.db = db
        self.workouts = WorkoutService(db)

    def export_user_json(self, user_id: int) -> dict:
        with self.db.connect() as conn:
            u = conn.execute(
                "SELECT username, display_name, timezone, tz_offset_minutes, created_at "
                "FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if not u:
                raise BackupError("Пользователь не найден.", 404)

            s = conn.execute("SELECT * FROM user_settings WHERE user_id = ?", (user_id,)).fetchone()
            ex_rows = conn.execute(
                "SELECT * FROM exercises WHERE user_id = ? ORDER BY sort_order ASC, id ASC",
                (user_id,),
            ).fetchall()
            log_rows = conn.execute(
                """
                SELECT wl.*, e.slug AS exercise_slug
                FROM workout_logs wl
                JOIN exercises e ON e.id = wl.exercise_id
                WHERE wl.user_id = ?
                ORDER BY wl.performed_at ASC, wl.id ASC
                """,
                (user_id,),
            ).fetchall()
            flags = conn.execute(
                "SELECT local_date, sick_day, note FROM daily_flags WHERE user_id = ? ORDER BY local_date ASC",
                (user_id,),
            ).fetchall()
            achs = conn.execute(
                "SELECT achievement_id, unlocked_at FROM user_achievements WHERE user_id = ?",
                (user_id,),
            ).fetchall()
            shop = conn.execute(
                "SELECT item_id, purchased_at, equipped FROM user_shop_items WHERE user_id = ?",
                (user_id,),
            ).fetchall()
            quests = conn.execute(
                "SELECT week_key, quest_id, completed_at FROM weekly_quests WHERE user_id = ?",
                (user_id,),
            ).fetchall()

        return {
            "format": "daymark_backup",
            "version": self.FORMAT_VERSION,
            "exported_at": utc_now_iso(),
            "profile": {
                "username": u["username"],
                "display_name": u["display_name"],
                "timezone": u["timezone"],
                "tz_offset_minutes": int(u["tz_offset_minutes"]),
                "created_at": u["created_at"],
            },
            "settings": {
                "appearance": json.loads(s["appearance_json"]) if s else {},
                "equipment": json.loads(s["equipment_json"]) if s else {},
                "world_palette": s["world_palette"] if s else "cozy",
                "heatmap_palette": s["heatmap_palette"] if s else "emerald",
                "active_location": s["active_location"] if s else "room",
                "active_title": s["active_title"] if s else "novice",
                "active_frame": s["active_frame"] if s else "default",
                "pinned_achievements": json.loads(s["pinned_achievements_json"]) if s else [],
                "wall_relic_id": s["wall_relic_id"] if s else None,
                "training_view": bool(s["training_view"]) if s else False,
                "sound_enabled": bool(s["sound_enabled"]) if s else True,
                "sick_mode": bool(s["sick_mode"]) if s else False,
                "spoiler_guard": bool(s["spoiler_guard"]) if s else True,
                "coins_spent": int(s["coins_spent"]) if s else 0,
                "location_equipment": json.loads(s["location_equipment_json"] or "{}") if (s and "location_equipment_json" in s.keys() and s["location_equipment_json"]) else {},
                "muted_reminder_muscles": json.loads(s["muted_reminder_muscles_json"] or "[]") if (s and "muted_reminder_muscles_json" in s.keys()) else [],
                "ui_mode": s["ui_mode"] if (s and "ui_mode" in s.keys() and s["ui_mode"] in ("game", "extended")) else "game",
            },
            "exercises": [
                {
                    "slug": r["slug"],
                    "name": r["name"],
                    "category": r["category"],
                    "unit": r["unit"],
                    "difficulty": float(r["difficulty"]),
                    "load_factor": float(r["load_factor"]),
                    "anim": r["anim"],
                    "description": r["description"],
                    "muscle_weights": json.loads(r["muscle_weights_json"] or "{}"),
                    "muscle_power": json.loads(r["muscle_power_json"] or "{}"),
                    "sanity_max": int(r["sanity_max"]),
                    "is_builtin": bool(r["is_builtin"]),
                    "is_active": bool(r["is_active"]),
                    "is_archived": bool(r["is_archived"]),
                    "sort_order": int(r["sort_order"]),
                }
                for r in ex_rows
            ],
            "workout_logs": [
                {
                    "exercise_slug": r["exercise_slug"],
                    "value": float(r["value"]),
                    "unit": r["unit"],
                    "performed_at": r["performed_at"],
                    "local_date": r["local_date"],
                    "local_hour": int(r["local_hour"]),
                    "time_of_day": r["time_of_day"],
                    "rpe": r["rpe"],
                    "note": r["note"],
                    "weather_code": r["weather_code"],
                    "season": r["season"],
                    "location": r["location"],
                    "meta": json.loads(r["meta_json"] or "{}") if "meta_json" in r.keys() else {},
                }
                for r in log_rows
            ],
            "daily_flags": [dict(f) for f in flags],
            "achievements": [dict(a) for a in achs],
            "shop_items": [dict(sh) for sh in shop],
            "weekly_quests": [dict(q) for q in quests],
        }

    def import_user_json(self, user_id: int, data: dict) -> dict:
        if not isinstance(data, dict) or data.get("format") != "daymark_backup":
            raise BackupError("Неверный формат файла бэкапа Daymark.")
        if int(data.get("version", 0)) != self.FORMAT_VERSION:
            raise BackupError("Неподдерживаемая версия файла бэкапа.")

        exercises = data.get("exercises")
        logs = data.get("workout_logs")
        if not isinstance(exercises, list) or not isinstance(logs, list):
            raise BackupError("Повреждённый бэкап: отсутствуют упражнения или записи тренировок.")
        if len(exercises) > 500 or len(logs) > 200_000:
            raise BackupError("Слишком большой объём данных в бэкапе.")

        # Validate logs upfront before touching DB
        for lg in logs:
            if not isinstance(lg, dict) or not lg.get("exercise_slug"):
                raise BackupError("Повреждённая запись тренировки в бэкапе.")
            val = float(lg.get("value", 0))
            if val <= 0 or val > 100_000:
                raise BackupError("Некорректное числовое значение в записи бэкапа.")
            if not isinstance(lg.get("local_date"), str) or len(lg["local_date"]) != 10:
                raise BackupError("Некорректная дата в записи бэкапа.")

        # Safety net: create online SQLite snapshot before modifying anything
        snap = self.db.create_snapshot("pre_import")
        now = utc_now_iso()

        with self.db.connect() as conn:
            prof = data.get("profile") or {}
            if isinstance(prof.get("display_name"), str) and prof["display_name"].strip():
                conn.execute(
                    "UPDATE users SET display_name = ? WHERE id = ?",
                    (prof["display_name"].strip()[:40], user_id),
                )
            if isinstance(prof.get("timezone"), str) and prof["timezone"].strip():
                conn.execute(
                    "UPDATE users SET timezone = ?, tz_offset_minutes = ? WHERE id = ?",
                    (prof["timezone"].strip()[:64], int(prof.get("tz_offset_minutes", 0)), user_id),
                )

            # Clear existing user workout state cleanly
            conn.execute("DELETE FROM workout_logs WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM daily_flags WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM user_achievements WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM user_shop_items WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM weekly_quests WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM exercises WHERE user_id = ?", (user_id,))

            # Restore exercises
            slug_to_id: dict[str, int] = {}
            for idx, ex in enumerate(exercises):
                slug = str(ex.get("slug", "")).strip()[:64]
                name = str(ex.get("name", "")).strip()[:64]
                if not slug or not name:
                    continue
                unit = ex.get("unit") if ex.get("unit") in ("reps", "seconds") else "reps"
                diff = max(0.05, min(10.0, float(ex.get("difficulty", 1.0))))
                lf = max(0.05, min(10.0, float(ex.get("load_factor", diff))))
                cur = conn.execute(
                    """
                    INSERT INTO exercises (
                        user_id, slug, name, category, unit, difficulty, load_factor,
                        anim, description, muscle_weights_json, muscle_power_json,
                        sanity_max, is_builtin, is_active, is_archived, sort_order, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        user_id,
                        slug,
                        name,
                        str(ex.get("category", "custom"))[:32],
                        unit,
                        diff,
                        lf,
                        str(ex.get("anim", "pushup"))[:24],
                        str(ex.get("description", ""))[:240],
                        json.dumps(ex.get("muscle_weights") or {}),
                        json.dumps(ex.get("muscle_power") or {}),
                        int(ex.get("sanity_max", 500)),
                        1 if ex.get("is_builtin") else 0,
                        1 if ex.get("is_active", True) else 0,
                        1 if ex.get("is_archived") else 0,
                        int(ex.get("sort_order", idx + 1)),
                        now,
                    ),
                )
                slug_to_id[slug] = int(cur.lastrowid)

            # Ensure built-in defaults exist if backup omitted any
            self.db.seed_user_defaults(conn, user_id)
            for row in conn.execute("SELECT id, slug FROM exercises WHERE user_id = ?", (user_id,)).fetchall():
                slug_to_id.setdefault(row["slug"], int(row["id"]))

            # Restore logs
            imported_logs = 0
            touched_ex_ids: set[int] = set()
            for lg in logs:
                ex_id = slug_to_id.get(lg["exercise_slug"])
                if not ex_id:
                    continue
                conn.execute(
                    """
                    INSERT INTO workout_logs (
                        user_id, exercise_id, value, unit, performed_at, local_date,
                        local_hour, time_of_day, rpe, note, weather_code, season,
                        location, was_pr, meta_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                    """,
                    (
                        user_id,
                        ex_id,
                        float(lg["value"]),
                        lg.get("unit") if lg.get("unit") in ("reps", "seconds") else "reps",
                        str(lg.get("performed_at", now)),
                        str(lg["local_date"]),
                        max(0, min(23, int(lg.get("local_hour", 12)))),
                        str(lg.get("time_of_day", "afternoon"))[:16],
                        str(lg.get("rpe", ""))[:16],
                        str(lg.get("note", ""))[:280],
                        str(lg.get("weather_code", "clear"))[:24],
                        str(lg.get("season", "autumn"))[:16],
                        str(lg.get("location", "room"))[:24],
                        json.dumps(lg.get("meta") if isinstance(lg.get("meta"), dict) else {}),
                        now,
                    ),
                )
                imported_logs += 1
                touched_ex_ids.add(ex_id)

            for ex_id in touched_ex_ids:
                self.workouts._recompute_exercise_prs(conn, user_id, ex_id)

            # Restore settings (strictly sanitized against valid enums & hex colors)
            st = data.get("settings") or {}
            if isinstance(st, dict):
                hex_re = re.compile(r"^#[0-9a-fA-F]{6}$")
                clean_app = dict(DEFAULT_APPEARANCE)
                raw_app = st.get("appearance")
                if isinstance(raw_app, dict):
                    for k in ("skin", "hair_color", "shirt_color", "pants_color"):
                        if isinstance(raw_app.get(k), str) and hex_re.match(raw_app[k]):
                            clean_app[k] = raw_app[k].lower()
                    if raw_app.get("hair_style") in ("short", "medium", "buzz"):
                        clean_app["hair_style"] = raw_app["hair_style"]

                clean_eq = dict(DEFAULT_EQUIPMENT)
                raw_eq = st.get("equipment")
                if isinstance(raw_eq, dict):
                    for slot_k in ("weapon", "head", "cloak", "accessory"):
                        if slot_k in raw_eq and (raw_eq[slot_k] is None or isinstance(raw_eq[slot_k], str)):
                            clean_eq[slot_k] = raw_eq[slot_k][:64] if isinstance(raw_eq[slot_k], str) else None

                wp = str(st.get("world_palette", "cozy"))
                if wp not in ("cozy", "dark_fantasy", "nostalgia"):
                    wp = "cozy"
                hp = str(st.get("heatmap_palette", "emerald"))
                if hp not in HEATMAP_PALETTES:
                    hp = "emerald"
                loc = str(st.get("active_location", "room"))
                if loc not in ("room", "yard", "hill"):
                    loc = "room"

                raw_le = st.get("location_equipment")
                clean_le = {k: dict(v) for k, v in DEFAULT_LOCATION_EQUIPMENT.items()}
                if isinstance(raw_le, dict):
                    for lk, lv in raw_le.items():
                        if lk in clean_le and isinstance(lv, dict):
                            for pk in ("bench", "pullup_bar", "dip_bars"):
                                if pk in lv:
                                    clean_le[lk][pk] = bool(lv[pk])

                valid_m = {m["id"] for m in MUSCLE_GROUPS}
                raw_muted = st.get("muted_reminder_muscles")
                clean_muted = sorted({str(x) for x in (raw_muted or []) if str(x) in valid_m}) if isinstance(raw_muted, list) else []

                raw_pinned = st.get("pinned_achievements")
                clean_pinned = [str(x)[:64] for x in (raw_pinned or []) if isinstance(x, str)][:3] if isinstance(raw_pinned, list) else []

                wall_relic = st.get("wall_relic_id")
                clean_relic = str(wall_relic)[:64] if isinstance(wall_relic, str) and wall_relic else None

                conn.execute(
                    """
                    UPDATE user_settings
                    SET appearance_json = ?, equipment_json = ?, world_palette = ?,
                        heatmap_palette = ?, active_location = ?, active_title = ?,
                        active_frame = ?, pinned_achievements_json = ?, wall_relic_id = ?,
                        training_view = ?, sound_enabled = ?, sick_mode = ?,
                        spoiler_guard = ?, coins_spent = ?,
                        location_equipment_json = ?, muted_reminder_muscles_json = ?,
                        ui_mode = ?
                    WHERE user_id = ?
                    """,
                    (
                        json.dumps(clean_app),
                        json.dumps(clean_eq),
                        wp,
                        hp,
                        loc,
                        str(st.get("active_title", "novice"))[:32],
                        str(st.get("active_frame", "default"))[:32],
                        json.dumps(clean_pinned),
                        clean_relic,
                        1 if st.get("training_view") else 0,
                        1 if st.get("sound_enabled", True) else 0,
                        1 if st.get("sick_mode") else 0,
                        1 if st.get("spoiler_guard", True) else 0,
                        max(0, int(st.get("coins_spent", 0))),
                        json.dumps(clean_le),
                        json.dumps(clean_muted),
                        st.get("ui_mode") if st.get("ui_mode") in ("game", "extended") else "game",
                        user_id,
                    ),
                )

            # Restore daily flags, achievements, shop items
            for fl in data.get("daily_flags") or []:
                if isinstance(fl, dict) and fl.get("local_date"):
                    conn.execute(
                        "INSERT OR REPLACE INTO daily_flags(user_id, local_date, sick_day, note) VALUES (?, ?, ?, ?)",
                        (user_id, str(fl["local_date"])[:10], 1 if fl.get("sick_day") else 0, str(fl.get("note", ""))[:200]),
                    )
            for ac in data.get("achievements") or []:
                if isinstance(ac, dict) and ac.get("achievement_id"):
                    conn.execute(
                        "INSERT OR IGNORE INTO user_achievements(user_id, achievement_id, unlocked_at) VALUES (?, ?, ?)",
                        (user_id, str(ac["achievement_id"])[:64], str(ac.get("unlocked_at", now))),
                    )
            for sh in data.get("shop_items") or []:
                if isinstance(sh, dict) and sh.get("item_id"):
                    conn.execute(
                        "INSERT OR IGNORE INTO user_shop_items(user_id, item_id, purchased_at, equipped) VALUES (?, ?, ?, ?)",
                        (user_id, str(sh["item_id"])[:64], str(sh.get("purchased_at", now)), 1 if sh.get("equipped", True) else 0),
                    )
            for wq in data.get("weekly_quests") or []:
                if isinstance(wq, dict) and wq.get("week_key") and wq.get("quest_id"):
                    conn.execute(
                        "INSERT OR IGNORE INTO weekly_quests(user_id, week_key, quest_id, completed_at) VALUES (?, ?, ?, ?)",
                        (user_id, str(wq["week_key"])[:16], str(wq["quest_id"])[:64], wq.get("completed_at")),
                    )

        return {
            "imported_exercises": len(slug_to_id),
            "imported_logs": imported_logs,
            "snapshot_file": snap.name,
        }


class SandboxService:
    """Dedicated Test Account / Sandbox — strictly isolated from real user accounts."""

    SCENARIOS = {
        "20x3_2m": "Поддержание: 20 отжиманий + 14 со стулом + 15 приседаний × 3/день (60 дней)",
        "50x3_2m": "Сильный боец: 50 отжиманий × 3/день + приседания 60 (60 дней → Стадия 3!)",
        "detrain_return": "Мышечная память: 60 дней 50×3 → 75 дней простоя → 10 дней возвращения",
        "all_muscles_demo": "Разносторонний герой: отжимания, турник, брусья, приседания, планка 5 мин (70 дней)",
    }

    def __init__(self, db: Database, auth: AuthService):
        self.db = db
        self.auth = auth
        self.workouts = WorkoutService(db)

    def ensure_test_account(
        self,
        tz_name: str = "UTC",
        tz_offset_minutes: int = 0,
        password: str | None = None,
    ) -> tuple[dict, str | None]:
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT id, username, display_name, is_test_account, timezone, tz_offset_minutes "
                "FROM users WHERE is_test_account = 1 ORDER BY id ASC LIMIT 1"
            ).fetchone()
            if row:
                return dict(row), None

        chosen_pw = password or os.environ.get("DAYMARK_SANDBOX_PASSWORD") or secrets.token_urlsafe(14)
        res = self.auth.register(
            username="sandbox_hero",
            password=chosen_pw,
            display_name="Тех-герой (Песочница)",
            tz_name=tz_name,
            tz_offset_minutes=tz_offset_minutes,
            is_test_account=True,
            bypass_invite=True,
        )
        return res["user"], chosen_pw

    def delete_test_account(self, target_user_id: int) -> dict:
        user = self._assert_is_test_account(target_user_id)
        with self.db.connect() as conn:
            conn.execute("DELETE FROM users WHERE id = ? AND is_test_account = 1", (target_user_id,))
        return {"ok": True, "deleted_username": user["username"]}

    def _assert_is_test_account(self, user_id: int) -> dict:
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT id, username, display_name, is_test_account, timezone, tz_offset_minutes "
                "FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if not row:
                raise SandboxError("Аккаунт не найден.", 404)
            if not bool(row["is_test_account"]):
                raise SandboxError(
                    "Операции песочницы запрещены на основном аккаунте! Используйте тех-аккаунт.",
                    403,
                )
            return dict(row)

    def reset_test_account(self, target_user_id: int) -> dict:
        user = self._assert_is_test_account(target_user_id)
        with self.db.connect() as conn:
            conn.execute("DELETE FROM workout_logs WHERE user_id = ?", (target_user_id,))
            conn.execute("DELETE FROM daily_flags WHERE user_id = ?", (target_user_id,))
            conn.execute("DELETE FROM user_achievements WHERE user_id = ?", (target_user_id,))
            conn.execute("DELETE FROM user_shop_items WHERE user_id = ?", (target_user_id,))
            conn.execute("DELETE FROM weekly_quests WHERE user_id = ?", (target_user_id,))
            conn.execute("DELETE FROM exercises WHERE user_id = ?", (target_user_id,))
            conn.execute("DELETE FROM user_settings WHERE user_id = ?", (target_user_id,))
            self.db.seed_user_defaults(conn, target_user_id)
        return {"ok": True, "username": user["username"]}

    def simulate_scenario(
        self,
        target_user_id: int,
        scenario: str,
        now_utc: datetime | None = None,
    ) -> dict:
        if scenario not in self.SCENARIOS:
            raise SandboxError("Неизвестный сценарий песочницы.", 400)
        user = self._assert_is_test_account(target_user_id)
        self.reset_test_account(target_user_id)

        user_tz = resolve_user_tz(user["timezone"], user["tz_offset_minutes"])
        today = (now_utc or datetime.now(timezone.utc)).astimezone(user_tz).date()

        exercises = {e["slug"]: e for e in self.workouts.list_exercises(target_user_id)}
        now_iso = utc_now_iso()
        inserted = 0

        def add_day_sets(conn, day_obj, entries: list[tuple[str, float, int]]):
            nonlocal inserted
            for slug, val, hour in entries:
                ex = exercises.get(slug)
                if not ex:
                    continue
                local_iso = f"{day_obj.isoformat()}T{hour:02d}:15"
                p_utc, l_date, l_hour, tod = parse_performed_at(local_iso, user["timezone"], user["tz_offset_minutes"])
                conn.execute(
                    """
                    INSERT INTO workout_logs (
                        user_id, exercise_id, value, unit, performed_at, local_date,
                        local_hour, time_of_day, rpe, note, weather_code, season,
                        location, was_pr, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'normal', '', 'clear', 'autumn', 'room', 0, ?)
                    """,
                    (target_user_id, ex["id"], val, ex["unit"], p_utc, l_date, l_hour, tod, now_iso),
                )
                inserted += 1

        with self.db.connect() as conn:
            if scenario == "20x3_2m":
                for offset in range(59, -1, -1):
                    d = today - timedelta(days=offset)
                    add_day_sets(conn, d, [
                        ("pushups", 20, 7), ("decline_pushups", 14, 7), ("squats", 15, 7),
                        ("pushups", 20, 13), ("decline_pushups", 14, 13), ("squats", 15, 13),
                        ("pushups", 20, 20), ("decline_pushups", 14, 20), ("squats", 15, 20),
                    ])
            elif scenario == "50x3_2m":
                for offset in range(59, -1, -1):
                    d = today - timedelta(days=offset)
                    add_day_sets(conn, d, [
                        ("pushups", 50, 7), ("squats", 60, 7),
                        ("pushups", 50, 13), ("squats", 60, 13),
                        ("pushups", 50, 20), ("squats", 60, 20),
                    ])
            elif scenario == "detrain_return":
                # 60 days strong -> 75 days off -> 10 days returning
                for offset in range(144, 84, -1):
                    d = today - timedelta(days=offset)
                    add_day_sets(conn, d, [("pushups", 52, 8), ("pushups", 52, 13), ("pushups", 52, 20)])
                for offset in range(9, -1, -1):
                    d = today - timedelta(days=offset)
                    add_day_sets(conn, d, [("pushups", 46, 8), ("pushups", 46, 13), ("pushups", 46, 20)])
            elif scenario == "all_muscles_demo":
                for offset in range(69, -1, -1):
                    d = today - timedelta(days=offset)
                    add_day_sets(conn, d, [
                        ("pushups", 36, 7), ("decline_pushups", 24, 13),
                        ("squats", 55, 8), ("pullups", 12, 19),
                        ("plank", 300, 20), ("dips", 18, 19),
                    ])
                for slug in ("pullups", "plank", "dips"):
                    conn.execute("UPDATE exercises SET is_active = 1 WHERE id = ?", (exercises[slug]["id"],))

            # Recompute PRs cleanly
            for ex in exercises.values():
                self.workouts._recompute_exercise_prs(conn, target_user_id, ex["id"])

        return {"ok": True, "scenario": scenario, "inserted_sets": inserted, "username": user["username"]}
