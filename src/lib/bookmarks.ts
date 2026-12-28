import { randomUUID } from "node:crypto";

import type {
  BookmarkRow,
  Db,
  EnrichmentStatus,
  SummarySource,
  TitleSource,
} from "./db";
import { AppError, badRequest } from "./errors";
import { enqueueJob, getActiveJob } from "./jobs";
import { excerptOf } from "./text";
import { parseBookmarkUrl } from "./url";

export type BookmarkStatus = BookmarkRow["status"];

export interface BookmarkListItem {
  id: string;
  url: string;
  title: string;
  description: string;
  author: string;
  source: string;
  status: BookmarkStatus;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  excerpt: string;
}

export interface BookmarkDetail extends BookmarkListItem {
  content: string;
  notes: string;
  siteName: string;
  titleSource: TitleSource;
  summarySource: SummarySource;
  enrichmentStatus: EnrichmentStatus;
  enrichmentMessage: string | null;
}

const LIST_EXCERPT_CHARS = 200;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function toBookmarkListItem(row: BookmarkRow, excerptOverride?: string): BookmarkListItem {
  let excerpt = excerptOverride;
  if (excerpt === undefined) {
    const description = row.description.trim();
    excerpt = description ? excerptOf(description, 240) : excerptOf(row.content, LIST_EXCERPT_CHARS);
  }
  return {
    id: row.id,
    url: row.url,
    title: row.title,
    description: row.description,
    author: row.author,
    source: row.source,
    status: row.status,
    error: row.error,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    excerpt,
  };
}

export function toBookmarkDetail(row: BookmarkRow): BookmarkDetail {
  return {
    ...toBookmarkListItem(row),
    content: row.content,
    notes: row.notes,
    siteName: row.site_name,
    titleSource: row.title_source,
    summarySource: row.summary_source,
    enrichmentStatus: row.enrichment_status,
    enrichmentMessage: row.enrichment_message,
  };
}

export function getBookmarkRow(db: Db, id: string): BookmarkRow | undefined {
  return db.prepare("SELECT * FROM bookmarks WHERE id = ?").get(id) as BookmarkRow | undefined;
}

export function getBookmarkByNormalizedUrl(db: Db, normalizedUrl: string): BookmarkRow | undefined {
  return db.prepare("SELECT * FROM bookmarks WHERE normalized_url = ?").get(normalizedUrl) as
    | BookmarkRow
    | undefined;
}

export interface CreateBookmarkResult {
  bookmark: BookmarkRow;
  created: boolean;
}

/**
 * Validate, normalize, persist the bookmark and enqueue its fetch job in one
 * synchronous transaction. Never waits on the network. Duplicate URLs return the
 * existing bookmark without enqueueing a second job.
 */
export function createBookmark(db: Db, rawUrl: string, nowMs: number, maxAttempts: number): CreateBookmarkResult {
  const parsed = parseBookmarkUrl(rawUrl);
  if (!parsed.ok) throw badRequest(parsed.code, parsed.message);
  const info = parsed.value;

  const existing = getBookmarkByNormalizedUrl(db, info.normalizedUrl);
  if (existing) return { bookmark: existing, created: false };

  const id = randomUUID();
  const run = db.transaction((): CreateBookmarkResult => {
    const raced = getBookmarkByNormalizedUrl(db, info.normalizedUrl);
    if (raced) return { bookmark: raced, created: false };
    db.prepare(
      `INSERT INTO bookmarks (
         id, url, normalized_url, source, provider, title, description, author, content, notes, site_name,
         status, error, title_source, summary_source, enrichment_status, enrichment_message,
         title_locked, content_locked, embedding, embedding_model, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, '', '', '', '', '', 'pending', NULL, 'placeholder', 'none', 'pending', NULL,
                 0, 0, NULL, NULL, ?, ?)`,
    ).run(
      id,
      info.url,
      info.normalizedUrl,
      info.source,
      info.provider,
      info.placeholderTitle,
      nowMs,
      nowMs,
    );
    enqueueJob(db, id, { nowMs, maxAttempts });
    const row = getBookmarkRow(db, id);
    if (!row) throw new AppError(500, "internal_error", "Failed to create bookmark.");
    return { bookmark: row, created: true };
  });
  return run.immediate();
}

export interface BookmarkPatch {
  title?: unknown;
  notes?: unknown;
  content?: unknown;
}

/**
 * Apply user edits (title / notes / content). Throws AppError(400) on invalid input.
 * Returns the updated row, or undefined when the bookmark does not exist.
 */
export function updateBookmark(db: Db, id: string, patch: BookmarkPatch, nowMs: number): BookmarkRow | undefined {
  const sets: string[] = [];
  const params: unknown[] = [];

  const has = (key: keyof BookmarkPatch) => Object.prototype.hasOwnProperty.call(patch, key);
  if (!has("title") && !has("notes") && !has("content")) {
    throw badRequest("invalid_request", "Provide at least one of: title, notes, content.");
  }

  if (has("title")) {
    if (typeof patch.title !== "string") throw badRequest("invalid_request", "Title must be a string.");
    const title = patch.title.trim();
    if (title.length === 0) throw badRequest("invalid_request", "Title must not be empty.");
    if (title.length > 200) throw badRequest("invalid_request", "Title must be 200 characters or fewer.");
    sets.push("title = ?", "title_source = 'user'", "title_locked = 1");
    params.push(title);
  }

  if (has("notes")) {
    if (typeof patch.notes !== "string") throw badRequest("invalid_request", "Notes must be a string.");
    if (patch.notes.length > 20_000) {
      throw badRequest("invalid_request", "Notes must be 20,000 characters or fewer.");
    }
    sets.push("notes = ?");
    params.push(patch.notes.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").trim());
  }

  if (has("content")) {
    if (typeof patch.content !== "string") throw badRequest("invalid_request", "Content must be a string.");
    if (patch.content.length > 100_000) {
      throw badRequest("invalid_request", "Content must be 100,000 characters or fewer.");
    }
    sets.push("content = ?", "content_locked = 1");
    params.push(patch.content.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").trim());
  }

  sets.push("updated_at = ?");
  params.push(nowMs);

  const existing = getBookmarkRow(db, id);
  if (!existing) return undefined;
  db.prepare(`UPDATE bookmarks SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);
  return getBookmarkRow(db, id);
}

export function deleteBookmark(db: Db, id: string): boolean {
  // Jobs are removed by ON DELETE CASCADE; the FTS delete trigger keeps search in sync.
  const res = db.prepare("DELETE FROM bookmarks WHERE id = ?").run(id);
  return res.changes > 0;
}

/**
 * Reset a bookmark for another fetch attempt. If an active job already exists the
 * bookmark is returned unchanged (idempotent).
 */
export function retryBookmark(db: Db, id: string, nowMs: number, maxAttempts: number): BookmarkRow | undefined {
  const run = db.transaction((): BookmarkRow | undefined => {
    const existing = getBookmarkRow(db, id);
    if (!existing) return undefined;
    const active = getActiveJob(db, id);
    if (active) return existing;
    enqueueJob(db, id, { nowMs, maxAttempts });
    db.prepare(
      `UPDATE bookmarks
       SET status = 'pending', error = NULL, enrichment_status = 'pending', enrichment_message = NULL, updated_at = ?
       WHERE id = ?`,
    ).run(nowMs, id);
    return getBookmarkRow(db, id);
  });
  return run.immediate();
}

export function countBookmarks(db: Db): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM bookmarks").get() as { n: number };
  return row.n;
}
