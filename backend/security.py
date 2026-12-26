"""
Security primitives for Daymark:
- PBKDF2-SHA256 password hashing (600k iterations, 16-byte random salt)
- Server-stored hashed session tokens + per-session CSRF token
- Sliding-window in-memory rate limiter for auth endpoints
- Strict security headers & input sanitization helpers
"""

import hashlib
import hmac
import secrets
import threading
import time
from collections import defaultdict, deque


def hash_password(password: str, iterations: int = 600_000) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"pbkdf2_sha256${iterations}${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, iter_s, salt_hex, dk_hex = stored_hash.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        iterations = int(iter_s)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
    except (ValueError, TypeError):
        return False
    computed = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return hmac.compare_digest(computed, expected)


def generate_token(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def constant_time_equals(a: str, b: str) -> bool:
    if not isinstance(a, str) or not isinstance(b, str):
        return False
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


class RateLimiter:
    """Thread-safe, memory-bounded sliding window rate limiter (IP & key based)."""

    def __init__(self, max_attempts: int = 10, window_seconds: int = 300, max_keys: int = 4096):
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self.max_keys = max(64, int(max_keys))
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def _evict_expired_locked(self, cutoff: float) -> None:
        stale = [k for k, dq in self._hits.items() if not dq or dq[-1] <= cutoff]
        for k in stale:
            self._hits.pop(k, None)
        if len(self._hits) >= self.max_keys:
            oldest_key = min(self._hits, key=lambda k: self._hits[k][-1])
            self._hits.pop(oldest_key, None)

    def check_and_record(self, key: str) -> tuple[bool, int]:
        """Returns (allowed, retry_after_seconds)."""
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            if key not in self._hits and len(self._hits) >= self.max_keys // 2:
                self._evict_expired_locked(cutoff)
            q = self._hits.get(key)
            if q is None:
                if len(self._hits) >= self.max_keys:
                    self._evict_expired_locked(cutoff)
                q = deque()
                self._hits[key] = q
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= self.max_attempts:
                retry_after = max(1, int(self.window_seconds - (now - q[0])))
                return False, retry_after
            q.append(now)
            return True, 0

    def reset(self, key: str | None = None) -> None:
        with self._lock:
            if key is None:
                self._hits.clear()
            else:
                self._hits.pop(key, None)


SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self'; "
        "img-src 'self' data:; "
        "font-src 'self'; "
        "connect-src 'self'; "
        "frame-ancestors 'none'; "
        "base-uri 'self'; "
        "form-action 'self'"
    ),
}


def validate_username(username: str) -> str | None:
    if not isinstance(username, str):
        return "Имя пользователя должно быть строкой."
    u = username.strip()
    if len(u) < 3 or len(u) > 32:
        return "Имя пользователя должно быть от 3 до 32 символов."
    for ch in u:
        if not (ch.isalnum() or ch in ("_", "-", ".")):
            return "Допустимы только буквы, цифры и символы _ - ."
    return None


def validate_password(password: str) -> str | None:
    if not isinstance(password, str):
        return "Пароль должен быть строкой."
    if len(password) < 8:
        return "Пароль должен быть не короче 8 символов."
    if len(password) > 128:
        return "Пароль слишком длинный (максимум 128 символов)."
    return None
