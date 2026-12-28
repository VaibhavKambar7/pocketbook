import { randomUUID } from "node:crypto";

import type { Db, JobRow } from "./db";

export interface EnqueueJobOptions {
  nowMs: number;
  maxAttempts: number;
}

/** The single queued/running job for a bookmark, if any (enforced by a partial unique index). */
export function getActiveJob(db: Db, bookmarkId: string): JobRow | undefined {
  return db
    .prepare("SELECT * FROM jobs WHERE bookmark_id = ? AND status IN ('queued','running')")
    .get(bookmarkId) as JobRow | undefined;
}

export function getJobById(db: Db, jobId: string): JobRow | undefined {
  return db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) as JobRow | undefined;
}

export function listJobsForBookmark(db: Db, bookmarkId: string): JobRow[] {
  return db
    .prepare("SELECT * FROM jobs WHERE bookmark_id = ? ORDER BY created_at ASC, rowid ASC")
    .all(bookmarkId) as JobRow[];
}

/**
 * Ensure a queued job exists for the bookmark. If an active (queued/running) job
 * already exists it is returned and no duplicate is created.
 */
export function enqueueJob(db: Db, bookmarkId: string, opts: EnqueueJobOptions): JobRow {
  const existing = getActiveJob(db, bookmarkId);
  if (existing) return existing;
  const now = opts.nowMs;
  const id = randomUUID();
  db.prepare(
    `INSERT INTO jobs (id, bookmark_id, type, status, attempts, max_attempts, run_at, lease_until, worker_id, last_error, created_at, updated_at)
     VALUES (?, ?, 'fetch', 'queued', 0, ?, ?, NULL, NULL, NULL, ?, ?)`,
  ).run(id, bookmarkId, Math.max(1, opts.maxAttempts), now, now, now);
  return getJobById(db, id)!;
}

/**
 * Atomically claim the next due job: either a queued job whose run_at has arrived,
 * or a running job whose lease expired (crashed/restarted worker). Claiming
 * increments attempts and starts a new lease.
 */
export function claimNextJob(db: Db, workerId: string, nowMs: number, leaseMs: number): JobRow | null {
  const claim = db.transaction((): JobRow | null => {
    const candidate = db
      .prepare(
        `SELECT * FROM jobs
         WHERE (status = 'queued' AND run_at <= ?)
            OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?)
         ORDER BY run_at ASC, created_at ASC
         LIMIT 1`,
      )
      .get(nowMs, nowMs) as JobRow | undefined;
    if (!candidate) return null;
    const res = db
      .prepare(
        `UPDATE jobs
         SET status = 'running', attempts = attempts + 1, worker_id = ?, lease_until = ?, updated_at = ?
         WHERE id = ?
           AND ((status = 'queued' AND run_at <= ?)
             OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?))`,
      )
      .run(workerId, nowMs + leaseMs, nowMs, candidate.id, nowMs, nowMs);
    if (res.changes === 0) return null;
    return getJobById(db, candidate.id) ?? null;
  });
  return claim.immediate();
}

/** Extend the lease while a job is still being processed. */
export function renewLease(db: Db, jobId: string, workerId: string, nowMs: number, leaseMs: number): boolean {
  const res = db
    .prepare(
      "UPDATE jobs SET lease_until = ?, updated_at = ? WHERE id = ? AND worker_id = ? AND status = 'running'",
    )
    .run(nowMs + leaseMs, nowMs, jobId, workerId);
  return res.changes > 0;
}

/** Mark a running job as successfully finished (no-op if the lease was lost or the job deleted). */
export function completeJob(db: Db, jobId: string, workerId: string, nowMs: number): boolean {
  const res = db
    .prepare(
      "UPDATE jobs SET status = 'done', lease_until = NULL, updated_at = ? WHERE id = ? AND worker_id = ? AND status = 'running'",
    )
    .run(nowMs, jobId, workerId);
  return res.changes > 0;
}

/** Finish a job with a terminal non-failure outcome (needs_content) and record the reason. */
export function completeJobWithReason(
  db: Db,
  jobId: string,
  workerId: string,
  reason: string | null,
  nowMs: number,
): boolean {
  const res = db
    .prepare(
      "UPDATE jobs SET status = 'done', lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ? AND worker_id = ? AND status = 'running'",
    )
    .run(reason, nowMs, jobId, workerId);
  return res.changes > 0;
}

/** Permanently fail a running job (retries exhausted or non-retryable failure). */
export function failJob(db: Db, jobId: string, workerId: string, error: string, nowMs: number): boolean {
  const res = db
    .prepare(
      "UPDATE jobs SET status = 'failed', lease_until = NULL, last_error = ?, updated_at = ? WHERE id = ? AND worker_id = ? AND status = 'running'",
    )
    .run(error, nowMs, jobId, workerId);
  return res.changes > 0;
}

/** Put a failed attempt back in the queue with a future run_at (retry with backoff). */
export function rescheduleJob(
  db: Db,
  jobId: string,
  workerId: string,
  runAtMs: number,
  error: string,
  nowMs: number,
): boolean {
  const res = db
    .prepare(
      `UPDATE jobs SET status = 'queued', lease_until = NULL, worker_id = NULL, run_at = ?, last_error = ?, updated_at = ?
       WHERE id = ? AND worker_id = ? AND status = 'running'`,
    )
    .run(runAtMs, error, nowMs, jobId, workerId);
  return res.changes > 0;
}

/**
 * Exponential backoff for the given attempt number (1-based): base * 2^(attempt-1),
 * capped at maxMs, with a small deterministic jitter. A server-provided Retry-After
 * is honored as a lower bound.
 */
export function computeBackoffMs(
  attempts: number,
  baseMs: number,
  maxMs: number,
  retryAfterMs?: number | null,
  jitterFraction = 0.2,
): number {
  const exp = Math.min(Math.max(0, attempts - 1), 20);
  const raw = baseMs * 2 ** exp;
  const jitter = raw * jitterFraction * Math.random();
  const withJitter = raw + jitter;
  const floor = retryAfterMs && retryAfterMs > 0 ? Math.max(withJitter, retryAfterMs) : withJitter;
  return Math.min(maxMs, Math.round(floor));
}

export function countJobs(db: Db, status?: JobRow["status"]): number {
  if (status) {
    const row = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status = ?").get(status) as { n: number };
    return row.n;
  }
  const row = db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number };
  return row.n;
}
