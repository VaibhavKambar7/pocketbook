#!/usr/bin/env bash
# Rebuild and redeploy Pocketbook on EC2 WITHOUT touching the server .env,
# the SQLite database or backups. Run from the laptop (pocketbook/ source root).
#
#   deploy/scripts/update-aws.sh
#
# Keeps: /home/ubuntu/pocketbook/.env (root 600), data/ (user DB), backups/, Swing.
# Does:  sync source -> rebuild image on EC2 -> recreate web+worker -> health check.
set -euo pipefail

D="${POCKETBOOK_ACCESS_DIR:-$HOME/Desktop/pocketbook-aws-access}"
PBSSH="$D/pb-ssh.sh"
SRC_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$SRC_ROOT"

echo "[1/4] syncing source to EC2 (excluding deps, builds, data, env, tests, local docs)..."
COPYFILE_DISABLE=1 tar -czf - \
  --exclude node_modules --exclude .next --exclude ./.git \
  --exclude data --exclude backups --exclude './data' --exclude './backups' \
  --exclude 'deploy/migration' --exclude 'deploy/local' \
  --exclude '.env' --exclude '.env.local' --exclude '.env.example' \
  --exclude tests --exclude 'scripts/verify-live.ts' --exclude next-env.d.ts --exclude '*.tsbuildinfo' \
  . | "$PBSSH" 'sudo sh -c "mkdir -p /home/ubuntu/pocketbook/app && find /home/ubuntu/pocketbook/app -mindepth 1 -delete && tar -xzf - -C /home/ubuntu/pocketbook/app && find /home/ubuntu/pocketbook/app -name \"._*\" -delete && chown -R ubuntu:ubuntu /home/ubuntu/pocketbook/app"'

echo "[2/4] installing server-side scripts/runbook (env + data untouched)..."
"$PBSSH" 'sudo install -o root -g root -m 755 /home/ubuntu/pocketbook/app/deploy/scripts/backup.sh /home/ubuntu/pocketbook/scripts/backup.sh && sudo install -o root -g root -m 755 /home/ubuntu/pocketbook/app/deploy/scripts/remote-env.sh /home/ubuntu/pocketbook/scripts/remote-env.sh && sudo install -o root -g root -m 644 /home/ubuntu/pocketbook/app/deploy/README.md /home/ubuntu/pocketbook/README.md'

echo "[3/4] building image and recreating containers on EC2 (this takes ~1-2 min)..."
"$PBSSH" 'cd /home/ubuntu/pocketbook/app && sudo docker compose -p pocketbook build 2>&1 | tail -6 && sudo docker compose -p pocketbook up -d --wait --wait-timeout 180 2>&1 | tail -6'

echo "[4/4] smoke checks on EC2..."
"$PBSSH" 'sudo docker ps --filter name=pocketbook --format "{{.Names}}\t{{.Status}}\t{{.Ports}}"; curl -fsS http://127.0.0.1:8090/api/health; echo; sudo docker exec pocketbook-web sh -c "printf %s \"\$POCKETBOOK_PASSWORD_HASH\" | wc -c" | xargs echo "env hash length:"'

echo "update complete. AWS URL (laptop tunnel): http://localhost:${PB_AWS_LOCAL_PORT:-8091}"
