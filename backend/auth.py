"""
Authentication, sessions, invite codes, admin registration toggle,
password change, and session revocation ("Выйти со всех устройств").
"""

from datetime import datetime, timedelta, timezone

from backend.db import Database, utc_now_iso
from backend.security import (
    generate_token,
    hash_password,
    hash_token,
    validate_password,
    validate_username,
    verify_password,
)


class AuthError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


class AuthService:
    MAX_ACTIVE_SESSIONS_PER_USER = 30

    def __init__(self, db: Database, pbkdf2_iterations: int = 600_000, session_days: int = 30):
        self.db = db
        self.pbkdf2_iterations = pbkdf2_iterations
        self.session_days = session_days
        # Precomputed dummy hash equalizes PBKDF2 timing when logging in with a non-existent username
        self._dummy_password_hash = hash_password("daymark-timing-guard-placeholder", pbkdf2_iterations)

    def get_registration_mode(self) -> str:
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT value FROM app_settings WHERE key = 'registration_mode'"
            ).fetchone()
            return row["value"] if row else "open"

    def set_registration_mode(self, mode: str) -> str:
        if mode not in ("open", "invite"):
            raise AuthError("Режим регистрации должен быть 'open' или 'invite'.", 400)
        with self.db.connect() as conn:
            conn.execute(
                "INSERT INTO app_settings(key, value) VALUES ('registration_mode', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (mode,),
            )
        return mode

    def user_count(self) -> int:
        with self.db.connect() as conn:
            row = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()
            return int(row["c"])

    def register(
        self,
        username: str,
        password: str,
        display_name: str = "",
        invite_code: str = "",
        tz_name: str = "UTC",
        tz_offset_minutes: int = 0,
        is_test_account: bool = False,
        bypass_invite: bool = False,
        user_agent: str = "",
    ) -> dict:
        err = validate_username(username)
        if err:
            raise AuthError(err, 400)
        err = validate_password(password)
        if err:
            raise AuthError(err, 400)

        clean_username = username.strip()
        clean_display = (display_name or clean_username).strip()[:40] or clean_username
        clean_tz = (tz_name or "UTC").strip()[:64] or "UTC"
        try:
            offset_min = max(-720, min(840, int(tz_offset_minutes)))
        except (ValueError, TypeError):
            offset_min = 0

        now = utc_now_iso()
        pw_hash = hash_password(password, self.pbkdf2_iterations)

        with self.db.connect() as conn:
            existing_count = int(conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"])
            is_first_user = existing_count == 0
            reg_mode = conn.execute(
                "SELECT value FROM app_settings WHERE key = 'registration_mode'"
            ).fetchone()
            reg_mode_val = reg_mode["value"] if reg_mode else "open"

            invite_row = None
            if not is_first_user and not bypass_invite and reg_mode_val == "invite":
                code = (invite_code or "").strip()
                if not code:
                    raise AuthError("Регистрация открыта только по инвайт-коду.", 403)
                invite_row = conn.execute(
                    "SELECT * FROM invites WHERE code = ?", (code,)
                ).fetchone()
                if not invite_row:
                    raise AuthError("Неверный инвайт-код.", 403)
                if invite_row["uses_count"] >= invite_row["max_uses"]:
                    raise AuthError("Инвайт-код уже исчерпан.", 403)
                if invite_row["expires_at"] and invite_row["expires_at"] < now:
                    raise AuthError("Срок действия инвайт-кода истёк.", 403)

            dup = conn.execute(
                "SELECT id FROM users WHERE username = ?", (clean_username,)
            ).fetchone()
            if dup:
                raise AuthError("Пользователь с таким логином уже существует.", 409)

            cur = conn.execute(
                """
                INSERT INTO users (
                    username, display_name, password_hash, is_admin, is_test_account,
                    timezone, tz_offset_minutes, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    clean_username,
                    clean_display,
                    pw_hash,
                    1 if is_first_user else 0,
                    1 if is_test_account else 0,
                    clean_tz,
                    offset_min,
                    now,
                ),
            )
            user_id = int(cur.lastrowid)
            if invite_row is not None:
                conn.execute(
                    "UPDATE invites SET uses_count = uses_count + 1 WHERE id = ?",
                    (invite_row["id"],),
                )
            self.db.seed_user_defaults(conn, user_id)
            session = self._create_session(conn, user_id, user_agent)
            user = self._fetch_user_public(conn, user_id)
            return {"user": user, "session": session}

    def login(self, username: str, password: str, user_agent: str = "") -> dict:
        clean_username = (username or "").strip()
        if not clean_username or not password:
            raise AuthError("Введите логин и пароль.", 400)

        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE username = ?", (clean_username,)
            ).fetchone()
            if not row:
                verify_password(password, self._dummy_password_hash)
                raise AuthError("Неверный логин или пароль.", 401)
            if not verify_password(password, row["password_hash"]):
                raise AuthError("Неверный логин или пароль.", 401)
            session = self._create_session(conn, int(row["id"]), user_agent)
            user = self._fetch_user_public(conn, int(row["id"]))
            return {"user": user, "session": session}

    def authenticate_token(self, raw_token: str | None) -> dict | None:
        if not raw_token:
            return None
        t_hash = hash_token(raw_token)
        now = utc_now_iso()
        with self.db.connect() as conn:
            row = conn.execute(
                """
                SELECT s.id AS session_id, s.csrf_token, s.expires_at, u.*
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ?
                """,
                (t_hash,),
            ).fetchone()
            if not row:
                return None
            if row["expires_at"] < now:
                conn.execute("DELETE FROM sessions WHERE id = ?", (row["session_id"],))
                return None
            conn.execute(
                "UPDATE sessions SET last_seen_at = ? WHERE id = ?",
                (now, row["session_id"]),
            )
            return {
                "session_id": int(row["session_id"]),
                "csrf_token": row["csrf_token"],
                "user": {
                    "id": int(row["id"]),
                    "username": row["username"],
                    "display_name": row["display_name"],
                    "is_admin": bool(row["is_admin"]),
                    "is_test_account": bool(row["is_test_account"]),
                    "timezone": row["timezone"],
                    "tz_offset_minutes": int(row["tz_offset_minutes"]),
                    "created_at": row["created_at"],
                },
            }

    def logout(self, raw_token: str | None) -> None:
        if not raw_token:
            return
        with self.db.connect() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (hash_token(raw_token),))

    def revoke_all_sessions(self, user_id: int) -> int:
        with self.db.connect() as conn:
            cur = conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            return cur.rowcount

    def change_password(self, user_id: int, current_password: str, new_password: str, user_agent: str = "") -> dict:
        err = validate_password(new_password)
        if err:
            raise AuthError(err, 400)
        with self.db.connect() as conn:
            row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user_id,)).fetchone()
            if not row or not verify_password(current_password, row["password_hash"]):
                raise AuthError("Текущий пароль указан неверно.", 401)
            new_hash = hash_password(new_password, self.pbkdf2_iterations)
            conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (new_hash, user_id))
            # Revoke old sessions and issue a fresh one for the current device
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
            return self._create_session(conn, user_id, user_agent)

    def create_invite(self, admin_user_id: int, max_uses: int = 1, expires_days: int | None = 7) -> dict:
        max_uses = max(1, min(100, int(max_uses)))
        code = "DM-" + generate_token(6).upper().replace("-", "").replace("_", "")[:10]
        now_dt = datetime.now(timezone.utc).replace(microsecond=0)
        expires_at = None
        if expires_days is not None and int(expires_days) > 0:
            expires_at = (now_dt + timedelta(days=min(365, int(expires_days)))).isoformat()
        with self.db.connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO invites (code, created_by, max_uses, uses_count, expires_at, created_at)
                VALUES (?, ?, ?, 0, ?, ?)
                """,
                (code, admin_user_id, max_uses, expires_at, now_dt.isoformat()),
            )
            return {
                "id": int(cur.lastrowid),
                "code": code,
                "max_uses": max_uses,
                "uses_count": 0,
                "expires_at": expires_at,
                "created_at": now_dt.isoformat(),
            }

    def list_invites(self) -> list[dict]:
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT id, code, max_uses, uses_count, expires_at, created_at "
                "FROM invites ORDER BY id DESC LIMIT 50"
            ).fetchall()
            return [dict(r) for r in rows]

    def delete_invite(self, invite_id: int) -> bool:
        with self.db.connect() as conn:
            cur = conn.execute("DELETE FROM invites WHERE id = ?", (invite_id,))
            return cur.rowcount > 0

    def _create_session(self, conn, user_id: int, user_agent: str) -> dict:
        raw_token = generate_token(32)
        csrf_token = generate_token(24)
        now_dt = datetime.now(timezone.utc).replace(microsecond=0)
        now_iso = now_dt.isoformat()
        expires_at = (now_dt + timedelta(days=self.session_days)).isoformat()
        # Automatic session table hygiene: purge expired tokens and cap active sessions per user
        conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now_iso,))
        conn.execute(
            """
            INSERT INTO sessions (
                user_id, token_hash, csrf_token, user_agent, created_at, expires_at, last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                hash_token(raw_token),
                csrf_token,
                (user_agent or "")[:200],
                now_iso,
                expires_at,
                now_iso,
            ),
        )
        conn.execute(
            """
            DELETE FROM sessions
            WHERE user_id = ? AND id NOT IN (
                SELECT id FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT ?
            )
            """,
            (user_id, user_id, self.MAX_ACTIVE_SESSIONS_PER_USER),
        )
        return {"raw_token": raw_token, "csrf_token": csrf_token, "expires_at": expires_at}

    def _fetch_user_public(self, conn, user_id: int) -> dict:
        row = conn.execute(
            "SELECT id, username, display_name, is_admin, is_test_account, "
            "timezone, tz_offset_minutes, created_at FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        return {
            "id": int(row["id"]),
            "username": row["username"],
            "display_name": row["display_name"],
            "is_admin": bool(row["is_admin"]),
            "is_test_account": bool(row["is_test_account"]),
            "timezone": row["timezone"],
            "tz_offset_minutes": int(row["tz_offset_minutes"]),
            "created_at": row["created_at"],
        }
