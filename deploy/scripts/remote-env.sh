#!/usr/bin/env bash
# Runs ON THE EC2 HOST as root. Builds /home/ubuntu/pocketbook/.env (root:root 0600)
# from the repository template:
#   - reads the bcrypt password hash from STDIN (never argv, never printed)
#   - optionally reuses the existing AI provider key from the host's Swing env
#     (/home/ubuntu/swing/.env) WITHOUT printing it; only non-secret provider/model
#     names are echoed
#
# Environment inputs:
#   PB_AI_PROVIDER   groq | gemini | none      (default: groq: fast, verified from EC2)
#   PB_EMBEDDINGS    on | off | auto           (default: auto -> on only for gemini)
#   PB_AI_MODEL      override chat model id
#   PB_EMBED_MODEL   override embedding model id
#   PB_ALLOW_PAID    true | false              (default false; never for OpenCode unless intended)
#   PB_X_FALLBACK    true | off                (default: keep template's true)
#   PB_FORCE         1 to overwrite an existing .env (previous one is kept as .env.bak-<stamp>)
#   PB_SWING_ENV     default /home/ubuntu/swing/.env
#   PB_OUT           default /home/ubuntu/pocketbook/.env
#   PB_TEMPLATE      default /home/ubuntu/pocketbook/app/deploy/.env.template
set -euo pipefail
umask 077

OUT="${PB_OUT:-/home/ubuntu/pocketbook/.env}"
TEMPLATE="${PB_TEMPLATE:-/home/ubuntu/pocketbook/app/deploy/.env.template}"
SWING_ENV="${PB_SWING_ENV:-/home/ubuntu/swing/.env}"
PROVIDER="${PB_AI_PROVIDER:-groq}"
EMBEDDINGS="${PB_EMBEDDINGS:-auto}"
ALLOW_PAID="${PB_ALLOW_PAID:-false}"
X_FALLBACK="${PB_X_FALLBACK:-}"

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

# Reads KEY=VALUE from a dotenv-style file and prints only the value.
read_kv() {
  python3 - "$1" "$2" <<'PY'
import sys
path, key = sys.argv[1], sys.argv[2]
try:
    for line in open(path, encoding="utf-8"):
        s = line.strip()
        if s.startswith(key + "="):
            v = s.split("=", 1)[1].strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
                v = v[1:-1]
            if v:
                sys.stdout.write(v)
            break
except FileNotFoundError:
    pass
PY
}

AI_BASE=""
AI_KEY=""
AI_MODEL=""
EMB_BASE=""
EMB_MODEL=""

case "${PROVIDER}" in
  gemini)
    [ "${EMBEDDINGS}" = "auto" ] && EMBEDDINGS="on"
    AI_BASE="https://generativelanguage.googleapis.com/v1beta/openai/"
    AI_MODEL="${PB_AI_MODEL:-gemini-3.8-flash}"
    AI_KEY="$(read_kv "${SWING_ENV}" GEMINI_API_KEY)"
    if [ "${EMBEDDINGS}" = "on" ]; then
      EMB_BASE="https://generativelanguage.googleapis.com/v1beta/openai/"
      EMB_MODEL="${PB_EMBED_MODEL:-gemini-embedding-001}"
    fi
    ;;
  groq)
    [ "${EMBEDDINGS}" = "auto" ] && EMBEDDINGS="off"
    if [ "${EMBEDDINGS}" = "on" ]; then
      echo "Groq has no embeddings API and Pocketbook uses one API key for chat + embeddings; use PB_AI_PROVIDER=gemini for embeddings=true or set PB_EMBEDDINGS=off." >&2
      exit 1
    fi
    AI_BASE="https://api.groq.com/openai/v1"
    AI_MODEL="${PB_AI_MODEL:-openai/gpt-oss-20b}"
    AI_KEY="$(read_kv "${SWING_ENV}" GROQ_API_KEY)"
    ;;
  none)
    [ "${EMBEDDINGS}" = "auto" ] && EMBEDDINGS="off"
    ;;
  *)
    echo "Unknown PB_AI_PROVIDER: ${PROVIDER} (use gemini|groq|none)" >&2
    exit 1
    ;;
esac

if [ "${PROVIDER}" != "none" ] && [ -z "${AI_KEY}" ]; then
  echo "Provider ${PROVIDER} selected but its API key was not found in ${SWING_ENV}." >&2
  exit 1
fi

if [ ! -e "${OUT}" ]; then
  [ "$(id -u)" = "0" ] && install -d -o root -g root -m 755 "$(dirname "${OUT}")" || mkdir -p "$(dirname "${OUT}")"
else
  cp -p "${OUT}" "${OUT}.bak-$(date -u +%Y%m%d-%H%M%S)"
fi

python3 - "${TEMPLATE}" "${OUT}" "${PB_HASH}" "${AI_BASE}" "${AI_KEY}" "${AI_MODEL}" "${EMB_BASE}" "${EMB_MODEL}" "${ALLOW_PAID}" "${X_FALLBACK}" <<'PY'
import os, sys
(template, out, pw_hash, ai_base, ai_key, ai_model, emb_base, emb_model, allow_paid, x_fallback) = sys.argv[1:11]

updates = {
    "POCKETBOOK_PASSWORD_HASH": pw_hash,
    "POCKETBOOK_AI_BASE_URL": ai_base,
    "POCKETBOOK_AI_API_KEY": ai_key,
    "POCKETBOOK_AI_MODEL": ai_model,
    "POCKETBOOK_EMBEDDING_BASE_URL": emb_base,
    "POCKETBOOK_EMBEDDING_MODEL": emb_model,
    "POCKETBOOK_AI_ALLOW_PAID": allow_paid,
}
if x_fallback:
    updates["POCKETBOOK_X_THIRD_PARTY_FALLBACK"] = x_fallback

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
    if key not in seen and key != "POCKETBOOK_X_THIRD_PARTY_FALLBACK":
        result.append(f"{key}={value}")

fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f:
    f.write("\n".join(result) + "\n")
PY
if [ "$(id -u)" = "0" ]; then
  chown root:root "${OUT}"
fi
chmod 600 "${OUT}"

# Non-secret summary only.
echo "Wrote ${OUT} ($(id -un):$(id -gn) mode $(stat -c %a "${OUT}"))."
echo "AI provider=${PROVIDER} chat_model=${AI_MODEL:-<disabled>} embeddings=${EMB_MODEL:-<disabled>} embeddings_mode=${EMBEDDINGS} allow_paid=${ALLOW_PAID}"
[ -n "${AI_KEY}" ] && echo "AI key: present (reused from $(basename "${SWING_ENV}"); value not shown)"
true
