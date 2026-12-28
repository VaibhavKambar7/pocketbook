import type { SharedInput } from "./types";

/* ------------------------------------------------------------------ */
/* URLs                                                                */
/* ------------------------------------------------------------------ */

export type UrlParseResult = { url: string } | { error: string };

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const DOMAIN_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::\d{1,5})?(?:[/?#]\S*)?$/i;
const URL_IN_TEXT_RE = /https?:\/\/[^\s<>"'`]+/gi;
const BARE_IN_TEXT_RE =
  /(?:^|[\s([<{"'“‘])((?:www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,63}\/[^\s<>"'`]*)/gi;

function stripWrapping(raw: string): string {
  let s = raw.trim();
  for (let i = 0; i < 3; i += 1) {
    const before = s;
    if (/^<[^<>]+>$/.test(s)) s = s.slice(1, -1).trim();
    if (
      /^"[^"]*"$/.test(s) ||
      /^'[^']*'$/.test(s) ||
      /^“[^”]*”$/.test(s) ||
      /^‘[^’]*’$/.test(s)
    ) {
      s = s.slice(1, -1).trim();
    }
    if (before === s) break;
  }
  return s;
}

/**
 * Turns what the user typed or pasted into an absolute http(s) URL.
 * Mirrors the friendly parts of the server's normalization (scheme-less
 * links get https://); the server remains the authority on what is saved.
 */
export function normalizeUrlInput(raw: string): UrlParseResult {
  let s = stripWrapping(raw);
  if (!s) return { error: "Paste a link first." };
  if (s.length > 2048) return { error: "That link is too long to save." };
  if (/\s/.test(s)) {
    return {
      error: "That doesn't look like a link. Paste a full web address like https://example.com",
    };
  }
  if (s.startsWith("//")) {
    s = `https:${s}`;
  } else if (!SCHEME_RE.test(s)) {
    if (DOMAIN_RE.test(s)) s = `https://${s}`;
    else {
      return {
        error: "That doesn't look like a link. Try https://example.com",
      };
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(s);
  } catch {
    return { error: "That doesn't look like a link. Try https://example.com" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { error: "Only http and https links can be saved." };
  }
  if (!parsed.hostname) {
    return { error: "That link is missing a website address." };
  }
  if (parsed.href.length > 2048) {
    return { error: "That link is too long to save." };
  }
  return { url: parsed.href };
}

/** Returns an absolute http(s) URL string, or null when the value is unsafe/not a link. */
export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    /* not a URL */
  }
  return null;
}

function trimUrlTail(candidate: string): string {
  let s = candidate;
  for (let i = 0; i < 12; i += 1) {
    const before = s;
    s = s.replace(/[.,;:!?…"'”’]+$/u, "");
    for (const [open, close] of [
      ["(", ")"],
      ["[", "]"],
      ["{", "}"],
    ] as const) {
      if (s.endsWith(close)) {
        const opens = s.split(open).length - 1;
        const closes = s.split(close).length - 1;
        if (closes > opens) s = s.slice(0, -1);
      }
    }
    if (s === before) break;
  }
  return s;
}

/** Finds the first web link inside free-form text (share intents, pasted captions). */
export function extractFirstUrl(text: string): string | null {
  if (!text) return null;
  for (const m of text.matchAll(URL_IN_TEXT_RE)) {
    const parsed = normalizeUrlInput(trimUrlTail(m[0]));
    if ("url" in parsed) return parsed.url;
  }
  for (const m of text.matchAll(BARE_IN_TEXT_RE)) {
    const candidate = trimUrlTail(m[1] ?? "");
    if (!candidate) continue;
    const parsed = normalizeUrlInput(candidate);
    if ("url" in parsed) return parsed.url;
  }
  return null;
}

export interface ExtractedShare {
  url: string | null;
  hadInput: boolean;
}

/**
 * Resolves the link from Web Share Target parameters. Android's X share sheet
 * may put the link in `url` or inside `text` (with or without surrounding post
 * text), so all three fields are considered in order of reliability.
 */
export function extractSharedUrl(shared: SharedInput): ExtractedShare {
  const candidates = [shared.url, shared.text, shared.title]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter(Boolean);
  const hadInput = candidates.length > 0;
  for (const value of candidates) {
    if (!/\s/.test(value)) {
      const direct = normalizeUrlInput(value);
      if ("url" in direct) return { url: direct.url, hadInput };
    }
    const found = extractFirstUrl(value);
    if (found) return { url: found, hadInput };
  }
  return { url: null, hadInput };
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* Sources, authors, titles                                            */
/* ------------------------------------------------------------------ */

export type SourceKind = "x" | "reddit" | "youtube" | "article";

const X_HOSTS = new Set([
  "x.com",
  "mobile.x.com",
  "m.x.com",
  "twitter.com",
  "mobile.twitter.com",
  "m.twitter.com",
]);

export function sourceKind(url: string, source?: string | null): SourceKind {
  const host = hostOf(url);
  const src = (source ?? "").trim().toLowerCase();
  if (
    X_HOSTS.has(host) ||
    src === "x" ||
    src === "x.com" ||
    src === "twitter" ||
    src === "twitter.com"
  ) {
    return "x";
  }
  if (
    host === "reddit.com" ||
    host.endsWith(".reddit.com") ||
    host === "redd.it" ||
    src === "reddit" ||
    src === "reddit.com" ||
    src === "reddit post"
  ) {
    return "reddit";
  }
  if (
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host === "youtu.be" ||
    src === "youtube" ||
    src === "youtube.com" ||
    src === "youtu.be"
  ) {
    return "youtube";
  }
  return "article";
}

/** Human-friendly source name: "X", "Reddit", "YouTube", or the saved source / hostname. */
export function sourceLabel(input: {
  url: string;
  source?: string | null;
}): string {
  const raw = (input.source ?? "").trim();
  const lower = raw.toLowerCase().replace(/^www\./, "");
  const kind = sourceKind(input.url, raw);
  if (kind === "x" && (!raw || X_HOSTS.has(lower) || lower === "twitter")) {
    return "X";
  }
  if (kind === "reddit" && (!raw || lower === "reddit.com" || lower.endsWith(".reddit.com") || lower === "redd.it")) {
    return "Reddit";
  }
  if (kind === "youtube" && (!raw || lower === "youtube.com" || lower === "youtu.be" || lower === "m.youtube.com")) {
    return "YouTube";
  }
  if (raw) return raw.replace(/^www\./i, "");
  return hostOf(input.url) || "Web";
}

const X_RESERVED_SEGMENTS = new Set([
  "i",
  "home",
  "search",
  "explore",
  "intent",
  "share",
  "hashtag",
  "settings",
  "login",
  "signup",
  "tos",
  "privacy",
  "messages",
  "notifications",
  "bookmarks",
  "lists",
  "communities",
  "jobs",
  "compose",
]);

export function xHandleFromUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (!X_HOSTS.has(host)) return null;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (!segments.length) return null;
  let first: string;
  try {
    first = decodeURIComponent(segments[0]);
  } catch {
    return null;
  }
  if (!/^[A-Za-z0-9_]{1,30}$/.test(first)) return null;
  if (X_RESERVED_SEGMENTS.has(first.toLowerCase())) return null;
  return first;
}

function xAuthor(input: {
  url: string;
  author?: string | null;
}): string | null {
  const fromUrl = xHandleFromUrl(input.url);
  if (fromUrl) return `@${fromUrl}`;
  const raw = (input.author ?? "").trim();
  if (!raw) return null;
  const mention = raw.match(/@([A-Za-z0-9_]{1,30})/);
  if (mention) return `@${mention[1]}`;
  if (/^[A-Za-z0-9_]{1,30}$/.test(raw)) return `@${raw}`;
  return null;
}

/** "X · @handle", "Reddit · u/name", or the plain author for articles. */
export function authorLabel(input: {
  url: string;
  author?: string | null;
  source?: string | null;
}): string | null {
  const kind = sourceKind(input.url, input.source);
  if (kind === "x") return xAuthor(input);
  const raw = (input.author ?? "").trim();
  if (!raw) return null;
  if (kind === "reddit") {
    const match = raw.match(/u\/([A-Za-z0-9_-]{2,30})/i);
    if (match) return `u/${match[1]}`;
    if (/^[A-Za-z0-9_-]{2,30}$/.test(raw)) return `u/${raw}`;
  }
  return raw;
}

function cleanText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function snippetText(input: {
  excerpt?: string | null;
  description?: string | null;
}): string {
  const excerpt = cleanText(input.excerpt);
  if (excerpt) return excerpt;
  return cleanText(input.description);
}

const UNUSEFUL_TITLES = new Set([
  "x",
  "twitter",
  "x.com",
  "twitter.com",
  "post",
  "link",
  "untitled",
  "(untitled)",
  "shared link",
  "share",
  "new post",
  "tweet",
  "status",
]);

export function isMeaningfulTitle(
  title: string | null | undefined,
  url: string,
): boolean {
  const t = cleanText(title);
  if (!t || t.length < 2) return false;
  const lower = t.toLowerCase();
  if (UNUSEFUL_TITLES.has(lower)) return false;
  if (/^https?:\/\//i.test(t)) return false;
  if (!/[\p{L}\p{N}]/u.test(t)) return false;
  const host = hostOf(url);
  if (host) {
    const withWww = host.startsWith("www.") ? host : `www.${host}`;
    const bare = host.split(".").slice(0, -1).join(".");
    if (
      lower === host ||
      lower === withWww ||
      (bare.length > 1 && lower === bare) ||
      lower === `http://${host}` ||
      lower === `https://${host}` ||
      lower === `http://${withWww}` ||
      lower === `https://${withWww}`
    ) {
      return false;
    }
  }
  return true;
}

export interface TitleSource {
  url: string;
  title?: string | null;
  author?: string | null;
  source?: string | null;
  excerpt?: string | null;
  description?: string | null;
}

/**
 * Never renders a bare "X": falls back to "Post by @handle" (handle taken from
 * the URL first, then the author field), or a readable derived title.
 */
export function displayTitle(input: TitleSource): string {
  const raw = cleanText(input.title);
  if (isMeaningfulTitle(raw, input.url)) return raw;
  const kind = sourceKind(input.url, input.source);
  if (kind === "x") {
    const handle = xAuthor(input);
    return handle ? `Post by ${handle}` : "Post on X";
  }
  if (kind === "reddit") return "Reddit post";
  if (kind === "youtube") return "YouTube video";
  const snippet = snippetText(input);
  if (snippet) {
    const words = snippet.split(" ");
    const short = words.slice(0, 10).join(" ");
    if (short.replace(/[^\p{L}\p{N}]/gu, "").length >= 12) {
      const trimmed = short.replace(/[\s,.;:!?–—-]+$/u, "");
      return words.length > 10 ? `${trimmed}…` : trimmed;
    }
  }
  const host = hostOf(input.url);
  return host ? `Link from ${host}` : "Saved link";
}

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return DATE_FORMAT.format(d);
}

/* ------------------------------------------------------------------ */
/* Search-term highlighting                                            */
/* ------------------------------------------------------------------ */

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function highlightTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of query.trim().split(/\s+/)) {
    const term = raw.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
    if (terms.length >= 8) break;
  }
  terms.sort((a, b) => b.length - a.length);
  return terms;
}

export interface HighlightPart {
  text: string;
  match: boolean;
}

/** Splits plain text into matched/unmatched runs. Never interprets the text as HTML. */
export function highlightParts(text: string, terms: string[]): HighlightPart[] {
  if (!text) return [];
  if (!terms.length) return [{ text, match: false }];
  const pattern = terms.map(escapeRegExp).filter(Boolean).join("|");
  if (!pattern) return [{ text, match: false }];
  let re: RegExp;
  try {
    re = new RegExp(pattern, "gi");
  } catch {
    return [{ text, match: false }];
  }
  const parts: HighlightPart[] = [];
  let last = 0;
  let guard = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null && guard < 1000) {
    guard += 1;
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    if (match.index > last) {
      parts.push({ text: text.slice(last, match.index), match: false });
    }
    parts.push({ text: match[0], match: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), match: false });
  return parts;
}
