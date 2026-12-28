#!/usr/bin/env node
// Live post-deploy acceptance checks against the running Pocketbook app
// (through the SSH tunnel, e.g. http://localhost:8090). Node >= 22 stdlib only.
//
// Never prints the password, session cookie or CSRF token. Exits non-zero if
// any check fails. Re-runnable: saves are deduplicated by Pocketbook.
//
// Usage:
//   POCKETBOOK_PASSWORD="$(sed -n 's/^password: //p' ~/Desktop/pocketbook-aws-access/credentials.txt)" \
//     node deploy/scripts/live-check.mjs --base-url http://localhost:8090
//   node deploy/scripts/live-check.mjs --password-file ~/Desktop/pocketbook-aws-access/credentials.txt
//
// Checks:
//   1. /api/health ok, anonymous /api/bookmarks rejected (401)
//   2. login sets HttpOnly + SameSite=Lax cookie (Secure only on HTTPS/forced), session endpoint works
//   3. CSRF: missing token -> 403 csrf_failed; cross-site Origin -> 403 forbidden_origin
//   4. ordinary article: save -> pending -> ready; worker fetches title + body; summary
//      present; body-only keyword is searchable (FTS) with excerpt
//   5. dedup: same article via a tracking-param variant -> 200 + X-Pocketbook-Deduped
//   6. required X URL (GottliebEli): automatic capture must yield real content, a
//      meaningful grounded title and searchable body text. Metadata-only/needs_content
//      is reported as LIMITATION (failure), not pass.
//   7. optional cleanup of the ordinary article test bookmark (keeps the X bookmark)

import { readFile } from "node:fs/promises";
import process from "node:process";

const X_ACCEPTANCE_URL = "https://x.com/GottliebEli/status/2110077216260608037";
const ARTICLE_TEST_URL = "https://www.bbc.com/news/technology-23945326";

function parseArgs(argv) {
  const out = {
    baseUrl: process.env.POCKETBOOK_URL || "http://localhost:8090",
    passwordFile: null,
    skipX: false,
    keepArticle: false,
    waitMs: 120000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") out.baseUrl = argv[++i];
    else if (a === "--password-file") out.passwordFile = argv[++i];
    else if (a === "--skip-x") out.skipX = true;
    else if (a === "--keep-article") out.keepArticle = true;
    else if (a === "--wait-seconds") out.waitMs = Number(argv[++i]) * 1000;
    else if (a === "--help" || a === "-h") {
      console.log("usage: live-check.mjs [--base-url URL] [--password-file FILE] [--skip-x] [--keep-article] [--wait-seconds N]");
      process.exit(0);
    } else throw new Error(`unknown argument: ${a}`);
  }
  out.baseUrl = out.baseUrl.replace(/\/+$/, "");
  return out;
}

async function readPassword(passwordFile) {
  if (process.env.POCKETBOOK_PASSWORD) return process.env.POCKETBOOK_PASSWORD;
  if (passwordFile) {
    const raw = await readFile(passwordFile, "utf8");
    const line = raw.split(/\r?\n/).find((l) => l.startsWith("password:"));
    if (line) return line.slice("password:".length).trim();
  }
  throw new Error("password not available: set POCKETBOOK_PASSWORD or pass --password-file");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
function check(name, cond, detail) {
  record(name, Boolean(cond), detail);
  return Boolean(cond);
}

function pickBodyOnlyWord(title, content) {
  const titleWords = new Set((title || "").toLowerCase().match(/[a-z][a-z0-9-]{4,}/g) || []);
  const counts = new Map();
  for (const w of (content || "").toLowerCase().match(/[a-z][a-z0-9-]{5,}/g) || []) {
    if (!titleWords.has(w)) counts.set(w, (counts.get(w) || 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = args.baseUrl;
  const origin = base;
  const password = await readPassword(args.passwordFile);

  // 1) health + anonymous rejection
  const healthRes = await fetch(`${base}/api/health`);
  const health = await healthRes.json().catch(() => ({}));
  check("health endpoint", healthRes.status === 200 && health.ok === true, `HTTP ${healthRes.status} ok=${health.ok} aiConfigured=${health.aiConfigured} embeddingsConfigured=${health.embeddingsConfigured}`);

  const anonRes = await fetch(`${base}/api/bookmarks`);
  check("anonymous list rejected", anonRes.status === 401, `HTTP ${anonRes.status}`);

  // 2) login
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ password }),
  });
  const setCookies = typeof loginRes.headers.getSetCookie === "function" ? loginRes.headers.getSetCookie() : [loginRes.headers.get("set-cookie") || ""];
  const sessionCookie = setCookies.find((c) => c.startsWith("pb_session=")) || "";
  const cookiePair = sessionCookie.split(";")[0];
  const session = await loginRes.json().catch(() => ({}));
  const loginOk = loginRes.status === 200 && Boolean(cookiePair) && Boolean(session.csrfToken);
  check("login", loginOk, `HTTP ${loginRes.status}`);
  if (!loginOk) return finish();

  const cookieAttrs = sessionCookie.toLowerCase();
  check(
    "session cookie attributes",
    cookieAttrs.includes("httponly") && cookieAttrs.includes("samesite=lax") && cookieAttrs.includes("path=/") &&
      (base.startsWith("https://") ? cookieAttrs.includes("secure") : true),
    `HttpOnly=${cookieAttrs.includes("httponly")} SameSite=Lax=${cookieAttrs.includes("samesite=lax")} Secure=${cookieAttrs.includes("secure")} (http base)`,
  );
  const csrf = session.csrfToken;
  const auth = (extra = {}) => ({
    Cookie: cookiePair,
    Origin: origin,
    "X-CSRF-Token": csrf,
    "Content-Type": "application/json",
    ...extra,
  });

  const sessRes = await fetch(`${base}/api/auth/session`, { headers: { Cookie: cookiePair } });
  const sessJson = await sessRes.json().catch(() => ({}));
  check("session endpoint", sessRes.status === 200 && sessJson.authenticated === true, `authenticated=${sessJson.authenticated}`);

  // 3) CSRF / origin checks (must not create anything)
  const noCsrf = await fetch(`${base}/api/bookmarks`, {
    method: "POST",
    headers: { Cookie: cookiePair, Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ url: ARTICLE_TEST_URL }),
  });
  const noCsrfBody = await noCsrf.json().catch(() => ({}));
  check("CSRF token enforced", noCsrf.status === 403 && noCsrfBody?.error?.code === "csrf_failed", `HTTP ${noCsrf.status} code=${noCsrfBody?.error?.code}`);

  const badOrigin = await fetch(`${base}/api/bookmarks`, {
    method: "POST",
    headers: { Cookie: cookiePair, Origin: "https://evil.example", "X-CSRF-Token": csrf, "Content-Type": "application/json" },
    body: JSON.stringify({ url: ARTICLE_TEST_URL }),
  });
  const badOriginBody = await badOrigin.json().catch(() => ({}));
  check("cross-site Origin rejected", badOrigin.status === 403 && badOriginBody?.error?.code === "forbidden_origin", `HTTP ${badOrigin.status} code=${badOriginBody?.error?.code}`);

  async function save(url) {
    const res = await fetch(`${base}/api/bookmarks`, { method: "POST", headers: auth(), body: JSON.stringify({ url }) });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, deduped: res.headers.get("x-pocketbook-deduped") === "true", body };
  }
  async function getBookmark(id) {
    const res = await fetch(`${base}/api/bookmarks/${id}`, { headers: { Cookie: cookiePair } });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }
  async function waitForTerminal(id, label) {
    const terminal = new Set(["ready", "needs_content", "failed"]);
    const started = Date.now();
    let last = null;
    while (Date.now() - started < args.waitMs) {
      const r = await getBookmark(id);
      if (r.status !== 200) return { id, error: `GET bookmark HTTP ${r.status}` };
      last = r.body;
      if (terminal.has(last.status)) return last;
      await sleep(2000);
    }
    return last || { id, error: "timeout" };
  }

  // 4) ordinary article: save + worker fetch + body search
  const articleSave = await save(ARTICLE_TEST_URL);
  check("save ordinary article", articleSave.status === 201 || (articleSave.status === 200 && articleSave.deduped), `HTTP ${articleSave.status} deduped=${articleSave.deduped} status=${articleSave.body?.status}`);
  const articleId = articleSave.body?.id;
  let article = null;
  if (articleId) {
    article = await waitForTerminal(articleId, "article");
    check(
      "worker fetched article + title + summary",
      article.status === "ready" && typeof article.title === "string" && article.title.length > 0 && article.titleSource !== "placeholder" && typeof article.content === "string" && article.content.length > 200 && typeof article.description === "string" && article.description.length > 0,
      `status=${article.status} title=${JSON.stringify(article.title)} titleSource=${article.titleSource} summarySource=${article.summarySource} contentLen=${(article.content || "").length} descLen=${(article.description || "").length} enrichment=${article.enrichmentStatus}`,
    );
    const word = pickBodyOnlyWord(article.title, article.content);
    if (word) {
      const sRes = await fetch(`${base}/api/bookmarks?q=${encodeURIComponent(word)}`, { headers: { Cookie: cookiePair } });
      const sJson = await sRes.json().catch(() => ({}));
      const hit = (sJson.items || []).find((i) => i.id === articleId);
      check(
        "body-only keyword search",
        sRes.status === 200 && Boolean(hit) && typeof hit.excerpt === "string" && hit.excerpt.length > 0,
        `q=${word} HTTP ${sRes.status} mode=${sJson.searchMode} hits=${(sJson.items || []).length} excerptLen=${hit ? (hit.excerpt || "").length : 0}`,
      );
    } else {
      check("body-only keyword search", false, "could not pick a body-only word");
    }
  }

  // 5) dedup via tracking-param variant
  const dedupUrl = `${ARTICLE_TEST_URL}?utm_source=pocketbook-live-check&utm_medium=verify`;
  const dedupRes = await save(dedupUrl);
  check("dedup on normalized URL", dedupRes.status === 200 && dedupRes.deduped && dedupRes.body?.id === articleId, `HTTP ${dedupRes.status} deduped=${dedupRes.deduped} sameId=${dedupRes.body?.id === articleId}`);

  // 6) required X acceptance URL
  if (!args.skipX) {
    const xSave = await save(X_ACCEPTANCE_URL);
    check("save required X URL", xSave.status === 201 || (xSave.status === 200 && xSave.deduped), `HTTP ${xSave.status} deduped=${xSave.deduped} status=${xSave.body?.status}`);
    const xId = xSave.body?.id;
    if (xId) {
      const x = await waitForTerminal(xId, "x");
      const contentLen = (x.content || "").length;
      const hasRealContent = x.status === "ready" && contentLen >= 200;
      const meaningfulTitle =
        typeof x.title === "string" &&
        x.title.trim().length >= 8 &&
        x.titleSource !== "placeholder" &&
        !/^post by @/i.test(x.title) &&
        !/^https?:\/\//i.test(x.title);
      check(
        "X automatic capture: status/title/content",
        hasRealContent && meaningfulTitle,
        `status=${x.status} title=${JSON.stringify(x.title)} titleSource=${x.titleSource} summarySource=${x.summarySource} contentLen=${contentLen} enrichment=${x.enrichmentStatus} error=${JSON.stringify(x.error)}`,
      );
      const xWord = pickBodyOnlyWord(x.title, x.content) || ((x.title || "").toLowerCase().match(/[a-z][a-z0-9-]{4,}/g) || [])[0];
      if (xWord) {
        const xsRes = await fetch(`${base}/api/bookmarks?q=${encodeURIComponent(xWord)}`, { headers: { Cookie: cookiePair } });
        const xsJson = await xsRes.json().catch(() => ({}));
        const xHit = (xsJson.items || []).find((i) => i.id === xId);
        check("X captured content searchable", xsRes.status === 200 && Boolean(xHit), `q=${xWord} HTTP ${xsRes.status} mode=${xsJson.searchMode} hits=${(xsJson.items || []).length}`);
      } else {
        check("X captured content searchable", false, "no searchable keyword from captured X content");
      }
      if (!hasRealContent || !meaningfulTitle) {
        console.log("LIMITATION: automatic X retrieval did not yield real post/article content + a meaningful grounded title for this URL.");
      }
    }
  }

  // 7) cleanup ordinary article test bookmark (keeps user data and the X bookmark)
  if (articleId && !args.keepArticle) {
    const del = await fetch(`${base}/api/bookmarks/${articleId}`, { method: "DELETE", headers: auth() });
    check("cleanup test article bookmark", del.status === 200, `HTTP ${del.status}`);
  }

  await fetch(`${base}/api/auth/logout`, { method: "POST", headers: auth() }).catch(() => {});
  return finish();
}

function finish() {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed${failed.length ? ` — FAILED: ${failed.map((f) => f.name).join("; ")}` : ""}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
