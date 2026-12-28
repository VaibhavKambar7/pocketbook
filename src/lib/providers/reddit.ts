import { isRetryableStatus, parseRetryAfterMs, type SafeFetchResult } from "../net/fetcher";
import { collapseWhitespace, excerptOf, normalizePlainText, truncateText } from "../text";
import type { RedditPostRef } from "../url";
import {
  asRecord,
  asString,
  decodeHtmlEntities,
  parseIsoDate,
  SourceError,
  type ProviderDeps,
  type RetrievedSource,
} from "./types";

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Parse a Reddit post JSON listing ([postListing, commentsListing]). */
export function parseRedditListing(bodyText: string, ref: RedditPostRef): RetrievedSource | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const listing = asRecord(parsed[0]);
  const listingData = asRecord(listing.data);
  const children = Array.isArray(listingData.children) ? listingData.children : [];
  const firstChild = asRecord(children[0]);
  const post = asRecord(firstChild.data);
  if (Object.keys(post).length === 0) return null;
  const postId = asString(post.id);
  if (postId && postId.toLowerCase() !== ref.id.toLowerCase()) return null;

  const title = truncateText(collapseWhitespace(asString(post.title)), 200);
  const rawSelftext = asString(post.selftext);
  const selftext = normalizePlainText(decodeHtmlEntities(rawSelftext), 30_000);
  const removedByCategory = asString(post.removed_by_category);
  const postUrl = asString(post.url);
  const isRemoved =
    Boolean(removedByCategory) ||
    title === "[removed]" ||
    title === "[deleted]" ||
    (!selftext && rawSelftext.trim() === "[removed]");
  if (isRemoved || !title) {
    throw new SourceError(
      "needs_content",
      "This Reddit post was removed or deleted, so its content is not available.",
    );
  }

  const authorRaw = asString(post.author);
  const author = authorRaw && authorRaw !== "[deleted]" ? `u/${authorRaw}` : "";
  const subreddit = asString(post.subreddit_name_prefixed);
  const permalink = asString(post.permalink);
  const finalUrl = permalink
    ? `https://www.reddit.com${permalink.startsWith("/") ? permalink : `/${permalink}`}`
    : `https://www.reddit.com${ref.subreddit ? `/r/${ref.subreddit}` : ""}/comments/${ref.id}`;

  const content = selftext || (postUrl ? `Linked post: ${postUrl}` : title);
  const domain = asString(post.domain) || hostnameOf(postUrl);
  const description = selftext
    ? excerptOf(selftext, 240)
    : postUrl
      ? `Link post → ${domain || "external site"}`
      : "";

  const created = typeof post.created_utc === "number" ? post.created_utc : null;

  return {
    provider: "reddit",
    finalUrl,
    title,
    description,
    author: subreddit && author ? `${author} · ${subreddit}` : author || subreddit,
    siteName: "Reddit",
    content,
    publishedAt: parseIsoDate(created),
  };
}

/**
 * Retrieve a Reddit post via the public .json listing endpoint. No login, cookies,
 * or anti-bot bypass. Datacenter IPs are frequently blocked by Reddit (HTTP 403),
 * in which case the bookmark is marked needs_content with a factual message.
 */
export async function retrieveReddit(ref: RedditPostRef, deps: ProviderDeps): Promise<RetrievedSource> {
  const { fetcher, config, nowMs } = deps;
  const canonicalPath = ref.subreddit
    ? `/r/${encodeURIComponent(ref.subreddit)}/comments/${ref.id}`
    : `/comments/${ref.id}`;
  const jsonUrl = `https://www.reddit.com${canonicalPath}/.json?raw_json=1&limit=1`;

  let res: SafeFetchResult;
  try {
    res = await fetcher(jsonUrl, {
      accept: "application/json",
      headers: { Accept: "application/json" },
      timeoutMs: Math.min(config.fetchTimeoutMs, 12_000),
      maxBytes: 1_500_000,
      maxRedirects: 3,
    });
  } catch (e) {
    throw new SourceError("retryable", "Reddit could not be reached right now (network error or timeout).");
  }

  if (res.status === 200) {
    const source = parseRedditListing(res.bodyText, ref);
    if (source) return source;
    throw new SourceError(
      "needs_content",
      "Reddit returned an unexpected response instead of post data, so the post could not be read.",
    );
  }
  if (res.status === 429 || isRetryableStatus(res.status)) {
    throw new SourceError(
      "retryable",
      `Reddit returned HTTP ${res.status}; it may be rate-limiting requests from this server.`,
      parseRetryAfterMs(res.headers["retry-after"], nowMs),
    );
  }
  if (res.status === 403 || res.status === 401) {
    throw new SourceError(
      "needs_content",
      `Reddit refused this request (HTTP ${res.status}) from this server, so its public JSON endpoint is unavailable. ` +
        "Pocketbook did not attempt a login, cookie, or anti-bot bypass.",
    );
  }
  if (res.status === 404 || res.status === 410) {
    throw new SourceError(
      "needs_content",
      `Reddit post not found (HTTP ${res.status}); it may have been deleted or be unavailable.`,
    );
  }
  throw new SourceError("needs_content", `Reddit returned HTTP ${res.status}; the post could not be read.`);
}
