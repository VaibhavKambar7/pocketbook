import type { AppConfig } from "../config";
import type { SafeFetcher } from "../net/fetcher";

export type ProviderName = "x" | "reddit" | "generic";

/** Everything a provider may return. `title`/`description` are fetched metadata, not AI output. */
export interface RetrievedSource {
  provider: ProviderName;
  finalUrl: string;
  /** Page/post title as fetched from the source ("" when the source has none). */
  title: string;
  /** Meta/preview description as fetched from the source ("" when none). */
  description: string;
  author: string;
  siteName: string;
  /** Preserved source text: the main body / post text, plain text only. */
  content: string;
  publishedAt: string | null;
  /** Public http(s) URL referenced by a link-only post's preview card; callers may follow it for more content. */
  linkedUrl?: string | null;
  /** Optional transparency note about where the content came from or what was not retrieved. */
  retrievalNote?: string | null;
}

export type SourceErrorKind = "retryable" | "needs_content" | "permanent";

/** A classified retrieval failure. */
export class SourceError extends Error {
  readonly kind: SourceErrorKind;
  readonly retryAfterMs: number | null;

  constructor(kind: SourceErrorKind, message: string, retryAfterMs: number | null = null) {
    super(message);
    this.name = "SourceError";
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface ProviderDeps {
  fetcher: SafeFetcher;
  config: AppConfig;
  nowMs: number;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function formatAuthor(name: string, handle: string | null | undefined): string {
  const cleanName = name.trim();
  const cleanHandle = (handle ?? "").replace(/^@+/, "").trim();
  if (cleanName && cleanHandle) return `${cleanName} (@${cleanHandle})`;
  if (cleanHandle) return `@${cleanHandle}`;
  return cleanName;
}

export function handleFromProfileUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      try {
        return String.fromCodePoint(Number(dec));
      } catch {
        return "";
      }
    });
}

export function parseIsoDate(raw: string | number | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  let ms: number;
  if (typeof raw === "number") {
    ms = raw > 1e12 ? raw : raw * 1000;
  } else {
    ms = Date.parse(raw);
  }
  if (!Number.isFinite(ms)) return null;
  if (ms < Date.UTC(1990, 0, 1) || ms > Date.now() + 2 * 365 * 24 * 3600 * 1000) return null;
  return new Date(ms).toISOString();
}
