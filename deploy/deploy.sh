#!/usr/bin/env bash
# Atomic, zero-data-loss deployer & updater for Daymark over SSH.
#
# Safety architecture:
# 1. Runs full local syntax + unit test suite BEFORE touching the server.
# 2. Separates code (<DEPLOY_DIR>/app) from user database (<DEPLOY_DIR>/data).
#    Code updates physically CANNOT overwrite or delete <DEPLOY_DIR>/data.
# 3. Triggers an online integrity-checked SQLite pre-deploy backup if already running.
# 4. Streams code into app.new -> atomically swaps app -> app.prev (1-command --rollback).
# 5. Rebuilds container without `-f` (preserving docker-compose.override.yml hardening)
#    and verifies live `/api/health` (`db_ok: true`).

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

ENV_FILE="${DEPLOY_ENV_FILE:-$ROOT_DIR/deploy/.env.deploy}"
if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  source "$ENV_FILE"
fi

DEPLOY_HOST="${DEPLOY_HOST:-}"
DEPLOY_DIR="${DEPLOY_DIR:-/mnt/storage/daymark}"
DEPLOY_PORT="${DEPLOY_PORT:-8894}"
DEPLOY_TZ="${DEPLOY_TZ:-UTC}"

if [ -z "$DEPLOY_HOST" ]; then
  echo "Ошибка: не задан DEPLOY_HOST." >&2
  echo "Скопируйте deploy/.env.deploy.example -> deploy/.env.deploy и укажите SSH-адрес сервера." >&2
  exit 1
fi

if [ "${1:-}" = "--rollback" ]; then
  echo "[1/2] Откат кода на предыдущую версию ($DEPLOY_HOST:$DEPLOY_DIR)..."
  ssh "$DEPLOY_HOST" "set -euo pipefail
    cd '$DEPLOY_DIR'
    test -d app.prev || { echo 'Нет app.prev для отката!' >&2; exit 1; }
    rm -rf app.failed
    mv app app.failed
    mv app.prev app
    docker compose up -d --build
  "
  echo "[2/2] Проверка здоровья после отката..."
  ssh "$DEPLOY_HOST" "curl -fsS --retry 10 --retry-delay 1 --retry-connrefused http://127.0.0.1:${DEPLOY_PORT}/api/health"
  echo ""
  echo "Откат успешно завершён."
  exit 0
fi

echo "[1/5] Локальная проверка синтаксиса и автотестов перед деплоем..."
python3 -m py_compile server.py backend/*.py tests/*.py
if command -v node >/dev/null 2>&1; then
  for f in frontend/js/*.js; do
    node --check "$f"
  done
fi
python3 -W error::ResourceWarning -m unittest discover -s tests -q

echo "[2/5] Подготовка структуры папок и страховочный снапшот БД на $DEPLOY_HOST..."
ssh "$DEPLOY_HOST" "set -euo pipefail
  mkdir -p '$DEPLOY_DIR/app' '$DEPLOY_DIR/data'
  chmod 700 '$DEPLOY_DIR/data'
  if [ ! -f '$DEPLOY_DIR/.env' ]; then
    printf 'PUID=%s\nPGID=%s\nDAYMARK_BIND_PORT=%s\nDAYMARK_TZ=%s\nDAYMARK_SECURE_COOKIES=auto\nDAYMARK_TRUST_PROXY=1\nDAYMARK_SESSION_DAYS=30\n' \
      \"\$(id -u)\" \"\$(id -g)\" '$DEPLOY_PORT' '$DEPLOY_TZ' > '$DEPLOY_DIR/.env'
    chmod 600 '$DEPLOY_DIR/.env'
  fi
  if [ \"\$(docker inspect -f '{{.State.Running}}' daymark 2>/dev/null || true)\" = 'true' ]; then
    docker exec daymark python3 -c \"from backend.config import get_config; from backend.db import Database; c = get_config(); p = Database(c['db_path'], c['backup_dir']).create_snapshot('pre_deploy'); print('Создан снапшот перед обновлением:', p.name)\"
  fi
"

echo "[3/5] Установка compose-файлов (только если ещё не созданы на сервере)..."
scp -q deploy/docker-compose.prod.yml deploy/docker-compose.override.yml "$DEPLOY_HOST:/tmp/"
ssh "$DEPLOY_HOST" "set -euo pipefail
  if [ ! -f '$DEPLOY_DIR/docker-compose.yml' ]; then
    mv /tmp/docker-compose.prod.yml '$DEPLOY_DIR/docker-compose.yml'
  else
    rm -f /tmp/docker-compose.prod.yml
  fi
  if [ ! -f '$DEPLOY_DIR/docker-compose.override.yml' ]; then
    mv /tmp/docker-compose.override.yml '$DEPLOY_DIR/docker-compose.override.yml'
  else
    rm -f /tmp/docker-compose.override.yml
  fi
  chmod 644 '$DEPLOY_DIR/docker-compose.yml' '$DEPLOY_DIR/docker-compose.override.yml'
"

echo "[4/5] Атомарная отправка только кода в $DEPLOY_DIR/app (папка data/ не затрагивается)..."
tar -czf - \
  --exclude='__pycache__' \
  --exclude='*.pyc' \
  --exclude='.DS_Store' \
  Dockerfile docker-entrypoint.sh .dockerignore server.py backend frontend \
| ssh "$DEPLOY_HOST" "set -euo pipefail
  cd '$DEPLOY_DIR'
  rm -rf app.new
  mkdir -p app.new
  tar -xzf - -C app.new
  chmod 755 app.new/docker-entrypoint.sh
  rm -rf app.prev
  if [ -d app ]; then
    mv app app.prev
  fi
  mv app.new app
"

echo "[5/5] Пересборка контейнера и проверка здоровья сервиса и SQLite..."
ssh "$DEPLOY_HOST" "set -euo pipefail
  cd '$DEPLOY_DIR'
  docker compose config -q
  docker compose up -d --build
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if out=\$(curl -fsS http://127.0.0.1:${DEPLOY_PORT}/api/health 2>/dev/null); then
      echo \"Ответ /api/health: \$out\"
      echo \"\$out\" | grep -q '\"db_ok\": true' && exit 0
    fi
    sleep 1
  done
  echo 'Ошибка: сервис не прошёл проверку здоровья!' >&2
  docker compose logs --tail 40 >&2
  exit 1
"

echo "Готово! Daymark успешно обновлён и работает на $DEPLOY_HOST (127.0.0.1:${DEPLOY_PORT})."
