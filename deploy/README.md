# Pocketbook — EC2 deployment runbook

Pocketbook replaces Linkding on the existing Swing EC2 server. It is a single-user
bookmarking app: instant save, SQLite FTS5 keyword search (+ optional semantic search),
and a separate background worker for fetching and (optionally) AI enrichment.

**Access decision (user, 2026-12-28):** start with laptop access over an SSH tunnel
(`http://localhost:8090` → loopback `127.0.0.1:8090` on EC2). No domain, no public
HTTP/HTTPS listener, no public plaintext auth. HTTPS for phone/PWA use is explicitly
deferred; see [HTTPS, PWA and phone access](#9-https-pwa-and-phone-access-deferred).

**Status:** deployment assets prepared; the app is deployed only after the reciprocal
cross-review, then verified with the [post-deploy checklist](#8-post-deploy-verification-checklist).

---

## 1. Host facts (verified 2026-12-28)

| Item | Value |
| --- | --- |
| Host | `ubuntu@16.179.124.95` (EC2, private `ip-172-31-36-217`, `ap-southeast-2`) |
| SSH key | `~/Desktop/swing-aws-access/hacking.pem` (`ubuntu` has passwordless sudo) |
| OS / kernel | Ubuntu 24.04, `7.0.0-1014-aws`, x86_64, 2 vCPU |
| Memory | 1.9 GiB RAM + 4 GiB swap (`/swapfile`, `/swapfile2`); ~750 MiB RAM available before Pocketbook, 3.3 GiB swap free |
| Disk | 29 GB root, ~9.1 GB free before Pocketbook |
| Docker / Compose | 29.1.3 / v2.40.3 (`sudo docker compose`) |
| Public exposure | Only TCP 22 reachable from outside (AWS Security Group). UFW is inactive; Docker publishes loopback only. |
| Reverse proxy / domain / TLS | None installed. No domain. No `/etc/letsencrypt`. Instance public DNS: `ec2-16-179-124-95.ap-southeast-2.compute.amazonaws.com`. |
| Swing (untouched) | `swing-web-1` `127.0.0.1:3000`, `swing-db-1` `127.0.0.1:5434`, `swing-worker-1` (internal 3001). Never touch Swing's containers, volumes or Postgres. |
| Pocketbook port | `127.0.0.1:8090` on EC2 → container `3000` (loopback publish only) |

### Linkding removal record (2026-12-28 17:17–17:25 UTC)

Linkding was backed up, then removed at the user's request. Swing was not touched and
remained healthy (HTTP 200 on `127.0.0.1:3000`) before and after.

Retained backups (root-only, mode 600):

| Artifact | Server path | Laptop copy (`~/Desktop/linkding-aws-access/backups/`) | SHA-256 |
| --- | --- | --- | --- |
| Official `full_backup` zip (verified, `integrity_check=ok`, 2 bookmarks, 1 user) | `/home/ubuntu/linkding/backups/linkding-pre-removal-20261228-171747.zip` | `linkding-pre-removal-20261228-171747.zip` | `620c59d37ad3c39b2d3032e4accedabc967daf29635ab943117e582e0655c2ab` |
| Raw `data/` + config tar, taken with the container stopped | `/home/ubuntu/linkding/backups/linkding-data-pre-removal-20261228-171747.tar.gz` | `linkding-data-pre-removal-20261228-171747.tar.gz` | `a74f134cbaab7ab62d91efad7510d5ed5f6a9c452bbf8e06fd68c70aed1fcf28` |

Also retained on the server: the earlier `linkding-20261228-162426.zip`, and
`/home/ubuntu/linkding/` (data, backups, compose file, .env, README, scripts) for rollback.

Removed: `linkding` container and `linkding_default` Compose network, systemd
`linkding-backup.timer` + `linkding-backup.service` (disabled, unit files deleted),
`linkding` image, and the laptop's `127.0.0.1:9090` SSH tunnel. Nothing was pruned
globally in Docker. The laptop record lives at `~/Desktop/linkding-aws-access/README.md`.

---

## 2. Server layout

```text
/home/ubuntu/pocketbook/
├── app/          # synced source: compose.yml, Dockerfile, src/, worker/, package*.json, ...
├── data/         # owned ubuntu:ubuntu (uid/gid 1000), mode 700; mounted /data in web + worker
│   └── pocketbook.db (+ -wal, -shm)
├── backups/      # root:root, mode 700; pocketbook-db-YYYYMMDD-HHMMSS.sqlite.gz (root 600)
├── scripts/      # root:root 755; backup.sh, remote-env.sh
├── .env          # root:root, mode 600; secrets + runtime config (from deploy/.env.template)
└── README.md     # copy of this runbook
```

- Containers: `pocketbook-web` (Next.js, publishes `127.0.0.1:8090:3000`), `pocketbook-worker`
  (background fetch/enrich; no published ports). Both run the locally built image
  `pocketbook:local`, as non-root `node`, with `init`, `read_only` root filesystem,
  `cap_drop: ALL`, `no-new-privileges`, memory caps and log rotation.
- Both containers mount the same host `data/` directory at `/data`, so web and worker
  share one SQLite database in WAL mode (WAL works because both containers run on the
  same host kernel). Nothing else is mounted; `backups/` and `.env` are not visible inside
  containers.
- `deploy/`, `data/`, `backups/`, `.env` are excluded from the Docker build context. Git
  ignores `.env`, databases, backups and the migration export (which holds user bookmarks).
- Build inputs: Node pinned to `node:22.24-bookworm-slim` by tag + multi-arch digest in
  `Dockerfile`; npm dependencies pinned by `package-lock.json` (`npm ci`); SQLite via
  `better-sqlite3` built for that Node ABI inside the image.
- Compose file: `compose.yml` at the app root; run from any directory with
  `sudo docker compose -p pocketbook -f /home/ubuntu/pocketbook/app/compose.yml …`.

---

## 3. Configuration (`.env`)

`/home/ubuntu/pocketbook/.env` is generated from `deploy/.env.template` (§4.3), owned
`root:root` mode `600`, outside the app source tree, loaded via compose `env_file`.
Nothing in the repo, compose file or Dockerfile contains a secret.

| Variable | Value / notes |
| --- | --- |
| `POCKETBOOK_DATA_DIR` | `/data` |
| `POCKETBOOK_DB_PATH` | `/data/pocketbook.db` (WAL + `busy_timeout=5000`, idempotent schema migration on open) |
| `POCKETBOOK_PASSWORD_HASH` | bcrypt hash of the generated login password (preferred; only used at first boot while no user exists). Do not also set `POCKETBOOK_PASSWORD`. |
| `POCKETBOOK_SESSION_DAYS` | `30` |
| `POCKETBOOK_COOKIE_SECURE` | `auto` — Secure cookie only when the request is HTTPS. The loopback tunnel is HTTP, so laptop login works; behind HTTPS later the cookie becomes Secure automatically. Set `true` only when served exclusively over HTTPS. |
| `POCKETBOOK_TRUSTED_ORIGINS` | `http://localhost:8090,http://127.0.0.1:8090` (extra allowed CSRF Origins besides the request's own origin; add the HTTPS origin later) |
| `POCKETBOOK_AI_BASE_URL`, `POCKETBOOK_AI_API_KEY`, `POCKETBOOK_AI_MODEL` | optional OpenAI-compatible `/chat/completions` provider for grounded title/summary. Empty key = deterministic titles/extractive summaries (`enrichmentStatus: not_configured`). |
| `POCKETBOOK_EMBEDDING_BASE_URL`, `POCKETBOOK_EMBEDDING_MODEL` | optional OpenAI-compatible `/embeddings` provider for semantic search (shares `POCKETBOOK_AI_API_KEY`). Empty = FTS5 keyword-only search (fully functional). |
| `POCKETBOOK_X_THIRD_PARTY_FALLBACK` | default `true`: X/Twitter retrieval may use the public fxtwitter JSON mirror (sends the saved post URL to that third party). Set `off` to disable. |
| Everything else | defaults from `src/lib/config.ts`; see the template for commented tuning knobs. |

**AI providers.** Existing Swing provider credentials (`GEMINI_API_KEY`, `GROQ_API_KEY` in
`/home/ubuntu/swing/.env`, root-readable only) are reused for Pocketbook only with user
authorization, because reuse consumes the same provider quota as Swing. Verified live on
2026-12-28 without disclosing keys: both keys are accepted; Groq (`/openai/v1`, models
include `openai/gpt-oss-20b`) has no embeddings; Gemini's OpenAI-compatible endpoint
(`https://generativelanguage.googleapis.com/v1beta/openai/`) serves chat (e.g.
`gemini-3.8-flash`) and embeddings (`gemini-embedding-001`). Pocketbook uses one API key
for both AI and embeddings, so the single-provider option is **Gemini for both**; Groq
gives title/summary only (keyword search, no semantic search).

- **Never** treat the OpenCode subscription/free model as a generic OpenAI-compatible API.
  The backend guards this (`POCKETBOOK_AI_ALLOW_PAID`, OpenCode base-URL detection), and
  `FREE_RETRIEVAL_SPIKE.md` confirmed the free endpoint is not usable from AWS. Do not
  point `POCKETBOOK_AI_BASE_URL` at `opencode.ai`.

---

## 4. First-time deploy (after cross-review approval)

Run from the `pocketbook/` source directory on the laptop unless marked **ON EC2**.

### 4.1 Local access bundle

```sh
mkdir -p ~/Desktop/pocketbook-aws-access && chmod 700 ~/Desktop/pocketbook-aws-access

cat > ~/Desktop/pocketbook-aws-access/pb-ssh.sh <<'EOF'
#!/bin/sh
exec ssh -i "$HOME/Desktop/swing-aws-access/hacking.pem" -o IdentitiesOnly=yes \
  -o UserKnownHostsFile="$HOME/Desktop/swing-aws-access/known_hosts" \
  -o BatchMode=yes -o ConnectTimeout=15 ubuntu@16.179.124.95 "$@"
EOF
chmod 700 ~/Desktop/pocketbook-aws-access/pb-ssh.sh
PBSSH=~/Desktop/pocketbook-aws-access/pb-ssh.sh

install -m 700 deploy/scripts/connect-tunnel.sh ~/Desktop/pocketbook-aws-access/connect-tunnel.sh

# Login password: generated once, stored mode 600, never printed.
python3 - <<'PY'
import os, pathlib, secrets
p = pathlib.Path.home() / "Desktop/pocketbook-aws-access/credentials.txt"
p.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
if p.exists():
    raise SystemExit("credentials.txt already exists; refusing to overwrite")
fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
os.write(fd, ("username: (single user)\npassword: " + secrets.token_urlsafe(24) + "\nurl: http://localhost:8090\n").encode())
os.close(fd)
PY
```

### 4.2 Server directories + source sync

```sh
$PBSSH 'sudo install -d -o ubuntu -g ubuntu -m 700 /home/ubuntu/pocketbook/data &&
        sudo install -d -o root -g root -m 700 /home/ubuntu/pocketbook/backups &&
        sudo install -d -o root -g root -m 755 /home/ubuntu/pocketbook/scripts'

rsync -az --delete \
  --exclude node_modules --exclude .next --exclude data --exclude backups \
  --exclude .env --exclude .env.local --exclude deploy/migration --exclude deploy/local \
  --exclude .git \
  -e "$PBSSH" ./ "ubuntu@16.179.124.95:/home/ubuntu/pocketbook/app/"

$PBSSH 'sudo install -o root -g root -m 755 /home/ubuntu/pocketbook/app/deploy/scripts/backup.sh /home/ubuntu/pocketbook/scripts/backup.sh &&
        sudo install -o root -g root -m 755 /home/ubuntu/pocketbook/app/deploy/scripts/remote-env.sh /home/ubuntu/pocketbook/scripts/remote-env.sh &&
        sudo install -o root -g root -m 644 /home/ubuntu/pocketbook/app/deploy/README.md /home/ubuntu/pocketbook/README.md'
```

`deploy/migration/` (user bookmark export) is intentionally not synced to the server.

### 4.3 Build the image

```sh
$PBSSH 'cd /home/ubuntu/pocketbook/app && sudo docker compose -p pocketbook build 2>&1 | tail -25'
```

The first build installs npm dependencies and compiles Next.js + the native
`better-sqlite3` module inside the `node:22.24-bookworm-slim` base. Expect several minutes
on 2 vCPU / 1.9 GiB RAM + swap. If the build is killed for memory, stop only
`pocketbook-web`/`pocketbook-worker` during the build (they are not running yet on a
first deploy; on updates, `docker compose stop web worker` first) — never touch Swing.

### 4.4 Write `.env` with secrets (never echoed)

`deploy/scripts/remote-env.sh` runs as root on EC2, reads the template, takes the bcrypt
hash on **stdin**, and pulls the chosen provider key directly from `/home/ubuntu/swing/.env`
on the server into the new file. No secret is printed, put in argv, or committed.

```sh
# bcrypt hash (cost 12) of the generated password; computed locally, never printed
PW="$(sed -n 's/^password: //p' ~/Desktop/pocketbook-aws-access/credentials.txt)"
PB_HASH="$(printf '%s' "$PW" | node -e 'const b=require("bcryptjs");let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{if(!s)process.exit(1);process.stdout.write(b.hashSync(s,12))})')"
unset PW

# provider: gemini (chat + embeddings) | groq (chat only) | none (deterministic, no AI)
printf '%s' "$PB_HASH" | $PBSSH 'sudo PB_AI_PROVIDER=gemini PB_EMBEDDINGS=on bash /home/ubuntu/pocketbook/scripts/remote-env.sh'
unset PB_HASH

$PBSSH 'sudo stat -c "%U:%G %a %n" /home/ubuntu/pocketbook/.env'
# expect: root:root 600 /home/ubuntu/pocketbook/.env
```

To switch provider/model or rotate the login hash later, re-run with `PB_FORCE=1` (the
previous file is kept as `.env.bak-<UTC timestamp>`, mode 600), then recreate the containers
(§6). Use `PB_AI_PROVIDER=groq PB_EMBEDDINGS=off` for chat-only, or `PB_AI_PROVIDER=none`
to disable AI entirely.

### 4.5 Install and start the backup timer (ON EC2, via $PBSSH)

```sh
$PBSSH 'sudo install -o root -g root -m 644 /home/ubuntu/pocketbook/app/deploy/scripts/pocketbook-backup.service /etc/systemd/system/ &&
        sudo install -o root -g root -m 644 /home/ubuntu/pocketbook/app/deploy/scripts/pocketbook-backup.timer /etc/systemd/system/ &&
        sudo systemctl daemon-reload && sudo systemctl enable --now pocketbook-backup.timer &&
        systemctl list-timers pocketbook-backup.timer --no-pager'
```

Expected: next run at 03:40 UTC (+ up to 5 min delay), persistent catch-up enabled.

### 4.6 Start and smoke-check

```sh
$PBSSH 'cd /home/ubuntu/pocketbook/app && sudo docker compose -p pocketbook up -d --wait --wait-timeout 120 && sudo docker compose -p pocketbook ps'

$PBSSH 'sudo docker ps --filter name=pocketbook --format "{{.Names}}\t{{.Status}}\t{{.Ports}}" &&
        curl -fsS http://127.0.0.1:8090/api/health; echo;
        ss -tlnp | grep -E ":8090|:3000|:5434"'
```

Expected: `pocketbook-web` healthy, `pocketbook-worker` running/healthy; `/api/health`
returns `{"ok":true,...}`; `127.0.0.1:8090`, `127.0.0.1:3000` and `127.0.0.1:5434` are the
only app listeners; Swing containers still healthy. `docker compose up --wait` also
enforces the container healthchecks.

### 4.7 Open the laptop tunnel

```sh
~/Desktop/pocketbook-aws-access/connect-tunnel.sh &   # keep it open; Ctrl-C to close later
open http://localhost:8090
```

Log in with the password from `~/Desktop/pocketbook-aws-access/credentials.txt`.

---

## 5. Migration from Linkding

The two Linkding bookmarks are preserved in the backup zip/tar and exported to the
laptop-only `deploy/migration/linkding-export-20261228.json` (git-ignored):

1. `https://system-design-primer-czg.pages.dev/` — original Linkding title `System design primer`
2. `https://x.com/satyanadella/status/2137211713187713495?s=08` — original Linkding title `X`
   (X's logged-out page exposes no post text; Pocketbook never invents a title — it keeps a
   URL-derived placeholder and marks the bookmark `needs_content` unless a public source
   yields real content)

Option A — through the UI (2 bookmarks): open `http://localhost:8090`, paste each URL, Save.
Pocketbook strips the X `s=08` tracking parameter and stores the clean URL.

Option B — scripted, through the public API with a real login session:

```sh
POCKETBOOK_PASSWORD="$(sed -n 's/^password: //p' ~/Desktop/pocketbook-aws-access/credentials.txt)" \
  node deploy/scripts/migrate-linkding.mjs --apply
```

Dry run (default, no `--apply`) prints what would be saved. The script never prints the
password, cookie or CSRF token; it saves URLs only (Pocketbook fetches/enriches its own
title/summary; original Linkding title/description stay in the backup and export).
Re-running is safe: already-saved URLs return `200` with `X-Pocketbook-Deduped: true`.

---

## 6. Day-2 operations

```sh
# status / logs / health (via $PBSSH)
sudo docker ps --filter name=pocketbook
sudo docker logs --tail 100 pocketbook-web
sudo docker logs --tail 100 pocketbook-worker
curl -fsS http://127.0.0.1:8090/api/health

# restart only Pocketbook
sudo docker compose -p pocketbook -f /home/ubuntu/pocketbook/app/compose.yml restart

# stop / start Pocketbook (Swing unaffected)
sudo docker compose -p pocketbook -f /home/ubuntu/pocketbook/app/compose.yml stop
sudo docker compose -p pocketbook -f /home/ubuntu/pocketbook/app/compose.yml up -d --wait
```

**Update:** back up first (§7), sync new source (§4.2), then
`docker compose -p pocketbook build && docker compose -p pocketbook up -d --wait`.
**Config change:** edit `/home/ubuntu/pocketbook/.env` (or re-run `remote-env.sh` with
`PB_FORCE=1`), then `docker compose -p pocketbook up -d --force-recreate --wait`.

**Troubleshooting**

| Symptom | Check |
| --- | --- |
| web unhealthy | `docker logs pocketbook-web`; confirm `/data` writable by uid 1000; confirm `/home/ubuntu/pocketbook/.env` exists and is root-readable (compose). |
| worker restarting | `docker logs pocketbook-worker`; worker starts after web is healthy. |
| login says invalid | hash generated from exactly the password in `credentials.txt`; once the first user exists, changing the env hash alone does not change the login — use the backend's set-password script. |
| login returns 429 | expected after `POCKETBOOK_LOGIN_MAX_ATTEMPTS` (8) failures per client per 15 min, persisted in SQLite. |
| X bookmark `needs_content` | X blocks logged-out page content; check `POCKETBOOK_X_THIRD_PARTY_FALLBACK` and the acceptance note below. |
| `403 forbidden_origin` / `csrf_failed` | open the app at exactly `http://localhost:8090`; for any other host/port add its origin to `POCKETBOOK_TRUSTED_ORIGINS`. |

---

## 7. Backups and restore

- Script: `/home/ubuntu/pocketbook/scripts/backup.sh` (from `deploy/scripts/backup.sh`).
- Uses SQLite's online `.backup` API inside `pocketbook-web` (reads through the WAL →
  transactionally consistent), verifies `PRAGMA integrity_check = ok` and a non-empty
  schema, copies the file out with `docker cp`, gzips it to
  `/home/ubuntu/pocketbook/backups/pocketbook-db-YYYYMMDD-HHMMSS.sqlite.gz`
  (root:root, 600), and keeps the newest 14.
- Schedule: `pocketbook-backup.timer`, daily 03:40 UTC (+ up to 5 min jitter),
  `Persistent=true`; `pocketbook-backup.service` runs the script as root. Independent of
  Swing and of the removed Linkding units.
- Manual backup: `sudo systemctl start pocketbook-backup.service` (or
  `sudo /home/ubuntu/pocketbook/scripts/backup.sh`).
- Off-host copy (recommended after each deploy): pull the newest archive to the laptop
  (`sudo cat` over SSH, backups are root-only) into a mode-700 folder; verify with
  `shasum -a 256` on both sides.

### Restore procedure (real recovery)

```sh
# ON EC2
cd /home/ubuntu/pocketbook
ARCH=/home/ubuntu/pocketbook/backups/pocketbook-db-YYYYMMDD-HHMMSS.sqlite.gz

# 1) Extract + verify WITHOUT touching live data
TMP="$(mktemp -d)"
sudo gzip -dc "$ARCH" > "$TMP/db.sqlite"
sqlite3 "$TMP/db.sqlite" 'PRAGMA integrity_check;'                                    # must print: ok
sqlite3 "$TMP/db.sqlite" 'SELECT count(*) FROM sqlite_master WHERE type="table";'     # > 0

# 2) Stop ONLY Pocketbook (web + worker); Swing is untouched
sudo docker compose -p pocketbook -f app/compose.yml stop web worker

# 3) Replace the live database and drop stale WAL/SHM
sudo install -o 1000 -g 1000 -m 600 "$TMP/db.sqlite" data/pocketbook.db
sudo rm -f data/pocketbook.db-wal data/pocketbook.db-shm
rm -rf "$TMP"

# 4) Start and verify
sudo docker compose -p pocketbook -f app/compose.yml up -d --wait --wait-timeout 120
curl -fsS http://127.0.0.1:8090/api/health; echo
```

Then log in through the laptop tunnel, confirm the saved bookmarks are listed, and search.

### Restore drill (non-destructive)

Do steps 1 only and inspect the extracted copy in `/tmp` (never replace live data):
verify `integrity_check`, count `bookmarks`, `jobs`, `session` and FTS tables
(`sqlite_master`), run a sample `SELECT url,title,status FROM bookmarks`, then delete the
temp dir. This proves the archive is usable without interrupting production. A real
recovery follows steps 1–4 above.

**Rollback to Linkding (only if required):** Linkding is stopped and its image removed, but
its data and compose file remain at `/home/ubuntu/linkding/`. Re-pull the pinned digest
`ssbruecker/linkding:1.47.0@sha256:e35cb50e…` (full digest in
`~/Desktop/linkding-aws-access/README.md`), start its compose project on `127.0.0.1:9090`
(stop Pocketbook first to keep the memory budget safe), and verify `/health`. No Linkding
data was deleted.

---

## 8. Post-deploy verification checklist

Run after the reciprocal review passes, against the deployed loopback service (via tunnel
where login/session is needed). Nothing below has been marked done yet.

1. **Containers/health:** both containers healthy; `GET /api/health` → `{"ok":true,...}`;
   Pocketbook listens only on `127.0.0.1:8090`; public `16.179.124.95:8090` filtered.
2. **Auth:** anonymous `GET /api/bookmarks` → 401; wrong password → 401; failures beyond
   the limit → 429 with `Retry-After`; valid login sets `pb_session` (`HttpOnly`,
   `SameSite=Lax`, not `Secure` over the HTTP tunnel, `Secure` when HTTPS/forced).
3. **CSRF:** unsafe request without `X-CSRF-Token` → 403 `csrf_failed`; cross-site
   `Origin` → 403 `forbidden_origin`.
4. **Save + immediate persistence:** `POST /api/bookmarks` → 201, `status: pending`; row
   visible in the list immediately.
5. **Background title/content fetch + body search:** worker moves `pending → processing →
   ready` for an ordinary article; verify fetched title, non-empty `content`, summary, and
   that a word appearing only in the article body is found via `GET /api/bookmarks?q=<word>`
   with a relevance `excerpt`.
6. **Dedup:** saving the same URL (with `www.`, trailing slash, tracking params) → 200 +
   `X-Pocketbook-Deduped: true`, no new row/job.
7. **X URL acceptance:** save `https://x.com/GottliebEli/status/2110077216260608037` and
   verify **actual captured content + grounded title + searchable body text** in the app.
   Metadata-only (`needs_content`, placeholder title) is a limitation, **not** a pass.
8. **Persistence across restart:** restart only Pocketbook; session still valid (SQLite
   sessions), bookmarks + FTS/semantic index intact, worker resumes pending jobs.
9. **Backup:** manual backup succeeds, archive `integrity_check=ok`; non-destructive drill
   passes; off-host copy checksum matches.
10. **Swing untouched:** `swing-web-1`, `swing-worker-1`, `swing-db-1` healthy; Swing HTTP
    200 on `127.0.0.1:3000`; ports 3000/5434 unchanged.
11. **Secrets hygiene:** `.env` root:root 600 outside source; no secret values in logs; git
    contains no `.env`, DB, backup or migration export.

### X URL acceptance note (user requirement)

`https://x.com/GottliebEli/status/2110077216260608037` must end with actual captured
content, a grounded non-fabricated title, and searchable body text. The free-retrieval
spike (`FREE_RETRIEVAL_SPIKE.md`) showed X's logged-out pages are JS shells; the contract's
public X retrieval path is the public fxtwitter JSON mirror
(`POCKETBOOK_X_THIRD_PARTY_FALLBACK=true`) plus X's official oEmbed. No paid X API fallback
is authorized/approved. Verify live after deploy; if the mirror is rate-limited or returns
no post text, report the limitation instead of claiming acceptance. The earlier
`satyanadella` X Article link has no public body and is expected to stay `needs_content`
with a placeholder title (never a fabricated one).

---

## 9. HTTPS, PWA and phone access (deferred)

Per the user: **start with laptop access; add HTTPS later.** Current scope:

- Laptop: `http://localhost:8090` via SSH tunnel. That is a browser secure context, so the
  PWA manifest/service worker may register locally, and sessions/CSRF work over HTTP
  because `POCKETBOOK_COOKIE_SECURE=auto` (no `Secure` flag over HTTP) and the CSRF origin
  check allows the tunnel origin. CSRF and login protections are unchanged.
- Phone / remote: **not available and not verified.** PWA install and Web Share Target
  require a phone-reachable HTTPS origin. Nothing is publicly exposed; there is no domain,
  TLS certificate or reverse proxy. No public plaintext auth and no ephemeral public tunnel
  are used.
- The mobile PWA/share-target work is **prepared but unverified** until HTTPS exists; it is
  not a release blocker for the laptop-only phase.

When HTTPS is wanted, the viable routes on this EC2 host (only port 22 is open publicly;
no AWS CLI/console credentials exist on this machine; AWS does not issue browser-trusted
certs for the `ec2-*.amazonaws.com` name or a bare IP) are:

1. **User-owned domain (A record → 16.179.124.95) + Security Group ingress 443 (and 80 for
   ACME HTTP-01/redirect) + Caddy (or equivalent) on the host** terminating TLS in front of
   `127.0.0.1:8090` with automatic Let's Encrypt certificates. Then set
   `POCKETBOOK_TRUSTED_ORIGINS=https://<domain>` (keep localhost for the tunnel), keep
   `POCKETBOOK_COOKIE_SECURE=auto` (or `true`), and make the proxy overwrite
   `X-Forwarded-For`/`X-Real-IP` (the app trusts the first entry for login rate limiting)
   and set `X-Forwarded-Host`/`X-Forwarded-Proto`.
2. **User-owned domain on Cloudflare + Cloudflare Tunnel** (outbound-only connector, no
   Security Group change), with the same app-side origin/cookie settings.

Both require a domain and DNS access from the user. This deployment buys nothing, opens no
security-group ports, and exposes no plaintext HTTP publicly until the user chooses a route.
