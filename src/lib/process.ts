import { vectorToBuffer, type AiClient } from "./ai";
import { getBookmarkRow } from "./bookmarks";
import type { AppConfig } from "./config";
import type { Db, JobRow } from "./db";
import { enrichBookmark, safeDisplayTitle } from "./enrich";
import { completeJob, completeJobWithReason, computeBackoffMs, failJob, getJobById, rescheduleJob } from "./jobs";
import type { SafeFetcher } from "./net/fetcher";
import { retrieveSource, SourceError } from "./providers";
import { normalizePlainText, truncateText } from "./text";
import { parseBookmarkUrl } from "./url";

export interface ProcessDeps {
  config: AppConfig;
  fetcher: SafeFetcher;
  ai: AiClient;
  now: () => number;
  log?: (message: string) => void;
}

const EMBEDDING_INPUT_CHARS = 6000;

function ownsJob(db: Db, jobId: string, workerId: string): boolean {
  const row = db
    .prepare("SELECT 1 AS ok FROM jobs WHERE id = ? AND worker_id = ? AND status = 'running'")
    .get(jobId, workerId) as { ok: number } | undefined;
  return Boolean(row);
}

function latestJob(db: Db, jobId: string): JobRow {
  return getJobById(db, jobId)!;
}

/** Put a job back in the queue with backoff, or fail it when attempts are exhausted. */
function handleRetryable(
  db: Db,
  job: JobRow,
  workerId: string,
  message: string,
  retryAfterMs: number | null,
  config: AppConfig,
  nowMs: number,
): JobRow {
  if (job.attempts >= job.max_attempts) {
    return handlePermanentFailure(
      db,
      job,
      workerId,
      `${message} (gave up after ${job.attempts} attempt${job.attempts === 1 ? "" : "s"}).`,
      nowMs,
    );
  }
  const delay = computeBackoffMs(job.attempts, config.retryBaseMs, config.retryMaxMs, retryAfterMs);
  const runAt = nowMs + delay;
  const tx = db.transaction(() => {
    if (!ownsJob(db, job.id, workerId)) return false;
    rescheduleJob(db, job.id, workerId, runAt, message, nowMs);
    db.prepare("UPDATE bookmarks SET status = 'pending', error = NULL, updated_at = ? WHERE id = ?").run(
      nowMs,
      job.bookmark_id,
    );
    return true;
  });
  tx.immediate();
  return latestJob(db, job.id);
}

/** Terminal failure: retries exhausted or a non-retryable error (unsafe target, invalid URL). */
function handlePermanentFailure(
  db: Db,
  job: JobRow,
  workerId: string,
  message: string,
  nowMs: number,
  enrichmentMessage = "Processing failed before enrichment, so no title or summary could be generated.",
): JobRow {
  const tx = db.transaction(() => {
    if (!ownsJob(db, job.id, workerId)) return false;
    failJob(db, job.id, workerId, message, nowMs);
    db.prepare(
      `UPDATE bookmarks
       SET status = 'failed', error = ?, enrichment_status = 'skipped', enrichment_message = ?, updated_at = ?
       WHERE id = ?`,
    ).run(message, enrichmentMessage, nowMs, job.bookmark_id);
    return true;
  });
  tx.immediate();
  return latestJob(db, job.id);
}

/** The page was reached but has no usable content (login wall, anti-bot block, removed post, unsupported type). */
function handleNeedsContent(db: Db, job: JobRow, workerId: string, message: string, nowMs: number): JobRow {
  const tx = db.transaction(() => {
    if (!ownsJob(db, job.id, workerId)) return false;
    completeJobWithReason(db, job.id, workerId, message, nowMs);
    db.prepare(
      `UPDATE bookmarks
       SET status = 'needs_content', error = ?, enrichment_status = 'skipped',
           enrichment_message = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      message,
      "No readable content was retrieved, so no title or summary were generated. The saved title is a URL-based placeholder.",
      nowMs,
      job.bookmark_id,
    );
    return true;
  });
  tx.immediate();
  return latestJob(db, job.id);
}

/**
 * Process one claimed job end-to-end: retrieve source -> enrich (deterministic + optional AI)
 * -> optionally embed -> persist bookmark + finish job. All bookmark writes are guarded by
 * job ownership so a worker that lost its lease cannot overwrite a newer attempt.
 */
export async function processClaimedJob(db: Db, job: JobRow, workerId: string, deps: ProcessDeps): Promise<JobRow> {
  const { config } = deps;
  const startedAt = deps.now();

  const bookmark = getBookmarkRow(db, job.bookmark_id);
  if (!bookmark) {
    // Bookmark was deleted while the job was queued/running.
    completeJob(db, job.id, workerId, deps.now());
    return latestJob(db, job.id);
  }

  db.prepare("UPDATE bookmarks SET status = 'processing', error = NULL, updated_at = ? WHERE id = ?").run(
    startedAt,
    bookmark.id,
  );

  try {
    const parsed = parseBookmarkUrl(bookmark.url);
    if (!parsed.ok) {
      return handlePermanentFailure(db, job, workerId, parsed.message, deps.now());
    }

    let source;
    try {
      source = await retrieveSource(parsed.value, {
        fetcher: deps.fetcher,
        config,
        nowMs: startedAt,
      });
    } catch (e) {
      const now = deps.now();
      if (e instanceof SourceError) {
        if (e.kind === "retryable") {
          return handleRetryable(db, job, workerId, e.message, e.retryAfterMs, config, now);
        }
        if (e.kind === "needs_content") {
          return handleNeedsContent(db, job, workerId, e.message, now);
        }
        return handlePermanentFailure(db, job, workerId, e.message, now);
      }
      throw e;
    }

    const contentLocked = bookmark.content_locked === 1;
    const titleLocked = bookmark.title_locked === 1;

    const effectiveContent = contentLocked
      ? bookmark.content
      : truncateText(normalizePlainText(source.content), config.contentMaxChars);

    const enrich = await enrichBookmark({
      source: {
        title: source.title,
        description: source.description,
        author: source.author,
        siteName: source.siteName,
        content: effectiveContent,
        url: bookmark.url,
      },
      placeholderTitle:
        bookmark.title_source === "placeholder" && bookmark.title ? bookmark.title : parsed.value.placeholderTitle,
      lockedTitle: titleLocked ? bookmark.title : null,
      ai: deps.ai,
      aiConfig: config.ai,
    });

    const finalTitle = safeDisplayTitle(
      enrich.title || bookmark.title,
      parsed.value.placeholderTitle,
    );

    let embedding: Buffer | null = null;
    let embeddingModel: string | null = null;
    let enrichmentMessage = [enrich.enrichmentMessage, source.retrievalNote ?? null]
      .filter((part): part is string => Boolean(part))
      .join(" ") || null;

    if (deps.ai.embeddingsConfigured) {
      const embedInput = truncateText(
        [finalTitle, source.author, enrich.description, effectiveContent].filter(Boolean).join("\n"),
        EMBEDDING_INPUT_CHARS,
      );
      try {
        const vector = await deps.ai.embed(embedInput);
        embedding = vectorToBuffer(vector);
        embeddingModel = deps.ai.embeddingModel;
      } catch (e) {
        // Keyword search still works; surface the embedding failure without hiding it.
        const reason = e instanceof Error ? e.message : "embedding request failed";
        enrichmentMessage = enrichmentMessage
          ? `${enrichmentMessage} Semantic embedding failed: ${reason}`
          : `Semantic embedding failed: ${reason} Keyword search still works.`;
      }
    }

    const now = deps.now();
    const tx = db.transaction(() => {
      if (!ownsJob(db, job.id, workerId)) return false;
      db.prepare(
        `UPDATE bookmarks SET
           title = ?, title_source = ?, description = ?, summary_source = ?,
           author = ?, site_name = ?, content = ?,
           status = 'ready', error = NULL,
           enrichment_status = ?, enrichment_message = ?,
           embedding = ?, embedding_model = ?,
           updated_at = ?
         WHERE id = ?`,
      ).run(
        finalTitle,
        enrich.titleSource,
        enrich.description,
        enrich.summarySource,
        truncateText(source.author, 120),
        truncateText(source.siteName, 80),
        effectiveContent,
        enrich.enrichmentStatus,
        enrichmentMessage,
        embedding,
        embeddingModel,
        now,
        bookmark.id,
      );
      return completeJob(db, job.id, workerId, now);
    });
    const committed = tx.immediate();
    deps.log?.(
      `processed job ${job.id} bookmark ${bookmark.id}: ${committed ? "ready" : "lease lost, result discarded"}`,
    );
    return latestJob(db, job.id);
  } catch (e) {
    // Unexpected bug: retry with backoff (bounded by max_attempts), never crash the worker.
    const err = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    console.error(`[pocketbook-worker] unexpected error in job ${job.id}: ${err}`);
    return handleRetryable(
      db,
      job,
      workerId,
      "Unexpected error while processing this bookmark.",
      null,
      config,
      deps.now(),
    );
  }
}
