"""
REST API Router for Daymark (Stage 1 foundation).
Handles authentication, CSRF verification, rate-limiting, exercises,
workout logs, adaptive heatmap, user settings, and admin invite controls.
"""

import base64
import binascii
import json
import re
import secrets
from urllib.parse import parse_qs

from backend.achievements import GamificationService, ShopError
from backend.auth import AuthError, AuthService
from backend.backup import BackupError, BackupService, SandboxError, SandboxService
from backend.catalog import (
    DEFAULT_LOCATION_EQUIPMENT,
    HEATMAP_PALETTES,
    MUSCLE_GROUPS,
    STAGE_SUBRANKS,
)
from backend.db import Database
from backend.heatmap import compute_heatmap_and_summary
from backend.progression import MUSCLE_SPECS, compute_progression
from backend.security import RateLimiter, constant_time_equals
from backend.stats import compute_exercise_series, compute_period_comparisons
from backend.workouts import WorkoutError, WorkoutService

MAX_AVATAR_BYTES = 2 * 1024 * 1024  # 2 MB raw image limit
AVATAR_FILENAME_RE = re.compile(r"^u(\d+)_[0-9a-f]{16}\.(png|jpg|webp)$")
AVATAR_CONTENT_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
}


class APIResponse:
    def __init__(
        self,
        data: dict | list,
        status: int = 200,
        set_cookie: str | None = None,
        clear_cookie: bool = False,
        extra_headers: dict | None = None,
        raw_bytes: bytes | None = None,
        content_type: str | None = None,
    ):
        self.data = data
        self.status = status
        self.set_cookie = set_cookie
        self.clear_cookie = clear_cookie
        self.extra_headers = extra_headers or {}
        self.raw_bytes = raw_bytes
        self.content_type = content_type


class DaymarkAPI:
    def __init__(
        self,
        db: Database,
        pbkdf2_iterations: int = 600_000,
        session_days: int = 30,
        rate_limit_max: int = 12,
        rate_limit_window: int = 300,
    ):
        self.db = db
        self.auth = AuthService(db, pbkdf2_iterations=pbkdf2_iterations, session_days=session_days)
        self.workouts = WorkoutService(db)
        self.backup = BackupService(db)
        self.sandbox = SandboxService(db, self.auth)
        self.gamification = GamificationService(db)
        self.auth_limiter = RateLimiter(max_attempts=rate_limit_max, window_seconds=rate_limit_window)

    def dispatch(
        self,
        method: str,
        path: str,
        query_string: str,
        body_bytes: bytes,
        headers: dict,
        cookies: dict,
        client_ip: str,
    ) -> APIResponse:
        query = {k: v[0] for k, v in parse_qs(query_string).items()}
        raw_token = cookies.get("daymark_session")
        auth_ctx = self.auth.authenticate_token(raw_token)

        # Public endpoints (no auth required)
        if method == "GET" and path == "/api/health":
            hc = self.db.health_check()
            return APIResponse({"status": "ok", "app": "daymark", "stage": 4, **hc})

        if method == "GET" and path == "/api/auth/status":
            return APIResponse(
                {
                    "authenticated": auth_ctx is not None,
                    "has_users": self.auth.user_count() > 0,
                    "registration_mode": self.auth.get_registration_mode(),
                    "user": auth_ctx["user"] if auth_ctx else None,
                    "csrf_token": auth_ctx["csrf_token"] if auth_ctx else None,
                }
            )

        # Parse JSON body for write methods (allow larger payloads for JSON backup imports & avatars)
        payload = {}
        if method in ("POST", "PUT", "PATCH"):
            if path == "/api/backup/import":
                max_body = 5 * 1024 * 1024
            elif path == "/api/avatar":
                max_body = int(3.2 * 1024 * 1024)
            else:
                max_body = 512 * 1024
            if len(body_bytes) > max_body:
                return APIResponse({"error": "Слишком большой запрос."}, 413)
            if body_bytes:
                try:
                    payload = json.loads(body_bytes.decode("utf-8"))
                    if not isinstance(payload, dict):
                        return APIResponse({"error": "Ожидался JSON-объект."}, 400)
                except (UnicodeDecodeError, json.JSONDecodeError):
                    return APIResponse({"error": "Некорректный JSON."}, 400)

        try:
            # Auth endpoints (rate limited)
            if method == "POST" and path == "/api/auth/register":
                allowed, retry = self.auth_limiter.check_and_record(f"reg:{client_ip}")
                if not allowed:
                    return APIResponse(
                        {"error": f"Слишком много попыток регистрации. Подождите {retry} сек."},
                        429,
                        extra_headers={"Retry-After": str(retry)},
                    )
                res = self.auth.register(
                    username=payload.get("username", ""),
                    password=payload.get("password", ""),
                    display_name=payload.get("display_name", ""),
                    invite_code=payload.get("invite_code", ""),
                    tz_name=payload.get("timezone", "UTC"),
                    tz_offset_minutes=payload.get("tz_offset_minutes", 0),
                    user_agent=headers.get("user-agent", ""),
                )
                return APIResponse(
                    {"user": res["user"], "csrf_token": res["session"]["csrf_token"]},
                    201,
                    set_cookie=res["session"]["raw_token"],
                )

            if method == "POST" and path == "/api/auth/login":
                uname_key = str(payload.get("username", "")).strip().lower()[:32]
                allowed_ip, retry_ip = self.auth_limiter.check_and_record(f"login_ip:{client_ip}")
                allowed_user, retry_u = self.auth_limiter.check_and_record(f"login_u:{uname_key}")
                if not allowed_ip or not allowed_user:
                    retry = max(retry_ip, retry_u)
                    return APIResponse(
                        {"error": f"Слишком много попыток входа. Подождите {retry} сек."},
                        429,
                        extra_headers={"Retry-After": str(retry)},
                    )
                res = self.auth.login(
                    username=payload.get("username", ""),
                    password=payload.get("password", ""),
                    user_agent=headers.get("user-agent", ""),
                )
                # Reset per-user limiter on successful login
                self.auth_limiter.reset(f"login_u:{uname_key}")
                return APIResponse(
                    {"user": res["user"], "csrf_token": res["session"]["csrf_token"]},
                    200,
                    set_cookie=res["session"]["raw_token"],
                )

            # Everything below requires an authenticated session
            if not auth_ctx:
                return APIResponse({"error": "Требуется авторизация."}, 401)

            # Strict CSRF enforcement on all state-changing authenticated requests
            if method in ("POST", "PUT", "PATCH", "DELETE"):
                sent_csrf = headers.get("x-csrf-token", "")
                if not constant_time_equals(sent_csrf, auth_ctx["csrf_token"]):
                    return APIResponse({"error": "Ошибка CSRF-токена. Обновите страницу."}, 403)

            user = auth_ctx["user"]
            user_id = user["id"]

            if method == "POST" and path == "/api/auth/logout":
                self.auth.logout(raw_token)
                return APIResponse({"ok": True}, 200, clear_cookie=True)

            if method == "POST" and path == "/api/auth/logout-all":
                count = self.auth.revoke_all_sessions(user_id)
                return APIResponse({"ok": True, "revoked_sessions": count}, 200, clear_cookie=True)

            if method == "POST" and path == "/api/auth/change-password":
                new_sess = self.auth.change_password(
                    user_id,
                    payload.get("current_password", ""),
                    payload.get("new_password", ""),
                    user_agent=headers.get("user-agent", ""),
                )
                return APIResponse(
                    {"ok": True, "csrf_token": new_sess["csrf_token"]},
                    200,
                    set_cookie=new_sess["raw_token"],
                )

            # Dashboard & Adaptive Heatmap + Stage 3 Gamification
            if method == "GET" and path == "/api/dashboard":
                mode = query.get("heatmap_mode", "auto")
                year_param = query.get("year")
                req_year = int(year_param) if (year_param and year_param.isdigit()) else None
                logs, heatmap, progression, gamification = self._evaluate_user_state(
                    user, heatmap_mode=mode, req_year=req_year
                )
                comparisons = compute_period_comparisons(
                    logs=logs,
                    tz_name=user["timezone"],
                    tz_offset_minutes=user["tz_offset_minutes"],
                )
                exercises = self.workouts.list_exercises(user_id)
                today_logs = self.workouts.list_logs(user_id, local_date=heatmap["today"], limit=50)
                recent_logs = self.workouts.list_logs(user_id, limit=25)
                settings = self._get_user_settings(user_id)
                return APIResponse(
                    {
                        "user": user,
                        "settings": settings,
                        "backups": self.db.list_snapshots_summary(),
                        "heatmap": heatmap,
                        "progression": progression,
                        "gamification": gamification,
                        "comparisons": comparisons,
                        "exercises": exercises,
                        "today_logs": today_logs,
                        "recent_logs": recent_logs,
                        "catalog": {
                            "muscles": MUSCLE_GROUPS,
                            "subranks": STAGE_SUBRANKS,
                            "muscle_specs": MUSCLE_SPECS,
                            "heatmap_palettes": HEATMAP_PALETTES,
                        },
                    }
                )

            # Exercise progression time-series for charts
            if method == "GET" and path == "/api/stats/exercise":
                ex_id_str = query.get("exercise_id", "")
                if not ex_id_str.isdigit():
                    return APIResponse({"error": "Укажите корректный exercise_id."}, 400)
                days_str = query.get("days", "90")
                days = int(days_str) if days_str.lstrip("-").isdigit() else 90
                logs = self.workouts.get_all_logs_for_engine(user_id)
                series = compute_exercise_series(
                    logs=logs,
                    exercise_id=int(ex_id_str),
                    range_days=days,
                    tz_name=user["timezone"],
                    tz_offset_minutes=user["tz_offset_minutes"],
                )
                return APIResponse(series)

            # JSON Backup Export / Import
            if method == "GET" and path == "/api/backup/export":
                return APIResponse(self.backup.export_user_json(user_id))

            if method == "POST" and path == "/api/backup/import":
                result = self.backup.import_user_json(user_id, payload)
                return APIResponse({"ok": True, **result})

            # Exercises
            if method == "GET" and path == "/api/exercises":
                include_arch = query.get("archived") == "1"
                return APIResponse({"exercises": self.workouts.list_exercises(user_id, include_archived=include_arch)})

            if method == "POST" and path == "/api/exercises":
                ex = self.workouts.create_exercise(user_id, payload)
                _, _, _, gam = self._evaluate_user_state(user)
                return APIResponse({"exercise": ex, "newly_unlocked": gam["newly_unlocked"]}, 201)

            m = re.fullmatch(r"/api/exercises/(\d+)", path)
            if m and method == "PATCH":
                ex = self.workouts.update_exercise(user_id, int(m.group(1)), payload)
                return APIResponse({"exercise": ex})

            # Workout Logs
            if method == "GET" and path == "/api/logs":
                local_date = query.get("date")
                limit = int(query.get("limit", "100")) if query.get("limit", "100").isdigit() else 100
                return APIResponse({"logs": self.workouts.list_logs(user_id, local_date=local_date, limit=limit)})

            if method == "POST" and path == "/api/logs":
                created = self.workouts.create_log(user, payload)
                # Returning to training automatically clears active sick_mode toggle
                with self.db.connect() as conn:
                    conn.execute("UPDATE user_settings SET sick_mode = 0 WHERE user_id = ? AND sick_mode = 1", (user_id,))
                _, _, _, gam = self._evaluate_user_state(user)
                return APIResponse(
                    {
                        "log": created,
                        "newly_unlocked": gam["newly_unlocked"],
                        "newly_completed_quests": gam["quests"]["newly_completed"],
                    },
                    201,
                )

            m = re.fullmatch(r"/api/logs/(\d+)", path)
            if m:
                log_id = int(m.group(1))
                if method == "PATCH":
                    updated = self.workouts.update_log(user, log_id, payload)
                    return APIResponse({"log": updated})
                if method == "DELETE":
                    ok = self.workouts.delete_log(user_id, log_id)
                    if not ok:
                        return APIResponse({"error": "Запись не найдена."}, 404)
                    return APIResponse({"ok": True})

            # Stage 3: Achievements Showcase Pinning, 4-Slot Equipment, Cozy Shop & Sick Mode
            if method == "POST" and path == "/api/achievements/pin":
                _, _, prog, _ = self._evaluate_user_state(user)
                max_slots = int(prog["level"]["unlocks"]["showcase_slots"])
                pinned = self.gamification.pin_achievement(
                    user_id,
                    str(payload.get("achievement_id", "")),
                    bool(payload.get("pin", True)),
                    max_slots=max_slots,
                )
                return APIResponse({"ok": True, "pinned": pinned})

            if method == "PATCH" and path == "/api/equipment":
                _, _, _, gam = self._evaluate_user_state(user)
                unlocked_gear = {g["id"] for g in gam["equipment"]["items"] if g["unlocked"]}
                unlocked_relics = {r["id"] for r in gam["relics"]["items"] if r["unlocked"]}
                res = self.gamification.set_equipment(
                    user_id,
                    slot=payload.get("slot") if "slot" in payload else None,
                    item_id=payload.get("item_id") if "item_id" in payload else None,
                    training_view=payload.get("training_view") if "training_view" in payload else None,
                    wall_relic_id=payload.get("wall_relic_id") if "wall_relic_id" in payload else None,
                    unlocked_gear_ids=unlocked_gear,
                    unlocked_relic_ids=unlocked_relics,
                )
                return APIResponse({"ok": True, **res})

            if method == "POST" and path == "/api/shop/buy":
                _, _, prog, gam = self._evaluate_user_state(user)
                res = self.gamification.buy_shop_item(
                    user_id,
                    str(payload.get("item_id", "")),
                    user_level=int(prog["level"]["level"]),
                    coins_earned=int(gam["shop"]["coins_earned"]),
                )
                return APIResponse(res, 201)

            if method == "PATCH" and path == "/api/shop/toggle":
                res = self.gamification.toggle_shop_item(
                    user_id,
                    str(payload.get("item_id", "")),
                    bool(payload.get("equipped", True)),
                )
                return APIResponse(res)

            if method == "POST" and path == "/api/sick-mode":
                res = self.gamification.set_sick_mode(
                    user_id,
                    bool(payload.get("active", True)),
                    tz_name=user["timezone"],
                    tz_offset_minutes=user["tz_offset_minutes"],
                )
                return APIResponse(res)

            # Profile & Settings (display name, timezone, palettes, appearance, active_location)
            if method == "PATCH" and path == "/api/settings":
                user_level = None
                if "active_location" in payload:
                    _, _, prog, _ = self._evaluate_user_state(user)
                    user_level = int(prog["level"]["level"])
                updated_user, updated_settings = self._update_settings(user_id, payload, user_level=user_level)
                return APIResponse({"user": updated_user, "settings": updated_settings})

            # Custom Avatar upload / reset / serve (PNG, JPG, WebP up to 2 MB; strict magic-byte check)
            if method == "POST" and path == "/api/avatar":
                avatar_url = self._save_avatar(user_id, payload)
                return APIResponse({"ok": True, "avatar_url": avatar_url}, 201)

            if method == "DELETE" and path == "/api/avatar":
                self._delete_avatar(user_id)
                return APIResponse({"ok": True, "avatar_url": None})

            m = re.fullmatch(r"/api/avatar/([^/]+)", path)
            if m and method == "GET":
                return self._serve_avatar(m.group(1), user_id, bool(user["is_admin"]))

            # Admin endpoints
            if path.startswith("/api/admin/"):
                if not user["is_admin"]:
                    return APIResponse({"error": "Доступ разрешён только администратору."}, 403)

                if method == "GET" and path == "/api/admin/overview":
                    return APIResponse(
                        {
                            "registration_mode": self.auth.get_registration_mode(),
                            "invites": self.auth.list_invites(),
                            "users": self._list_users_admin(),
                        }
                    )

                if method == "PATCH" and path == "/api/admin/registration-mode":
                    mode = self.auth.set_registration_mode(str(payload.get("mode", "")))
                    return APIResponse({"registration_mode": mode})

                if method == "POST" and path == "/api/admin/invites":
                    inv = self.auth.create_invite(
                        user_id,
                        max_uses=payload.get("max_uses", 1),
                        expires_days=payload.get("expires_days", 7),
                    )
                    return APIResponse({"invite": inv}, 201)

                m = re.fullmatch(r"/api/admin/invites/(\d+)", path)
                if m and method == "DELETE":
                    ok = self.auth.delete_invite(int(m.group(1)))
                    if not ok:
                        return APIResponse({"error": "Инвайт не найден."}, 404)
                    return APIResponse({"ok": True})

                if method == "POST" and path == "/api/admin/snapshot":
                    snap_path = self.db.create_snapshot("manual")
                    return APIResponse({"ok": True, "filename": snap_path.name}, 201)

                # Admin Sandbox / Test Account endpoints (strictly isolated from real accounts!)
                if method == "GET" and path == "/api/admin/sandbox/status":
                    test_acc = self._get_test_account_summary()
                    return APIResponse({
                        "test_account": test_acc,
                        "scenarios": self.sandbox.SCENARIOS,
                    })

                if method == "POST" and path == "/api/admin/sandbox/create-test-account":
                    acc, gen_pw = self.sandbox.ensure_test_account(user["timezone"], user["tz_offset_minutes"])
                    return APIResponse(
                        {"ok": True, "test_account": acc, "generated_password": gen_pw},
                        201,
                    )

                if method == "POST" and path == "/api/admin/sandbox/delete":
                    target_id = int(payload.get("target_user_id", 0))
                    res = self.sandbox.delete_test_account(target_id)
                    return APIResponse(res)

                if method == "POST" and path == "/api/admin/sandbox/reset":
                    target_id = int(payload.get("target_user_id", 0))
                    res = self.sandbox.reset_test_account(target_id)
                    return APIResponse(res)

                if method == "POST" and path == "/api/admin/sandbox/simulate":
                    target_id = int(payload.get("target_user_id", 0))
                    scenario = str(payload.get("scenario", ""))
                    res = self.sandbox.simulate_scenario(target_id, scenario)
                    return APIResponse(res)

                if method == "GET" and path == "/api/admin/sandbox/preview":
                    test_acc = self._get_test_account_summary()
                    if not test_acc:
                        return APIResponse({"test_account": None})
                    t_logs = self.workouts.get_all_logs_for_engine(test_acc["id"])
                    t_prog = compute_progression(
                        t_logs,
                        tz_name=test_acc["timezone"],
                        tz_offset_minutes=test_acc["tz_offset_minutes"],
                    )
                    t_hm = compute_heatmap_and_summary(
                        t_logs,
                        sick_dates=set(),
                        user_created_at_iso=test_acc["created_at"],
                        tz_name=test_acc["timezone"],
                        tz_offset_minutes=test_acc["tz_offset_minutes"],
                    )
                    return APIResponse({
                        "test_account": test_acc,
                        "progression": t_prog,
                        "heatmap_summary": {
                            "streak": t_hm["streak"],
                            "totals": t_hm["totals"],
                        },
                    })

            return APIResponse({"error": "Эндпоинт не найден."}, 404)

        except AuthError as e:
            return APIResponse({"error": e.message}, e.status)
        except (BackupError, SandboxError, ShopError) as e:
            return APIResponse({"error": e.message}, e.status)
        except WorkoutError as e:
            body = {"error": e.message, "code": e.code}
            body.update(e.extra)
            return APIResponse(body, e.status)

    def _evaluate_user_state(
        self,
        user: dict,
        heatmap_mode: str = "auto",
        req_year: int | None = None,
    ) -> tuple[list[dict], dict, dict, dict]:
        """Computes heatmap, progression (including permanent achievement/quest XP), and gamification."""
        user_id = user["id"]
        self.gamification.ensure_active_sick_days(
            user_id,
            tz_name=user["timezone"],
            tz_offset_minutes=user["tz_offset_minutes"],
        )
        logs = self.workouts.get_all_logs_for_engine(user_id)
        sick_dates = self.workouts.get_sick_dates(user_id)
        heatmap = compute_heatmap_and_summary(
            logs=logs,
            sick_dates=sick_dates,
            user_created_at_iso=user["created_at"],
            tz_name=user["timezone"],
            tz_offset_minutes=user["tz_offset_minutes"],
            requested_mode=heatmap_mode,
            requested_year=req_year,
        )
        bonus_xp = self.gamification.get_bonus_xp_from_db(user_id)
        u_settings = self._get_user_settings(user_id)
        muted_muscles = set(u_settings.get("muted_reminder_muscles") or [])
        loc_eq = u_settings.get("location_equipment") or DEFAULT_LOCATION_EQUIPMENT
        progression = compute_progression(
            logs=logs,
            tz_name=user["timezone"],
            tz_offset_minutes=user["tz_offset_minutes"],
            bonus_xp=bonus_xp,
            muted_reminder_muscles=muted_muscles,
            location_equipment=loc_eq,
        )
        gamification = self.gamification.sync_and_evaluate(
            user_id=user_id,
            logs=logs,
            heatmap=heatmap,
            progression=progression,
            sick_dates=sick_dates,
            tz_name=user["timezone"],
            tz_offset_minutes=user["tz_offset_minutes"],
        )
        # If new achievements or quests just unlocked, recompute progression with updated bonus XP
        if gamification["newly_unlocked"] or gamification["quests"]["newly_completed"]:
            first_new = list(gamification["newly_unlocked"])
            first_q = list(gamification["quests"]["newly_completed"])
            new_bonus = gamification["summary"]["bonus_xp"]
            progression = compute_progression(
                logs=logs,
                tz_name=user["timezone"],
                tz_offset_minutes=user["tz_offset_minutes"],
                bonus_xp=new_bonus,
                muted_reminder_muscles=muted_muscles,
                location_equipment=loc_eq,
            )
            gamification = self.gamification.sync_and_evaluate(
                user_id=user_id,
                logs=logs,
                heatmap=heatmap,
                progression=progression,
                sick_dates=sick_dates,
                tz_name=user["timezone"],
                tz_offset_minutes=user["tz_offset_minutes"],
            )
            gamification["newly_unlocked"] = first_new + gamification["newly_unlocked"]
            gamification["quests"]["newly_completed"] = first_q + gamification["quests"]["newly_completed"]
        return logs, heatmap, progression, gamification

    def _get_user_settings(self, user_id: int) -> dict:
        with self.db.connect() as conn:
            row = conn.execute("SELECT * FROM user_settings WHERE user_id = ?", (user_id,)).fetchone()
            if not row:
                self.db.seed_user_defaults(conn, user_id)
                row = conn.execute("SELECT * FROM user_settings WHERE user_id = ?", (user_id,)).fetchone()
            avatar_fn = row["avatar_filename"] or ""
            raw_loc_eq = row["location_equipment_json"] if "location_equipment_json" in row.keys() else ""
            try:
                parsed_loc_eq = json.loads(raw_loc_eq) if raw_loc_eq else {}
            except json.JSONDecodeError:
                parsed_loc_eq = {}
            loc_eq = {
                loc: {**defaults, **(parsed_loc_eq.get(loc) if isinstance(parsed_loc_eq.get(loc), dict) else {})}
                for loc, defaults in DEFAULT_LOCATION_EQUIPMENT.items()
            }
            raw_muted = row["muted_reminder_muscles_json"] if "muted_reminder_muscles_json" in row.keys() else "[]"
            try:
                muted_list = [m for m in json.loads(raw_muted or "[]") if isinstance(m, str)]
            except json.JSONDecodeError:
                muted_list = []
            return {
                "appearance": json.loads(row["appearance_json"] or "{}"),
                "world_palette": row["world_palette"],
                "heatmap_palette": row["heatmap_palette"],
                "active_location": row["active_location"],
                "active_title": row["active_title"],
                "active_frame": row["active_frame"],
                "training_view": bool(row["training_view"]),
                "sound_enabled": bool(row["sound_enabled"]),
                "sick_mode": bool(row["sick_mode"]),
                "spoiler_guard": bool(row["spoiler_guard"]),
                "avatar_url": f"/api/avatar/{avatar_fn}" if avatar_fn else None,
                "location_equipment": loc_eq,
                "muted_reminder_muscles": muted_list,
                "ui_mode": (
                    row["ui_mode"]
                    if ("ui_mode" in row.keys() and row["ui_mode"] in ("game", "extended"))
                    else "game"
                ),
            }

    def _detect_avatar_ext(self, raw: bytes) -> str | None:
        if raw.startswith(b"\x89PNG\r\n\x1a\n"):
            return ".png"
        if raw.startswith(b"\xff\xd8\xff"):
            return ".jpg"
        if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
            return ".webp"
        return None

    def _save_avatar(self, user_id: int, payload: dict) -> str:
        raw_input = str(payload.get("data_url", "") or "").strip()
        if not raw_input:
            raise WorkoutError("Не передан файл изображения.")
        if raw_input.startswith("data:"):
            comma = raw_input.find(",")
            if comma == -1 or ";base64" not in raw_input[:comma].lower():
                raise WorkoutError("Некорректный формат изображения.")
            b64_part = raw_input[comma + 1 :]
        else:
            b64_part = raw_input
        try:
            raw = base64.b64decode(b64_part, validate=True)
        except (binascii.Error, ValueError):
            raise WorkoutError("Не удалось декодировать изображение.")
        if not raw or len(raw) > MAX_AVATAR_BYTES:
            raise WorkoutError("Размер аватарки должен быть не более 2 МБ.")
        ext = self._detect_avatar_ext(raw)
        if not ext:
            raise WorkoutError("Поддерживаются только изображения PNG, JPG или WebP.")

        filename = f"u{user_id}_{secrets.token_hex(8)}{ext}"
        target = self.db.avatars_dir / filename
        target.write_bytes(raw)

        old_fn = ""
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT avatar_filename FROM user_settings WHERE user_id = ?", (user_id,)
            ).fetchone()
            if row:
                old_fn = row["avatar_filename"] or ""
            else:
                self.db.seed_user_defaults(conn, user_id)
            conn.execute(
                "UPDATE user_settings SET avatar_filename = ? WHERE user_id = ?",
                (filename, user_id),
            )

        if old_fn and old_fn != filename and AVATAR_FILENAME_RE.match(old_fn):
            old_path = self.db.avatars_dir / old_fn
            try:
                old_path.unlink(missing_ok=True)
            except OSError:
                pass
        return f"/api/avatar/{filename}"

    def _delete_avatar(self, user_id: int) -> None:
        old_fn = ""
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT avatar_filename FROM user_settings WHERE user_id = ?", (user_id,)
            ).fetchone()
            if row:
                old_fn = row["avatar_filename"] or ""
            conn.execute(
                "UPDATE user_settings SET avatar_filename = '' WHERE user_id = ?",
                (user_id,),
            )
        if old_fn and AVATAR_FILENAME_RE.match(old_fn):
            try:
                (self.db.avatars_dir / old_fn).unlink(missing_ok=True)
            except OSError:
                pass

    def _serve_avatar(self, filename: str, requester_id: int, is_admin: bool) -> APIResponse:
        m = AVATAR_FILENAME_RE.match(filename)
        if not m:
            return APIResponse({"error": "Аватарка не найдена."}, 404)
        owner_id = int(m.group(1))
        if owner_id != requester_id and not is_admin:
            return APIResponse({"error": "Доступ запрещён."}, 403)
        target = (self.db.avatars_dir / filename).resolve()
        root = self.db.avatars_dir.resolve()
        if not str(target).startswith(str(root)) or not target.is_file():
            return APIResponse({"error": "Аватарка не найдена."}, 404)
        ctype = AVATAR_CONTENT_TYPES.get(target.suffix.lower(), "application/octet-stream")
        return APIResponse(
            data={},
            status=200,
            raw_bytes=target.read_bytes(),
            content_type=ctype,
            extra_headers={
                "Cache-Control": "private, max-age=86400",
                "Content-Disposition": "inline",
            },
        )

    def _update_settings(self, user_id: int, payload: dict, user_level: int | None = None) -> tuple[dict, dict]:
        hex_re = re.compile(r"^#[0-9a-fA-F]{6}$")
        with self.db.connect() as conn:
            if "display_name" in payload:
                dn = str(payload["display_name"]).strip()[:40]
                if len(dn) < 1:
                    raise WorkoutError("Имя отображения не может быть пустым.")
                conn.execute("UPDATE users SET display_name = ? WHERE id = ?", (dn, user_id))
            if "timezone" in payload:
                tz = str(payload["timezone"]).strip()[:64] or "UTC"
                conn.execute("UPDATE users SET timezone = ? WHERE id = ?", (tz, user_id))
            if "tz_offset_minutes" in payload:
                try:
                    off = max(-720, min(840, int(payload["tz_offset_minutes"])))
                except (ValueError, TypeError):
                    raise WorkoutError("Некорректное смещение часового пояса.")
                conn.execute("UPDATE users SET tz_offset_minutes = ? WHERE id = ?", (off, user_id))
            if "heatmap_palette" in payload:
                hp = str(payload["heatmap_palette"])
                if hp in HEATMAP_PALETTES:
                    conn.execute("UPDATE user_settings SET heatmap_palette = ? WHERE user_id = ?", (hp, user_id))
            if "world_palette" in payload:
                wp = str(payload["world_palette"])
                if wp in ("cozy", "dark_fantasy", "nostalgia"):
                    conn.execute("UPDATE user_settings SET world_palette = ? WHERE user_id = ?", (wp, user_id))
            if "active_location" in payload:
                loc = str(payload["active_location"])
                if loc not in ("room", "yard", "hill"):
                    raise WorkoutError("Неизвестная локация.")
                req_lv = 1 if loc == "room" else (5 if loc == "yard" else 10)
                if user_level is not None and user_level < req_lv:
                    raise WorkoutError(f"Эта локация откроется на {req_lv}-м уровне.", status=403)
                conn.execute("UPDATE user_settings SET active_location = ? WHERE user_id = ?", (loc, user_id))
            if "appearance" in payload and isinstance(payload["appearance"], dict):
                srow = conn.execute("SELECT appearance_json FROM user_settings WHERE user_id = ?", (user_id,)).fetchone()
                cur_app = json.loads((srow["appearance_json"] if srow else "{}") or "{}")
                incoming = payload["appearance"]
                for k in ("skin", "hair_color", "shirt_color", "pants_color"):
                    if k in incoming and isinstance(incoming[k], str) and hex_re.match(incoming[k]):
                        cur_app[k] = incoming[k].lower()
                if "hair_style" in incoming and incoming["hair_style"] in ("short", "medium", "buzz"):
                    cur_app["hair_style"] = incoming["hair_style"]
                conn.execute(
                    "UPDATE user_settings SET appearance_json = ? WHERE user_id = ?",
                    (json.dumps(cur_app), user_id),
                )
            if "sound_enabled" in payload:
                conn.execute(
                    "UPDATE user_settings SET sound_enabled = ? WHERE user_id = ?",
                    (1 if payload["sound_enabled"] else 0, user_id),
                )
            if "spoiler_guard" in payload:
                conn.execute(
                    "UPDATE user_settings SET spoiler_guard = ? WHERE user_id = ?",
                    (1 if payload["spoiler_guard"] else 0, user_id),
                )
            if "location_equipment" in payload and isinstance(payload["location_equipment"], dict):
                srow = conn.execute(
                    "SELECT location_equipment_json FROM user_settings WHERE user_id = ?", (user_id,)
                ).fetchone()
                try:
                    cur_le = json.loads((srow["location_equipment_json"] if srow else "") or "{}")
                except json.JSONDecodeError:
                    cur_le = {}
                merged = {
                    loc: {**defs, **(cur_le.get(loc) if isinstance(cur_le.get(loc), dict) else {})}
                    for loc, defs in DEFAULT_LOCATION_EQUIPMENT.items()
                }
                for loc, cfg in payload["location_equipment"].items():
                    if loc in merged and isinstance(cfg, dict):
                        for prop_k in ("bench", "pullup_bar", "dip_bars"):
                            if prop_k in cfg:
                                merged[loc][prop_k] = bool(cfg[prop_k])
                conn.execute(
                    "UPDATE user_settings SET location_equipment_json = ? WHERE user_id = ?",
                    (json.dumps(merged), user_id),
                )
            if "muted_reminder_muscles" in payload and isinstance(payload["muted_reminder_muscles"], list):
                valid_m = {m["id"] for m in MUSCLE_GROUPS}
                clean_m = sorted({str(x) for x in payload["muted_reminder_muscles"] if str(x) in valid_m})
                conn.execute(
                    "UPDATE user_settings SET muted_reminder_muscles_json = ? WHERE user_id = ?",
                    (json.dumps(clean_m), user_id),
                )
            if "ui_mode" in payload:
                uim = str(payload["ui_mode"])
                if uim not in ("game", "extended"):
                    raise WorkoutError("Некорректный режим интерфейса.")
                conn.execute(
                    "UPDATE user_settings SET ui_mode = ? WHERE user_id = ?",
                    (uim, user_id),
                )

            u = conn.execute(
                "SELECT id, username, display_name, is_admin, is_test_account, "
                "timezone, tz_offset_minutes, created_at FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            user_dict = {
                "id": int(u["id"]),
                "username": u["username"],
                "display_name": u["display_name"],
                "is_admin": bool(u["is_admin"]),
                "is_test_account": bool(u["is_test_account"]),
                "timezone": u["timezone"],
                "tz_offset_minutes": int(u["tz_offset_minutes"]),
                "created_at": u["created_at"],
            }
        return user_dict, self._get_user_settings(user_id)

    def _get_test_account_summary(self) -> dict | None:
        with self.db.connect() as conn:
            row = conn.execute(
                """
                SELECT u.id, u.username, u.display_name, u.timezone, u.tz_offset_minutes, u.created_at,
                       (SELECT COUNT(*) FROM workout_logs wl WHERE wl.user_id = u.id) AS sets_count
                FROM users u WHERE u.is_test_account = 1 ORDER BY u.id ASC LIMIT 1
                """
            ).fetchone()
            return dict(row) if row else None

    def _list_users_admin(self) -> list[dict]:
        with self.db.connect() as conn:
            rows = conn.execute(
                """
                SELECT u.id, u.username, u.display_name, u.is_admin, u.is_test_account,
                       u.timezone, u.created_at,
                       (SELECT COUNT(*) FROM workout_logs wl WHERE wl.user_id = u.id) AS sets_count
                FROM users u
                ORDER BY u.id ASC
                """
            ).fetchall()
            return [
                {
                    "id": int(r["id"]),
                    "username": r["username"],
                    "display_name": r["display_name"],
                    "is_admin": bool(r["is_admin"]),
                    "is_test_account": bool(r["is_test_account"]),
                    "timezone": r["timezone"],
                    "created_at": r["created_at"],
                    "sets_count": int(r["sets_count"]),
                }
                for r in rows
            ]
