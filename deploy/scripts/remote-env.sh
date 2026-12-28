#!/usr/bin/env bash
# Runs ON THE EC2 HOST as root. Builds /home/ubuntu/pocketbook/.env (root:root 0600)
# from the local deployment template:
#   - reads the bcrypt password hash from STDIN (never argv, never printed)
#   - leaves every AI / embedding variable EMPTY: inference stays OFF by default
#   - never reads or copies any provider credentials (Swing env is not touched)
#
# Defaults: POCKETBOOK_AI_API_KEY=, POCKETBOOK_AI_BASE_URL=, POCKETBOOK_AI_MODEL=,
# POCKETBOOK_EMBEDDING_*= (all blank from the template), POCKETBOOK_AI_ALLOW_PAID=false.
# Pocketbook then uses deterministic fetched titles, extractive summaries and
# SQLite FTS5 keyword search only (enrichmentStatus=not_configured).
# Do not enable Groq/Gemini/paid inference; the free OpenCode API was not usable
# from AWS (see FREE_RETRIEVAL_SPIKE.md). If AI is ever enabled, edit .env
# manually after an approved provider decision.
#
# Environment inputs:
#   PB_FORCE  1 to overwrite an existing .env (previous one is kept as .env.bak-<stamp>)
#   PB_OUT    default /home/ubuntu/pocketbook/.env
#   PB_TEMPLATE default /home/ubuntu/pocketbook/app/deploy/.env.template
set -euo pipefail
umask 077

OUT="${PB_OUT:-/home/ubuntu/pocketbook/.env}"
TEMPLATE="${PB_TEMPLATE:-/home/ubuntu/pocketbook/app/deploy/.env.template}"

if [ -e "${OUT}" ] && [ "${PB_FORCE:-0}" != "1" ]; then
  echo "Refusing to overwrite existing ${OUT} (set PB_FORCE=1 to replace; old file is backed up)." >&2
  exit 1
fi
[ -f "${TEMPLATE}" ] || { echo "Missing template: ${TEMPLATE}" >&2; exit 1; }

IFS= read -r PB_HASH || true
PB_HASH="${PB_HASH%$'\r'}"
case "${PB_HASH}" in
  \$2a\$*|\$2b\$*|\$2y\$*) ;;
  *) echo "STDIN must be a bcrypt hash of the login password (generated locally, never printed)." >&2; exit 1 ;;
esac

if [ ! -e "${OUT}" ]; then
  [ "$(id -u)" = "0" ] && install -d -o root -g root -m 755 "$(dirname "${OUT}")" || mkdir -p "$(dirname "${OUT}")"
else
  cp -p "${OUT}" "${OUT}.bak-$(date -u +%Y%m%d-%H%M%S)"
fi

python3 - "${TEMPLATE}" "${OUT}" "${PB_HASH}" <<'PY'
import os, sys
template, out, pw_hash = sys.argv[1:4]
# AI/embedding settings are forced empty/off regardless of anything else in the template.
updates = {
    "POCKETBOOK_PASSWORD_HASH": pw_hash,
    "POCKETBOOK_AI_BASE_URL": "",
    "POCKETBOOK_AI_API_KEY": "",
    "POCKETBOOK_AI_MODEL": "",
    "POCKETBOOK_AI_ALLOW_PAID": "false",
    "POCKETBOOK_EMBEDDING_BASE_URL": "",
    "POCKETBOOK_EMBEDDING_MODEL": "",
}

lines = open(template, encoding="utf-8").read().splitlines()
seen = set()
result = []
for line in lines:
    key = line.split("=", 1)[0].strip() if "=" in line and not line.lstrip().startswith("#") else None
    if key in updates:
        result.append(f"{key}={updates[key]}")
        seen.add(key)
    else:
        result.append(line)
for key, value in updates.items():
    if key not in seen:
        result.append(f"{key}={value}")

fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f:
    f.write("\n".join(result) + "\n")
PY

if [ "$(id -u)" = "0" ]; then
  chown root:root "${OUT}"
fi
chmod 600 "${OUT}"

echo "Wrote ${OUT} ($(id -un):$(id -gn) mode $(stat -c %a "${OUT}" 2>/dev/null || echo 600))."
echo "AI: off (all POCKETBOOK_AI_* / EMBEDDING_* blank; allow_paid=false); no provider credentials were read or copied."
