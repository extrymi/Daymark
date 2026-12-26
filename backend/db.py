"""
SQLite database layer (WAL + FULL synchronous durability) with:
- Crash-safe durability (`PRAGMA synchronous = FULL`, `foreign_keys = ON`, `busy_timeout = 15000`)
- Deadlock-free transactions (`BEGIN IMMEDIATE` under process RLock so read->write upgrades never fail with SQLITE_BUSY, while WAL readers remain fast)
- Declarative versioned schema migration engine (`PRAGMA user_version`) with automatic pre-migration backup snapshot
- Atomic online SQLite snapshots (`temp -> quick_check -> fsync -> os.replace`) with separate retention pools (30 daily rolling backups, 10 pre-migrate, 15 manual/pre-import)
"""

from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import secrets
import sqlite3
import threading
from typing import Callable

from backend.catalog import (
    BUILTIN_EXERCISES,
    DEFAULT_APPEARANCE,
    DEFAULT_EQUIPMENT,
    DEFAULT_LOCATION_EQUIPMENT,
)

CURRENT_SCHEMA_VERSION = 5

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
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

CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    csrf_token TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    max_uses INTEGER NOT NULL DEFAULT 1,
    uses_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_settings (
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
    coins_spent INTEGER NOT NULL DEFAULT 0,
    avatar_filename TEXT NOT NULL DEFAULT '',
    location_equipment_json TEXT NOT NULL DEFAULT '',
    muted_reminder_muscles_json TEXT NOT NULL DEFAULT '[]',
    ui_mode TEXT NOT NULL DEFAULT 'game'
);

CREATE TABLE IF NOT EXISTS exercises (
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
CREATE INDEX IF NOT EXISTS idx_exercises_user ON exercises(user_id);

CREATE TABLE IF NOT EXISTS workout_logs (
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
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_user_date ON workout_logs(user_id, local_date);
CREATE INDEX IF NOT EXISTS idx_logs_user_performed ON workout_logs(user_id, performed_at);
CREATE INDEX IF NOT EXISTS idx_logs_user_exercise ON workout_logs(user_id, exercise_id);

CREATE TABLE IF NOT EXISTS daily_flags (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    local_date TEXT NOT NULL,
    sick_day INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, local_date)
);

CREATE TABLE IF NOT EXISTS user_achievements (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    achievement_id TEXT NOT NULL,
    unlocked_at TEXT NOT NULL,
    PRIMARY KEY (user_id, achievement_id)
);

CREATE TABLE IF NOT EXISTS user_shop_items (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    purchased_at TEXT NOT NULL,
    equipped INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, item_id)
);

CREATE TABLE IF NOT EXISTS weekly_quests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    week_key TEXT NOT NULL,
    quest_id TEXT NOT NULL,
    completed_at TEXT,
    UNIQUE(user_id, week_key, quest_id)
);
"""


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _table_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}


def _mig_v1_avatars(conn: sqlite3.Connection) -> None:
    if "avatar_filename" not in _table_columns(conn, "user_settings"):
        conn.execute("ALTER TABLE user_settings ADD COLUMN avatar_filename TEXT NOT NULL DEFAULT ''")


def _mig_v2_location_equipment(conn: sqlite3.Connection) -> None:
    if "location_equipment_json" not in _table_columns(conn, "user_settings"):
        conn.execute("ALTER TABLE user_settings ADD COLUMN location_equipment_json TEXT NOT NULL DEFAULT ''")


def _mig_v3_reminders_and_log_meta(conn: sqlite3.Connection) -> None:
    if "muted_reminder_muscles_json" not in _table_columns(conn, "user_settings"):
        conn.execute("ALTER TABLE user_settings ADD COLUMN muted_reminder_muscles_json TEXT NOT NULL DEFAULT '[]'")
    if "meta_json" not in _table_columns(conn, "workout_logs"):
        conn.execute("ALTER TABLE workout_logs ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'")


def _mig_v4_ui_mode(conn: sqlite3.Connection) -> None:
    if "ui_mode" not in _table_columns(conn, "user_settings"):
        conn.execute("ALTER TABLE user_settings ADD COLUMN ui_mode TEXT NOT NULL DEFAULT 'game'")


def _mig_v5_data_hygiene(conn: sqlite3.Connection) -> None:
    # Normalize any unexpected legacy null/invalid ui_mode or negative coins_spent
    conn.execute("UPDATE user_settings SET ui_mode = 'game' WHERE ui_mode NOT IN ('game', 'extended')")
    conn.execute("UPDATE user_settings SET coins_spent = 0 WHERE coins_spent < 0")


# Declarative, strictly ordered schema migrations for effortless future upgrades (v6, v7, ...).
MIGRATIONS: list[tuple[int, str, Callable[[sqlite3.Connection], None]]] = [
    (1, "custom_avatar_column", _mig_v1_avatars),
    (2, "modular_location_equipment", _mig_v2_location_equipment),
    (3, "balance_reminders_and_workout_meta", _mig_v3_reminders_and_log_meta),
    (4, "game_and_extended_ui_mode", _mig_v4_ui_mode),
    (5, "settings_data_hygiene", _mig_v5_data_hygiene),
]


class Database:
    def __init__(self, db_path: Path, backup_dir: Path | None = None):
        self.db_path = Path(db_path)
        self.backup_dir = Path(backup_dir) if backup_dir else self.db_path.parent / "backups"
        self.avatars_dir = self.db_path.parent / "avatars"
        self._tx_lock = threading.RLock()
        self._snap_lock = threading.Lock()
        self._last_daily_snap_day: str | None = None
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        self.avatars_dir.mkdir(parents=True, exist_ok=True)
        self.init_schema()

    def _open_conn(self) -> sqlite3.Connection:
        # isolation_level=None lets us manage BEGIN IMMEDIATE / COMMIT / ROLLBACK explicitly,
        # completely preventing Python sqlite3's DEFERRED read->write upgrade deadlocks.
        conn = sqlite3.connect(str(self.db_path), timeout=15.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout = 15000;")
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA synchronous = FULL;")
        conn.execute("PRAGMA wal_autocheckpoint = 1000;")
        return conn

    @contextmanager
    def connect(self, readonly: bool = False):
        """
        Safe context manager for all DB operations:
        - `readonly=True`: lock-free parallel WAL snapshot read (`BEGIN DEFERRED`).
        - `readonly=False` (default): serialized `BEGIN IMMEDIATE` transaction that
          never deadlocks on read->write upgrades and fsyncs commits atomically.
        """
        if readonly:
            conn = self._open_conn()
            try:
                conn.execute("BEGIN DEFERRED;")
                try:
                    yield conn
                finally:
                    conn.execute("COMMIT;")
            finally:
                conn.close()
            return

        with self._tx_lock:
            conn = self._open_conn()
            try:
                conn.execute("BEGIN IMMEDIATE;")
                try:
                    yield conn
                    conn.execute("COMMIT;")
                except BaseException:
                    try:
                        conn.execute("ROLLBACK;")
                    except sqlite3.Error:
                        pass
                    raise
            finally:
                conn.close()

    def init_schema(self) -> None:
        # Check if an existing database needs a versioned schema upgrade; if it already has
        # user data, create an automatic pre-migration backup snapshot BEFORE altering schema!
        need_pre_migrate_snap = False
        old_ver = 0
        if self.db_path.is_file() and self.db_path.stat().st_size > 0:
            probe = self._open_conn()
            try:
                old_ver = int(probe.execute("PRAGMA user_version;").fetchone()[0])
                has_users_tbl = probe.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'"
                ).fetchone()
                if has_users_tbl and old_ver < CURRENT_SCHEMA_VERSION:
                    u_cnt = int(probe.execute("SELECT COUNT(*) FROM users").fetchone()[0])
                    need_pre_migrate_snap = u_cnt > 0
            finally:
                probe.close()

        if need_pre_migrate_snap:
            self.create_snapshot(f"pre_migrate_v{old_ver}_to_v{CURRENT_SCHEMA_VERSION}")

        with self._tx_lock:
            conn = self._open_conn()
            try:
                conn.executescript(SCHEMA_SQL)
                conn.execute("BEGIN IMMEDIATE;")
                try:
                    cur_ver = int(conn.execute("PRAGMA user_version;").fetchone()[0])
                    for ver, _name, fn in MIGRATIONS:
                        if cur_ver < ver:
                            fn(conn)
                            conn.execute(f"PRAGMA user_version = {int(ver)};")
                            cur_ver = ver

                    # Backfill any newly added built-in exercises (e.g. grip expanders, future gyms) for existing users
                    existing_users = conn.execute("SELECT id FROM users").fetchall()
                    for u in existing_users:
                        self.seed_user_defaults(conn, int(u["id"]))
                    conn.execute(
                        "INSERT OR IGNORE INTO app_settings(key, value) VALUES (?, ?)",
                        ("registration_mode", "open"),
                    )
                    fk_errors = conn.execute("PRAGMA foreign_key_check;").fetchall()
                    if fk_errors:
                        raise RuntimeError(f"SQLite foreign_key_check failed during init_schema: {len(fk_errors)} issues")
                    conn.execute("COMMIT;")
                except BaseException:
                    try:
                        conn.execute("ROLLBACK;")
                    except sqlite3.Error:
                        pass
                    raise
            finally:
                conn.close()

    def get_schema_version(self) -> int:
        with self.connect(readonly=True) as conn:
            return int(conn.execute("PRAGMA user_version;").fetchone()[0])

    def health_check(self) -> dict:
        """Verifies live SQLite readability and schema version for Docker/monitoring healthchecks."""
        with self.connect(readonly=True) as conn:
            one = int(conn.execute("SELECT 1;").fetchone()[0])
            ver = int(conn.execute("PRAGMA user_version;").fetchone()[0])
        return {"db_ok": one == 1, "schema_version": ver}

    def checkpoint(self) -> None:
        """Flushes and truncates WAL into main daymark.db on graceful shutdown."""
        with self._tx_lock:
            conn = self._open_conn()
            try:
                conn.execute("PRAGMA optimize;")
                conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            finally:
                conn.close()

    def create_snapshot(self, label: str = "auto", fixed_filename: str | None = None) -> Path:
        """
        Creates an atomic, integrity-verified online SQLite backup snapshot:
        1) Copies pages via SQLite Online Backup API to a temporary `.tmp` file.
        2) Verifies `PRAGMA quick_check` on the snapshot.
        3) `fsync`s file bytes and atomically renames (`os.replace`) into place.
        4) Prunes only within the matching retention pool so manual/import snapshots
           never purge 30-day rolling daily backups.
        """
        with self._snap_lock:
            self.backup_dir.mkdir(parents=True, exist_ok=True)
            safe_label = "".join(c for c in label if c.isalnum() or c in ("-", "_"))[:32] or "snap"
            if fixed_filename:
                dst_path = self.backup_dir / fixed_filename
            else:
                now = datetime.now(timezone.utc)
                ts = now.strftime("%Y%m%d_%H%M%S")
                uniq = secrets.token_hex(2)
                dst_path = self.backup_dir / f"daymark_{safe_label}_{ts}_{uniq}.db"

            tmp_path = self.backup_dir / f".{dst_path.name}.{secrets.token_hex(4)}.tmp"
            src = self._open_conn()
            try:
                dst = sqlite3.connect(str(tmp_path))
                try:
                    src.backup(dst)
                    chk = dst.execute("PRAGMA quick_check;").fetchone()
                    if not chk or chk[0] != "ok":
                        raise RuntimeError(f"Backup integrity check failed: {chk}")
                finally:
                    dst.close()
            finally:
                src.close()

            try:
                with open(tmp_path, "rb") as f:
                    os.fsync(f.fileno())
                os.replace(tmp_path, dst_path)
            finally:
                if tmp_path.exists():
                    try:
                        tmp_path.unlink()
                    except OSError:
                        pass

            self._prune_snapshots()
            return dst_path

    def ensure_daily_snapshot(self) -> Path | None:
        """
        Ensures at least one automatic rolling daily backup (`daymark_daily_YYYYMMDD.db`)
        exists for the current UTC day whenever user workout data changes.
        Zero I/O overhead on subsequent writes within the same day.
        """
        today_key = datetime.now(timezone.utc).strftime("%Y%m%d")
        target_name = f"daymark_daily_{today_key}.db"
        target_path = self.backup_dir / target_name
        if self._last_daily_snap_day == today_key and target_path.is_file():
            return target_path
        if target_path.is_file() and target_path.stat().st_size > 0:
            self._last_daily_snap_day = today_key
            return target_path
        try:
            snap = self.create_snapshot("daily", fixed_filename=target_name)
            self._last_daily_snap_day = today_key
            return snap
        except OSError:
            return None

    def list_snapshots_summary(self) -> dict:
        """Returns snapshot counts and latest backup timestamp for user peace of mind."""
        files = sorted(
            [p for p in self.backup_dir.glob("daymark_*.db") if p.is_file()],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        daily = [p for p in files if p.name.startswith("daymark_daily_")]
        latest_iso = (
            datetime.fromtimestamp(files[0].stat().st_mtime, tz=timezone.utc).replace(microsecond=0).isoformat()
            if files
            else None
        )
        return {
            "total_count": len(files),
            "daily_count": len(daily),
            "latest_filename": files[0].name if files else None,
            "latest_at": latest_iso,
        }

    def _prune_snapshots(self) -> None:
        all_snaps = [p for p in self.backup_dir.glob("daymark_*.db") if p.is_file()]
        daily = sorted(
            [p for p in all_snaps if p.name.startswith("daymark_daily_")],
            key=lambda p: p.name,
            reverse=True,
        )
        pre_mig = sorted(
            [p for p in all_snaps if p.name.startswith("daymark_pre_migrate_")],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        others = sorted(
            [
                p for p in all_snaps
                if not p.name.startswith("daymark_daily_") and not p.name.startswith("daymark_pre_migrate_")
            ],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for old in daily[30:] + pre_mig[10:] + others[15:]:
            try:
                old.unlink()
            except OSError:
                pass

    def seed_user_defaults(self, conn: sqlite3.Connection, user_id: int) -> None:
        now = utc_now_iso()
        conn.execute(
            """
            INSERT OR IGNORE INTO user_settings (
                user_id, appearance_json, equipment_json, location_equipment_json
            ) VALUES (?, ?, ?, ?)
            """,
            (
                user_id,
                json.dumps(DEFAULT_APPEARANCE),
                json.dumps(DEFAULT_EQUIPMENT),
                json.dumps(DEFAULT_LOCATION_EQUIPMENT),
            ),
        )
        for idx, ex in enumerate(BUILTIN_EXERCISES):
            conn.execute(
                """
                INSERT OR IGNORE INTO exercises (
                    user_id, slug, name, category, unit, difficulty, load_factor,
                    anim, description, muscle_weights_json, muscle_power_json,
                    sanity_max, is_builtin, is_active, is_archived, sort_order, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0, ?, ?)
                """,
                (
                    user_id,
                    ex["slug"],
                    ex["name"],
                    ex["category"],
                    ex["unit"],
                    ex["difficulty"],
                    ex["load_factor"],
                    ex["anim"],
                    ex["description"],
                    json.dumps(ex["muscle_weights"]),
                    json.dumps(ex["muscle_power"]),
                    ex["sanity_max"],
                    1 if ex["is_active_default"] else 0,
                    idx + 1,
                    now,
                ),
            )
