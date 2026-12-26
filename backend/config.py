"""Runtime configuration loaded from environment variables with safe defaults."""

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"


def get_config() -> dict:
    data_dir = Path(os.environ.get("DAYMARK_DATA_DIR", str(BASE_DIR / "data")))
    db_path = Path(os.environ.get("DAYMARK_DB_PATH", str(data_dir / "daymark.db")))
    backup_dir = data_dir / "backups"
    return {
        "host": os.environ.get("DAYMARK_HOST", "0.0.0.0"),
        "port": int(os.environ.get("DAYMARK_PORT", "8080")),
        "data_dir": data_dir,
        "db_path": db_path,
        "backup_dir": backup_dir,
        "secure_cookies": os.environ.get("DAYMARK_SECURE_COOKIES", "auto").lower(),
        "trust_proxy": os.environ.get("DAYMARK_TRUST_PROXY", "1") == "1",
        "session_days": int(os.environ.get("DAYMARK_SESSION_DAYS", "30")),
        "pbkdf2_iterations": int(os.environ.get("DAYMARK_PBKDF2_ITERS", "600000")),
        "default_tz": os.environ.get("DAYMARK_TZ", "UTC"),
    }
