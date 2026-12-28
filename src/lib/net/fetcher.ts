import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import zlib from "node:zlib";

import { isBlockedHostname, isPublicIp } from "./ip";

export type FetchErrorCode =
  | "invalid_url"
  | "blocked_target"
  | "dns_failed"
  | "network"
  | "tls_error"
  | "timeout"
  | "too_large"
  | "too_many_redirects"
  | "decode_failed";

export class FetchError extends Error {
  readonly code: FetchErrorCode;
  readonly retryable: boolean;

  constructor(code: FetchErrorCode, message: string, retryable: boolean) {
    super(message);
    this.name = "FetchError";
    this.code = code;
    this.retryable = retryable;
  }
}

export interface LookupAddress {
  address: string;
  family: 4 | 6;
}

export type LookupFn = (hostname: string) => Promise<LookupAddress[]>;

export interface RawHttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array>;
  cancel?: () => void;
}

export type RawHttpRequest = (params: {
  url: URL;
  /** The DNS-resolved, already-validated public IP to connect to. */
  address: string;
  family: 4 | 6;
  headers: Record<string, string>;
  signal: AbortSignal;
}) => Promise<RawHttpResponse>;

export interface SafeFetchOptions {
  headers?: Record<string, string>;
  accept?: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
}

export interface SafeFetchResult {
  /** Final URL after redirects. */
  url: string;
  status: number;
  headers: Record<string, string>;
  contentType: string;
  charset: string | null;
  bodyText: string;
  bodyBytes: number;
  redirects: number;
}

export interface SafeFetcher {
  (url: string, opts?: SafeFetchOptions): Promise<SafeFetchResult>;
}

export interface SafeFetcherDefaults {
  timeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
  userAgent: string;
}

export interface SafeFetcherDeps {
  lookup?: LookupFn;
  rawRequest?: RawHttpRequest;
  defaults?: Partial<SafeFetcherDefaults>;
}

export const DEFAULT_USER_AGENT = "Pocketbook/0.1 (personal bookmark manager; single user)";
const DEFAULT_ACCEPT = "text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const defaultLookup: LookupFn = async (hostname) => {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  const out: LookupAddress[] = [];
  for (const r of results) {
    if (r.family === 4 || r.family === 6) out.push({ address: r.address, family: r.family });
  }
  return out;
};

/**
 * Low-level request that connects to a pinned IP address. TLS SNI and certificate
 * hostname verification still use the original hostname, so pinning does not
 * weaken certificate validation and a second DNS lookup can never change target.
 */
const defaultRawRequest: RawHttpRequest = ({ url, address, family, headers, signal }) =>
  new Promise<RawHttpResponse>((resolve, reject) => {
    const isHttps = url.protocol === "https:";
    const mod = isHttps ? https : http;
    const hostIsIp = net.isIP(url.hostname) !== 0;
    const options: https.RequestOptions = {
      host: address,
      family,
      port: url.port ? Number(url.port) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: "GET",
      headers: { ...headers, Host: url.host },
      agent: false,
      signal,
    };
    if (isHttps) {
      if (hostIsIp) {
        options.servername = undefined;
      } else {
        options.servername = url.hostname;
        options.checkServerIdentity = (_host, cert) => tls.checkServerIdentity(url.hostname, cert);
      }
    }
    let req: http.ClientRequest;
    try {
      req = mod.request(options, (res) => {
        res.on("error", () => {
          // Errors are surfaced through the async iterator.
        });
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: res,
          cancel: () => {
            req.destroy();
            res.destroy();
          },
        });
      });
    } catch (e) {
      reject(e);
      return;
    }
    req.on("error", (err) => reject(err));
    req.end();
  });

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const v = headers[name.toLowerCase()];
  if (v === undefined) return null;
  if (Array.isArray(v)) return v.length > 0 ? v.join(", ") : null;
  return v;
}

function normalizeHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

/** Validate one hop URL before any network activity. Throws FetchError. */
export function validateFetchUrl(raw: string): URL {
  if (raw.length > 4096) throw new FetchError("invalid_url", "URL is too long.", false);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError("invalid_url", "Invalid URL.", false);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new FetchError("blocked_target", "Only http and https URLs can be fetched.", false);
  }
  if (url.username || url.password) {
    throw new FetchError("blocked_target", "URLs with embedded credentials cannot be fetched.", false);
  }
  if (url.port !== "") {
    throw new FetchError("blocked_target", "Only standard web ports (80 and 443) can be fetched.", false);
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) throw new FetchError("invalid_url", "URL is missing a hostname.", false);
  if (isBlockedHostname(host)) {
    throw new FetchError(
      "blocked_target",
      "Blocked: the target host is private, loopback, link-local, or otherwise not a public internet address.",
      false,
    );
  }
  url.hash = "";
  return url;
}

async function resolveAndValidate(
  url: URL,
  lookup: LookupFn,
): Promise<{ address: string; family: 4 | 6 }> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literalFamily = net.isIP(host);
  if (literalFamily === 4 || literalFamily === 6) {
    if (!isPublicIp(host)) {
      throw new FetchError(
        "blocked_target",
        "Blocked: the target address is private, loopback, link-local, or reserved.",
        false,
      );
    }
    return { address: host, family: literalFamily };
  }

  let addresses: LookupAddress[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new FetchError("dns_failed", `Could not resolve host ${host}.`, true);
  }
  if (addresses.length === 0) {
    throw new FetchError("dns_failed", `Could not resolve host ${host}.`, true);
  }
  for (const entry of addresses) {
    if (!isPublicIp(entry.address)) {
      throw new FetchError(
        "blocked_target",
        "Blocked: the host resolves to a private, loopback, link-local, or reserved address.",
        false,
      );
    }
  }
  const first = addresses[0];
  return { address: first.address, family: first.family };
}

function mapRequestError(err: unknown, timeoutSignal: AbortSignal, callerSignal?: AbortSignal): FetchError {
  if (err instanceof FetchError) return err;
  if (timeoutSignal.aborted) {
    return new FetchError("timeout", "The request timed out.", true);
  }
  if (callerSignal?.aborted) {
    return new FetchError("network", "The request was cancelled.", true);
  }
  const e = err as NodeJS.ErrnoException & { code?: string };
  const code = e?.code ?? "";
  if (typeof code === "string" && (code.startsWith("CERT_") || code.startsWith("ERR_TLS") || code.startsWith("DEPTH_ZERO") || code.startsWith("UNABLE_TO_VERIFY") || code.startsWith("SELF_SIGNED") || code.includes("ALT_NAME"))) {
    return new FetchError("tls_error", "The site's TLS certificate could not be verified.", false);
  }
  return new FetchError("network", `Network error${code ? ` (${code})` : ""}.`, true);
}

async function readBodyLimited(
  res: RawHttpResponse,
  maxBytes: number,
  timeoutSignal: AbortSignal,
  callerSignal?: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of res.body) {
      const buf = Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        res.cancel?.();
        throw new FetchError("too_large", "The response was larger than the allowed size limit.", false);
      }
      chunks.push(buf);
    }
  } catch (e) {
    res.cancel?.();
    if (e instanceof FetchError) throw e;
    throw mapRequestError(e, timeoutSignal, callerSignal);
  }
  return Buffer.concat(chunks, total);
}

function decompressBody(raw: Buffer, encodingHeader: string | null, maxBytes: number): Buffer {
  if (!encodingHeader) return raw;
  const encodings = encodingHeader
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e !== "" && e !== "identity");
  let out = raw;
  for (const enc of encodings.reverse()) {
    try {
      if (enc === "gzip" || enc === "x-gzip") {
        out = zlib.gunzipSync(out, { maxOutputLength: maxBytes });
      } else if (enc === "deflate") {
        out = zlib.inflateSync(out, { maxOutputLength: maxBytes });
      } else if (enc === "br") {
        out = zlib.brotliDecompressSync(out, { maxOutputLength: maxBytes });
      } else {
        throw new FetchError("decode_failed", `Unsupported content encoding: ${enc}.`, false);
      }
    } catch (e) {
      if (e instanceof FetchError) throw e;
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ERR_BUFFER_TOO_LARGE") {
        throw new FetchError("too_large", "The decompressed response was larger than the allowed size limit.", false);
      }
      throw new FetchError("decode_failed", "The response body could not be decoded.", false);
    }
  }
  return out;
}

function detectCharset(contentType: string, buf: Buffer): string | null {
  const fromHeader = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
  if (fromHeader) return fromHeader[1];
  const head = buf.subarray(0, 4096).toString("latin1");
  const metaCharset = /<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9_\-:]+)/i.exec(head);
  if (metaCharset) return metaCharset[1];
  const metaContent = /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9_\-:]+)/i.exec(head);
  if (metaContent) return metaContent[1];
  return null;
}

function decodeBody(buf: Buffer, charset: string | null): string {
  if (charset) {
    try {
      return new TextDecoder(charset, { fatal: false }).decode(buf);
    } catch {
      // fall through to utf-8
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(buf);
}

/**
 * Create an SSRF-safe HTTP fetcher:
 * - only http/https on default ports, never embedded credentials
 * - rejects private/loopback/link-local/metadata hosts and names (literal + DNS)
 * - every redirect hop is re-validated (including a fresh DNS lookup)
 * - connects to the validated IP directly, so DNS rebinding cannot swap targets
 * - bounded redirects, total time, raw size and decompressed size
 */
export function createSafeFetcher(deps: SafeFetcherDeps = {}): SafeFetcher {
  const lookup = deps.lookup ?? defaultLookup;
  const rawRequest = deps.rawRequest ?? defaultRawRequest;
  const defaults: SafeFetcherDefaults = {
    timeoutMs: deps.defaults?.timeoutMs ?? 15_000,
    maxBytes: deps.defaults?.maxBytes ?? 2_000_000,
    maxRedirects: deps.defaults?.maxRedirects ?? 5,
    userAgent: deps.defaults?.userAgent ?? DEFAULT_USER_AGENT,
  };

  return async function safeFetch(input: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
    const timeoutMs = opts.timeoutMs ?? defaults.timeoutMs;
    const maxBytes = opts.maxBytes ?? defaults.maxBytes;
    const maxRedirects = opts.maxRedirects ?? defaults.maxRedirects;

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

    let current = validateFetchUrl(input);
    const visited = new Set<string>([current.href]);
    let redirects = 0;

    for (;;) {
      const { address, family } = await resolveAndValidate(current, lookup);
      const headers: Record<string, string> = {
        "User-Agent": defaults.userAgent,
        Accept: opts.accept ?? DEFAULT_ACCEPT,
        "Accept-Language": "en-US,en;q=0.8",
        "Accept-Encoding": "gzip, deflate, br",
        ...(opts.headers ?? {}),
      };

      let res: RawHttpResponse;
      try {
        res = await rawRequest({ url: current, address, family, headers, signal });
      } catch (e) {
        throw mapRequestError(e, timeoutSignal, opts.signal);
      }

      const location = headerValue(res.headers, "location");
      if (REDIRECT_STATUSES.has(res.status) && location) {
        res.cancel?.();
        if (redirects >= maxRedirects) {
          throw new FetchError("too_many_redirects", "Too many redirects.", false);
        }
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new FetchError("blocked_target", "Blocked: the redirect target is not a valid URL.", false);
        }
        next = validateFetchUrl(next.href);
        if (visited.has(next.href)) {
          throw new FetchError("too_many_redirects", "Redirect loop detected.", false);
        }
        visited.add(next.href);
        redirects += 1;
        current = next;
        continue;
      }

      let raw: Buffer;
      try {
        raw = await readBodyLimited(res, maxBytes, timeoutSignal, opts.signal);
      } finally {
        res.cancel?.();
      }

      const normalized = normalizeHeaders(res.headers);
      const contentTypeHeader = normalized["content-type"] ?? "";
      const contentType = contentTypeHeader.split(";")[0]?.trim().toLowerCase() ?? "";
      const body = decompressBody(raw, normalized["content-encoding"] ?? null, maxBytes);
      const charset = detectCharset(contentTypeHeader, body);
      const bodyText = decodeBody(body, charset);

      return {
        url: current.href,
        status: res.status,
        headers: normalized,
        contentType,
        charset,
        bodyText,
        bodyBytes: body.length,
        redirects,
      };
    }
  };
}

/** HTTP statuses that are worth retrying later. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

/** Parse Retry-After (seconds or HTTP date) into a delay in ms, capped at 5 minutes. */
export function parseRetryAfterMs(header: string | null | undefined, nowMs: number): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(300_000, Math.max(0, Number(trimmed) * 1000));
  }
  const date = Date.parse(trimmed);
  if (!Number.isNaN(date)) {
    return Math.min(300_000, Math.max(0, date - nowMs));
  }
  return null;
}
