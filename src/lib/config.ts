import path from "node:path";

/** Must match DEFAULT_BCRYPT_COST in ./auth (kept here to avoid an import cycle). */
const DEFAULT_BCRYPT_COST = 12;

export type CookieSecureMode = "auto" | "true" | "false";

export interface AiConfig {
  /** API key for the OpenAI-compatible endpoint. Never log this. */
  apiKey: string | null;
  baseUrl: string;
  model: string | null;
  /** Allow non-free models on the OpenCode inference endpoint (paid). */
  allowPaid: boolean;
  /** Set when credentials exist but policy forbids using them (e.g. paid model blocked). */
  blockedReason: string | null;
  timeoutMs: number;
  maxInputChars: number;
  maxOutputTokens: number;
  maxAttempts: number;
  embeddingModel: string | null;
  embeddingBaseUrl: string;
  embeddingTimeoutMs: number;
}

export interface AppConfig {
  dataDir: string;
  dbPath: string;
  /** Session lifetime in ms. */
  sessionTtlMs: number;
  cookieSecure: CookieSecureMode;
  /** Extra origins accepted for CSRF origin checks, e.g. "http://localhost:9090". */
  trustedOrigins: string[];
  loginRateLimitMax: number;
  loginRateLimitWindowMs: number;
  /** Library chat: number of ranked saved bookmarks returned and sent to the model. */
  chatTopK: number;
  /** Library chat: per-session request rate limit (persisted in SQLite). */
  chatRateMax: number;
  chatRateWindowMs: number;
  /** bcrypt work factor for new password hashes (12 in production; tests lower it). */
  bcryptCost: number;
  /** First-boot bootstrap credentials (only used while no user exists). */
  initialPassword: string | null;
  initialPasswordHash: string | null;
  fetchTimeoutMs: number;
  fetchMaxBytes: number;
  fetchMaxRedirects: number;
  contentMaxChars: number;
  workerPollMs: number;
  workerLeaseMs: number;
  jobMaxAttempts: number;
  retryBaseMs: number;
  retryMaxMs: number;
  /** Use the public fxtwitter JSON mirror as the primary X/Twitter retrieval path. */
  xThirdPartyFallback: boolean;
  ai: AiConfig;
}

export const OPENCODE_AI_BASE_URL = "https://opencode.ai/inference/openai/v1";
export const OPENCODE_FREE_MODEL = "deepseek-v4.1-flash-free";

type Env = Record<string, string | undefined>;

function str(env: Env, name: string): string | null {
  const raw = env[name];
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = str(env, name);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function bool(env: Env, name: string, fallback: boolean): boolean {
  const raw = str(env, name);
  if (raw === null) return fallback;
  const v = raw.toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  return fallback;
}

function parseOriginList(raw: string | null): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const u = new URL(trimmed);
      if (u.protocol === "http:" || u.protocol === "https:") out.push(u.origin);
    } catch {
      // ignore malformed entries
    }
  }
  return out;
}

export function isOpencodeBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "opencode.ai" || host.endsWith(".opencode.ai");
  } catch {
    return false;
  }
}

export function loadConfigFromEnv(env: Env = process.env): AppConfig {
  const dataDir = str(env, "POCKETBOOK_DATA_DIR") ?? path.join(process.cwd(), "data");
  const dbPath = str(env, "POCKETBOOK_DB_PATH") ?? path.join(dataDir, "pocketbook.db");

  const cookieSecureRaw = str(env, "POCKETBOOK_COOKIE_SECURE")?.toLowerCase();
  const cookieSecure: CookieSecureMode =
    cookieSecureRaw === "true" || cookieSecureRaw === "false" ? cookieSecureRaw : "auto";

  const aiKey = str(env, "POCKETBOOK_AI_API_KEY");
  const aiBaseUrl = str(env, "POCKETBOOK_AI_BASE_URL") ?? OPENCODE_AI_BASE_URL;
  const aiAllowPaid = bool(env, "POCKETBOOK_AI_ALLOW_PAID", false);
  const isOpencode = isOpencodeBaseUrl(aiBaseUrl);
  const aiModel = str(env, "POCKETBOOK_AI_MODEL") ?? (isOpencode ? OPENCODE_FREE_MODEL : null);

  let blockedReason: string | null = null;
  if (aiKey && aiModel && isOpencode && !aiModel.endsWith("-free") && !aiAllowPaid) {
    blockedReason =
      "Configured AI model is not an OpenCode free model and paid models are not enabled " +
      "(set POCKETBOOK_AI_ALLOW_PAID=true to allow paid usage).";
  }

  const embeddingModel = str(env, "POCKETBOOK_EMBEDDING_MODEL");

  return {
    dataDir,
    dbPath,
    sessionTtlMs: int(env, "POCKETBOOK_SESSION_DAYS", 30, 1, 365) * 24 * 60 * 60 * 1000,
    cookieSecure,
    trustedOrigins: parseOriginList(str(env, "POCKETBOOK_TRUSTED_ORIGINS")),
    loginRateLimitMax: int(env, "POCKETBOOK_LOGIN_MAX_ATTEMPTS", 8, 1, 100),
    loginRateLimitWindowMs: int(env, "POCKETBOOK_LOGIN_WINDOW_MINUTES", 15, 1, 1440) * 60 * 1000,
    chatTopK: int(env, "POCKETBOOK_CHAT_TOP_K", 5, 1, 8),
    chatRateMax: int(env, "POCKETBOOK_CHAT_RATE_MAX", 20, 1, 500),
    chatRateWindowMs: int(env, "POCKETBOOK_CHAT_RATE_WINDOW_SECONDS", 60, 1, 3600) * 1000,
    bcryptCost: DEFAULT_BCRYPT_COST,
    initialPassword: str(env, "POCKETBOOK_PASSWORD"),
    initialPasswordHash: str(env, "POCKETBOOK_PASSWORD_HASH"),
    fetchTimeoutMs: int(env, "POCKETBOOK_FETCH_TIMEOUT_MS", 15000, 1000, 60000),
    fetchMaxBytes: int(env, "POCKETBOOK_FETCH_MAX_BYTES", 2_000_000, 50_000, 10_000_000),
    fetchMaxRedirects: int(env, "POCKETBOOK_FETCH_MAX_REDIRECTS", 5, 0, 10),
    contentMaxChars: int(env, "POCKETBOOK_CONTENT_MAX_CHARS", 40_000, 2_000, 200_000),
    workerPollMs: int(env, "POCKETBOOK_WORKER_POLL_MS", 1000, 50, 60_000),
    workerLeaseMs: int(env, "POCKETBOOK_WORKER_LEASE_MS", 60_000, 5_000, 600_000),
    jobMaxAttempts: int(env, "POCKETBOOK_JOB_MAX_ATTEMPTS", 4, 1, 20),
    retryBaseMs: int(env, "POCKETBOOK_RETRY_BASE_MS", 3000, 10, 600_000),
    retryMaxMs: int(env, "POCKETBOOK_RETRY_MAX_MS", 300_000, 10, 3_600_000),
    xThirdPartyFallback: bool(env, "POCKETBOOK_X_THIRD_PARTY_FALLBACK", true),
    ai: {
      apiKey: aiKey,
      baseUrl: aiBaseUrl.replace(/\/+$/, ""),
      model: aiModel,
      allowPaid: aiAllowPaid,
      blockedReason,
      timeoutMs: int(env, "POCKETBOOK_AI_TIMEOUT_MS", 20_000, 1000, 120_000),
      maxInputChars: int(env, "POCKETBOOK_AI_MAX_INPUT_CHARS", 6000, 500, 60_000),
      maxOutputTokens: int(env, "POCKETBOOK_AI_MAX_OUTPUT_TOKENS", 320, 32, 2000),
      maxAttempts: 2,
      embeddingModel,
      embeddingBaseUrl: (str(env, "POCKETBOOK_EMBEDDING_BASE_URL") ?? aiBaseUrl).replace(/\/+$/, ""),
      embeddingTimeoutMs: int(env, "POCKETBOOK_EMBEDDING_TIMEOUT_MS", 10_000, 1000, 60_000),
    },
  };
}

/** AI is used only when a key and a model are configured and policy allows the model. */
export function isAiConfigured(ai: AiConfig): boolean {
  return Boolean(ai.apiKey && ai.model && !ai.blockedReason);
}

/** Embeddings are opt-in: require an explicit embedding model (free tier has none). */
export function areEmbeddingsConfigured(ai: AiConfig): boolean {
  return Boolean(ai.apiKey && ai.embeddingModel && !ai.blockedReason);
}

/** Human-readable reason why AI enrichment is unavailable, or null if it is enabled. */
export function aiUnavailableReason(ai: AiConfig): string | null {
  if (ai.blockedReason) return ai.blockedReason;
  if (!ai.apiKey) return "no AI API key is configured (POCKETBOOK_AI_API_KEY).";
  if (!ai.model) return "no AI model is configured (POCKETBOOK_AI_MODEL).";
  return null;
}
