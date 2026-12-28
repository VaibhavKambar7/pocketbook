import { bufferToVector, cosineSimilarity, type AiClient } from "./ai";
import { toBookmarkListItem, type BookmarkListItem } from "./bookmarks";
import type { BookmarkRow, Db } from "./db";
import { badRequest } from "./errors";
import { escapeLike, excerptOf, makeRelevanceSnippet, tokenizeQuery } from "./text";

export type SearchMode = "list" | "keyword" | "hybrid";

export interface ListBookmarksResult {
  items: BookmarkListItem[];
  nextCursor: string | null;
  searchMode: SearchMode;
}

export interface ListBookmarksParams {
  q?: string | null;
  cursor?: string | null;
  limit?: string | number | null;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_QUERY_CHARS = 200;
const FTS_CANDIDATE_LIMIT = 1000;
const LIKE_CANDIDATE_LIMIT = 500;
const SEMANTIC_CANDIDATE_LIMIT = 100;
const SEMANTIC_MIN_COSINE = 0.25;
export const HYBRID_FTS_WEIGHT = 0.65;
export const HYBRID_EMBEDDING_WEIGHT = 0.35;
const SNIPPET_CHARS = 220;

// FTS5 column order: title, author, content, summary, notes
export const FTS_WEIGHTS = { title: 5.0, author: 2.0, content: 1.0, summary: 3.0, notes: 2.0 } as const;

type CursorPayload =
  | { v: 1; m: "l"; c: number; i: string }
  | { v: 1; m: "s"; q: string; o: number };

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(raw: string | null | undefined): CursorPayload | null {
  if (!raw) return null;
  if (!/^[A-Za-z0-9_-]{4,512}$/.test(raw)) throw badRequest("invalid_cursor", "The pagination cursor is not valid.");
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") throw new Error("bad cursor");
    const obj = parsed as Record<string, unknown>;
    if (obj.v !== 1) throw new Error("bad version");
    if (obj.m === "l" && typeof obj.c === "number" && Number.isFinite(obj.c) && typeof obj.i === "string") {
      return { v: 1, m: "l", c: obj.c, i: obj.i };
    }
    if (obj.m === "s" && typeof obj.q === "string" && typeof obj.o === "number" && Number.isInteger(obj.o) && obj.o >= 0) {
      return { v: 1, m: "s", q: obj.q, o: obj.o };
    }
  } catch {
    // fall through
  }
  throw badRequest("invalid_cursor", "The pagination cursor is not valid for this request.");
}

function parseLimit(raw: string | number | null | undefined): number {
  if (raw === null || raw === undefined || raw === "") return DEFAULT_LIMIT;
  const text = typeof raw === "number" ? String(raw) : raw.trim();
  if (!/^\d+$/.test(text)) throw badRequest("invalid_request", "limit must be an integer between 1 and 50.");
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw badRequest("invalid_request", "limit must be an integer between 1 and 50.");
  }
  return Math.min(MAX_LIMIT, n);
}

function parseQuery(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  const q = raw.trim();
  if (q.length > MAX_QUERY_CHARS) {
    throw badRequest("invalid_request", `Search query must be ${MAX_QUERY_CHARS} characters or fewer.`);
  }
  return q;
}

function defaultExcerpt(row: BookmarkRow): string {
  const description = row.description.trim();
  return description ? excerptOf(description, 240) : excerptOf(row.content, 200);
}

// ---------------------------------------------------------------------------
// List mode (no query)
// ---------------------------------------------------------------------------

function listPlain(db: Db, limit: number, cursorParam: string | null | undefined): ListBookmarksResult {
  const cursor = decodeCursor(cursorParam);
  if (cursor && cursor.m !== "l") throw badRequest("invalid_cursor", "The pagination cursor is not valid for this request.");

  const rows = cursor
    ? (db
        .prepare(
          `SELECT * FROM bookmarks
           WHERE created_at < ? OR (created_at = ? AND id < ?)
           ORDER BY created_at DESC, id DESC
           LIMIT ?`,
        )
        .all(cursor.c, cursor.c, cursor.i, limit + 1) as BookmarkRow[])
    : (db
        .prepare("SELECT * FROM bookmarks ORDER BY created_at DESC, id DESC LIMIT ?")
        .all(limit + 1) as BookmarkRow[]);

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((row) => toBookmarkListItem(row, defaultExcerpt(row))),
    nextCursor: hasMore && last ? encodeCursor({ v: 1, m: "l", c: last.created_at, i: last.id }) : null,
    searchMode: "list",
  };
}

// ---------------------------------------------------------------------------
// Keyword search
// ---------------------------------------------------------------------------

function ftsQueryFromTokens(tokens: string[]): string | null {
  const usable = tokens.filter((t) => t.length >= 2);
  if (usable.length === 0) return null;
  // Tokens are letters/digits only (see tokenizeQuery), so quoting is always safe.
  return usable.map((t) => `"${t}"*`).join(" ");
}

interface KeywordCandidate {
  row: BookmarkRow;
  score: number;
}

function ftsCandidates(db: Db, ftsQuery: string): KeywordCandidate[] {
  const sql = `
    SELECT b.*, -bm25(bookmarks_fts, ?, ?, ?, ?, ?) AS pb_score
    FROM bookmarks_fts
    JOIN bookmarks b ON b.rowid = bookmarks_fts.rowid
    WHERE bookmarks_fts MATCH ?
    ORDER BY pb_score DESC
    LIMIT ?`;
  try {
    const rows = db
      .prepare(sql)
      .all(
        FTS_WEIGHTS.title,
        FTS_WEIGHTS.author,
        FTS_WEIGHTS.content,
        FTS_WEIGHTS.summary,
        FTS_WEIGHTS.notes,
        ftsQuery,
        FTS_CANDIDATE_LIMIT,
      ) as Array<BookmarkRow & { pb_score: number }>;
    return rows.map((r) => {
      const { pb_score, ...row } = r;
      return { row: row as BookmarkRow, score: Math.max(0, Number(pb_score) || 0) };
    });
  } catch {
    return [];
  }
}

function likeCandidates(db: Db, terms: string[]): KeywordCandidate[] {
  if (terms.length === 0) return [];
  const clauses: string[] = [];
  const params: string[] = [];
  for (const term of terms) {
    const pattern = `%${escapeLike(term)}%`;
    clauses.push(
      "(title LIKE ? ESCAPE '\\' OR author LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\')",
    );
    params.push(pattern, pattern, pattern, pattern, pattern);
  }
  const rows = db
    .prepare(`SELECT * FROM bookmarks WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(...params, LIKE_CANDIDATE_LIMIT) as BookmarkRow[];

  return rows.map((row) => {
    let score = 0;
    for (const term of terms) {
      const needle = term.toLowerCase();
      if (row.title.toLowerCase().includes(needle)) score += FTS_WEIGHTS.title;
      if (row.description.toLowerCase().includes(needle)) score += FTS_WEIGHTS.summary;
      if (row.notes.toLowerCase().includes(needle)) score += FTS_WEIGHTS.notes;
      if (row.author.toLowerCase().includes(needle)) score += FTS_WEIGHTS.author;
      if (row.content.toLowerCase().includes(needle)) score += FTS_WEIGHTS.content;
    }
    return { row, score };
  });
}

interface SemanticCandidate {
  row: BookmarkRow;
  cosine: number;
}

function semanticCandidates(db: Db, queryVector: Float32Array): SemanticCandidate[] {
  const rows = db
    .prepare("SELECT * FROM bookmarks WHERE embedding IS NOT NULL")
    .all() as BookmarkRow[];
  const scored: SemanticCandidate[] = [];
  for (const row of rows) {
    const vector = bufferToVector(row.embedding);
    if (!vector || vector.length !== queryVector.length) continue;
    const cosine = cosineSimilarity(queryVector, vector);
    if (cosine >= SEMANTIC_MIN_COSINE) scored.push({ row, cosine });
  }
  scored.sort((a, b) => b.cosine - a.cosine);
  return scored.slice(0, SEMANTIC_CANDIDATE_LIMIT);
}

// ---------------------------------------------------------------------------
// Search mode
// ---------------------------------------------------------------------------

async function searchBookmarks(
  db: Db,
  q: string,
  limit: number,
  cursorParam: string | null | undefined,
  ai: AiClient | null | undefined,
): Promise<ListBookmarksResult> {
  const cursor = decodeCursor(cursorParam);
  if (cursor) {
    if (cursor.m !== "s" || cursor.q !== q) {
      throw badRequest("invalid_cursor", "The pagination cursor does not match this search query.");
    }
  }
  const offset = cursor && cursor.m === "s" ? cursor.o : 0;

  const tokens = tokenizeQuery(q);
  const ftsQuery = ftsQueryFromTokens(tokens);

  // 1. Keyword candidates: FTS first, substring (LIKE) fallback when FTS has no tokens or no hits.
  let keyword: KeywordCandidate[] = ftsQuery ? ftsCandidates(db, ftsQuery) : [];
  let usedLike = false;
  if (keyword.length === 0) {
    usedLike = true;
    keyword = likeCandidates(db, tokens.length > 0 ? tokens : [q.toLowerCase()]);
  }

  // 2. Optional semantic candidates (only when the AI client has embeddings configured).
  let queryVector: Float32Array | null = null;
  if (ai?.embeddingsConfigured) {
    try {
      queryVector = await ai.embed(q);
    } catch {
      queryVector = null;
    }
  }
  let semantic: SemanticCandidate[] = [];
  if (queryVector) {
    try {
      semantic = semanticCandidates(db, queryVector);
    } catch {
      semantic = [];
    }
  }

  const merged = new Map<string, { row: BookmarkRow; score: number; hybrid: boolean }>();
  const maxFts = keyword.reduce((m, c) => Math.max(m, c.score), 0);

  if (queryVector && semantic.length > 0 && !usedLike) {
    // Hybrid scoring: normalized keyword score + cosine similarity.
    const state = new Map<string, { row: BookmarkRow; ftsNorm: number; cosine: number }>();
    for (const c of keyword) {
      state.set(c.row.id, { row: c.row, ftsNorm: maxFts > 0 ? c.score / maxFts : 0, cosine: 0 });
    }
    for (const s of semantic) {
      const existing = state.get(s.row.id);
      if (existing) existing.cosine = Math.max(0, s.cosine);
      else state.set(s.row.id, { row: s.row, ftsNorm: 0, cosine: Math.max(0, s.cosine) });
    }
    for (const [id, v] of state) {
      merged.set(id, {
        row: v.row,
        score: HYBRID_FTS_WEIGHT * v.ftsNorm + HYBRID_EMBEDDING_WEIGHT * v.cosine,
        hybrid: true,
      });
    }
  } else {
    // Keyword scores may be FTS bm25 values or LIKE weights; order only, so no normalization needed.
    for (const c of keyword) merged.set(c.row.id, { row: c.row, score: c.score, hybrid: false });
  }

  const ranked = [...merged.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.row.created_at !== a.row.created_at) return b.row.created_at - a.row.created_at;
    return a.row.id < b.row.id ? 1 : a.row.id > b.row.id ? -1 : 0;
  });

  const searchMode: SearchMode = queryVector && semantic.length > 0 && !usedLike ? "hybrid" : "keyword";

  const page = ranked.slice(offset, offset + limit);
  const hasMore = offset + limit < ranked.length;
  const snippetTerms = tokens.length > 0 ? tokens.filter((t) => t.length >= 2) : [q.toLowerCase()];

  const items: BookmarkListItem[] = page.map(({ row }) => {
    const snippet = makeRelevanceSnippet(
      [row.content, row.description, row.notes, row.title, row.author],
      snippetTerms,
      SNIPPET_CHARS,
    );
    return toBookmarkListItem(row, snippet || defaultExcerpt(row));
  });

  return {
    items,
    nextCursor: hasMore ? encodeCursor({ v: 1, m: "s", q, o: offset + limit }) : null,
    searchMode,
  };
}

/**
 * List or search bookmarks. `q` absent/empty -> newest-first list with keyset pagination.
 * With `q` -> relevance-ranked full-text search (FTS5), with substring fallback and optional
 * hybrid semantic ranking when embeddings are configured and the query embedding succeeds.
 */
export async function listBookmarks(
  db: Db,
  params: ListBookmarksParams,
  ai?: AiClient | null,
): Promise<ListBookmarksResult> {
  const limit = parseLimit(params.limit);
  const q = parseQuery(params.q);
  if (!q) return listPlain(db, limit, params.cursor);
  return searchBookmarks(db, q, limit, params.cursor, ai);
}
