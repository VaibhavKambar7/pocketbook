import {
  FetchError,
  isRetryableStatus,
  parseRetryAfterMs,
  type SafeFetchResult,
} from "../net/fetcher";
import {
  collapseWhitespace,
  isOnlyUrls,
  normalizePlainText,
  truncateText,
} from "../text";
import { parseBookmarkUrl, type XStatusRef } from "../url";
import { retrieveGeneric } from "./generic";
import {
  asRecord,
  asString,
  decodeHtmlEntities,
  formatAuthor,
  handleFromProfileUrl,
  parseIsoDate,
  SourceError,
  type ProviderDeps,
  type RetrievedSource,
} from "./types";

// The public mirror resolves X Articles on demand; cold-cache responses have been observed
// taking ~15s, so it gets a bounded 22s budget independent of the generic page timeout.
const X_MIRROR_TIMEOUT_MS = 22_000;
const X_OEMBED_TIMEOUT_MS = 8_000;

function xCanonicalUrl(id: string, handle: string | null | undefined): string {
  const h = (handle ?? "").replace(/^@+/, "").toLowerCase();
  return h ? `https://x.com/${h}/status/${id}` : `https://x.com/i/status/${id}`;
}

function extractArticleBody(article: Record<string, unknown>): string {
  const rawContent = article.content;
  let parsedContent: Record<string, unknown>;
  if (typeof rawContent === "string") {
    try {
      parsedContent = asRecord(JSON.parse(rawContent));
    } catch {
      parsedContent = {};
    }
  } else {
    parsedContent = asRecord(rawContent);
  }
  const blocks = Array.isArray(parsedContent.blocks) ? parsedContent.blocks : [];
  const parts: string[] = [];
  for (const block of blocks) {
    const text = asString(asRecord(block).text);
    if (text.trim()) parts.push(text);
  }
  return parts.join("\n\n");
}

interface XLinkCard {
  url: string;
  title: string;
  description: string;
}

/** Link preview card for an external URL shared in the post (present on link-only posts). */
function parseLinkCard(tweet: Record<string, unknown>): XLinkCard | null {
  const card = asRecord(tweet.card);
  const title = collapseWhitespace(asString(card.title));
  const description = collapseWhitespace(asString(card.description));
  const url = asString(card.url).trim();
  if (!title && !description) return null;
  return { url, title, description };
}

/** The only link in a link-only post's text, when it is already expanded to a plain http(s) URL. */
function singleExpandedLink(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (/^https?:\/\/(?:t\.co|pic\.(?:twitter|x)\.com)\//i.test(trimmed)) return null;
  return trimmed;
}

/**
 * Parse a fxtwitter /status/<id> JSON payload into a RetrievedSource.
 * Returns null when the payload is unusable or contains no actual post/article text.
 */
export function parseFxTweet(bodyText: string, expectedId: string, fallbackHandle: string | null): RetrievedSource | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  const tweet = asRecord(root.tweet);
  if (Object.keys(tweet).length === 0) return null;
  const tweetId = asString(tweet.id) || (typeof tweet.id === "number" ? String(tweet.id) : "");
  // The mirror always includes the tweet id; a missing or mismatched id means the payload is unusable.
  if (tweetId !== expectedId) return null;

  const author = asRecord(tweet.author);
  const screenName = (asString(author.screen_name) || fallbackHandle || "").replace(/^@+/, "");
  const authorName = asString(author.name);

  const rawText = asRecord(tweet.raw_text);
  const tweetText = normalizePlainText(asString(tweet.text) || asString(rawText.text), 5000);

  const article = asRecord(tweet.article);
  const articleTitle = truncateText(collapseWhitespace(asString(article.title)), 200);
  const articlePreview = truncateText(collapseWhitespace(asString(article.preview_text)), 400);
  const articleBody = normalizePlainText(extractArticleBody(article), 30_000);

  const card = parseLinkCard(tweet);
  const cardTitle = truncateText(card?.title ?? "", 200);
  const cardDescription = truncateText(card?.description ?? "", 400);

  const parts: string[] = [];
  const hasArticle = Boolean(articleTitle || articleBody);
  const hasCardText = Boolean(cardTitle || cardDescription);
  const tweetHasOwnText = Boolean(tweetText) && !isOnlyUrls(tweetText);
  if (hasArticle) {
    if (tweetText && !isOnlyUrls(tweetText)) parts.push(tweetText);
    if (articleTitle) parts.push(articleTitle);
    if (articleBody) parts.push(articleBody);
  } else if (hasCardText) {
    if (tweetHasOwnText) {
      parts.push(tweetText);
      if (card?.url) parts.push(card.url);
    }
    if (cardTitle) parts.push(cardTitle);
    if (cardDescription) parts.push(cardDescription);
  } else if (tweetText) {
    parts.push(tweetText);
  }
  const content = normalizePlainText(parts.join("\n\n"));
  if (!content) return null;
  // A bare link with no article or link-card metadata is not post content: the caller will try
  // oEmbed and otherwise mark needs_content.
  if (!hasArticle && !hasCardText && isOnlyUrls(content)) return null;

  const publishedAt = parseIsoDate(asString(tweet.created_at)) ?? parseIsoDate(
    typeof tweet.created_timestamp === "number" ? tweet.created_timestamp : null,
  );

  const cardLink = card?.url && /^https?:\/\//i.test(card.url)
    ? card.url
    : singleExpandedLink(tweetText);
  const linkedUrl = !hasArticle && !tweetHasOwnText ? cardLink : null;

  return {
    provider: "x",
    finalUrl: xCanonicalUrl(expectedId, screenName),
    title: articleTitle || cardTitle,
    description: articlePreview || cardDescription,
    author: formatAuthor(authorName, screenName),
    siteName: "X",
    content,
    publishedAt,
    linkedUrl,
    retrievalNote: hasArticle
      ? "Post text and linked X Article were retrieved from the public fxtwitter JSON mirror."
      : hasCardText
        ? "Link preview metadata was retrieved from the public fxtwitter JSON mirror."
        : "Post text was retrieved from the public fxtwitter JSON mirror.",
  };
}

/** Parse the official publish.twitter.com oEmbed JSON payload. Returns null when there is no real text. */
export function parseOembed(bodyText: string, expectedId: string, fallbackHandle: string | null): RetrievedSource | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  if (root.error || !asString(root.html) && !asString(root.author_name)) return null;

  const html = asString(root.html);
  const pMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(html);
  let inner = pMatch ? pMatch[1] : "";
  if (inner) {
    inner = inner
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, "$1")
      .replace(/<[^>]+>/g, " ");
    inner = decodeHtmlEntities(inner);
  }
  const text = normalizePlainText(inner);
  // Official oEmbed for link-only posts exposes just a t.co/other URL: not real content.
  if (!text || isOnlyUrls(text)) return null;

  const authorName = collapseWhitespace(asString(root.author_name));
  const handle = handleFromProfileUrl(asString(root.author_url)) ?? fallbackHandle;
  if (!authorName && !handle) return null;

  return {
    provider: "x",
    finalUrl: xCanonicalUrl(expectedId, handle),
    title: "",
    description: "",
    author: formatAuthor(authorName, handle),
    siteName: "X",
    content: truncateText(text, 30_000),
    publishedAt: null,
    retrievalNote:
      "Only the post text was retrieved from X's official public oEmbed; any linked article or URL was not fetched.",
  };
}

type StrategyResult =
  | { kind: "ok"; source: RetrievedSource }
  | { kind: "unavailable"; detail: string }
  | { kind: "retryable"; detail: string; retryAfterMs: number | null };

function classifyHttpFailure(res: SafeFetchResult, label: string, nowMs: number): StrategyResult {
  if (res.status === 200) return { kind: "unavailable", detail: `${label} returned no usable post content` };
  if (res.status === 429 || isRetryableStatus(res.status)) {
    return {
      kind: "retryable",
      detail: `${label} returned HTTP ${res.status}`,
      retryAfterMs: parseRetryAfterMs(res.headers["retry-after"], nowMs),
    };
  }
  return { kind: "unavailable", detail: `${label} returned HTTP ${res.status}` };
}

function classifyFetchException(err: unknown, label: string): StrategyResult {
  if (err instanceof FetchError) {
    if (err.retryable) return { kind: "retryable", detail: `${label}: ${err.message}`, retryAfterMs: null };
    return { kind: "unavailable", detail: `${label}: ${err.message}` };
  }
  return { kind: "retryable", detail: `${label}: unexpected error`, retryAfterMs: null };
}

/**
 * Link-only posts (text is just a URL) carry a preview card for the shared page. Follow that
 * public page through the SSRF-safe generic extractor so the bookmark gets the destination's
 * title, description and readable body text instead of only a bare URL.
 * Best-effort: any failure keeps the card-metadata source.
 */
async function followLinkedCard(source: RetrievedSource, deps: ProviderDeps): Promise<RetrievedSource> {
  const linked = source.linkedUrl?.trim();
  if (!linked) return source;
  const parsed = parseBookmarkUrl(linked);
  if (!parsed.ok || parsed.value.provider === "x") return source;
  let page: RetrievedSource;
  try {
    page = await retrieveGeneric(parsed.value, deps);
  } catch {
    return source;
  }
  if (!page.content) return source;
  return {
    ...source,
    title: page.title || source.title,
    description: page.description || source.description,
    content: page.content,
    retrievalNote:
      "The post links to an external page; its title, description and text were retrieved from that page. " +
      "Link preview metadata came from the public fxtwitter JSON mirror.",
  };
}

/**
 * Retrieve an X/Twitter post without credentials.
 *
 * 1. fxtwitter public JSON mirror (optional, enabled by default) - the only unauthenticated
 *    source that currently returns full post text and linked X Article bodies.
 * 2. Official X oEmbed (publish.twitter.com) - author/date and short post text; link-only
 *    posts (e.g. X Articles) yield no readable text and are reported as needs_content.
 *
 * No login, cookies, JS rendering, CAPTCHA solving or anti-bot bypass is attempted.
 */
export async function retrieveX(ref: XStatusRef, deps: ProviderDeps): Promise<RetrievedSource> {
  const { fetcher, config, nowMs } = deps;
  type Outcome = "ok" | "disabled" | "unavailable" | "retryable";
  const tried: string[] = [];
  let mirrorOutcome: Outcome = "disabled";
  let mirrorDetail = "";
  let mirrorRetryAfterMs: number | null = null;

  if (config.xThirdPartyFallback) {
    const url = `https://api.fxtwitter.com/status/${ref.id}`;
    let result: StrategyResult;
    try {
      const res = await fetcher(url, {
        accept: "application/json",
        headers: { Accept: "application/json" },
        timeoutMs: X_MIRROR_TIMEOUT_MS,
        maxBytes: 1_500_000,
        maxRedirects: 2,
      });
      if (res.status === 200) {
        const source = parseFxTweet(res.bodyText, ref.id, ref.handle);
        result = source ? { kind: "ok", source } : { kind: "unavailable", detail: "X mirror returned no usable post content" };
      } else {
        result = classifyHttpFailure(res, "X mirror", nowMs);
      }
    } catch (e) {
      result = classifyFetchException(e, "X mirror");
    }
    if (result.kind === "ok") return await followLinkedCard(result.source, deps);
    tried.push(result.detail);
    mirrorDetail = result.detail;
    if (result.kind === "retryable") {
      mirrorOutcome = "retryable";
      mirrorRetryAfterMs = result.retryAfterMs;
    } else {
      mirrorOutcome = "unavailable";
    }
  } else {
    tried.push("X mirror disabled");
  }

  let oembedOutcome: Outcome = "unavailable";
  let oembedDetail = "";
  let oembedRetryAfterMs: number | null = null;

  const handleForOembed = ref.handle ?? "i";
  const oembedUrl =
    `https://publish.twitter.com/oembed?url=${encodeURIComponent(xCanonicalUrl(ref.id, handleForOembed))}` +
    `&omit_script=1&dnt=true&lang=en`;
  let oembedResult: StrategyResult;
  try {
    const res = await fetcher(oembedUrl, {
      accept: "application/json",
      headers: { Accept: "application/json" },
      timeoutMs: Math.min(X_OEMBED_TIMEOUT_MS, config.fetchTimeoutMs),
      maxBytes: 512_000,
      maxRedirects: 3,
    });
    if (res.status === 200) {
      const source = parseOembed(res.bodyText, ref.id, ref.handle);
      oembedResult = source
        ? { kind: "ok", source }
        : { kind: "unavailable", detail: "X oEmbed exposed only a link and no post text" };
    } else {
      oembedResult = classifyHttpFailure(res, "X oEmbed", nowMs);
    }
  } catch (e) {
    oembedResult = classifyFetchException(e, "X oEmbed");
  }
  if (oembedResult.kind === "ok") return oembedResult.source;
  tried.push(oembedResult.detail);
  if (oembedResult.kind === "retryable") {
    oembedOutcome = "retryable";
    oembedDetail = oembedResult.detail;
    oembedRetryAfterMs = oembedResult.retryAfterMs;
  } else {
    oembedOutcome = "unavailable";
    oembedDetail = oembedResult.detail;
  }

  // A link-only (or missing) oEmbed result is the normal shape for X Article posts, so it must not
  // finalize a bookmark as needs_content while the mirror failure was only transient: retry instead.
  if (mirrorOutcome === "retryable") {
    throw new SourceError(
      "retryable",
      `X content could not be retrieved right now (${mirrorDetail}).`,
      mirrorRetryAfterMs ?? oembedRetryAfterMs,
    );
  }

  // Mirror was disabled or definitively unusable. Only oEmbed being definitively unavailable too
  // means there is nothing to retry; a transient oEmbed failure is still worth retrying.
  if (oembedOutcome === "retryable" && mirrorOutcome !== "unavailable") {
    throw new SourceError(
      "retryable",
      `X content could not be retrieved right now (${oembedDetail}).`,
      oembedRetryAfterMs,
    );
  }
  if (oembedOutcome === "unavailable" && (mirrorOutcome === "unavailable" || mirrorOutcome === "disabled")) {
    throw new SourceError(
      "needs_content",
      "X did not return the post's text from public sources (it may be protected, deleted, age-restricted, or " +
        "only available in a logged-in X session). Pocketbook saved the link only; no login or bypass was attempted.",
    );
  }

  // Mirror was definitively unusable (e.g. 404 / link-only / empty payload) but oEmbed failed transiently.
  throw new SourceError(
    "retryable",
    `X content could not be retrieved right now (${oembedDetail || mirrorDetail}).`,
    oembedRetryAfterMs,
  );
}
