import {
  aiUnavailableReason,
  areEmbeddingsConfigured,
  isAiConfigured,
  type AiConfig,
} from "./config";

export type AiErrorKind =
  | "not_configured"
  | "free_limit"
  | "rate_limited"
  | "timeout"
  | "network"
  | "http"
  | "invalid_response";

/** Sanitized AI failure. Messages never contain credentials and are safe to show to the user. */
export class AiError extends Error {
  readonly kind: AiErrorKind;
  readonly status: number | null;

  constructor(kind: AiErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = "AiError";
    this.kind = kind;
    this.status = status;
  }
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResult {
  content: string;
  model: string | null;
}

export interface ChatCallOptions {
  /** Override max output tokens for this call (clamped to 16..2000). */
  maxTokens?: number;
  /** Override the number of attempts for this call (clamped to 1..ai.maxAttempts). */
  maxAttempts?: number;
}

export interface AiClient {
  readonly configured: boolean;
  readonly embeddingsConfigured: boolean;
  readonly model: string | null;
  readonly embeddingModel: string | null;
  /** Human-readable reason AI is unavailable, or null when configured. */
  unavailableReason(): string | null;
  chat(messages: ChatMessage[], options?: ChatCallOptions): Promise<ChatResult>;
  /** Returns a unit-normalized embedding vector; throws AiError on failure. */
  embed(text: string): Promise<Float32Array>;
}

export interface AiClientDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const RETRY_DELAY_MS = 400;
const FREE_LIMIT_DEFAULT_COOLDOWN_MS = 10 * 60 * 1000;
const FREE_LIMIT_MIN_COOLDOWN_MS = 30 * 1000;
const FREE_LIMIT_MAX_COOLDOWN_MS = 30 * 60 * 1000;

/** Cooldown before retrying a free model after a usage-limit refusal (honors Retry-After within bounds). */
export function freeLimitCooldownMs(retryAfter: string | null, nowMs: number): number {
  if (retryAfter) {
    const trimmed = retryAfter.trim();
    if (/^\d+$/.test(trimmed)) {
      const ms = Number(trimmed) * 1000;
      return Math.min(FREE_LIMIT_MAX_COOLDOWN_MS, Math.max(FREE_LIMIT_MIN_COOLDOWN_MS, ms));
    }
    const date = Date.parse(trimmed);
    if (!Number.isNaN(date)) {
      const ms = date - nowMs;
      return Math.min(FREE_LIMIT_MAX_COOLDOWN_MS, Math.max(FREE_LIMIT_MIN_COOLDOWN_MS, ms));
    }
  }
  return FREE_LIMIT_DEFAULT_COOLDOWN_MS;
}

function redact(text: string, secret: string | null): string {
  let out = text;
  if (secret) out = out.split(secret).join("[redacted]");
  return out.replace(/\s+/g, " ").trim().slice(0, 240);
}

function errorDetailFromBody(bodyText: string, secret: string | null): { message: string; type: string } {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const err = parsed.error;
    if (err && typeof err === "object") {
      const e = err as Record<string, unknown>;
      return {
        message: redact(typeof e.message === "string" ? e.message : "", secret),
        type: typeof e.type === "string" ? e.type : typeof e.code === "string" ? e.code : "",
      };
    }
    if (typeof err === "string") return { message: redact(err, secret), type: "" };
    if (typeof parsed.message === "string") return { message: redact(parsed.message, secret), type: "" };
  } catch {
    // not JSON
  }
  return { message: "", type: "" };
}

function isRetryableAiStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function createAiClient(ai: AiConfig, deps: AiClientDeps = {}): AiClient {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const configured = isAiConfigured(ai);
  const embeddingsConfigured = areEmbeddingsConfigured(ai);
  // Circuit breaker: after a free-usage-limit refusal, stop calling the free model for a cooldown.
  let freeLimitPausedUntil = 0;

  async function postJson(
    url: string,
    body: unknown,
    timeoutMs: number,
    what: string,
    maxAttempts?: number,
  ): Promise<{ status: number; bodyText: string; retryAfter: string | null }> {
    let lastError: AiError | null = null;
    const attempts = Math.max(1, Math.min(ai.maxAttempts, maxAttempts ?? ai.maxAttempts));
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${ai.apiKey ?? ""}`,
            "User-Agent": "Pocketbook/0.1 (personal bookmark manager)",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        const name = e instanceof Error ? e.name : "";
        const isTimeout = name === "TimeoutError" || name === "AbortError";
        lastError = new AiError(
          isTimeout ? "timeout" : "network",
          isTimeout ? `${what} timed out.` : `${what} could not be reached.`,
        );
        if (attempt < attempts) {
          await sleep(RETRY_DELAY_MS);
          continue;
        }
        throw lastError;
      }

      let bodyText = "";
      try {
        bodyText = await res.text();
      } catch {
        bodyText = "";
      }

      if (res.ok) return { status: res.status, bodyText, retryAfter: res.headers.get("retry-after") };

      const detail = errorDetailFromBody(bodyText, ai.apiKey);
      const freeLimit =
        detail.type === "FreeUsageLimitError" ||
        (res.status === 429 && /free usage limit|free-tier|free models work in opencode/i.test(detail.message));

      if (freeLimit) {
        freeLimitPausedUntil = now() + freeLimitCooldownMs(res.headers.get("retry-after"), now());
        throw new AiError(
          "free_limit",
          "The free AI model usage limit was reached (HTTP 429). No paid fallback was used, and AI enrichment " +
            "will pause before trying again." +
            (detail.message ? ` Provider said: ${detail.message}` : ""),
          429,
        );
      }

      if (isRetryableAiStatus(res.status)) {
        lastError = new AiError(
          res.status === 429 ? "rate_limited" : "http",
          `${what} failed with HTTP ${res.status}${detail.message ? `: ${detail.message}` : ""}.`,
          res.status,
        );
        if (attempt < attempts) {
          await sleep(RETRY_DELAY_MS);
          continue;
        }
        throw lastError;
      }

      throw new AiError(
        "http",
        `${what} failed with HTTP ${res.status}${detail.message ? `: ${detail.message}` : ""}.`,
        res.status,
      );
    }
    throw lastError ?? new AiError("network", `${what} could not be reached.`);
  }

  return {
    configured,
    embeddingsConfigured,
    model: configured ? ai.model : null,
    embeddingModel: embeddingsConfigured ? ai.embeddingModel : null,

    unavailableReason(): string | null {
      return configured ? null : aiUnavailableReason(ai);
    },

    async chat(messages: ChatMessage[], options: ChatCallOptions = {}): Promise<ChatResult> {
      if (!configured) throw new AiError("not_configured", aiUnavailableReason(ai) ?? "AI is not configured.");
      if (now() < freeLimitPausedUntil) {
        const seconds = Math.max(1, Math.ceil((freeLimitPausedUntil - now()) / 1000));
        throw new AiError(
          "free_limit",
          `The free AI model usage limit was reached recently, so AI enrichment is paused for about ${seconds}s. No paid fallback was used.`,
          429,
        );
      }
      const maxTokens = Math.max(16, Math.min(2000, Math.trunc(options.maxTokens ?? ai.maxOutputTokens)));
      const { bodyText } = await postJson(
        `${ai.baseUrl}/chat/completions`,
        {
          model: ai.model,
          messages,
          temperature: 0.2,
          max_tokens: maxTokens,
          stream: false,
        },
        ai.timeoutMs,
        "AI request",
        options.maxAttempts,
      );
      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        throw new AiError("invalid_response", "AI endpoint returned a non-JSON response.");
      }
      const root = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
      const choices = Array.isArray(root.choices) ? root.choices : [];
      const first = choices[0] && typeof choices[0] === "object" ? (choices[0] as Record<string, unknown>) : {};
      const message = first.message && typeof first.message === "object" ? (first.message as Record<string, unknown>) : {};
      const content = typeof message.content === "string" ? message.content : "";
      if (!content.trim()) {
        throw new AiError("invalid_response", "AI endpoint returned an empty response.");
      }
      return {
        content,
        model: typeof root.model === "string" ? root.model : null,
      };
    },

    async embed(text: string): Promise<Float32Array> {
      if (!embeddingsConfigured) {
        throw new AiError("not_configured", "Embeddings are not configured.");
      }
      const { bodyText } = await postJson(
        `${ai.embeddingBaseUrl}/embeddings`,
        { model: ai.embeddingModel, input: text },
        ai.embeddingTimeoutMs,
        "Embedding request",
      );
      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        throw new AiError("invalid_response", "Embedding endpoint returned a non-JSON response.");
      }
      const root = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
      const data = Array.isArray(root.data) ? root.data : [];
      const first = data[0] && typeof data[0] === "object" ? (data[0] as Record<string, unknown>) : {};
      const vector = Array.isArray(first.embedding) ? first.embedding : [];
      if (vector.length === 0 || vector.length > 4096) {
        throw new AiError("invalid_response", "Embedding endpoint returned an unexpected vector.");
      }
      const out = new Float32Array(vector.length);
      let norm = 0;
      for (let i = 0; i < vector.length; i += 1) {
        const n = vector[i];
        if (typeof n !== "number" || !Number.isFinite(n)) {
          throw new AiError("invalid_response", "Embedding endpoint returned non-numeric values.");
        }
        out[i] = n;
        norm += n * n;
      }
      if (norm <= 0) throw new AiError("invalid_response", "Embedding endpoint returned a zero vector.");
      const inv = 1 / Math.sqrt(norm);
      for (let i = 0; i < out.length; i += 1) out[i] = out[i]! * inv;
      return out;
    },
  };
}

/** Cosine similarity of two unit-normalized vectors. Returns 0 for mismatched dimensions. */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i]! * b[i]!;
  return dot;
}

export function vectorToBuffer(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

export function bufferToVector(buf: Buffer | Uint8Array | null | undefined): Float32Array | null {
  if (!buf || buf.byteLength === 0 || buf.byteLength % 4 !== 0) return null;
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}
