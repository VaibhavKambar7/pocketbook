import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";

import { collapseWhitespace, normalizePlainText, truncateText } from "../text";

export interface PageMetadata {
  title: string;
  description: string;
  author: string;
  siteName: string;
  publishedAt: string | null;
  canonicalUrl: string;
  lang: string;
}

export interface ExtractedPage {
  title: string;
  description: string;
  author: string;
  siteName: string;
  publishedAt: string | null;
  /** Plain-text article body (source text), never HTML. */
  content: string;
  /** True when the body came from Readability rather than the raw body fallback. */
  readability: boolean;
}

const BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT", "FIGCAPTION", "FIGURE",
  "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "OL", "P", "PRE",
  "SECTION", "TABLE", "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR", "UL",
]);

const SKIP_TAGS = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "IFRAME", "CANVAS", "OBJECT", "EMBED",
  "FORM", "BUTTON", "SELECT", "TEXTAREA", "VIDEO", "AUDIO", "DIALOG",
]);

interface RawNode {
  nodeType: number;
  nodeName: string;
  nodeValue?: string | null;
  childNodes?: ArrayLike<RawNode>;
}

function walkText(node: RawNode, parts: string[]): void {
  if (node.nodeType === 3) {
    const value = node.nodeValue ?? "";
    if (value) parts.push(value);
    return;
  }
  if (node.nodeType !== 1) return;
  const name = node.nodeName.toUpperCase();
  if (SKIP_TAGS.has(name)) return;
  if (name === "BR") {
    parts.push("\n");
    return;
  }
  const isBlock = BLOCK_TAGS.has(name);
  if (isBlock) parts.push("\n");
  if (name === "LI") parts.push("- ");
  const children = node.childNodes;
  if (children) {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child) walkText(child, parts);
    }
  }
  if (isBlock) parts.push("\n\n");
}

/** Convert an HTML fragment/document body into normalized plain text with paragraph breaks. */
export function htmlToText(html: string): string {
  if (!html) return "";
  let body: RawNode | null = null;
  try {
    const parsed = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
    body = (parsed.document.body as unknown as RawNode) ?? null;
  } catch {
    return "";
  }
  if (!body) return "";
  const parts: string[] = [];
  walkText(body, parts);
  return normalizePlainText(parts.join(""));
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function metaContent(html: string, selectorAttr: "property" | "name" | "itemprop", key: string): string {
  // Attribute order inside <meta> is arbitrary, so scan each tag for selector + content.
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  const sel = new RegExp(`${selectorAttr}\\s*=\\s*["']${escapeRegExp(key)}["']`, "i");
  for (const tag of tags) {
    if (!sel.test(tag)) continue;
    const content = /content\s*=\s*["']([\s\S]*?)["']/i.exec(tag);
    if (content && content[1]) return decodeEntities(content[1]);
    const unquoted = /content\s*=\s*([^\s"'>]+)/i.exec(tag);
    if (unquoted && unquoted[1]) return decodeEntities(unquoted[1]);
  }
  return "";
}

function decodeEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number(dec)));
}

function metaFirst(html: string, keys: string[]): string {
  for (const key of keys) {
    const v = metaContent(html, "property", key) || metaContent(html, "name", key) || metaContent(html, "itemprop", key);
    if (v.trim()) return v.trim();
  }
  return "";
}

function extractTitleTag(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? decodeEntities(m[1]).replace(/\s+/g, " ").trim() : "";
}

function extractLinkHref(html: string, rel: string): string {
  const tags = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    if (!new RegExp(`rel\\s*=\\s*["']${escapeRegExp(rel)}["']`, "i").test(tag)) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (href && href[1]) return decodeEntities(href[1]);
  }
  return "";
}

function extractLang(html: string): string {
  const m = /<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i.exec(html);
  return m ? m[1].trim() : "";
}

function normalizePublishedAt(raw: string): string | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return null;
  // Reject absurd dates.
  if (ms < Date.UTC(1990, 0, 1) || ms > Date.now() + 2 * 365 * 24 * 3600 * 1000) return null;
  return new Date(ms).toISOString();
}

/** Read OpenGraph / meta / <title> metadata from raw HTML without executing anything. */
export function extractMetadata(html: string, finalUrl: string): PageMetadata {
  const title = metaFirst(html, ["og:title", "twitter:title"]) || extractTitleTag(html);
  const description = metaFirst(html, ["og:description", "twitter:description", "description"]);
  const author = metaFirst(html, ["author", "article:author", "og:article:author"]);
  const siteName = metaFirst(html, ["og:site_name", "application-name"]);
  const publishedRaw = metaFirst(html, [
    "article:published_time",
    "og:article:published_time",
    "datePublished",
    "date",
    "pubdate",
  ]);
  let canonicalUrl = "";
  try {
    const href = extractLinkHref(html, "canonical");
    if (href) canonicalUrl = new URL(href, finalUrl).href;
  } catch {
    canonicalUrl = "";
  }
  return {
    title: truncateText(collapseWhitespace(title), 200),
    description: truncateText(collapseWhitespace(description), 400),
    author: truncateText(collapseWhitespace(author), 120),
    siteName: truncateText(collapseWhitespace(siteName), 80),
    publishedAt: normalizePublishedAt(publishedRaw),
    canonicalUrl,
    lang: extractLang(html),
  };
}

/**
 * Extract readable article content using Readability (on a linkedom DOM), with
 * OpenGraph/meta fallbacks. Returns plain text only; scripts/styles are never included.
 */
export function extractPage(html: string, finalUrl: string, maxContentChars = 40_000): ExtractedPage {
  const metadata = extractMetadata(html, finalUrl);

  let readabilityText = "";
  let readabilityTitle = "";
  let readabilityByline = "";
  let readabilitySiteName = "";
  let readabilityExcerpt = "";

  try {
    const { document } = parseHTML(html);
    // Fallback body text is computed from a separate parse because Readability mutates the DOM.
    const doc = document as unknown as Document;
    const reader = new Readability(doc, {
      charThreshold: 180,
      keepClasses: false,
      disableJSONLD: false,
    });
    const article = reader.parse();
    if (article) {
      readabilityTitle = article.title ? collapseWhitespace(article.title) : "";
      readabilityByline = article.byline ? collapseWhitespace(article.byline) : "";
      readabilitySiteName = article.siteName ? collapseWhitespace(article.siteName) : "";
      readabilityExcerpt = article.excerpt ? collapseWhitespace(article.excerpt) : "";
      readabilityText = article.content ? htmlToText(article.content) : "";
    }
  } catch {
    // Fall through to raw-body fallback below.
  }

  let content = readabilityText;
  let usedReadability = content.length >= 180;
  if (!usedReadability) {
    // Fallback: visible body text of the page (still plain text, scripts/styles stripped).
    let fallback = "";
    try {
      const { document } = parseHTML(html);
      const body = (document as unknown as { body?: { innerHTML?: string } }).body;
      if (body?.innerHTML) fallback = htmlToText(body.innerHTML);
    } catch {
      fallback = "";
    }
    if (fallback.length > content.length) content = fallback;
  }

  content = truncateText(normalizePlainText(content), maxContentChars);

  const title = metadata.title || truncateText(readabilityTitle, 200);
  const description = metadata.description || truncateText(readabilityExcerpt, 400);
  // Some sites put a profile URL in <meta name="author"> (Readability copies it to byline too);
  // such URL-shaped values are not useful author names, so drop them.
  const usableAuthor = (value: string): string => {
    const clean = collapseWhitespace(value);
    return clean && !/^https?:\/\//i.test(clean) && !/^www\./i.test(clean) ? clean : "";
  };
  const byline = usableAuthor(readabilityByline);
  const author = truncateText(usableAuthor(metadata.author) || byline, 120);
  const siteName = metadata.siteName || truncateText(readabilitySiteName, 80);

  return {
    title,
    description,
    author,
    siteName,
    publishedAt: metadata.publishedAt,
    content,
    readability: usedReadability,
  };
}
