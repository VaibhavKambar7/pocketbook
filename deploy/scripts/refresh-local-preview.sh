#!/usr/bin/env bash
# Rebuild the local production build and restart the LOCAL Mac preview on
# http://localhost:8090 WITHOUT touching the local SQLite database or the
# login credentials file. Run only when no other agent is building (.next is shared).
#
# Requires: ~/Desktop/pocketbook-aws-access/credentials.txt (mode 600).
set -euo pipefail

D="${POCKETBOOK_ACCESS_DIR:-$HOME/Desktop/pocketbook-aws-access}"
SRC_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$SRC_ROOT"

echo "[1/4] stopping local preview (web + worker)..."
if [ -f "$D/local-preview.pids" ]; then
  # shellcheck disable=SC1090
  eval "$(cat "$D/local-preview.pids")"
  [ -n "${WEB_PID:-}" ] && kill "$WEB_PID" 2>/dev/null || true
  [ -n "${WORKER_PID:-}" ] && kill "$WORKER_PID" 2>/dev/null || true
fi
sleep 1
# stop anything else still listening on 127.0.0.1:8090 that is our next server
OLD="$(lsof -nP -tiTCP:8090 -sTCP:LISTEN 2>/dev/null || true)"
[ -n "$OLD" ] && kill $OLD 2>/dev/null || true

echo "[2/4] building Next.js production bundle locally..."
npm run build 2>&1 | tail -8

echo "[3/4] starting local preview on http://localhost:8090 (same DB + credentials)..."
PB_HASH="$(node -e 'const fs=require("fs"),b=require("bcryptjs");const m=/^password: (.*)$/m.exec(fs.readFileSync(process.argv[1],"utf8"));if(!m)process.exit(1);process.stdout.write(b.hashSync(m[1],12))' "$D/credentials.txt")"
export POCKETBOOK_DATA_DIR="$SRC_ROOT/data" POCKETBOOK_DB_PATH="$SRC_ROOT/data/pocketbook.db" POCKETBOOK_PASSWORD_HASH="$PB_HASH" \
  POCKETBOOK_COOKIE_SECURE=auto POCKETBOOK_TRUSTED_ORIGINS="http://localhost:8090,http://127.0.0.1:8090" \
  POCKETBOOK_X_THIRD_PARTY_FALLBACK=true POCKETBOOK_AI_BASE_URL= POCKETBOOK_AI_API_KEY= POCKETBOOK_AI_MODEL= \
  POCKETBOOK_EMBEDDING_BASE_URL= POCKETBOOK_EMBEDDING_MODEL= POCKETBOOK_AI_ALLOW_PAID=false \
  NODE_ENV=production HOSTNAME=127.0.0.1 PORT=8090
unset PB_HASH
umask 077
nohup node_modules/.bin/next start -H 127.0.0.1 -p 8090 > "$D/local-web.log" 2>&1 &
WEB_PID=$!
nohup node_modules/.bin/tsx worker/index.ts > "$D/local-worker.log" 2>&1 &
WORKER_PID=$!
echo "WEB_PID=$WEB_PID WORKER_PID=$WORKER_PID" > "$D/local-preview.pids"
sleep 3

echo "[4/4] smoke check..."
curl -fsS http://127.0.0.1:8090/api/health; echo
echo "local preview restarted (DB preserved): http://localhost:8090"
