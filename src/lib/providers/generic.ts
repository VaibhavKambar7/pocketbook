import { extractPage } from "../extract/html";
import {
  FetchError,
  isRetryableStatus,
  parseRetryAfterMs,
  type SafeFetchResult,
} from "../net/fetcher";
import { normalizePlainText, truncateText } from "../text";
import type { NormalizedBookmarkUrl } from "../url";
import { SourceError, type ProviderDeps, type RetrievedSource } from "./types";

function mapFetchError(err: unknown): SourceError {
  if (err instanceof FetchError) {
    switch (err.code) {
      case "blocked_target":
      case "invalid_url":
        return new SourceError("permanent", err.message);
      case "too_large":
      case "decode_failed":
      case "too_many_redirects":
      case "tls_error":
        return new SourceError("needs_content", `The page could not be read: ${err.message}`);
      default:
        return new SourceError("retryable", `The site could not be reached: ${err.message}`);
    }
  }
  return new SourceError("retryable", "The site could not be reached.");
}

function classifyHttpStatus(res: SafeFetchResult, nowMs: number): SourceError | null {
  const status = res.status;
  if (status >= 200 && status < 300) return null;
  if (status === 429 || isRetryableStatus(status)) {
    return new SourceError(
      "retryable",
      `The site returned HTTP ${status} (temporary failure or rate limit).`,
      parseRetryAfterMs(res.headers["retry-after"], nowMs),
    );
  }
  if (status === 401 || status === 402 || status === 403 || status === 407 || status === 451) {
    return new SourceError(
      "needs_content",
      `The site refused access (HTTP ${status}). Pocketbook does not log in or bypass paywalls, logins, or anti-bot protections.`,
    );
  }
  if (status === 404 || status === 410) {
    return new SourceError("needs_content", `Page not found (HTTP ${status}).`);
  }
  if (status >= 300 && status < 400) {
    return new SourceError(
      "needs_content",
      `The site returned an unexpected redirect (HTTP ${status}) without a usable destination.`,
    );
  }
  return new SourceError("needs_content", `The site returned HTTP ${status}.`);
}

/** Fetch and extract an ordinary web page (HTML or plain text) through the SSRF-safe fetcher. */
export async function retrieveGeneric(
  parsed: NormalizedBookmarkUrl,
  deps: ProviderDeps,
): Promise<RetrievedSource> {
  const { fetcher, config, nowMs } = deps;

  let res: SafeFetchResult;
  try {
    res = await fetcher(parsed.url, {
      timeoutMs: config.fetchTimeoutMs,
      maxBytes: config.fetchMaxBytes,
      maxRedirects: config.fetchMaxRedirects,
    });
  } catch (e) {
    throw mapFetchError(e);
  }

  const statusError = classifyHttpStatus(res, nowMs);
  if (statusError) throw statusError;

  const ct = res.contentType;
  const looksLikeHtml = /^\s*(?:<!doctype html|<html|<head|<body|<[a-z][\s\S]*>)/i.test(res.bodyText.slice(0, 512));
  const isHtml = ct === "text/html" || ct === "application/xhtml+xml" || (ct === "" && looksLikeHtml);
  const isText = ct === "text/plain" || ct === "text/markdown";

  if (!isHtml && !isText) {
    if (ct.includes("pdf")) {
      throw new SourceError(
        "needs_content",
        "This link points to a PDF document. Pocketbook only extracts HTML and plain-text pages.",
      );
    }
    throw new SourceError(
      "needs_content",
      `Unsupported content type${ct ? ` (${ct})` : ""}. Pocketbook only extracts HTML and plain-text pages.`,
    );
  }

  if (isText) {
    const content = truncateText(normalizePlainText(res.bodyText), config.contentMaxChars);
    if (!content) throw new SourceError("needs_content", "The page was empty.");
    return {
      provider: "generic",
      finalUrl: res.url,
      title: "",
      description: "",
      author: "",
      siteName: "",
      content,
      publishedAt: null,
    };
  }

  const page = extractPage(res.bodyText, res.url, config.contentMaxChars);
  const hasBody = page.content.length >= 40;
  const hasMetaOnly = Boolean(page.title && page.description.length >= 20);
  if (!hasBody && !hasMetaOnly) {
    throw new SourceError(
      "needs_content",
      "No readable article content could be extracted. The page may require JavaScript or a login, or it may be a paywall.",
    );
  }

  return {
    provider: "generic",
    finalUrl: res.url,
    title: page.title,
    description: page.description,
    author: page.author,
    siteName: page.siteName,
    content: page.content,
    publishedAt: page.publishedAt,
  };
}
