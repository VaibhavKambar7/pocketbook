import { createAiClient, type AiClient } from "./ai";
import { ensureOwner } from "./auth";
import { loadConfigFromEnv, type AiConfig, type AppConfig } from "./config";
import { openDatabase, type Db } from "./db";
import { createSafeFetcher, type SafeFetcher } from "./net/fetcher";

export interface App {
  db: Db;
  config: AppConfig;
  ai: AiClient;
  fetcher: SafeFetcher;
  now: () => number;
  close: () => void;
}

export interface AppOptions {
  /** Environment source. Defaults to process.env; tests pass {} for clean defaults. */
  env?: Record<string, string | undefined>;
  overrides?: Partial<Omit<AppConfig, "ai">> & { ai?: Partial<AiConfig> };
  db?: Db;
  fetcher?: SafeFetcher;
  ai?: AiClient;
  now?: () => number;
}

/**
 * Build an application instance: config, SQLite connection (schema migrated),
 * bootstrap owner user, SSRF-safe fetcher and AI client.
 */
export async function createApp(options: AppOptions = {}): Promise<App> {
  const base = loadConfigFromEnv(options.env ?? process.env);
  const ov = options.overrides ?? {};
  const { ai: aiOverrides, ...rest } = ov;
  const config: AppConfig = {
    ...base,
    ...rest,
    ai: { ...base.ai, ...(aiOverrides ?? {}) },
  };

  const db = options.db ?? openDatabase(config.dbPath);
  const ownsDb = !options.db;

  await ensureOwner(db, {
    initialPassword: config.initialPassword,
    initialPasswordHash: config.initialPasswordHash,
    bcryptCost: config.bcryptCost,
  });

  const fetcher =
    options.fetcher ??
    createSafeFetcher({
      defaults: {
        timeoutMs: config.fetchTimeoutMs,
        maxBytes: config.fetchMaxBytes,
        maxRedirects: config.fetchMaxRedirects,
      },
    });

  const ai = options.ai ?? createAiClient(config.ai);

  return {
    db,
    config,
    ai,
    fetcher,
    now: options.now ?? (() => Date.now()),
    close: () => {
      if (ownsDb) db.close();
    },
  };
}
