import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

export type Db = Database.Database;

export type BookmarkStatus = "pending" | "processing" | "ready" | "needs_content" | "failed";
export type TitleSource = "placeholder" | "fetched" | "deterministic" | "ai" | "user";
export type SummarySource = "none" | "meta" | "extractive" | "ai";
export type EnrichmentStatus = "pending" | "ok" | "not_configured" | "failed" | "skipped";
export type JobStatus = "queued" | "running" | "done" | "failed";

export interface BookmarkRow {
  id: string;
  url: string;
  normalized_url: string;
  source: string;
  provider: string;
  title: string;
  description: string;
  author: string;
  content: string;
  notes: string;
  site_name: string;
  status: BookmarkStatus;
  error: string | null;
  title_source: TitleSource;
  summary_source: SummarySource;
  enrichment_status: EnrichmentStatus;
  enrichment_message: string | null;
  title_locked: number;
  content_locked: number;
  embedding: Buffer | null;
  embedding_model: string | null;
  created_at: number;
  updated_at: number;
}

export interface JobRow {
  id: string;
  bookmark_id: string;
  type: string;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  run_at: number;
  lease_until: number | null;
  worker_id: string | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export interface SessionRow {
  token_hash: string;
  user_id: string;
  csrf_token: string;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
}

export interface UserRow {
  id: string;
  password_hash: string;
  created_at: number;
  updated_at: number;
}

const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_hash TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  success INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_time ON login_attempts(ip_hash, attempted_at);

CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  normalized_url TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'generic',
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  site_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','ready','needs_content','failed')),
  error TEXT,
  title_source TEXT NOT NULL DEFAULT 'placeholder'
    CHECK (title_source IN ('placeholder','fetched','deterministic','ai','user')),
  summary_source TEXT NOT NULL DEFAULT 'none'
    CHECK (summary_source IN ('none','meta','extractive','ai')),
  enrichment_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (enrichment_status IN ('pending','ok','not_configured','failed','skipped')),
  enrichment_message TEXT,
  title_locked INTEGER NOT NULL DEFAULT 0,
  content_locked INTEGER NOT NULL DEFAULT 0,
  embedding BLOB,
  embedding_model TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_created ON bookmarks(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_bookmarks_status ON bookmarks(status);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  bookmark_id TEXT NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'fetch',
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','running','done','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  run_at INTEGER NOT NULL,
  lease_until INTEGER,
  worker_id TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_claim ON jobs(status, run_at);
CREATE INDEX IF NOT EXISTS idx_jobs_bookmark ON jobs(bookmark_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_one_active
  ON jobs(bookmark_id) WHERE status IN ('queued','running');

CREATE TABLE IF NOT EXISTS chat_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_usage_session_time ON chat_usage(session_hash, created_at);

CREATE VIRTUAL TABLE IF NOT EXISTS bookmarks_fts USING fts5(
  title,
  author,
  content,
  summary,
  notes,
  content='bookmarks',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS bookmarks_fts_ai AFTER INSERT ON bookmarks BEGIN
  INSERT INTO bookmarks_fts(rowid, title, author, content, summary, notes)
  VALUES (new.rowid, new.title, new.author, new.content, new.description, new.notes);
END;

CREATE TRIGGER IF NOT EXISTS bookmarks_fts_ad AFTER DELETE ON bookmarks BEGIN
  INSERT INTO bookmarks_fts(bookmarks_fts, rowid, title, author, content, summary, notes)
  VALUES ('delete', old.rowid, old.title, old.author, old.content, old.description, old.notes);
END;

CREATE TRIGGER IF NOT EXISTS bookmarks_fts_au AFTER UPDATE OF title, author, content, description, notes ON bookmarks BEGIN
  INSERT INTO bookmarks_fts(bookmarks_fts, rowid, title, author, content, summary, notes)
  VALUES ('delete', old.rowid, old.title, old.author, old.content, old.description, old.notes);
  INSERT INTO bookmarks_fts(rowid, title, author, content, summary, notes)
  VALUES (new.rowid, new.title, new.author, new.content, new.description, new.notes);
END;
`;

export const SCHEMA_VERSION = 1;

/** Create the database file (if needed) and apply schema migrations idempotently. */
export function openDatabase(dbPath: string): Db {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db);
  return db;
}

export function migrate(db: Db): void {
  const current = Number(db.pragma("user_version", { simple: true }) ?? 0);
  if (current >= SCHEMA_VERSION) {
    // Ensure schema objects exist even if the file was pre-created empty.
    db.exec(SCHEMA_V1);
    return;
  }
  const tx = db.transaction(() => {
    db.exec(SCHEMA_V1);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  });
  tx();
}

/** FTS5 external-content integrity check / rebuild helper (used by tests and maintenance). */
export function rebuildSearchIndex(db: Db): void {
  db.exec("INSERT INTO bookmarks_fts(bookmarks_fts) VALUES('rebuild')");
}
