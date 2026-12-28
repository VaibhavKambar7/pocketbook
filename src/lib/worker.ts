import os from "node:os";

import { claimNextJob, renewLease } from "./jobs";
import type { Db } from "./db";
import { processClaimedJob, type ProcessDeps } from "./process";

export interface WorkerOptions extends ProcessDeps {
  pollMs?: number;
  workerId?: string;
}

export interface Worker {
  workerId: string;
  /** Claim and process at most one job. Returns true when a job was processed. */
  runOnce(): Promise<boolean>;
  /** Process jobs until the signal aborts (graceful: finishes the current job first). */
  run(signal?: AbortSignal): Promise<void>;
}

export function makeWorkerId(): string {
  return `${os.hostname()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createWorker(db: Db, opts: WorkerOptions): Worker {
  const workerId = opts.workerId ?? makeWorkerId();
  const pollMs = Math.max(25, opts.pollMs ?? opts.config.workerPollMs);
  const leaseMs = opts.config.workerLeaseMs;
  const now = opts.now;

  async function runOnce(): Promise<boolean> {
    const job = claimNextJob(db, workerId, now(), leaseMs);
    if (!job) return false;

    // Keep the lease alive while fetch/AI work is in flight.
    const heartbeatMs = Math.max(250, Math.floor(leaseMs / 3));
    const heartbeat = setInterval(() => {
      try {
        renewLease(db, job.id, workerId, now(), leaseMs);
      } catch {
        // A failed heartbeat is harmless: lease expiry simply makes the job reclaimable.
      }
    }, heartbeatMs);
    heartbeat.unref?.();

    try {
      await processClaimedJob(db, job, workerId, opts);
    } catch (e) {
      // processClaimedJob already converts failures into job states; this is a last resort.
      console.error(
        `[pocketbook-worker] job ${job.id} crashed: ${e instanceof Error ? `${e.name}: ${e.message}` : "unknown error"}`,
      );
    } finally {
      clearInterval(heartbeat);
    }
    return true;
  }

  async function waitForWork(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, pollMs);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  async function run(signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted) {
      let didWork = false;
      try {
        didWork = await runOnce();
      } catch (e) {
        console.error(
          `[pocketbook-worker] loop error: ${e instanceof Error ? `${e.name}: ${e.message}` : "unknown error"}`,
        );
      }
      if (!didWork) await waitForWork(signal);
    }
  }

  return { workerId, runOnce, run };
}

/** Count jobs that are due now (queued and runnable, or running with an expired lease). */
export function countDueJobs(db: Db, nowMs: number): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM jobs
       WHERE (status = 'queued' AND run_at <= ?)
          OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?)`,
    )
    .get(nowMs, nowMs) as { n: number };
  return row.n;
}
