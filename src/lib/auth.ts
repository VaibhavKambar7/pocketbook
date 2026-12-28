import crypto from "node:crypto";

import bcrypt from "bcryptjs";

import type { AppConfig } from "./config";
import type { Db, SessionRow, UserRow } from "./db";

export const OWNER_USER_ID = "owner";
export const SESSION_COOKIE = "pb_session";
export const CSRF_HEADER = "x-csrf-token";
export const DEFAULT_BCRYPT_COST = 12;

/** bcrypt hash of a random throwaway string, used to equalize timing when no user exists. */
const DUMMY_PASSWORD_HASH = "$2b$10$acrC6b/1mJo7b/x8E2D7CeptwIS3F3wCEMHSQ6/aBpg5BCtN6bqtu";

export function hashPassword(password: string, cost = DEFAULT_BCRYPT_COST): Promise<string> {
  return bcrypt.hash(password, cost);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false;
  }
}

/** Returns an error message if the password is unacceptable, otherwise null. */
export function validateNewPassword(password: string): string | null {
  if (typeof password !== "string" || password.length === 0) return "Password must not be empty.";
  if (password.trim().length === 0) return "Password must not be only whitespace.";
  if (password.length < 10) return "Password must be at least 10 characters long.";
  if (Buffer.byteLength(password, "utf8") > 72) {
    return "Password is too long (bcrypt accepts at most 72 bytes).";
  }
  return null;
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

/** Constant-time string comparison for CSRF tokens. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function getOwner(db: Db): UserRow | undefined {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(OWNER_USER_ID) as UserRow | undefined;
}

/**
 * Create the single owner user from bootstrap env values when the users table is empty.
 * Existing users are never overwritten by env. Returns true when a user exists afterwards.
 */
export async function ensureOwner(
  db: Db,
  opts: { initialPassword: string | null; initialPasswordHash: string | null; bcryptCost?: number },
): Promise<boolean> {
  const existing = getOwner(db);
  if (existing) return true;

  let hash: string | null = null;
  if (opts.initialPasswordHash) {
    const candidate = opts.initialPasswordHash.trim();
    if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(candidate)) {
      hash = candidate;
    } else {
      console.warn("[pocketbook] POCKETBOOK_PASSWORD_HASH is not a valid bcrypt hash; ignoring it.");
    }
  }
  if (!hash && opts.initialPassword) {
    const problem = validateNewPassword(opts.initialPassword);
    if (problem) {
      console.warn(`[pocketbook] POCKETBOOK_PASSWORD rejected: ${problem}`);
    } else {
      hash = await hashPassword(opts.initialPassword, opts.bcryptCost ?? DEFAULT_BCRYPT_COST);
    }
  }
  if (!hash) return Boolean(getOwner(db));

  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO users (id, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)`,
  ).run(OWNER_USER_ID, hash, now, now);
  return Boolean(getOwner(db));
}

/** Set or replace the owner password and invalidate every existing session. */
export async function setOwnerPassword(
  db: Db,
  password: string,
  bcryptCost = DEFAULT_BCRYPT_COST,
): Promise<void> {
  const problem = validateNewPassword(password);
  if (problem) throw new Error(problem);
  const hash = await hashPassword(password, bcryptCost);
  const now = Date.now();
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO users (id, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at`,
    ).run(OWNER_USER_ID, hash, now, now);
    db.prepare("DELETE FROM sessions").run();
  });
  tx();
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export interface CreatedSession {
  token: string;
  csrfToken: string;
  expiresAt: number;
}

export function createSession(db: Db, ttlMs: number, nowMs: number): CreatedSession {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const expiresAt = nowMs + ttlMs;
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(sha256Hex(token), OWNER_USER_ID, csrfToken, nowMs, expiresAt, nowMs);
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(nowMs);
  return { token, csrfToken, expiresAt };
}

export function getSessionByToken(db: Db, token: string | null | undefined, nowMs: number): SessionRow | null {
  if (!token || token.length < 20 || token.length > 200) return null;
  const row = db.prepare("SELECT * FROM sessions WHERE token_hash = ?").get(sha256Hex(token)) as
    | SessionRow
    | undefined;
  if (!row) return null;
  if (row.expires_at <= nowMs) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(row.token_hash);
    return null;
  }
  if (nowMs - row.last_seen_at > 5 * 60 * 1000) {
    db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?").run(nowMs, row.token_hash);
  }
  return row;
}

export function deleteSessionByToken(db: Db, token: string | null | undefined): void {
  if (!token) return;
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256Hex(token));
}

// ---------------------------------------------------------------------------
// Cookies & request metadata
// ---------------------------------------------------------------------------

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key !== name) continue;
    const value = part.slice(idx + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

/** True when the request reached us over HTTPS (directly or via a trusted proxy). */
export function isRequestSecure(req: Request, mode: AppConfig["cookieSecure"]): boolean {
  if (mode === "true") return true;
  if (mode === "false") return false;
  const xfp = req.headers.get("x-forwarded-proto");
  if (xfp) {
    const first = xfp.split(",")[0]?.trim().toLowerCase();
    if (first === "https") return true;
  }
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function serializeSessionCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function serializeClearSessionCookie(secure: boolean): string {
  const parts = [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

// ---------------------------------------------------------------------------
// Origin / CSRF checks
// ---------------------------------------------------------------------------

/**
 * Origins that count as "this app" for CSRF origin checks: the request URL origin,
 * Host / X-Forwarded-Host (+ X-Forwarded-Proto), and configured trusted origins.
 */
export function allowedOriginsForRequest(req: Request, trustedOrigins: string[]): Set<string> {
  const out = new Set<string>();
  for (const o of trustedOrigins) out.add(o.toLowerCase());
  let reqUrl: URL | null = null;
  try {
    reqUrl = new URL(req.url);
    out.add(reqUrl.origin.toLowerCase());
  } catch {
    reqUrl = null;
  }
  const hostHeader = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const host = hostHeader?.split(",")[0]?.trim();
  if (host) {
    const xfp = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    const proto = xfp === "https" || xfp === "http" ? xfp : reqUrl?.protocol.replace(":", "") ?? "http";
    try {
      const origin = new URL(`${proto}://${host}`).origin.toLowerCase();
      out.add(origin);
    } catch {
      // ignore malformed host
    }
  }
  return out;
}

/** Returns true when the request Origin is absent or belongs to this app. */
export function isOriginAllowed(req: Request, trustedOrigins: string[]): boolean {
  const sfs = req.headers.get("sec-fetch-site")?.toLowerCase();
  if (sfs === "cross-site") return false;
  const origin = req.headers.get("origin");
  if (origin === null) return true; // non-browser clients / same-origin GETs omit Origin
  if (origin === "null") return false;
  let normalized: string;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    normalized = parsed.origin.toLowerCase();
  } catch {
    return false;
  }
  return allowedOriginsForRequest(req, trustedOrigins).has(normalized);
}

// ---------------------------------------------------------------------------
// Login rate limiting (persisted per client key)
// ---------------------------------------------------------------------------

export function clientKeyFromRequest(req: Request): string {
  // Use the RIGHT-MOST X-Forwarded-For entry: that is the hop appended by the reverse proxy
  // directly in front of Pocketbook (e.g. Caddy). Anything to its left was supplied by the
  // client and can be rotated by an attacker to mint fresh rate-limit buckets, so it is
  // deliberately ignored. The proxy must overwrite/append this header (see deploy notes).
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const entries = xff.split(",").map((part) => part.trim()).filter(Boolean);
    const last = entries[entries.length - 1];
    if (last) return last.toLowerCase().slice(0, 100);
  }
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real.toLowerCase().slice(0, 100);
  return "unknown";
}

export function clientIpHash(req: Request): string {
  return sha256Hex(`pocketbook-client:${clientKeyFromRequest(req)}`);
}

export interface RateLimitStatus {
  allowed: boolean;
  retryAfterSeconds: number;
}

export function checkLoginRateLimit(
  db: Db,
  ipHash: string,
  nowMs: number,
  windowMs: number,
  maxFailures: number,
): RateLimitStatus {
  const since = nowMs - windowMs;
  const row = db
    .prepare(
      `SELECT COUNT(*) AS failures, MIN(attempted_at) AS oldest
       FROM login_attempts WHERE ip_hash = ? AND success = 0 AND attempted_at > ?`,
    )
    .get(ipHash, since) as { failures: number; oldest: number | null };
  if (row.failures < maxFailures) return { allowed: true, retryAfterSeconds: 0 };
  const oldest = row.oldest ?? nowMs;
  const retryMs = Math.max(1000, oldest + windowMs - nowMs);
  return { allowed: false, retryAfterSeconds: Math.ceil(retryMs / 1000) };
}

export function recordLoginFailure(db: Db, ipHash: string, nowMs: number): void {
  db.prepare("INSERT INTO login_attempts (ip_hash, attempted_at, success) VALUES (?, ?, 0)").run(ipHash, nowMs);
  db.prepare("DELETE FROM login_attempts WHERE attempted_at < ?").run(nowMs - 24 * 60 * 60 * 1000);
}

export function recordLoginSuccess(db: Db, ipHash: string, nowMs: number): void {
  db.prepare("DELETE FROM login_attempts WHERE ip_hash = ? AND success = 0").run(ipHash);
  db.prepare("INSERT INTO login_attempts (ip_hash, attempted_at, success) VALUES (?, ?, 1)").run(ipHash, nowMs);
  db.prepare("DELETE FROM login_attempts WHERE attempted_at < ?").run(nowMs - 24 * 60 * 60 * 1000);
}

/** Always run a bcrypt comparison so missing-user and wrong-password paths cost the same. */
export async function verifyLoginPassword(db: Db, password: string): Promise<boolean> {
  const owner = getOwner(db);
  if (!owner) {
    await verifyPassword(password, DUMMY_PASSWORD_HASH);
    return false;
  }
  return verifyPassword(password, owner.password_hash);
}
