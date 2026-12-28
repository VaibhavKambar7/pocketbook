#!/usr/bin/env bash
# Enable durable public HTTPS for Pocketbook on the EC2 host via Caddy +
# Let's Encrypt, using the free sslip.io / nip.io hostnames that resolve to the
# instance's public IP. Run from the laptop (pocketbook/ source root) AFTER the
# EC2 security group allows inbound TCP 80 and 443 from the internet.
#
#   deploy/scripts/enable-public-https.sh
#
# Only Caddy's :80/:443 become public. Pocketbook's own web container stays on
# 127.0.0.1:8090; Swing and all other ports are untouched.
set -euo pipefail

D="${POCKETBOOK_ACCESS_DIR:-$HOME/Desktop/pocketbook-aws-access}"
PBSSH="$D/pb-ssh.sh"
SRC_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HOST_A="pocketbook.16.179.124.95.sslip.io"
HOST_B="pocketbook.16.179.124.95.nip.io"

echo "[1/4] installing edge Caddyfile + compose on EC2..."
cat "$SRC_ROOT/deploy/edge/compose.yml" | "$PBSSH" 'mkdir -p /home/ubuntu/pocketbook-edge && cat > /home/ubuntu/pocketbook-edge/compose.yml'
cat "$SRC_ROOT/deploy/edge/Caddyfile" | "$PBSSH" 'cat > /home/ubuntu/pocketbook-edge/Caddyfile'

echo "[2/4] (re)starting Caddy edge (obtains/renews Let's Encrypt certificates)..."
"$PBSSH" 'cd /home/ubuntu/pocketbook-edge && sudo docker compose -p pocketbook-edge up -d --force-recreate --wait --wait-timeout 120 2>&1 | tail -4'

echo "[3/4] waiting for HTTPS health on both free hostnames..."
ok_a=0; ok_b=0
for i in $(seq 1 18); do
  if [ "$ok_a" = 0 ] && curl -fsS -m 6 "https://$HOST_A/api/health" >/dev/null 2>&1; then ok_a=1; fi
  if [ "$ok_b" = 0 ] && curl -fsS -m 6 "https://$HOST_B/api/health" >/dev/null 2>&1; then ok_b=1; fi
  [ "$ok_a" = 1 ] && [ "$ok_b" = 1 ] && break
  sleep 5
done

echo "[4/4] result:"
echo "  https://$HOST_A  health=$([ "$ok_a" = 1 ] && echo OK || echo pending)"
echo "  https://$HOST_B  health=$([ "$ok_b" = 1 ] && echo OK || echo pending)"
if [ "$ok_a" = 0 ] && [ "$ok_b" = 0 ]; then
  echo "No certificate yet. Check that EC2 security group sg-0fa4d344900afd572 allows inbound TCP 80 and 443 from 0.0.0.0/0." >&2
  echo "Recent Caddy logs:" >&2
  "$PBSSH" 'sudo docker logs --tail 25 pocketbook-caddy 2>&1 | cut -c1-200' >&2 || true
  exit 1
fi
echo "Public HTTPS enabled. Use the healthy URL(s) above; the app still requires login."
