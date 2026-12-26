FROM python:3.12-alpine

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DAYMARK_HOST=0.0.0.0 \
    DAYMARK_PORT=8080 \
    DAYMARK_DATA_DIR=/app/data \
    DAYMARK_SECURE_COOKIES=auto \
    DAYMARK_TRUST_PROXY=1 \
    PUID=1000 \
    PGID=1000

WORKDIR /app

# tzdata: official IANA timezones for accurate day boundaries (Europe/Moscow, Europe/Samara, etc.)
# su-exec: 10KB privilege drop so host ./data bind-mount permissions always match PUID:PGID cleanly
RUN apk add --no-cache tzdata su-exec \
    && addgroup -g 1000 -S daymark \
    && adduser -u 1000 -S -G daymark daymark

COPY docker-entrypoint.sh /app/docker-entrypoint.sh
COPY server.py ./
COPY backend ./backend
COPY frontend ./frontend

RUN chmod +x /app/docker-entrypoint.sh \
    && mkdir -p /app/data/backups /app/data/avatars \
    && chown -R daymark:daymark /app

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD python3 -c "import json, urllib.request; d = json.loads(urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=3).read()); assert d.get('status') == 'ok' and d.get('db_ok') is True" || exit 1

ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["python3", "server.py"]
