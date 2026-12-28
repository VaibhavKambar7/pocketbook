import type {
  Bookmark,
  BookmarkDetail,
  BookmarkListResponse,
  BookmarkStatus,
  ChatCitation,
  ChatReply,
  ChatResult,
  ChatTurnMessage,
  EnrichmentStatus,
  SearchMode,
  SessionInfo,
  SummarySource,
  TitleSource,
} from "./types";

const DEFAULT_TIMEOUT_MS = 15000;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    code: string,
    message: string,
    extra?: { retryAfterSeconds?: number },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = extra?.retryAfterSeconds;
  }
}

export class NetworkError extends Error {
  constructor(message = "Couldn't reach Pocketbook.") {
    super(message);
    this.name = "NetworkError";
  }
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

export function isUnauthorized(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.status === 401 || err.code === "unauthorized")
  );
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof NetworkError) return err.message;
  return "Something went wrong. Try again.";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function defaultErrorCode(status: number): string {
  switch (status) {
    case 400:
      return "invalid_request";
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden_origin";
    case 404:
      return "not_found";
    case 413:
      return "payload_too_large";
    case 429:
      return "rate_limited";
    default:
      return status >= 500 ? "internal_error" : "request_failed";
  }
}

function defaultErrorMessage(status: number): string {
  if (status === 401) return "Your session ended. Sign in again.";
  if (status === 403) return "Pocketbook couldn't verify this request. Try again.";
  if (status === 404) return "That bookmark couldn't be found.";
  if (status === 413) return "That's too large to save.";
  if (status === 429) return "Too many attempts. Wait a moment and try again.";
  if (status >= 500) return "Pocketbook hit a snag. Try again in a moment.";
  return "Something went wrong. Try again.";
}

/* ------------------------------------------------------------------ */
/* CSRF token (kept in memory only, per API contract)                  */
/* ------------------------------------------------------------------ */

let csrfToken: string | null = null;

interface RequestOptions {
  method?: string;
  json?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  skipCsrfRetry?: boolean;
}

interface ApiResult<T> {
  status: number;
  headers: Headers;
  data: T;
}

async function rawRequest<T>(
  path: string,
  opts: RequestOptions,
): Promise<ApiResult<T>> {
  const method = (opts.method ?? "GET").toUpperCase();
  const unsafe = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (opts.json !== undefined) headers["Content-Type"] = "application/json";
  if (unsafe && path !== "/api/auth/login" && csrfToken) {
    headers["X-CSRF-Token"] = csrfToken;
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const external = opts.signal;
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    let res: Response;
    try {
      res = await fetch(path, {
        method,
        headers,
        body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
    } catch {
      if (external?.aborted) throw new DOMException("Aborted", "AbortError");
      if (timedOut) throw new NetworkError("Pocketbook took too long to respond.");
      throw new NetworkError("Couldn't reach Pocketbook.");
    }

    let text = "";
    try {
      text = await res.text();
    } catch {
      if (external?.aborted) throw new DOMException("Aborted", "AbortError");
      if (timedOut) throw new NetworkError("Pocketbook took too long to respond.");
      text = "";
    }

    let data: unknown;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = undefined;
      }
    }

    if (!res.ok) {
      const body = asRecord(data);
      const errObj = asRecord(body.error);
      const code =
        typeof errObj.code === "string" && errObj.code
          ? errObj.code
          : defaultErrorCode(res.status);
      const message =
        typeof errObj.message === "string" && errObj.message
          ? errObj.message
          : defaultErrorMessage(res.status);
      const retryHeader = res.headers.get("Retry-After");
      const retryAfterSeconds =
        retryHeader && /^\d+$/.test(retryHeader.trim())
          ? Number(retryHeader.trim())
          : undefined;
      throw new ApiError(res.status, code, message, { retryAfterSeconds });
    }

    if (text && data === undefined) {
      throw new ApiError(
        res.status,
        "internal_error",
        "Pocketbook sent an unexpected response. Try again.",
      );
    }

    return { status: res.status, headers: res.headers, data: data as T };
  } finally {
    clearTimeout(timer);
    external?.removeEventListener("abort", onExternalAbort);
  }
}

async function apiRequest<T>(
  path: string,
  opts: RequestOptions = {},
): Promise<ApiResult<T>> {
  try {
    return await rawRequest<T>(path, opts);
  } catch (err) {
    const method = (opts.method ?? "GET").toUpperCase();
    const unsafe = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    if (
      !opts.skipCsrfRetry &&
      unsafe &&
      path !== "/api/auth/login" &&
      err instanceof ApiError &&
      err.status === 403 &&
      err.code === "csrf_failed"
    ) {
      // The session token rotated (or was refreshed elsewhere). Re-read it once
      // from the session endpoint and replay; CSRF checks fail before any write.
      let info: SessionInfo;
      try {
        info = await getSession();
      } catch {
        throw err;
      }
      if (!info.authenticated) {
        throw new ApiError(401, "unauthorized", "Your session ended. Sign in again.");
      }
      return rawRequest<T>(path, { ...opts, skipCsrfRetry: true });
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Normalizers (defensive against partial payloads)                    */
/* ------------------------------------------------------------------ */

const STATUSES: readonly BookmarkStatus[] = [
  "pending",
  "processing",
  "ready",
  "needs_content",
  "failed",
];

function normalizeStatus(value: unknown): BookmarkStatus {
  return typeof value === "string" &&
    (STATUSES as readonly string[]).includes(value)
    ? (value as BookmarkStatus)
    : "pending";
}

export function normalizeBookmark(raw: unknown): Bookmark {
  const o = asRecord(raw);
  const createdAt = str(o.createdAt);
  return {
    id: str(o.id),
    url: str(o.url),
    title: str(o.title),
    description: str(o.description),
    author: str(o.author),
    source: str(o.source),
    status: normalizeStatus(o.status),
    error: typeof o.error === "string" && o.error ? o.error : null,
    createdAt,
    updatedAt: str(o.updatedAt, createdAt),
    excerpt: str(o.excerpt),
  };
}

export function normalizeBookmarkDetail(raw: unknown): BookmarkDetail {
  const o = asRecord(raw);
  const titleSources: readonly TitleSource[] = [
    "placeholder",
    "fetched",
    "deterministic",
    "ai",
    "user",
  ];
  const summarySources: readonly SummarySource[] = [
    "none",
    "meta",
    "extractive",
    "ai",
  ];
  const enrichmentStatuses: readonly EnrichmentStatus[] = [
    "pending",
    "ok",
    "not_configured",
    "failed",
    "skipped",
  ];
  return {
    ...normalizeBookmark(raw),
    content: str(o.content),
    notes: str(o.notes),
    siteName: str(o.siteName),
    titleSource:
      typeof o.titleSource === "string" &&
      (titleSources as readonly string[]).includes(o.titleSource)
        ? (o.titleSource as TitleSource)
        : "placeholder",
    summarySource:
      typeof o.summarySource === "string" &&
      (summarySources as readonly string[]).includes(o.summarySource)
        ? (o.summarySource as SummarySource)
        : "none",
    enrichmentStatus:
      typeof o.enrichmentStatus === "string" &&
      (enrichmentStatuses as readonly string[]).includes(o.enrichmentStatus)
        ? (o.enrichmentStatus as EnrichmentStatus)
        : "pending",
    enrichmentMessage:
      typeof o.enrichmentMessage === "string" ? o.enrichmentMessage : null,
  };
}

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

function parseSession(data: unknown): SessionInfo {
  const o = asRecord(data);
  const authenticated = o.authenticated === true;
  const info: SessionInfo = { authenticated };
  if (authenticated) {
    if (typeof o.csrfToken === "string") info.csrfToken = o.csrfToken;
    if (typeof o.expiresAt === "string") info.expiresAt = o.expiresAt;
  }
  return info;
}

/**
 * GET /api/auth/session — always 200 per contract. Also refreshes the
 * in-memory CSRF token used for unsafe requests.
 */
export async function getSession(signal?: AbortSignal): Promise<SessionInfo> {
  const { data } = await apiRequest<unknown>("/api/auth/session", {
    method: "GET",
    signal,
    timeoutMs: 10000,
    skipCsrfRetry: true,
  });
  const info = parseSession(data);
  csrfToken = info.authenticated ? (info.csrfToken ?? null) : null;
  return info;
}

export async function login(password: string): Promise<SessionInfo> {
  const { data } = await apiRequest<unknown>("/api/auth/login", {
    method: "POST",
    json: { password },
    timeoutMs: 15000,
    skipCsrfRetry: true,
  });
  const info = parseSession(data);
  if (!info.authenticated) {
    throw new ApiError(401, "invalid_credentials", "That password didn't work.");
  }
  csrfToken = info.csrfToken ?? null;
  return info;
}

export async function logout(): Promise<void> {
  try {
    // No skipCsrfRetry: on 403 csrf_failed apiRequest re-reads the session token
    // and replays the logout once, so a stale in-memory token can't leave the
    // server session alive while the UI pretends to be signed out.
    await apiRequest<unknown>("/api/auth/logout", {
      method: "POST",
      timeoutMs: 15000,
    });
  } catch (err) {
    // Only "already signed out" counts as success. A 403 (origin check failed or
    // CSRF still rejected) may mean the session is alive, so surface it instead.
    if (err instanceof ApiError && err.status === 401) {
      return;
    }
    throw err;
  } finally {
    csrfToken = null;
  }
}

/* ------------------------------------------------------------------ */
/* Bookmarks                                                           */
/* ------------------------------------------------------------------ */

export interface ListBookmarksParams {
  q?: string;
  cursor?: string | null;
  limit?: number;
  signal?: AbortSignal;
}

export const BOOKMARK_PAGE_SIZE = 50;

export async function listBookmarks(
  params: ListBookmarksParams = {},
): Promise<BookmarkListResponse> {
  const search = new URLSearchParams();
  const q = params.q?.trim();
  if (q) search.set("q", q.slice(0, 200));
  if (params.cursor) search.set("cursor", params.cursor);
  search.set("limit", String(params.limit ?? BOOKMARK_PAGE_SIZE));
  const { data } = await apiRequest<unknown>(`/api/bookmarks?${search.toString()}`, {
    method: "GET",
    signal: params.signal,
    timeoutMs: 20000,
  });
  const o = asRecord(data);
  const rawItems = Array.isArray(o.items) ? o.items : [];
  const mode = o.searchMode;
  const searchMode: SearchMode =
    mode === "hybrid" || mode === "keyword" ? mode : "list";
  return {
    items: rawItems.map(normalizeBookmark),
    nextCursor:
      typeof o.nextCursor === "string" && o.nextCursor ? o.nextCursor : null,
    searchMode,
  };
}

export interface SaveBookmarkResult {
  bookmark: Bookmark;
  /** true when the API answered 200 / X-Pocketbook-Deduped (URL was already saved). */
  deduped: boolean;
}

export async function saveBookmark(
  url: string,
  opts: { signal?: AbortSignal } = {},
): Promise<SaveBookmarkResult> {
  const { status, headers, data } = await apiRequest<unknown>("/api/bookmarks", {
    method: "POST",
    json: { url },
    signal: opts.signal,
    timeoutMs: 20000,
  });
  const deduped =
    status === 200 || headers.get("X-Pocketbook-Deduped") === "true";
  return { bookmark: normalizeBookmark(data), deduped };
}

export async function getBookmark(
  id: string,
  opts: { signal?: AbortSignal } = {},
): Promise<BookmarkDetail> {
  const { data } = await apiRequest<unknown>(
    `/api/bookmarks/${encodeURIComponent(id)}`,
    { method: "GET", signal: opts.signal, timeoutMs: 12000 },
  );
  return normalizeBookmarkDetail(data);
}

export interface BookmarkPatch {
  title?: string;
  notes?: string;
  content?: string;
}

export async function updateBookmark(
  id: string,
  patch: BookmarkPatch,
): Promise<BookmarkDetail> {
  const { data } = await apiRequest<unknown>(
    `/api/bookmarks/${encodeURIComponent(id)}`,
    { method: "PATCH", json: patch, timeoutMs: 20000 },
  );
  return normalizeBookmarkDetail(data);
}

export async function deleteBookmark(id: string): Promise<void> {
  await apiRequest<unknown>(`/api/bookmarks/${encodeURIComponent(id)}`, {
    method: "DELETE",
    timeoutMs: 15000,
  });
}

export async function retryBookmark(id: string): Promise<Bookmark> {
  const { data } = await apiRequest<unknown>(
    `/api/bookmarks/${encodeURIComponent(id)}/retry`,
    { method: "POST", timeoutMs: 20000 },
  );
  return normalizeBookmark(data);
}

/* ------------------------------------------------------------------ */
/* Saved-library chat (POST /api/chat)                                 */
/* ------------------------------------------------------------------ */

const CHAT_PROVIDER_STATUSES = [
  "ok",
  "not_configured",
  "unavailable",
  "rejected",
  "skipped",
] as const;

function normalizeChatReply(raw: unknown): ChatReply {
  const o = asRecord(raw);
  const rawResults = Array.isArray(o.results) ? o.results : [];
  const results: ChatResult[] = rawResults.map((item) => {
    const r = asRecord(item);
    return {
      id: str(r.id),
      url: str(r.url),
      title: str(r.title),
      source: str(r.source),
      author: str(r.author),
      excerpt: str(r.excerpt),
      whyMatched: str(r.whyMatched, str(r.reason)),
      matchedTerms: Array.isArray(r.matchedTerms)
        ? r.matchedTerms.filter((term): term is string => typeof term === "string")
        : [],
    };
  });
  const rawCitations = Array.isArray(o.citations) ? o.citations : [];
  const citations: ChatCitation[] = rawCitations.map((item) => {
    const c = asRecord(item);
    return {
      id: str(c.id),
      url: str(c.url),
      title: str(c.title),
      source: str(c.source),
    };
  });
  const providerObj = asRecord(o.provider);
  const providerStatus = providerObj.status;
  const queryObj = o.query !== null && typeof o.query === "object" ? asRecord(o.query) : null;
  return {
    message: str(o.message),
    mode: o.mode === "ai" ? "ai" : "retrieval_only",
    results,
    citations: citations.slice(0, 5),
    unavailableReason:
      typeof o.unavailableReason === "string" && o.unavailableReason
        ? o.unavailableReason
        : null,
    provider: {
      status:
        typeof providerStatus === "string" &&
        (CHAT_PROVIDER_STATUSES as readonly string[]).includes(providerStatus)
          ? (providerStatus as ChatReply["provider"]["status"])
          : "unavailable",
      model: typeof providerObj.model === "string" ? providerObj.model : null,
      message: typeof providerObj.message === "string" ? providerObj.message : null,
    },
    query: queryObj
      ? {
          usedTerms: Array.isArray(queryObj.usedTerms)
            ? queryObj.usedTerms.filter((t): t is string => typeof t === "string")
            : [],
          semantic: queryObj.semantic === true,
          recentFallback: queryObj.recentFallback === true,
        }
      : null,
  };
}

export interface AskLibraryOptions {
  signal?: AbortSignal;
  /** Overall client-side budget; the UI aborts at 45s, the wrapper at 50s. */
  timeoutMs?: number;
}

/**
 * POST /api/chat — read-only question over the saved library. The response is
 * always 200 for answered / retrieval-only / AI-unavailable outcomes; provider
 * failures come back as mode "retrieval_only" and are never retried here.
 */
export async function askLibrary(
  messages: ChatTurnMessage[],
  opts: AskLibraryOptions = {},
): Promise<ChatReply> {
  const { data } = await apiRequest<unknown>("/api/chat", {
    method: "POST",
    json: { messages },
    signal: opts.signal,
    timeoutMs: opts.timeoutMs ?? 50000,
  });
  return normalizeChatReply(data);
}
