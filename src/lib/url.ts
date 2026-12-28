import { isBlockedHostname } from "./net/ip";

export type ProviderKind = "x" | "reddit" | "generic";

export interface XStatusRef {
  id: string;
  /** Lowercased handle from the URL path, or null for /i/status/<id> links. */
  handle: string | null;
}

export interface RedditPostRef {
  id: string;
  subreddit: string | null;
}

export interface NormalizedBookmarkUrl {
  /** Cleaned URL that is stored and displayed (https:// added, tracking removed, aliases canonicalized). */
  url: string;
  /** Dedup key: scheme-insensitive, www-insensitive, trailing-slash-insensitive, sorted query. */
  normalizedUrl: string;
  /** Display source: hostname without leading "www.". */
  source: string;
  provider: ProviderKind;
  xStatus?: XStatusRef;
  redditPost?: RedditPostRef;
  /** Placeholder title shown before retrieval completes (derived only from the URL). */
  placeholderTitle: string;
}

export type UrlParseResult =
  | { ok: true; value: NormalizedBookmarkUrl }
  | { ok: false; code: "invalid_url"; message: string };

const MAX_URL_LENGTH = 2048;

const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "m.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
  "m.twitter.com",
]);

const REDDIT_HOSTS = new Set([
  "reddit.com",
  "www.reddit.com",
  "old.reddit.com",
  "new.reddit.com",
  "m.reddit.com",
  "np.reddit.com",
  "i.reddit.com",
]);

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);

const TRACKING_EXACT = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "gbraid",
  "wbraid",
  "msclkid",
  "twclid",
  "ttclid",
  "yclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "ref_url",
  "ref_id",
  "spm",
  "_hsenc",
  "_hsmi",
  "vero_id",
  "vero_conv",
  "srsltid",
]);

const TRACKING_PREFIXES = ["utm_", "pk_", "mtm_", "hsa_"];

function isTrackingParam(key: string, scheme: "x" | "reddit" | "youtube" | "other"): boolean {
  const k = key.toLowerCase();
  if (TRACKING_EXACT.has(k)) return true;
  if (TRACKING_PREFIXES.some((p) => k.startsWith(p))) return true;
  if (scheme === "x" && (k === "s" || k === "t" || k === "cxt" || k === "lang")) return true;
  if (scheme === "reddit" && (k === "share_id" || k === "rdt" || k === "utm_name")) return true;
  if (scheme === "youtube" && (k === "si" || k === "feature" || k === "pp")) return true;
  return false;
}

function stripWww(host: string): string {
  return host.startsWith("www.") ? host.slice(4) : host;
}

function invalid(message: string): UrlParseResult {
  return { ok: false, code: "invalid_url", message };
}

function parseXStatus(pathname: string): { id: string; handle: string | null; displayHandle: string | null } | null {
  const short = pathname.match(/^\/i\/(?:web\/)?status\/(\d{1,25})(?:\/|$)/i);
  if (short) return { id: short[1], handle: null, displayHandle: null };
  const full = pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{1,25})(?:\/|$)/i);
  if (full) {
    const rawHandle = full[1];
    const handle = rawHandle.toLowerCase();
    if (handle === "i" || handle === "web") return { id: full[2], handle: null, displayHandle: null };
    return { id: full[2], handle, displayHandle: rawHandle };
  }
  return null;
}

function parseRedditPost(host: string, pathname: string): { id: string; subreddit: string | null } | null {
  if (host === "redd.it" || host === "www.redd.it") {
    const m = pathname.match(/^\/([a-z0-9]{4,12})\/?$/i);
    return m ? { id: m[1].toLowerCase(), subreddit: null } : null;
  }
  const withSub = pathname.match(/^\/r\/([A-Za-z0-9_]{2,30})\/comments\/([a-z0-9]{4,12})(?:\/|$)/i);
  if (withSub) return { id: withSub[2].toLowerCase(), subreddit: withSub[1] };
  const noSub = pathname.match(/^\/comments\/([a-z0-9]{4,12})(?:\/|$)/i);
  if (noSub) return { id: noSub[1].toLowerCase(), subreddit: null };
  return null;
}

/**
 * Validate and normalize a URL for saving. Pure, synchronous, no DNS lookups.
 * DNS-dependent SSRF checks happen at fetch time in the worker.
 */
export function parseBookmarkUrl(input: string): UrlParseResult {
  if (typeof input !== "string") return invalid("URL must be a string.");
  let raw = input.trim();
  if (raw.length === 0) return invalid("Enter a URL to save.");
  if (raw.length > MAX_URL_LENGTH) return invalid("URL is too long (max 2048 characters).");

  if (raw.startsWith("//")) {
    raw = `https:${raw}`;
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    // Reject explicit non-http(s) schemes such as javascript:, data:, mailto:, file:.
    if (/^[a-zA-Z][a-zA-Z0-9+-]*:/.test(raw)) {
      return invalid("Only http:// and https:// URLs can be saved.");
    }
    raw = `https://${raw}`;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalid("That does not look like a valid URL.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return invalid("Only http:// and https:// URLs can be saved.");
  }
  if (url.username || url.password) {
    return invalid("URLs with embedded usernames or passwords are not allowed.");
  }
  if (url.port !== "") {
    return invalid("Only standard web ports (80 and 443) are allowed.");
  }

  let host = url.hostname.toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host) return invalid("The URL is missing a hostname.");
  if (isBlockedHostname(host)) {
    return invalid("This address is private, loopback, link-local, or otherwise not allowed.");
  }

  const pathname = url.pathname || "/";

  // --- X / Twitter status URLs -------------------------------------------------
  if (X_HOSTS.has(host)) {
    const status = parseXStatus(pathname);
    if (status) {
      const canonicalPath = status.handle
        ? `/${status.handle}/status/${status.id}`
        : `/i/status/${status.id}`;
      const canonicalUrl = `https://x.com${canonicalPath}`;
      return {
        ok: true,
        value: {
          url: canonicalUrl,
          normalizedUrl: canonicalUrl,
          source: "x.com",
          provider: "x",
          xStatus: { id: status.id, handle: status.handle },
          placeholderTitle: status.handle ? `Post by @${status.displayHandle}` : "Post on X",
        },
      };
    }
  }

  // --- Reddit post URLs --------------------------------------------------------
  if (REDDIT_HOSTS.has(host) || host === "redd.it" || host === "www.redd.it") {
    const post = parseRedditPost(host, pathname);
    if (post) {
      const cleanPath = post.subreddit
        ? `/r/${post.subreddit}/comments/${post.id}`
        : `/comments/${post.id}`;
      return {
        ok: true,
        value: {
          url: `https://www.reddit.com${cleanPath}`,
          normalizedUrl: `https://reddit.com/comments/${post.id}`,
          source: "reddit.com",
          provider: "reddit",
          redditPost: post,
          placeholderTitle: "Reddit post",
        },
      };
    }
  }

  // --- YouTube short links: canonicalize youtu.be/<id> -------------------------
  let cleanHost = host;
  let cleanPathname = pathname;
  let schemeForParams: "x" | "reddit" | "youtube" | "other" = "other";

  if (X_HOSTS.has(host)) schemeForParams = "x";
  else if (REDDIT_HOSTS.has(host) || host === "redd.it" || host === "www.redd.it") schemeForParams = "reddit";
  else if (YOUTUBE_HOSTS.has(host) || host === "youtu.be") schemeForParams = "youtube";

  if (host === "youtu.be" || host === "www.youtu.be") {
    const m = pathname.match(/^\/([A-Za-z0-9_-]{6,20})\/?$/);
    if (m) {
      cleanHost = "www.youtube.com";
      cleanPathname = "/watch";
      url.searchParams.set("v", m[1]);
    }
  } else if (X_HOSTS.has(host)) {
    cleanHost = "x.com";
  } else if (host === "redd.it" || host === "www.redd.it") {
    cleanHost = "www.reddit.com";
  } else if (REDDIT_HOSTS.has(host)) {
    cleanHost = "www.reddit.com";
  }

  // --- Query: strip tracking params, sort for canonical form -------------------
  const kept: Array<[string, string]> = [];
  for (const [k, v] of url.searchParams) {
    if (isTrackingParam(k, schemeForParams)) continue;
    kept.push([k, v]);
  }
  kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const qs = new URLSearchParams(kept).toString();

  const cleaned = `${url.protocol}//${cleanHost}${cleanPathname}${qs ? `?${qs}` : ""}`;

  const dedupeHost = stripWww(cleanHost);
  let dedupePath = cleanPathname;
  if (dedupePath.length > 1) dedupePath = dedupePath.replace(/\/+$/, "");
  if (dedupePath === "/") dedupePath = "";
  const normalizedUrl = `https://${dedupeHost}${dedupePath}${qs ? `?${qs}` : ""}`;

  return {
    ok: true,
    value: {
      url: cleaned,
      normalizedUrl,
      source: dedupeHost,
      provider: "generic",
      placeholderTitle: dedupeHost || "Bookmark",
    },
  };
}
