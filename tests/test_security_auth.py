"""Comprehensive security, auth, CSRF, rate-limit, SQLi, and HTTP header tests."""

import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path

from backend.api import DaymarkAPI
from backend.db import Database
from backend.security import hash_password, verify_password
from server import create_server


class TestSecurityAndAuth(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test.db"
        self.db = Database(self.db_path)
        # Use lower PBKDF2 iterations in unit tests for speed while verifying full algorithm
        self.api = DaymarkAPI(self.db, pbkdf2_iterations=10_000, rate_limit_max=5, rate_limit_window=60)

    def tearDown(self):
        self.tmp.cleanup()

    def _call(self, method, path, body=None, token=None, csrf=None, ip="127.0.0.1"):
        body_bytes = json.dumps(body).encode("utf-8") if body is not None else b""
        headers = {"user-agent": "unittest"}
        if csrf:
            headers["x-csrf-token"] = csrf
        cookies = {"daymark_session": token} if token else {}
        return self.api.dispatch(method, path, "", body_bytes, headers, cookies, ip)

    def test_password_hashing_salted_and_verified(self):
        h1 = hash_password("StrongPass123!", iterations=10_000)
        h2 = hash_password("StrongPass123!", iterations=10_000)
        self.assertNotEqual(h1, h2)
        self.assertTrue(verify_password("StrongPass123!", h1))
        self.assertFalse(verify_password("WrongPass123!", h1))
        self.assertFalse(verify_password("StrongPass123!", "corrupted$hash"))

    def test_first_user_admin_and_invite_only_mode(self):
        r1 = self._call("POST", "/api/auth/register", {
            "username": "hero_admin",
            "password": "Password123!",
            "display_name": "Админ",
        })
        self.assertEqual(r1.status, 201)
        self.assertTrue(r1.data["user"]["is_admin"])
        admin_tok = r1.set_cookie
        admin_csrf = r1.data["csrf_token"]

        # Switch to invite-only mode
        sw = self._call("PATCH", "/api/admin/registration-mode", {"mode": "invite"}, token=admin_tok, csrf=admin_csrf)
        self.assertEqual(sw.status, 200)
        self.assertEqual(sw.data["registration_mode"], "invite")

        # Registration without invite is blocked
        blocked = self._call("POST", "/api/auth/register", {
            "username": "stranger",
            "password": "Password123!",
        }, ip="10.0.0.2")
        self.assertEqual(blocked.status, 403)

        # Create 1-use invite
        inv = self._call("POST", "/api/admin/invites", {"max_uses": 1, "expires_days": 7}, token=admin_tok, csrf=admin_csrf)
        self.assertEqual(inv.status, 201)
        code = inv.data["invite"]["code"]

        # Valid invite succeeds and creates non-admin user
        r2 = self._call("POST", "/api/auth/register", {
            "username": "friend1",
            "password": "Password123!",
            "invite_code": code,
        }, ip="10.0.0.3")
        self.assertEqual(r2.status, 201)
        self.assertFalse(r2.data["user"]["is_admin"])

        # Reusing exhausted invite fails
        r3 = self._call("POST", "/api/auth/register", {
            "username": "friend2",
            "password": "Password123!",
            "invite_code": code,
        }, ip="10.0.0.4")
        self.assertEqual(r3.status, 403)

        # Non-admin blocked from admin endpoints
        adm_denied = self._call("GET", "/api/admin/overview", token=r2.set_cookie)
        self.assertEqual(adm_denied.status, 403)

    def test_csrf_protection_enforced_on_mutations(self):
        r = self._call("POST", "/api/auth/register", {"username": "csrf_user", "password": "Password123!"})
        tok = r.set_cookie
        csrf = r.data["csrf_token"]

        # Missing CSRF -> 403
        no_csrf = self._call("PATCH", "/api/settings", {"display_name": "Hacked"}, token=tok)
        self.assertEqual(no_csrf.status, 403)

        # Wrong CSRF -> 403
        bad_csrf = self._call("PATCH", "/api/settings", {"display_name": "Hacked"}, token=tok, csrf="wrong-token")
        self.assertEqual(bad_csrf.status, 403)

        # Valid CSRF -> 200
        ok = self._call("PATCH", "/api/settings", {"display_name": "ValidName"}, token=tok, csrf=csrf)
        self.assertEqual(ok.status, 200)
        self.assertEqual(ok.data["user"]["display_name"], "ValidName")

    def test_rate_limiting_blocks_bruteforce(self):
        self._call("POST", "/api/auth/register", {"username": "victim", "password": "Password123!"}, ip="10.0.0.9")
        for _ in range(5):
            resp = self._call("POST", "/api/auth/login", {"username": "victim", "password": "WrongPassword!"}, ip="192.168.1.50")
            self.assertEqual(resp.status, 401)
        blocked = self._call("POST", "/api/auth/login", {"username": "victim", "password": "WrongPassword!"}, ip="192.168.1.50")
        self.assertEqual(blocked.status, 429)
        self.assertIn("Retry-After", blocked.extra_headers)

    def test_password_change_and_logout_all_revoke_sessions(self):
        r1 = self._call("POST", "/api/auth/register", {"username": "multi", "password": "OldPassword1!"})
        tok1, csrf1 = r1.set_cookie, r1.data["csrf_token"]

        r2 = self._call("POST", "/api/auth/login", {"username": "multi", "password": "OldPassword1!"})
        tok2 = r2.set_cookie

        # Change password -> old sessions revoked, fresh session issued
        ch = self._call("POST", "/api/auth/change-password", {
            "current_password": "OldPassword1!",
            "new_password": "NewPassword2!",
        }, token=tok1, csrf=csrf1)
        self.assertEqual(ch.status, 200)
        new_tok, new_csrf = ch.set_cookie, ch.data["csrf_token"]

        self.assertEqual(self._call("GET", "/api/dashboard", token=tok1).status, 401)
        self.assertEqual(self._call("GET", "/api/dashboard", token=tok2).status, 401)
        self.assertEqual(self._call("GET", "/api/dashboard", token=new_tok).status, 200)

        # Logout all revokes fresh session too
        lo = self._call("POST", "/api/auth/logout-all", token=new_tok, csrf=new_csrf)
        self.assertEqual(lo.status, 200)
        self.assertEqual(self._call("GET", "/api/dashboard", token=new_tok).status, 401)

    def test_sql_injection_is_inert(self):
        r = self._call("POST", "/api/auth/register", {"username": "safeuser", "password": "Password123!"})
        tok, csrf = r.set_cookie, r.data["csrf_token"]
        evil = "'; DROP TABLE users; --"
        res = self._call("POST", "/api/exercises", {"name": evil, "unit": "reps", "difficulty": 1.0}, token=tok, csrf=csrf)
        self.assertEqual(res.status, 201)
        self.assertEqual(res.data["exercise"]["name"], evil)
        # Users table is completely intact
        self.assertEqual(self.api.auth.user_count(), 1)

    def test_live_http_headers_secure_cookie_and_traversal_block(self):
        cfg = {
            "host": "127.0.0.1",
            "port": 0,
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
            resp = conn.getresponse()
            body = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(resp.status, 200)
            self.assertEqual(body["status"], "ok")
            self.assertEqual(resp.getheader("X-Frame-Options"), "DENY")
            self.assertEqual(resp.getheader("X-Content-Type-Options"), "nosniff")
            self.assertIn("default-src 'self'", resp.getheader("Content-Security-Policy"))

            # Behind HTTPS reverse proxy -> Set-Cookie includes Secure + HttpOnly + SameSite=Lax
            payload = json.dumps({"username": "proxyuser", "password": "Password123!"})
            conn.request(
                "POST",
                "/api/auth/register",
                body=payload,
                headers={"Content-Type": "application/json", "X-Forwarded-Proto": "https"},
            )
            r_reg = conn.getresponse()
            r_reg.read()
            self.assertEqual(r_reg.status, 201)
            cookie_hdr = r_reg.getheader("Set-Cookie") or ""
            self.assertIn("HttpOnly", cookie_hdr)
            self.assertIn("SameSite=Lax", cookie_hdr)
            self.assertIn("Secure", cookie_hdr)

            # Path traversal attempt blocked
            conn.request("GET", "/../server.py")
            r_trav = conn.getresponse()
            r_trav.read()
            self.assertIn(r_trav.status, (403, 404))
            conn.close()
        finally:
            srv.shutdown()
            srv.server_close()

    def test_avatar_upload_magic_bytes_isolation_and_delete(self):
        import base64

        r1 = self._call("POST", "/api/auth/register", {"username": "hero1", "password": "Password123!"})
        t1, csrf1 = r1.set_cookie, r1.data["csrf_token"]
        r2 = self._call("POST", "/api/auth/register", {"username": "hero2", "password": "Password123!"})
        t2, csrf2 = r2.set_cookie, r2.data["csrf_token"]

        # Dashboard exposes rank table muscle_specs & default avatar_url=None
        dash = self._call("GET", "/api/dashboard", token=t1)
        self.assertEqual(dash.status, 200)
        self.assertIn("muscle_specs", dash.data["catalog"])
        self.assertEqual(len(dash.data["catalog"]["subranks"]), 15)
        self.assertIsNone(dash.data["settings"]["avatar_url"])

        # Reject fake SVG/HTML payload disguised with image/png data URL
        svg_fake = "data:image/png;base64," + base64.b64encode(b"<svg onload=alert(1)></svg>").decode()
        bad = self._call("POST", "/api/avatar", {"data_url": svg_fake}, token=t1, csrf=csrf1)
        self.assertEqual(bad.status, 400)

        # Reject oversized (>2MB) payload
        huge = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * (2 * 1024 * 1024 + 10)).decode()
        too_big = self._call("POST", "/api/avatar", {"data_url": huge}, token=t1, csrf=csrf1)
        self.assertEqual(too_big.status, 400)

        # Valid 1x1 PNG accepted
        valid_png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII="
        )
        ok = self._call(
            "POST",
            "/api/avatar",
            {"data_url": "data:image/png;base64," + base64.b64encode(valid_png).decode()},
            token=t1,
            csrf=csrf1,
        )
        self.assertEqual(ok.status, 201)
        avatar_url = ok.data["avatar_url"]
        self.assertTrue(avatar_url.startswith("/api/avatar/u"))

        # Owner (hero1) can fetch their avatar binary with image/png
        got = self._call("GET", avatar_url, token=t1)
        self.assertEqual(got.status, 200)
        self.assertEqual(got.content_type, "image/png")
        self.assertEqual(got.raw_bytes, valid_png)

        # Non-admin other user (hero2) CANNOT fetch hero1's avatar
        denied = self._call("GET", avatar_url, token=t2)
        self.assertEqual(denied.status, 403)

        # Unauthenticated request rejected
        unauth = self._call("GET", avatar_url)
        self.assertEqual(unauth.status, 401)

        # Delete avatar removes file and clears settings
        deleted = self._call("DELETE", "/api/avatar", token=t1, csrf=csrf1)
        self.assertEqual(deleted.status, 200)
        self.assertIsNone(deleted.data["avatar_url"])
        gone = self._call("GET", avatar_url, token=t1)
        self.assertEqual(gone.status, 404)

    def test_spoofed_xff_blocked_and_head_method_supported(self):
        cfg = {
            "host": "127.0.0.1",
            "port": 0,
            "db_path": self.db_path,
            "backup_dir": Path(self.tmp.name) / "backups",
            "secure_cookies": "auto",
            "trust_proxy": True,
            "session_days": 30,
            "pbkdf2_iterations": 5_000,
        }
        srv = create_server(cfg, api=self.api)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            # 1) HTTP HEAD works cleanly for curl -I / reverse-proxy health checks
            conn.request("HEAD", "/api/health")
            rh = conn.getresponse()
            self.assertEqual(rh.status, 200)
            self.assertEqual(rh.read(), b"")
            self.assertEqual(rh.getheader("Cross-Origin-Opener-Policy"), "same-origin")
            self.assertEqual(rh.getheader("Cross-Origin-Resource-Policy"), "same-origin")

            conn.request("HEAD", "/")
            rs = conn.getresponse()
            self.assertEqual(rs.status, 200)
            self.assertEqual(rs.read(), b"")

            # 2) Rotating spoofed leftmost X-Forwarded-For values CANNOT bypass IP rate limit
            # when reverse proxy appends the true peer IP (203.0.113.77) on the right
            statuses = []
            for idx in range(7):
                bad_login = json.dumps({"username": f"user_{idx}", "password": "WrongPassword!"})
                conn.request(
                    "POST",
                    "/api/auth/login",
                    body=bad_login,
                    headers={
                        "Content-Type": "application/json",
                        "X-Forwarded-For": f"198.51.100.{idx + 1}, 203.0.113.77",
                    },
                )
                rl = conn.getresponse()
                rl.read()
                statuses.append(rl.status)
            # self.api has rate_limit_max=5 -> first 5 return 401, 6th+ must hit 429!
            self.assertEqual(statuses[:5], [401, 401, 401, 401, 401])
            self.assertEqual(statuses[5], 429)
            conn.close()
        finally:
            srv.shutdown()
            srv.server_close()

    def test_rate_limiter_memory_cap_and_session_hygiene(self):
        from backend.security import RateLimiter

        rl = RateLimiter(max_attempts=3, window_seconds=300, max_keys=64)
        for i in range(400):
            rl.check_and_record(f"flood_ip:{i}")
        self.assertLessEqual(len(rl._hits), 64)

        # Register user and issue 35 logins -> capped to MAX_ACTIVE_SESSIONS_PER_USER (30)
        self._call("POST", "/api/auth/register", {"username": "capuser", "password": "Password123!"})
        for i in range(35):
            self.api.auth.login("capuser", "Password123!", user_agent=f"dev-{i}")
        with self.db.connect(readonly=True) as conn:
            cnt = int(conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0])
        self.assertLessEqual(cnt, self.api.auth.MAX_ACTIVE_SESSIONS_PER_USER)


if __name__ == "__main__":
    unittest.main()
