#!/usr/bin/env bash
# Consistent online backup of the Pocketbook SQLite database (WAL-safe).
#
# Runs on the EC2 host as root (systemd timer or manual `sudo systemctl start
# pocketbook-backup.service`). Uses SQLite's online backup API inside the web
# container, verifies integrity with PRAGMA integrity_check, compresses and
# stores the archive outside the shared data dir, root-only (mode 600), and
# keeps the newest KEEP archives.
#
# Overridable for drills/tests: PB_WEB_CONTAINER, PB_DB_PATH, PB_BACKUP_DIR, PB_BACKUP_KEEP.
set -euo pipefail

WEB_CONTAINER="${PB_WEB_CONTAINER:-pocketbook-web}"
DB_PATH="${PB_DB_PATH:-/data/pocketbook.db}"
BACKUP_DIR="${PB_BACKUP_DIR:-/home/ubuntu/pocketbook/backups}"
KEEP="${PB_BACKUP_KEEP:-14}"

STAMP="$(date -u +%Y%m%d-%H%M%S)"
FINAL_ARCHIVE="${BACKUP_DIR}/pocketbook-db-${STAMP}.sqlite.gz"
CONTAINER_TMP="/tmp/pocketbook-backup.sqlite"
HOST_TMP="$(mktemp -d /tmp/pocketbook-backup-XXXXXX)"

umask 077
mkdir -p "${BACKUP_DIR}"

cleanup() {
  rm -rf "${HOST_TMP}" 2>/dev/null || true
  docker exec "${WEB_CONTAINER}" rm -f "${CONTAINER_TMP}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

if [ "$(docker inspect -f '{{.State.Running}}' "${WEB_CONTAINER}" 2>/dev/null || true)" != "true" ]; then
  echo "Pocketbook web container ${WEB_CONTAINER} is not running; skipping backup" >&2
  exit 1
fi

# 1) Online, transactionally consistent copy (reads through the WAL).
docker exec "${WEB_CONTAINER}" rm -f "${CONTAINER_TMP}"
docker exec "${WEB_CONTAINER}" sqlite3 "${DB_PATH}" ".timeout 15000" ".backup '${CONTAINER_TMP}'"

# 2) Verify the copy before it leaves the container.
INTEGRITY="$(docker exec "${WEB_CONTAINER}" sqlite3 "${CONTAINER_TMP}" "PRAGMA integrity_check;")"
if [ "${INTEGRITY}" != "ok" ]; then
  echo "Backup verification failed: integrity_check returned: ${INTEGRITY}" >&2
  exit 1
fi
TABLES="$(docker exec "${WEB_CONTAINER}" sqlite3 "${CONTAINER_TMP}" "SELECT count(*) FROM sqlite_master WHERE type='table';")"
if [ "${TABLES:-0}" -lt 1 ]; then
  echo "Backup verification failed: no tables found in copied database" >&2
  exit 1
fi

# 3) Copy out, compress, store root-only.
# Stream the copy out (docker cp cannot see files on the container tmpfs with a read-only rootfs).
docker exec "${WEB_CONTAINER}" cat "${CONTAINER_TMP}" > "${HOST_TMP}/db.sqlite"
docker exec "${WEB_CONTAINER}" rm -f "${CONTAINER_TMP}" >/dev/null 2>&1 || true
gzip -9 -c "${HOST_TMP}/db.sqlite" > "${HOST_TMP}/db.sqlite.gz"
mv "${HOST_TMP}/db.sqlite.gz" "${FINAL_ARCHIVE}"
chmod 600 "${FINAL_ARCHIVE}"

# 4) Retention: keep the KEEP most recent archives.
ls -1t "${BACKUP_DIR}"/pocketbook-db-*.sqlite.gz 2>/dev/null | tail -n +"$((KEEP + 1))" | while IFS= read -r old; do
  rm -f -- "${old}"
done

echo "Backup OK: ${FINAL_ARCHIVE} ($(du -h "${FINAL_ARCHIVE}" | cut -f1), ${TABLES} tables, integrity=ok)"
