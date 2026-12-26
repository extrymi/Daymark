"""
Daymark HTTP Server (zero external dependencies, Python stdlib ThreadingHTTPServer).
Serves both the REST API (/api/*) and the static modular frontend (frontend/).

Production hardening:
- Per-connection socket timeout (30s) so idle keep-alive clients never hang worker threads
- Clean suppression of client disconnect errors (BrokenPipeError / ConnectionResetError)
- Unhandled exception safety net returning structured JSON 500 instead of dropping sockets
- True graceful SIGTERM/SIGINT shutdown: stops accepting new requests, waits for in-flight
  transactions to commit, closes sockets, and checkpoints WAL into daymark.db cleanly.
"""

import json
import mimetypes
from pathlib import Path
import signal
import sys
import threading
import traceback
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from backend.api import APIResponse, DaymarkAPI
from backend.config import FRONTEND_DIR, get_config
from backend.db import Database
from backend.security import SECURITY_HEADERS


class DaymarkHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = False
    block_on_close = True


def make_handler(api: DaymarkAPI, config: dict, frontend_dir: Path = FRONTEND_DIR):
    session_max_age = int(config["session_days"]) * 86400
    secure_mode = config["secure_cookies"]
    trust_proxy = bool(config["trust_proxy"])

    class DaymarkHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        timeout = 30

        def log_message(self, fmt, *args):
            # Clean concise access log without leaking tokens
            sys.stderr.write(f"[daymark] {self.address_string()} - {fmt % args}\n")

        def _client_ip(self) -> str:
            if trust_proxy:
                real_ip = self.headers.get("X-Real-IP", "").strip()
                if real_ip:
                    return real_ip
                fwd = self.headers.get("X-Forwarded-For", "")
                if fwd:
                    # Single-proxy deployment: trust the rightmost hop appended by Caddy/Nginx,
                    # preventing external clients from spoofing the leftmost entry to bypass rate limits.
                    hops = [h.strip() for h in fwd.split(",") if h.strip()]
                    if hops:
                        return hops[-1]
            return self.client_address[0] if self.client_address else "unknown"

        def _is_https(self) -> bool:
            if secure_mode in ("1", "true"):
                return True
            if secure_mode in ("0", "false"):
                return False
            if trust_proxy:
                proto = self.headers.get("X-Forwarded-Proto", "").lower()
                if proto == "https":
                    return True
            return False

        def _parse_cookies(self) -> dict:
            raw = self.headers.get("Cookie", "")
            if not raw:
                return {}
            c = SimpleCookie()
            try:
                c.load(raw)
            except Exception:
                return {}
            return {k: m.value for k, m in c.items()}

        def _send_security_headers(self):
            for k, v in SECURITY_HEADERS.items():
                self.send_header(k, v)

        def _safe_write(self, data: bytes) -> None:
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def _handle_api(self, method: str, head_only: bool = False):
            parsed = urlsplit(self.path)
            try:
                content_length = int(self.headers.get("Content-Length", "0") or "0")
            except ValueError:
                content_length = 0
            if content_length < 0 or content_length > 6 * 1024 * 1024:
                err_bytes = json.dumps({"error": "Слишком большой запрос."}, ensure_ascii=False).encode("utf-8")
                self.send_response(413)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(err_bytes)))
                self._send_security_headers()
                self.end_headers()
                self._safe_write(err_bytes)
                return

            body_bytes = self.rfile.read(content_length) if content_length > 0 else b""
            lower_headers = {k.lower(): v for k, v in self.headers.items()}

            try:
                resp = api.dispatch(
                    method=method,
                    path=parsed.path,
                    query_string=parsed.query,
                    body_bytes=body_bytes,
                    headers=lower_headers,
                    cookies=self._parse_cookies(),
                    client_ip=self._client_ip(),
                )
            except Exception:
                traceback.print_exc(file=sys.stderr)
                resp = APIResponse({"error": "Внутренняя ошибка сервера Daymark."}, 500)

            if resp.raw_bytes is not None:
                payload_bytes = resp.raw_bytes
                content_type = resp.content_type or "application/octet-stream"
            else:
                payload_bytes = json.dumps(resp.data, ensure_ascii=False).encode("utf-8")
                content_type = "application/json; charset=utf-8"

            self.send_response(resp.status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload_bytes)))
            if "Cache-Control" not in resp.extra_headers:
                self.send_header("Cache-Control", "no-store")
            self._send_security_headers()
            for hk, hv in resp.extra_headers.items():
                self.send_header(hk, hv)

            secure_attr = "; Secure" if self._is_https() else ""
            if resp.set_cookie:
                self.send_header(
                    "Set-Cookie",
                    f"daymark_session={resp.set_cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age={session_max_age}{secure_attr}",
                )
            elif resp.clear_cookie:
                self.send_header(
                    "Set-Cookie",
                    f"daymark_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{secure_attr}",
                )
            self.end_headers()
            if not head_only:
                self._safe_write(payload_bytes)

        def _serve_static(self, head_only: bool = False):
            parsed = urlsplit(self.path)
            rel = parsed.path.lstrip("/") or "index.html"
            target = (frontend_dir / rel).resolve()
            root_resolved = frontend_dir.resolve()
            if target != root_resolved and not target.is_relative_to(root_resolved):
                self.send_error(403, "Forbidden")
                return
            if target.is_dir():
                target = target / "index.html"
            if not target.exists():
                if "." not in Path(rel).name:
                    target = root_resolved / "index.html"
                else:
                    self.send_error(404, "Not Found")
                    return

            data = target.read_bytes()
            ctype, _ = mimetypes.guess_type(str(target))
            if target.suffix == ".js":
                ctype = "application/javascript; charset=utf-8"
            elif target.suffix == ".css":
                ctype = "text/css; charset=utf-8"
            elif target.suffix == ".html":
                ctype = "text/html; charset=utf-8"
            elif target.suffix == ".json":
                ctype = "application/json; charset=utf-8"
            elif not ctype:
                ctype = "application/octet-stream"

            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header(
                "Cache-Control",
                "no-cache" if target.suffix in (".html", ".js", ".css") else "public, max-age=3600",
            )
            self._send_security_headers()
            self.end_headers()
            if not head_only:
                self._safe_write(data)

        def do_HEAD(self):
            if self.path.startswith("/api/"):
                self._handle_api("GET", head_only=True)
            else:
                self._serve_static(head_only=True)

        def do_GET(self):
            if self.path.startswith("/api/"):
                self._handle_api("GET")
            else:
                self._serve_static()

        def do_POST(self):
            if self.path.startswith("/api/"):
                self._handle_api("POST")
            else:
                self.send_error(405)

        def do_PATCH(self):
            if self.path.startswith("/api/"):
                self._handle_api("PATCH")
            else:
                self.send_error(405)

        def do_PUT(self):
            if self.path.startswith("/api/"):
                self._handle_api("PUT")
            else:
                self.send_error(405)

        def do_DELETE(self):
            if self.path.startswith("/api/"):
                self._handle_api("DELETE")
            else:
                self.send_error(405)

    return DaymarkHandler


def create_server(config: dict | None = None, api: DaymarkAPI | None = None) -> DaymarkHTTPServer:
    cfg = config or get_config()
    if api is None:
        db = Database(cfg["db_path"], cfg["backup_dir"])
        api = DaymarkAPI(
            db,
            pbkdf2_iterations=cfg["pbkdf2_iterations"],
            session_days=cfg["session_days"],
        )
    handler = make_handler(api, cfg)
    server = DaymarkHTTPServer((cfg["host"], cfg["port"]), handler)
    server.daymark_api = api
    return server


def main():
    cfg = get_config()
    server = create_server(cfg)
    shutting_down = threading.Event()

    def _shutdown(signum, _frame):
        if shutting_down.is_set():
            return
        shutting_down.set()
        sys.stderr.write(f"\n[daymark] Signal {signum} received: draining active requests and checkpointing SQLite...\n")
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGINT, _shutdown)
    sys.stderr.write(f"[daymark] Running on http://{cfg['host']}:{cfg['port']} (DB: {cfg['db_path']})\n")
    try:
        server.serve_forever()
    finally:
        server.server_close()
        try:
            server.daymark_api.db.checkpoint()
            sys.stderr.write("[daymark] SQLite WAL checkpoint complete. Clean exit.\n")
        except Exception:
            traceback.print_exc(file=sys.stderr)


if __name__ == "__main__":
    main()
