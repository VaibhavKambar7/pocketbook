import type { App } from "../app";
import {
  createSession,
  CSRF_HEADER,
  SESSION_COOKIE,
  checkLoginRateLimit,
  clientIpHash,
  deleteSessionByToken,
  getSessionByToken,
  isOriginAllowed,
  isRequestSecure,
  readCookie,
  recordLoginFailure,
  recordLoginSuccess,
  safeEqual,
  serializeClearSessionCookie,
  serializeSessionCookie,
  verifyLoginPassword,
  type CreatedSession,
} from "../auth";
import {
  createBookmark as createBookmarkService,
  deleteBookmark as deleteBookmarkService,
  getBookmarkRow,
  retryBookmark as retryBookmarkService,
  toBookmarkDetail,
  toBookmarkListItem,
  updateBookmark as updateBookmarkService,
  type BookmarkPatch,
} from "../bookmarks";
import type { SessionRow } from "../db";
import { AppError, badRequest } from "../errors";
import { errorToResponse, isPlainObject, jsonResponse, readJsonBody } from "../http";
import { listBookmarks as listBookmarksService } from "../search";
import { answerChat, checkChatRateLimit, parseChatRequest } from "../chat";

export interface Handlers {
  login(req: Request): Promise<Response>;
  logout(req: Request): Promise<Response>;
  session(req: Request): Promise<Response>;
  health(req: Request): Promise<Response>;
  listBookmarks(req: Request): Promise<Response>;
  createBookmark(req: Request): Promise<Response>;
  getBookmark(req: Request, id: string): Promise<Response>;
  patchBookmark(req: Request, id: string): Promise<Response>;
  deleteBookmark(req: Request, id: string): Promise<Response>;
  retryBookmark(req: Request, id: string): Promise<Response>;
  chat(req: Request): Promise<Response>;
}

const LOGIN_BODY_LIMIT = 4096;
const CREATE_BODY_LIMIT = 16 * 1024;
const PATCH_BODY_LIMIT = 512 * 1024;
const CHAT_BODY_LIMIT = 32 * 1024;
const MAX_PASSWORD_BYTES = 72;

interface AuthContext {
  session: SessionRow;
  token: string;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function normalizeId(id: string): string {
  const trimmed = typeof id === "string" ? id.trim() : "";
  if (!trimmed || trimmed.length > 100) throw new AppError(404, "not_found", "Bookmark not found.");
  return trimmed;
}

export function createHandlers(app: App): Handlers {
  const { db, config, ai } = app;

  function authenticate(req: Request): AuthContext | null {
    const token = readCookie(req, SESSION_COOKIE);
    const session = getSessionByToken(db, token, app.now());
    if (!session || !token) return null;
    return { session, token };
  }

  function requireAuth(req: Request): AuthContext {
    const auth = authenticate(req);
    if (!auth) throw new AppError(401, "unauthorized", "Sign in to Pocketbook to continue.");
    return auth;
  }

  /** Origin check for every unsafe request (login included). */
  function assertOrigin(req: Request): void {
    if (!isOriginAllowed(req, config.trustedOrigins)) {
      throw new AppError(403, "forbidden_origin", "This request came from an unexpected origin.");
    }
  }

  /** Origin + session-bound CSRF token check for authenticated mutations. */
  function assertCsrf(req: Request, auth: AuthContext): void {
    assertOrigin(req);
    const provided = req.headers.get(CSRF_HEADER);
    if (!provided || !safeEqual(auth.session.csrf_token, provided)) {
      throw new AppError(
        403,
        "csrf_failed",
        "Your security token was missing or out of date. Refresh Pocketbook and try again.",
      );
    }
  }

  function setCookieHeaders(res: Response, cookie: string): Response {
    res.headers.append("Set-Cookie", cookie);
    return res;
  }

  const handlers: Handlers = {
    async session(req) {
      const auth = authenticate(req);
      if (!auth) return jsonResponse({ authenticated: false });
      return jsonResponse({
        authenticated: true,
        csrfToken: auth.session.csrf_token,
        expiresAt: iso(auth.session.expires_at),
      });
    },

    async login(req) {
      assertOrigin(req);
      const body = await readJsonBody(req, LOGIN_BODY_LIMIT);
      if (!isPlainObject(body) || typeof body.password !== "string") {
        throw badRequest("invalid_request", "Enter your password.");
      }
      const password = body.password;
      if (password.length === 0) throw badRequest("invalid_request", "Enter your password.");
      if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
        throw badRequest("invalid_request", "Password is too long.");
      }

      const now = app.now();
      const ipHash = clientIpHash(req);
      const limit = checkLoginRateLimit(
        db,
        ipHash,
        now,
        config.loginRateLimitWindowMs,
        config.loginRateLimitMax,
      );
      if (!limit.allowed) {
        throw new AppError(
          429,
          "rate_limited",
          `Too many sign-in attempts. Try again in ${limit.retryAfterSeconds} seconds.`,
          { "Retry-After": String(limit.retryAfterSeconds) },
        );
      }

      const ok = await verifyLoginPassword(db, password);
      // Re-read the clock: bcrypt verification takes a few hundred milliseconds.
      const after = app.now();
      if (!ok) {
        recordLoginFailure(db, ipHash, after);
        throw new AppError(401, "invalid_credentials", "Incorrect password.");
      }

      recordLoginSuccess(db, ipHash, after);
      const created: CreatedSession = createSession(db, config.sessionTtlMs, after);
      const secure = isRequestSecure(req, config.cookieSecure);
      const res = jsonResponse({
        authenticated: true,
        csrfToken: created.csrfToken,
        expiresAt: iso(created.expiresAt),
      });
      return setCookieHeaders(
        res,
        serializeSessionCookie(created.token, Math.floor(config.sessionTtlMs / 1000), secure),
      );
    },

    async logout(req) {
      const secure = isRequestSecure(req, config.cookieSecure);
      const token = readCookie(req, SESSION_COOKIE);
      const session = getSessionByToken(db, token, app.now());
      if (session && token) {
        assertCsrf(req, { session, token });
        deleteSessionByToken(db, token);
      }
      const res = jsonResponse({ ok: true });
      return setCookieHeaders(res, serializeClearSessionCookie(secure));
    },

    async health() {
      return jsonResponse({
        ok: true,
        aiConfigured: ai.configured,
        embeddingsConfigured: ai.embeddingsConfigured,
      });
    },

    async listBookmarks(req) {
      requireAuth(req);
      let url: URL;
      try {
        url = new URL(req.url);
      } catch {
        throw badRequest("invalid_request", "Invalid request URL.");
      }
      const result = await listBookmarksService(
        db,
        {
          q: url.searchParams.get("q"),
          cursor: url.searchParams.get("cursor"),
          limit: url.searchParams.get("limit"),
        },
        ai,
      );
      return jsonResponse(result);
    },

    async createBookmark(req) {
      const auth = requireAuth(req);
      assertCsrf(req, auth);
      const body = await readJsonBody(req, CREATE_BODY_LIMIT);
      if (!isPlainObject(body) || typeof body.url !== "string") {
        throw badRequest("invalid_request", "Provide a url to save.");
      }
      const { bookmark, created } = createBookmarkService(
        db,
        body.url,
        app.now(),
        config.jobMaxAttempts,
      );
      return jsonResponse(toBookmarkListItem(bookmark), created ? 201 : 200, {
        "X-Pocketbook-Deduped": created ? "false" : "true",
      });
    },

    async getBookmark(req, rawId) {
      requireAuth(req);
      const row = getBookmarkRow(db, normalizeId(rawId));
      if (!row) throw new AppError(404, "not_found", "Bookmark not found.");
      return jsonResponse(toBookmarkDetail(row));
    },

    async patchBookmark(req, rawId) {
      const auth = requireAuth(req);
      assertCsrf(req, auth);
      const id = normalizeId(rawId);
      const body = await readJsonBody(req, PATCH_BODY_LIMIT);
      if (!isPlainObject(body)) {
        throw badRequest("invalid_request", "Request body must be a JSON object with title, notes, or content.");
      }
      const patch: BookmarkPatch = {};
      if (Object.prototype.hasOwnProperty.call(body, "title")) patch.title = body.title;
      if (Object.prototype.hasOwnProperty.call(body, "notes")) patch.notes = body.notes;
      if (Object.prototype.hasOwnProperty.call(body, "content")) patch.content = body.content;
      const row = updateBookmarkService(db, id, patch, app.now());
      if (!row) throw new AppError(404, "not_found", "Bookmark not found.");
      return jsonResponse(toBookmarkDetail(row));
    },

    async deleteBookmark(req, rawId) {
      const auth = requireAuth(req);
      assertCsrf(req, auth);
      const id = normalizeId(rawId);
      const ok = deleteBookmarkService(db, id);
      if (!ok) throw new AppError(404, "not_found", "Bookmark not found.");
      return jsonResponse({ ok: true, id });
    },

    async retryBookmark(req, rawId) {
      const auth = requireAuth(req);
      assertCsrf(req, auth);
      const id = normalizeId(rawId);
      const row = retryBookmarkService(db, id, app.now(), config.jobMaxAttempts);
      if (!row) throw new AppError(404, "not_found", "Bookmark not found.");
      return jsonResponse(toBookmarkListItem(row));
    },

    async chat(req) {
      const auth = requireAuth(req);
      assertCsrf(req, auth);
      const body = await readJsonBody(req, CHAT_BODY_LIMIT);
      const parsed = parseChatRequest(body);
      if (!parsed.ok) throw badRequest("invalid_request", parsed.message);

      const now = app.now();
      const limit = checkChatRateLimit(
        db,
        auth.session.token_hash,
        now,
        config.chatRateWindowMs,
        config.chatRateMax,
      );
      if (!limit.allowed) {
        throw new AppError(
          429,
          "rate_limited",
          `Too many chat requests. Try again in ${limit.retryAfterSeconds} seconds.`,
          { "Retry-After": String(limit.retryAfterSeconds) },
        );
      }

      const result = await answerChat({ db, ai, config }, parsed.messages);
      return jsonResponse(result);
    },
  };

  /** Wrap a handler so thrown AppErrors become documented JSON error responses. */
  function safe<Args extends unknown[]>(
    fn: (req: Request, ...args: Args) => Promise<Response>,
  ): (req: Request, ...args: Args) => Promise<Response> {
    return async (req, ...args) => {
      try {
        return await fn(req, ...args);
      } catch (e) {
        return errorToResponse(e);
      }
    };
  }

  return {
    login: safe(handlers.login),
    logout: safe(handlers.logout),
    session: safe(handlers.session),
    health: safe(handlers.health),
    listBookmarks: safe(handlers.listBookmarks),
    createBookmark: safe(handlers.createBookmark),
    getBookmark: safe(handlers.getBookmark),
    patchBookmark: safe(handlers.patchBookmark),
    deleteBookmark: safe(handlers.deleteBookmark),
    retryBookmark: safe(handlers.retryBookmark),
    chat: safe(handlers.chat),
  };
}
