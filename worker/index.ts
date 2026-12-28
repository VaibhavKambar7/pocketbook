import { createAiClient } from "@/lib/ai";
import { loadConfigFromEnv } from "@/lib/config";
import { openDatabase } from "@/lib/db";
import { createSafeFetcher } from "@/lib/net/fetcher";
import { createWorker } from "@/lib/worker";

async function main(): Promise<void> {
  const config = loadConfigFromEnv();
  const db = openDatabase(config.dbPath);
  const fetcher = createSafeFetcher({
    defaults: {
      timeoutMs: config.fetchTimeoutMs,
      maxBytes: config.fetchMaxBytes,
      maxRedirects: config.fetchMaxRedirects,
    },
  });
  const ai = createAiClient(config.ai);
  const worker = createWorker(db, {
    config,
    fetcher,
    ai,
    now: () => Date.now(),
    log: (message) => console.log(`[pocketbook-worker] ${message}`),
  });

  const controller = new AbortController();
  const stop = (signal: string): void => {
    if (controller.signal.aborted) return;
    console.log(`[pocketbook-worker] ${signal} received; finishing the current job, then exiting`);
    controller.abort();
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  const aiSummary = ai.configured
    ? `on model=${ai.model}`
    : `off (deterministic enrichment${ai.unavailableReason() ? `: ${ai.unavailableReason()}` : ""})`;
  console.log(
    `[pocketbook-worker] started id=${worker.workerId} db=${config.dbPath} poll=${config.workerPollMs}ms ` +
      `lease=${config.workerLeaseMs}ms ai=${aiSummary} embeddings=${ai.embeddingsConfigured ? ai.embeddingModel : "off"}`,
  );

  await worker.run(controller.signal);
  db.close();
  console.log("[pocketbook-worker] stopped cleanly");
}

main().catch((e: unknown) => {
  console.error(`[pocketbook-worker] fatal: ${e instanceof Error ? e.message : "unknown error"}`);
  process.exitCode = 1;
});
