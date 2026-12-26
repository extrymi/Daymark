"""
Exercises catalog management (active vs library + custom exercises)
and Workout Logs CRUD with automatic PR recalculation and typo sanity guard.
"""

import json
import re
from datetime import datetime

from backend.catalog import MUSCLE_GROUPS
from backend.db import Database, utc_now_iso
from backend.heatmap import parse_performed_at

VALID_MUSCLE_IDS = {m["id"] for m in MUSCLE_GROUPS}
VALID_UNITS = {"reps", "seconds"}
VALID_RPES = {"", "easy", "normal", "hard"}
VALID_ANIMS = {
    "pushup", "decline_pushup", "squat", "pullup", "hang", "dip",
    "plank", "crunch", "grip_ring", "grip_spring",
}


def _sanitize_log_meta(payload: dict) -> dict:
    """Validates optional structured metadata (e.g. resistance_kg, reps_left, reps_right for grip expanders)."""
    raw = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}
    merged = {**raw}
    for k in ("resistance_kg", "reps_left", "reps_right"):
        if k in payload and payload[k] is not None and payload[k] != "":
            merged[k] = payload[k]
    out: dict = {}
    if "resistance_kg" in merged and merged["resistance_kg"] not in (None, ""):
        try:
            kg = round(float(merged["resistance_kg"]), 1)
        except (ValueError, TypeError):
            raise WorkoutError("Жёсткость эспандера (кг) должна быть числом.")
        if kg < 1 or kg > 300:
            raise WorkoutError("Жёсткость эспандера должна быть от 1 до 300 кг.")
        out["resistance_kg"] = int(kg) if kg.is_integer() else kg
    for side in ("reps_left", "reps_right"):
        if side in merged and merged[side] not in (None, ""):
            try:
                cnt = int(float(merged[side]))
            except (ValueError, TypeError):
                raise WorkoutError("Количество повторений на руку должно быть числом.")
            if cnt < 0 or cnt > 50_000:
                raise WorkoutError("Количество повторений на руку должно быть от 0 до 50 000.")
            out[side] = cnt
    return out


def compute_effective_load(value: float, load_factor: float, exercise_slug: str, meta: dict) -> float:
    """Computes effective workout load, scaling grip expanders honestly by resistance_kg."""
    mult = 1.0
    if exercise_slug in ("gripper_ring", "gripper_spring") and meta.get("resistance_kg"):
        baseline = 25.0 if exercise_slug == "gripper_ring" else 40.0
        mult = max(0.5, min(3.0, float(meta["resistance_kg"]) / baseline))
    return round(float(value) * float(load_factor) * mult, 1)


def compute_log_effective_load(log: dict) -> float:
    """Canonical effective load extractor for any raw or serialized workout_log row."""
    val = float(log["value"])
    lf = float(log.get("load_factor", 1.0))
    slug = str(log.get("exercise_slug", "") or "")
    raw_meta = log.get("meta")
    if not isinstance(raw_meta, dict):
        try:
            raw_meta = json.loads(log.get("meta_json") or "{}") if isinstance(log.get("meta_json"), str) else {}
        except json.JSONDecodeError:
            raw_meta = {}
    return compute_effective_load(val, lf, slug, raw_meta)


class WorkoutError(Exception):
    def __init__(self, message: str, status: int = 400, code: str = "validation_error", extra: dict | None = None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.extra = extra or {}


class WorkoutService:
    def __init__(self, db: Database):
        self.db = db

    def list_exercises(self, user_id: int, include_archived: bool = False) -> list[dict]:
        with self.db.connect() as conn:
            sql = """
                SELECT e.*,
                       (SELECT wl.value FROM workout_logs wl
                        WHERE wl.user_id = e.user_id AND wl.exercise_id = e.id
                        ORDER BY wl.performed_at DESC, wl.id DESC LIMIT 1) AS last_value,
                       (SELECT wl.meta_json FROM workout_logs wl
                        WHERE wl.user_id = e.user_id AND wl.exercise_id = e.id
                        ORDER BY wl.performed_at DESC, wl.id DESC LIMIT 1) AS last_meta_json,
                       (SELECT MAX(wl.value) FROM workout_logs wl
                        WHERE wl.user_id = e.user_id AND wl.exercise_id = e.id) AS best_value,
                       (SELECT COUNT(*) FROM workout_logs wl
                        WHERE wl.user_id = e.user_id AND wl.exercise_id = e.id) AS sets_count
                FROM exercises e
                WHERE e.user_id = ?
            """
            if not include_archived:
                sql += " AND e.is_archived = 0"
            sql += " ORDER BY e.is_active DESC, e.sort_order ASC, e.id ASC"
            rows = conn.execute(sql, (user_id,)).fetchall()
            return [self._serialize_exercise(r) for r in rows]

    def create_exercise(self, user_id: int, payload: dict) -> dict:
        name = str(payload.get("name", "")).strip()
        if len(name) < 2 or len(name) > 64:
            raise WorkoutError("Название упражнения должно быть от 2 до 64 символов.")
        unit = str(payload.get("unit", "reps")).strip()
        if unit not in VALID_UNITS:
            raise WorkoutError("Единица измерения должна быть 'reps' или 'seconds'.")
        try:
            difficulty = round(float(payload.get("difficulty", 1.0)), 2)
        except (ValueError, TypeError):
            raise WorkoutError("Некорректный коэффициент сложности.")
        if difficulty < 0.05 or difficulty > 10.0:
            raise WorkoutError("Сложность должна быть в диапазоне от 0.05 до 10.0.")

        anim = str(payload.get("anim", "pushup")).strip()
        if anim not in VALID_ANIMS:
            anim = "pushup"
        description = str(payload.get("description", "")).strip()[:240]
        raw_muscles = payload.get("muscles") or ["chest"]
        if isinstance(raw_muscles, list):
            chosen = [m for m in raw_muscles if m in VALID_MUSCLE_IDS]
            if not chosen:
                chosen = ["stamina"]
            share = round(1.0 / len(chosen), 3)
            weights = {m: share for m in chosen}
        elif isinstance(raw_muscles, dict):
            weights = {k: max(0.0, float(v)) for k, v in raw_muscles.items() if k in VALID_MUSCLE_IDS}
            if not weights:
                weights = {"stamina": 1.0}
        else:
            weights = {"stamina": 1.0}

        power = {m: round(difficulty * w * 1.2, 2) for m, w in weights.items() if m != "stamina"}
        sanity_max = 3600 if unit == "seconds" else 500
        base_slug = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "custom"
        now = utc_now_iso()

        with self.db.connect() as conn:
            slug = f"custom_{base_slug}"
            n = 1
            while conn.execute(
                "SELECT 1 FROM exercises WHERE user_id = ? AND slug = ?", (user_id, slug)
            ).fetchone():
                n += 1
                slug = f"custom_{base_slug}_{n}"

            cur = conn.execute(
                """
                INSERT INTO exercises (
                    user_id, slug, name, category, unit, difficulty, load_factor,
                    anim, description, muscle_weights_json, muscle_power_json,
                    sanity_max, is_builtin, is_active, is_archived, sort_order, created_at
                ) VALUES (?, ?, ?, 'custom', ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 0, 200, ?)
                """,
                (
                    user_id,
                    slug,
                    name,
                    unit,
                    difficulty,
                    difficulty,
                    anim,
                    description,
                    json.dumps(weights),
                    json.dumps(power),
                    sanity_max,
                    now,
                ),
            )
            ex_id = int(cur.lastrowid)
            row = conn.execute(
                "SELECT *, NULL AS last_value, NULL AS best_value, 0 AS sets_count FROM exercises WHERE id = ?",
                (ex_id,),
            ).fetchone()
            return self._serialize_exercise(row)

    def update_exercise(self, user_id: int, exercise_id: int, payload: dict) -> dict:
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM exercises WHERE id = ? AND user_id = ?", (exercise_id, user_id)
            ).fetchone()
            if not row:
                raise WorkoutError("Упражнение не найдено.", 404)

            is_active = int(bool(payload["is_active"])) if "is_active" in payload else row["is_active"]
            is_archived = int(bool(payload["is_archived"])) if "is_archived" in payload else row["is_archived"]
            name = row["name"]
            description = row["description"]
            difficulty = row["difficulty"]
            load_factor = row["load_factor"]

            if not row["is_builtin"]:
                if "name" in payload:
                    cand = str(payload["name"]).strip()
                    if len(cand) < 2 or len(cand) > 64:
                        raise WorkoutError("Название должно быть от 2 до 64 символов.")
                    name = cand
                if "description" in payload:
                    description = str(payload["description"]).strip()[:240]
                if "difficulty" in payload:
                    try:
                        d = round(float(payload["difficulty"]), 2)
                    except (ValueError, TypeError):
                        raise WorkoutError("Некорректный коэффициент сложности.")
                    if d < 0.05 or d > 10.0:
                        raise WorkoutError("Сложность от 0.05 до 10.0.")
                    difficulty = d
                    load_factor = d

            conn.execute(
                """
                UPDATE exercises
                SET name = ?, description = ?, difficulty = ?, load_factor = ?,
                    is_active = ?, is_archived = ?
                WHERE id = ? AND user_id = ?
                """,
                (name, description, difficulty, load_factor, is_active, is_archived, exercise_id, user_id),
            )
            updated = conn.execute(
                """
                SELECT e.*,
                       (SELECT wl.value FROM workout_logs wl
                        WHERE wl.user_id = e.user_id AND wl.exercise_id = e.id
                        ORDER BY wl.performed_at DESC, wl.id DESC LIMIT 1) AS last_value,
                       (SELECT wl.meta_json FROM workout_logs wl
                        WHERE wl.user_id = e.user_id AND wl.exercise_id = e.id
                        ORDER BY wl.performed_at DESC, wl.id DESC LIMIT 1) AS last_meta_json,
                       (SELECT MAX(wl.value) FROM workout_logs wl
                        WHERE wl.user_id = e.user_id AND wl.exercise_id = e.id) AS best_value,
                       (SELECT COUNT(*) FROM workout_logs wl
                        WHERE wl.user_id = e.user_id AND wl.exercise_id = e.id) AS sets_count
                FROM exercises e WHERE e.id = ?
                """,
                (exercise_id,),
            ).fetchone()
            return self._serialize_exercise(updated)

    def create_log(
        self,
        user: dict,
        payload: dict,
        now_utc: datetime | None = None,
    ) -> dict:
        user_id = user["id"]
        try:
            exercise_id = int(payload.get("exercise_id"))
        except (ValueError, TypeError):
            raise WorkoutError("Выберите упражнение.")
        meta = _sanitize_log_meta(payload)
        raw_val = payload.get("value")
        if (raw_val is None or raw_val == "" or raw_val == 0) and ("reps_left" in meta or "reps_right" in meta):
            raw_val = int(meta.get("reps_left", 0)) + int(meta.get("reps_right", 0))
        try:
            value = float(raw_val)
        except (ValueError, TypeError):
            raise WorkoutError("Введите корректное число повторений или секунд.")
        if value <= 0 or value > 100_000:
            raise WorkoutError("Значение должно быть больше 0 и не выше 100 000.")
        if value == int(value):
            value = float(int(value))

        rpe = str(payload.get("rpe", "")).strip()
        if rpe not in VALID_RPES:
            raise WorkoutError("Самочувствие должно быть easy, normal, hard или пустым.")
        note = str(payload.get("note", "")).strip()[:280]
        weather_code = str(payload.get("weather_code", "clear")).strip()[:24] or "clear"
        season = str(payload.get("season", "autumn")).strip()[:16] or "autumn"
        location = str(payload.get("location", "room")).strip()[:24] or "room"
        confirm_typo = bool(payload.get("confirm_typo", False))

        try:
            performed_utc, local_date, local_hour, tod = parse_performed_at(
                payload.get("performed_at"),
                user.get("timezone"),
                user.get("tz_offset_minutes", 0),
                now_utc=now_utc,
            )
        except ValueError:
            raise WorkoutError("Некорректный формат даты и времени.")

        with self.db.connect() as conn:
            ex = conn.execute(
                "SELECT * FROM exercises WHERE id = ? AND user_id = ?", (exercise_id, user_id)
            ).fetchone()
            if not ex:
                raise WorkoutError("Упражнение не найдено.", 404)

            # Typo sanity guard
            sanity_max = int(ex["sanity_max"] or 500)
            prev_best_row = conn.execute(
                "SELECT MAX(value) AS m FROM workout_logs WHERE user_id = ? AND exercise_id = ?",
                (user_id, exercise_id),
            ).fetchone()
            prev_best = float(prev_best_row["m"]) if prev_best_row and prev_best_row["m"] is not None else None
            suspicious_spike = prev_best is not None and value > max(prev_best * 3.0, prev_best + 50)
            if not confirm_typo and (value > sanity_max or suspicious_spike):
                unit_label = "сек" if ex["unit"] == "seconds" else "раз"
                raise WorkoutError(
                    f"Похоже на опечатку: {int(value) if value.is_integer() else value} {unit_label} "
                    f"в «{ex['name']}». Подтвердите, если число верное.",
                    status=422,
                    code="typo_confirmation_required",
                    extra={"value": value, "sanity_max": sanity_max},
                )

            now = utc_now_iso()
            cur = conn.execute(
                """
                INSERT INTO workout_logs (
                    user_id, exercise_id, value, unit, performed_at, local_date,
                    local_hour, time_of_day, rpe, note, weather_code, season,
                    location, was_pr, meta_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                """,
                (
                    user_id,
                    exercise_id,
                    value,
                    ex["unit"],
                    performed_utc,
                    local_date,
                    local_hour,
                    tod,
                    rpe,
                    note,
                    weather_code,
                    season,
                    location,
                    json.dumps(meta),
                    now,
                ),
            )
            log_id = int(cur.lastrowid)
            # Also auto-activate library exercise if user logged it
            if not ex["is_active"]:
                conn.execute("UPDATE exercises SET is_active = 1 WHERE id = ?", (exercise_id,))
            self._recompute_exercise_prs(conn, user_id, exercise_id)
            row = conn.execute(
                """
                SELECT wl.*, e.name AS exercise_name, e.slug AS exercise_slug, e.load_factor
                FROM workout_logs wl
                JOIN exercises e ON e.id = wl.exercise_id
                WHERE wl.id = ?
                """,
                (log_id,),
            ).fetchone()
            out = self._serialize_log(row)
        self.db.ensure_daily_snapshot()
        return out

    def update_log(self, user: dict, log_id: int, payload: dict) -> dict:
        user_id = user["id"]
        with self.db.connect() as conn:
            existing = conn.execute(
                "SELECT * FROM workout_logs WHERE id = ? AND user_id = ?", (log_id, user_id)
            ).fetchone()
            if not existing:
                raise WorkoutError("Запись тренировки не найдена.", 404)

            value = float(existing["value"])
            if "value" in payload:
                try:
                    value = float(payload["value"])
                except (ValueError, TypeError):
                    raise WorkoutError("Некорректное значение.")
                if value <= 0 or value > 100_000:
                    raise WorkoutError("Значение должно быть больше 0 и не выше 100 000.")
                if value == int(value):
                    value = float(int(value))

            rpe = existing["rpe"]
            if "rpe" in payload:
                rpe = str(payload["rpe"]).strip()
                if rpe not in VALID_RPES:
                    raise WorkoutError("Некорректное значение самочувствия.")

            note = existing["note"]
            if "note" in payload:
                note = str(payload["note"]).strip()[:280]

            performed_utc = existing["performed_at"]
            local_date = existing["local_date"]
            local_hour = existing["local_hour"]
            tod = existing["time_of_day"]
            if "performed_at" in payload and payload["performed_at"]:
                try:
                    performed_utc, local_date, local_hour, tod = parse_performed_at(
                        payload["performed_at"],
                        user.get("timezone"),
                        user.get("tz_offset_minutes", 0),
                    )
                except ValueError:
                    raise WorkoutError("Некорректный формат даты и времени.")

            meta_str = existing["meta_json"] if "meta_json" in existing.keys() else "{}"
            if any(k in payload for k in ("meta", "resistance_kg", "reps_left", "reps_right")):
                try:
                    cur_meta = json.loads(meta_str or "{}")
                except json.JSONDecodeError:
                    cur_meta = {}
                new_meta = _sanitize_log_meta({**cur_meta, **payload})
                meta_str = json.dumps(new_meta)
                if "value" not in payload and ("reps_left" in new_meta or "reps_right" in new_meta):
                    cand_v = float(int(new_meta.get("reps_left", 0)) + int(new_meta.get("reps_right", 0)))
                    if cand_v > 0:
                        value = cand_v

            conn.execute(
                """
                UPDATE workout_logs
                SET value = ?, rpe = ?, note = ?, performed_at = ?,
                    local_date = ?, local_hour = ?, time_of_day = ?, meta_json = ?
                WHERE id = ? AND user_id = ?
                """,
                (value, rpe, note, performed_utc, local_date, local_hour, tod, meta_str, log_id, user_id),
            )
            self._recompute_exercise_prs(conn, user_id, int(existing["exercise_id"]))
            row = conn.execute(
                """
                SELECT wl.*, e.name AS exercise_name, e.slug AS exercise_slug, e.load_factor
                FROM workout_logs wl
                JOIN exercises e ON e.id = wl.exercise_id
                WHERE wl.id = ?
                """,
                (log_id,),
            ).fetchone()
            out = self._serialize_log(row)
        self.db.ensure_daily_snapshot()
        return out

    def delete_log(self, user_id: int, log_id: int) -> bool:
        with self.db.connect() as conn:
            existing = conn.execute(
                "SELECT exercise_id FROM workout_logs WHERE id = ? AND user_id = ?", (log_id, user_id)
            ).fetchone()
            if not existing:
                return False
            ex_id = int(existing["exercise_id"])
            conn.execute("DELETE FROM workout_logs WHERE id = ? AND user_id = ?", (log_id, user_id))
            self._recompute_exercise_prs(conn, user_id, ex_id)
        self.db.ensure_daily_snapshot()
        return True

    def list_logs(
        self,
        user_id: int,
        local_date: str | None = None,
        limit: int = 100,
    ) -> list[dict]:
        limit = max(1, min(1000, int(limit)))
        with self.db.connect() as conn:
            if local_date:
                rows = conn.execute(
                    """
                    SELECT wl.*, e.name AS exercise_name, e.slug AS exercise_slug, e.load_factor
                    FROM workout_logs wl
                    JOIN exercises e ON e.id = wl.exercise_id
                    WHERE wl.user_id = ? AND wl.local_date = ?
                    ORDER BY wl.performed_at DESC, wl.id DESC
                    LIMIT ?
                    """,
                    (user_id, local_date, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT wl.*, e.name AS exercise_name, e.slug AS exercise_slug, e.load_factor
                    FROM workout_logs wl
                    JOIN exercises e ON e.id = wl.exercise_id
                    WHERE wl.user_id = ?
                    ORDER BY wl.performed_at DESC, wl.id DESC
                    LIMIT ?
                    """,
                    (user_id, limit),
                ).fetchall()
            return [self._serialize_log(r) for r in rows]

    def get_all_logs_for_engine(self, user_id: int) -> list[dict]:
        with self.db.connect() as conn:
            rows = conn.execute(
                """
                SELECT wl.*, e.name AS exercise_name, e.slug AS exercise_slug,
                       e.category AS exercise_category, e.difficulty, e.load_factor,
                       e.muscle_weights_json, e.muscle_power_json
                FROM workout_logs wl
                JOIN exercises e ON e.id = wl.exercise_id
                WHERE wl.user_id = ?
                ORDER BY wl.performed_at ASC, wl.id ASC
                """,
                (user_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def get_sick_dates(self, user_id: int) -> set[str]:
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT local_date FROM daily_flags WHERE user_id = ? AND sick_day = 1",
                (user_id,),
            ).fetchall()
            return {r["local_date"] for r in rows}

    def _recompute_exercise_prs(self, conn, user_id: int, exercise_id: int) -> None:
        """Deterministically marks chronological personal records for an exercise."""
        rows = conn.execute(
            """
            SELECT id, value FROM workout_logs
            WHERE user_id = ? AND exercise_id = ?
            ORDER BY performed_at ASC, id ASC
            """,
            (user_id, exercise_id),
        ).fetchall()
        running_max = 0.0
        for idx, r in enumerate(rows):
            val = float(r["value"])
            # First set ever establishes baseline; strictly beating previous best is a PR
            is_pr = 1 if (idx > 0 and val > running_max) else 0
            if val > running_max:
                running_max = val
            conn.execute("UPDATE workout_logs SET was_pr = ? WHERE id = ?", (is_pr, r["id"]))

    def _serialize_exercise(self, row) -> dict:
        d = dict(row)
        try:
            last_meta = json.loads(d.get("last_meta_json") or "{}")
        except json.JSONDecodeError:
            last_meta = {}
        return {
            "id": int(d["id"]),
            "slug": d["slug"],
            "name": d["name"],
            "category": d["category"],
            "unit": d["unit"],
            "difficulty": float(d["difficulty"]),
            "load_factor": float(d["load_factor"]),
            "anim": d["anim"],
            "description": d["description"],
            "muscle_weights": json.loads(d["muscle_weights_json"] or "{}"),
            "sanity_max": int(d["sanity_max"]),
            "is_builtin": bool(d["is_builtin"]),
            "is_active": bool(d["is_active"]),
            "is_archived": bool(d["is_archived"]),
            "last_value": float(d["last_value"]) if d.get("last_value") is not None else None,
            "last_meta": last_meta,
            "best_value": float(d["best_value"]) if d.get("best_value") is not None else None,
            "sets_count": int(d.get("sets_count") or 0),
        }

    def _serialize_log(self, row) -> dict:
        d = dict(row)
        val = float(d["value"])
        try:
            meta = json.loads(d.get("meta_json") or "{}")
        except json.JSONDecodeError:
            meta = {}
        slug = d.get("exercise_slug", "")
        return {
            "id": int(d["id"]),
            "exercise_id": int(d["exercise_id"]),
            "exercise_slug": slug,
            "exercise_name": d.get("exercise_name", ""),
            "value": int(val) if val.is_integer() else val,
            "unit": d["unit"],
            "load": compute_effective_load(val, float(d.get("load_factor", 1.0)), slug, meta),
            "meta": meta,
            "performed_at": d["performed_at"],
            "local_date": d["local_date"],
            "local_hour": int(d["local_hour"]),
            "time_of_day": d["time_of_day"],
            "rpe": d["rpe"],
            "note": d["note"],
            "weather_code": d["weather_code"],
            "season": d["season"],
            "location": d["location"],
            "was_pr": bool(d["was_pr"]),
            "created_at": d["created_at"],
        }
