# Pocketbook API contract (v1)

This file is the binding contract between the backend (`src/app/api/**`, `src/lib/**`, `worker/**`)
and the UI (`src/app/page.tsx`, `src/app/layout.tsx`, `src/components/**`).
The backend owns this file; the UI should build against it as written.

## Ground rules

- All endpoints live under `/api` on the same origin. No CORS headers are sent.
- Request and response bodies are JSON (`Content-Type: application/json; charset=utf-8`).
  Requests with a body must send `Content-Type: application/json`.
- All timestamps are ISO-8601 UTC strings (`new Date(ms).toISOString()`).
- IDs are opaque UUID strings. Treat them as opaque.
- Every API response is `Cache-Control: no-store`.
- Errors (any non-2xx response) always have this shape:

```json
{ "error": { "code": "invalid_url", "message": "Human readable, safe to display." } }
```

Error codes: `invalid_request`, `invalid_json`, `unsupported_media_type`, `payload_too_large`,
`invalid_url`, `invalid_cursor`, `unauthorized`, `invalid_credentials`, `rate_limited`,
`csrf_failed`, `forbidden_origin`, `not_found`, `method_not_allowed`, `internal_error`.

## Authentication

Single-user password login. A successful login creates an opaque server-side session and sets
the cookie `pb_session`:

- `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=<session seconds>` (default 30 days),
  `Secure` when the request is HTTPS (or forced by `POCKETBOOK_COOKIE_SECURE=true`).
- The cookie is the only credential. There is no Bearer token, no API key, no registration.
- Sessions live in SQLite, so they survive app restarts. Logout deletes the server-side session.

### CSRF

All unsafe requests (`POST`, `PATCH`, `DELETE`) are checked as follows:

1. **Origin check** (login included): if the `Origin` header is present it must match the request's
   own origin (derived from `Host` / `X-Forwarded-Host` + `X-Forwarded-Proto` / URL). Requests with
   `Sec-Fetch-Site: cross-site` are rejected. Failure: `403 forbidden_origin`.
2. **Session CSRF token** (everything except `POST /api/auth/login`): the request must send the
   header `X-CSRF-Token` equal to the `csrfToken` returned by login or `GET /api/auth/session`.
   Failure: `403 csrf_failed`.

So the UI flow is: call `GET /api/auth/session` on load -> if `authenticated`, keep `csrfToken` in
memory -> send `X-CSRF-Token: <csrfToken>` on every `POST`/`PATCH`/`DELETE`.
`fetch` same-origin sends cookies by default (`credentials: "same-origin"`).

### `POST /api/auth/login`

Body: `{ "password": "..." }`

- `200`: `{ "authenticated": true, "csrfToken": "<string>", "expiresAt": "<ISO>" }` + `Set-Cookie: pb_session=...`
- `401 invalid_credentials`: wrong password (or login is not configured yet).
- `400 invalid_request`: missing / non-string / empty password (or > 72 bytes).
- `429 rate_limited`: too many failed attempts from this client. `Retry-After` header in seconds.
  Default policy: 8 failed attempts per client per 15 minutes (sliding window, persisted in SQLite).
- `403 forbidden_origin` as described above.

The client IP is taken from `X-Forwarded-For` (first entry) / `X-Real-IP`, falling back to
`unknown`. Pocketbook is expected to run on loopback behind an SSH tunnel or a reverse proxy that
overwrites those headers.

### `POST /api/auth/logout`

Requires session + `X-CSRF-Token`. Deletes the session, clears the cookie.
`200`: `{ "ok": true }`. Safe to call when already logged out (cookie is cleared either way).

### `GET /api/auth/session`

- Authenticated: `200` `{ "authenticated": true, "csrfToken": "<string>", "expiresAt": "<ISO>" }`
- Not authenticated: `200` `{ "authenticated": false }`

Never returns 401; the UI can call it freely to decide between login and app.

### `GET /api/health`

Public (no auth). `200` `{ "ok": true, "aiConfigured": boolean, "embeddingsConfigured": boolean }`.
Contains no secrets; usable as a container health check.

## Bookmark objects

### `BookmarkListItem` (the canonical bookmark shape)

```jsonc
{
  "id": "uuid",
  "url": "https://x.com/satyanadella/status/2137211713187713495", // cleaned URL that was saved
  "title": "Post by @satyanadella",  // always a non-empty plain-text display title
  "description": "",                 // plain-text summary; "" until generated
  "author": "",                      // plain text, e.g. "Satya Nadella (@satyanadella)"; "" if unknown
  "source": "x.com",                 // hostname without leading "www." (e.g. "example.com")
  "status": "pending",               // see Status values below
  "error": null,                     // plain-text explanation when something went wrong; else null
  "createdAt": "2026-12-28T21:00:00.000Z",
  "updatedAt": "2026-12-28T21:00:00.000Z",
  "excerpt": "..."                   // plain text. With ?q= it is a query-relevance snippet; otherwise description or start of content; may be ""
}
```

All string fields are plain text (never HTML). **The UI must render them as text** (React does this
by default), never with `dangerouslySetInnerHTML`. Fetched pages are untrusted input.

`title` while `status === "pending"`: a placeholder derived only from the URL, e.g.
`Post by @satyanadella` (X post), `Reddit post`, or the hostname `example.com`. It is never empty.

### `BookmarkDetail` = `BookmarkListItem` + these fields

```jsonc
{
  // ...all BookmarkListItem fields...
  "content": "preserved source text extracted from the page/post; \"\" until fetched",
  "notes": "",                       // user notes; "" if none
  "siteName": "",                    // e.g. "X", "Reddit", or og:site_name
  "titleSource": "placeholder",      // placeholder | fetched | deterministic | ai | user
  "summarySource": "none",           // none | meta | extractive | ai
  "enrichmentStatus": "pending",     // pending | ok | not_configured | failed | skipped
  "enrichmentMessage": null          // plain text explaining the enrichment outcome/limitation; null while pending
}
```

- `titleSource`:
  - `placeholder` – URL-derived placeholder only (not retrieved yet, or retrieval was blocked).
  - `fetched` – title came from the source (page title / og:title / Reddit title / X Article title).
  - `deterministic` – title derived from the retrieved source text without AI (e.g. first sentence).
  - `ai` – AI-generated title that passed the grounding check.
  - `user` – the user edited the title with `PATCH`.
- `summarySource`:
  - `none` – no summary (no content yet).
  - `meta` – provider/meta description or preview text (e.g. og:description, Reddit selftext excerpt).
  - `extractive` – first sentences of the source text (no AI).
  - `ai` – AI-generated summary that passed the grounding check.
- `content` is the source text and is kept separate from the display `title` and `description`.
  It is capped (default 40,000 characters) but never overwritten by AI output.
- `enrichmentStatus` / `enrichmentMessage`:
  - `pending` – bookmark not processed yet.
  - `ok` – AI produced the title and/or summary used (see `titleSource` / `summarySource`).
  - `not_configured` – no AI credentials/model configured; deterministic title / extractive summary
    was used instead. Message says so explicitly.
  - `failed` – AI was configured but the call failed or its output was rejected by the grounding
    check; deterministic fallback was used and the message says what happened.
  - `skipped` – nothing to enrich (e.g. retrieval blocked or no readable content).

### `status` values

| status | meaning | terminal? |
| --- | --- | --- |
| `pending` | saved, waiting for the worker | no |
| `processing` | worker is fetching/extracting/enriching right now | no |
| `ready` | content retrieved and title/summary generated | yes |
| `needs_content` | site could not be read without login/JS/anti-bot bypass, returned no readable content, or X/Reddit retrieval was blocked. `error` explains why. Manual retry allowed. | yes (until retry) |
| `failed` | processing failed permanently (unsafe/blocked target, or retries exhausted e.g. repeated network errors/5xx). `error` explains why. Manual retry allowed. | yes (until retry) |

The UI should poll `GET /api/bookmarks/:id` (or re-fetch the list) while any visible bookmark is
`pending`/`processing`, e.g. every 1.5–2s, and stop when none are in flight.

## Endpoints

All bookmark endpoints require a valid session; otherwise `401 unauthorized`.

### `GET /api/bookmarks?q=&cursor=&limit=`

Query parameters:

- `q` (optional): search query, trimmed, max 200 characters. Empty/absent = plain list.
  Full-text search across title, author, source text, summary, and notes (title weighted highest).
  If an embedding provider is configured, results are hybrid (keyword + semantic similarity);
  otherwise keyword only. Queries with no FTS-matchable tokens (e.g. punctuation only) or no FTS
  hits fall back to a case-insensitive substring search.
- `cursor` (optional): opaque `nextCursor` from the previous page. Cursors are bound to the query:
  reusing a cursor with a different `q` returns `400 invalid_cursor`.
- `limit` (optional): integer 1–50, default 20. Values above 50 are clamped to 50; non-numeric or
  `< 1` returns `400 invalid_request`.

Response `200`:

```jsonc
{
  "items": [ /* BookmarkListItem[] */ ],
  "nextCursor": "eyJ2IjoxLC..." ,   // null when there are no more pages
  "searchMode": "list"              // "list" (no q) | "keyword" | "hybrid"
}
```

Ordering:

- No `q`: newest first (`createdAt` DESC, `id` DESC), keyset pagination.
- With `q`: relevance first, then newest first, then `id` DESC. `searchMode` is `"hybrid"` when
  the query embedding was computed and semantic scores were merged, else `"keyword"`.

`excerpt` with `q`: a plain-text snippet around the best match in the bookmark (content, summary,
notes or title), ~180–260 characters, with `…` at trimmed ends. Rendered title/description are
never altered by highlighting.

### `POST /api/bookmarks`

Body: `{ "url": "https://example.com/article" }` (only `url` is accepted; other fields ignored).

- The URL is validated and normalized synchronously, then inserted into SQLite **before** the
  response is sent (save is durable and immediate, `status: "pending"`), and a durable fetch job is
  enqueued in the same transaction. The request never waits for the network fetch or AI.
- If the scheme is missing, `https://` is prepended. Only `http`/`https` URLs on ports 80/443 are
  accepted. URLs with embedded credentials (`user:pass@`), fragments, private/loopback/link-local
  hosts (by literal or obvious name such as `localhost`, `*.local`, `*.internal`,
  `metadata.google.internal`), or length > 2048 are rejected.
- Tracking parameters are stripped (`utm_*`, `fbclid`, `gclid`, `mc_cid`, `mc_eid`, `igshid`, `ref`,
  `ref_src`, `ref_url`, `s`/`t` on X, `si` on YouTube, etc.). `twitter.com` URLs are rewritten to
  `x.com`; Reddit hosts are canonicalized to `www.reddit.com`.
- Dedup key: scheme, `www.`, trailing slash, parameter order, and the host aliases above are
  ignored when comparing (so `http://twitter.com/x/status/1/`, `https://x.com/x/status/1?s=20` and
  `https://www.x.com/x/status/1` are the same bookmark). Existing bookmarks that are deleted no
  longer block re-saving the same URL later.

Response body is a `BookmarkListItem` (no wrapper):

- `201 Created`: new bookmark (`status: "pending"`, job enqueued).
- `200 OK`: this URL is already saved; returns the existing bookmark unchanged and does **not**
  enqueue another job. (To re-fetch a failed or blocked one, call `.../retry`.) Response header
  `X-Pocketbook-Deduped: true` is set on this case.
- `400 invalid_url`: not a valid/acceptable URL (message says why, safe to display).
- `400 invalid_request`: missing `url` string or too long.
- `401 unauthorized`, `403 csrf_failed` / `forbidden_origin`, `413 payload_too_large` (body > 16 KB).

### `GET /api/bookmarks/:id`

`200` `BookmarkDetail`. `404 not_found` if the id does not exist.

### `PATCH /api/bookmarks/:id`

Body: a JSON object with **at least one** of the following optional fields:

- `title`: string, trimmed, 1–200 characters. Sets `titleSource: "user"` and locks the title so the
  worker will not overwrite it on future retries.
- `notes`: string, 0–20,000 characters. Empty string clears notes. Notes are searchable.
- `content`: string, 0–100,000 characters. Replaces the preserved source text, sets `content` as
  user-provided (the worker will not overwrite it on future retries) and is searchable.

Unknown keys are ignored. Wrong types or out-of-range values -> `400 invalid_request` with a
message naming the field. `200` returns the updated `BookmarkDetail`. `404 not_found` if missing.
The search index is updated synchronously.

### `DELETE /api/bookmarks/:id`

`200` `{ "ok": true, "id": "<id>" }`. Deletes the bookmark, its queued/running jobs (a running
worker's result is discarded), search index entries and embedding. The URL can be saved again
afterwards. `404 not_found` if missing.

### `POST /api/bookmarks/:id/retry`

No body required. If the bookmark has an active job (`queued`/`running`) it is returned as-is
(idempotent). Otherwise a fresh fetch job is enqueued, `status` becomes `"pending"`, `error` becomes
`null`, `enrichmentStatus` becomes `"pending"`, and previously retrieved `content`/`title`/
`description` are kept visible until the worker replaces them. `200` returns the `BookmarkListItem`.
`404 not_found` if missing. `401`/`403` as usual.

## What the worker does (for UI copy)

- Claim job (leased, crash-safe) -> fetch -> extract -> enrich -> update bookmark -> complete job.
- Transient failures (network errors, timeouts, HTTP 408/425/429/5xx) are retried automatically
  with exponential backoff (default up to 4 attempts total, lease 60s). After the last attempt the
  bookmark becomes `failed` with a plain-text `error`.
- Blocked / unreadable pages (401/403/407/451, login walls, JS-only pages, unsupported content
  types, blocked X/Reddit retrieval) become `needs_content` immediately with a plain-text `error`.
  Pocketbook never logs in, solves CAPTCHAs, or bypasses paywalls/anti-bot protections.
- X (Twitter) posts: public retrieval via the public fxtwitter JSON mirror (disable with
  `POCKETBOOK_X_THIRD_PARTY_FALLBACK=off`) and X's official publish.twitter.com oEmbed. If both
  are unavailable, the bookmark keeps the placeholder title `Post by @<handle>` and becomes
  `needs_content`.
- Reddit posts: public `.json` endpoint when reachable; otherwise `needs_content`.
- Everything else: SSRF-safe HTML fetch + Readability extraction + OpenGraph/meta fallbacks.
- AI (optional): if `POCKETBOOK_AI_API_KEY` and `POCKETBOOK_AI_MODEL` are configured, an
  OpenAI-compatible `/chat/completions` endpoint generates a title and summary from the fetched
  text only. Titles/summaries that fail the grounding check (invented numbers or too many words not
  present in the source) are discarded in favor of deterministic ones, with `enrichmentStatus:
  "failed"`. Without AI credentials the bookmark gets a deterministic title and extractive
  summary and `enrichmentStatus: "not_configured"`.
