#!/usr/bin/env node
// Basic live smoke for the saved-library chat sidebar backend (POST /api/chat).
// Node >= 22 stdlib only. Never prints the password, cookie or CSRF token.
//
// Usage (default: ensures the required RL X bookmark is saved + ready, then asks about it):
//   POCKETBOOK_PASSWORD=... node deploy/scripts/chat-smoke.mjs --base-url http://localhost:8091
//   node deploy/scripts/chat-smoke.mjs --password-file ~/Desktop/pocketbook-aws-access/credentials.txt --no-ensure
//
// Checks: auth (401 without session), CSRF (403), Origin (403), validation (400),
//         "find the video/article about RL tasks" -> real saved URL in results[0] + citations,
//         retrieval_only honesty (never claims AI when provider not ok),
//         no-match query -> zero results + honest message, existing list still works.

import { readFile } from "node:fs/promises";
import process from "node:process";

const X_URL = "https://x.com/GottliebEli/status/2110077216260608037";
const X_CANONICAL = "https://x.com/GottliebEli/status/2110077216260608037";
const RL_QUESTION = "find the video/article about RL tasks";
const NO_MATCH_QUESTION = "find the video about underwater basket weaving zzqqxx";

function parseArgs(argv) {
  const out = { baseUrl: process.env.POCKETBOOK_URL || "http://localhost:8091", passwordFile: null, ensure: true, waitMs: 90000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url") out.baseUrl = argv[++i];
    else if (a === "--password-file") out.passwordFile = argv[++i];
    else if (a === "--no-ensure") out.ensure = false;
    else if (a === "--wait-seconds") out.waitMs = Number(argv[++i]) * 1000;
    else if (a === "--help" || a === "-h") {
      console.log("usage: chat-smoke.mjs [--base-url URL] [--password-file FILE] [--no-ensure] [--wait-seconds N]");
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
function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  return Boolean(ok);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = args.baseUrl;
  const origin = base;
  const password = await readPassword(args.passwordFile);

  // 1) unauthenticated chat must be rejected
  const anon = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }),
  });
  check("chat rejects unauthenticated request", anon.status === 401, `HTTP ${anon.status}`);

  // 2) login
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ password }),
  });
  const setCookies = typeof loginRes.headers.getSetCookie === "function" ? loginRes.headers.getSetCookie() : [loginRes.headers.get("set-cookie") || ""];
  const cookie = (setCookies.find((c) => c.startsWith("pb_session=")) || "").split(";")[0];
  const session = await loginRes.json().catch(() => ({}));
  const csrf = session.csrfToken;
  if (!check("login", loginRes.status === 200 && Boolean(cookie) && Boolean(csrf), `HTTP ${loginRes.status}`)) return finish();
  const auth = (extra = {}) => ({ Cookie: cookie, Origin: origin, "X-CSRF-Token": csrf, "Content-Type": "application/json", ...extra });

  // 3) CSRF + origin enforcement on chat
  const noCsrf = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }),
  });
  const noCsrfBody = await noCsrf.json().catch(() => ({}));
  check("chat requires CSRF token", noCsrf.status === 403 && noCsrfBody?.error?.code === "csrf_failed", `HTTP ${noCsrf.status} code=${noCsrfBody?.error?.code}`);

  const badOrigin = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: "https://evil.example", "X-CSRF-Token": csrf, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }),
  });
  const badOriginBody = await badOrigin.json().catch(() => ({}));
  check("chat rejects cross-site Origin", badOrigin.status === 403 && badOriginBody?.error?.code === "forbidden_origin", `HTTP ${badOrigin.status} code=${badOriginBody?.error?.code}`);

  // 4) validation (does not consume valid-request expectations beyond the limit)
  const emptyBody = await fetch(`${base}/api/chat`, { method: "POST", headers: auth(), body: JSON.stringify({ messages: [] }) });
  const emptyJson = await emptyBody.json().catch(() => ({}));
  check("chat rejects empty messages", emptyBody.status === 400 && emptyJson?.error?.code === "invalid_request", `HTTP ${emptyBody.status} code=${emptyJson?.error?.code}`);

  const tooLong = await fetch(`${base}/api/chat`, { method: "POST", headers: auth(), body: JSON.stringify({ messages: [{ role: "user", content: "a".repeat(501) }] }) });
  check("chat rejects >500-char question", tooLong.status === 400, `HTTP ${tooLong.status}`);

  // 5) ensure the RL bookmark exists + is ready (AWS: already saved; --no-ensure skips writes)
  let xId = null;
  let xReady = false;
  if (args.ensure) {
    const saveRes = await fetch(`${base}/api/bookmarks`, { method: "POST", headers: auth(), body: JSON.stringify({ url: X_URL }) });
    const saved = await saveRes.json().catch(() => ({}));
    xId = saved?.id ?? null;
    const okSave = saveRes.status === 201 || saveRes.status === 200;
    check("ensure RL bookmark saved", okSave && Boolean(xId), `HTTP ${saveRes.status} deduped=${saveRes.headers.get("x-pocketbook-deduped")}`);
    if (xId) {
      const started = Date.now();
      let cur = null;
      while (Date.now() - started < args.waitMs) {
        const r = await fetch(`${base}/api/bookmarks/${xId}`, { headers: { Cookie: cookie } });
        cur = await r.json().catch(() => ({}));
        if (["ready", "needs_content", "failed"].includes(cur?.status)) break;
        await sleep(2000);
      }
      xReady = cur?.status === "ready" && typeof cur?.content === "string" && cur.content.length > 100;
      check("RL bookmark ready with real body", xReady, `status=${cur?.status} title=${JSON.stringify(cur?.title)} contentLen=${(cur?.content || "").length}`);
    }
  }

  // 6) the chat question -> real saved URL from the library
  const chatRes = await fetch(`${base}/api/chat`, { method: "POST", headers: auth(), body: JSON.stringify({ messages: [{ role: "user", content: RL_QUESTION }] }) });
  const chat = await chatRes.json().catch(() => ({}));
  const mode = chat?.mode;
  const provider = chat?.provider || {};
  check("chat HTTP 200 with mode", chatRes.status === 200 && (mode === "ai" || mode === "retrieval_only"), `HTTP ${chatRes.status} mode=${mode} provider.status=${provider.status}`);

  if (mode === "retrieval_only") {
    check(
      "retrieval_only is labeled honestly by the server",
      provider.status !== "ok" && typeof chat?.unavailableReason === "string" && chat.unavailableReason.length > 0 && typeof chat?.message === "string" && !/^AI[: ]/i.test(chat.message),
      `provider.status=${provider.status} unavailableReason=${JSON.stringify((chat?.unavailableReason || "").slice(0, 110))}`,
    );
  } else if (mode === "ai") {
    check("ai mode has provider ok + no unavailableReason", provider.status === "ok" && chat?.unavailableReason === null, `provider.status=${provider.status}`);
  }

  const items = Array.isArray(chat?.results) ? chat.results : [];
  const citations = Array.isArray(chat?.citations) ? chat.citations : [];
  const resultIds = new Set(items.map((i) => i?.id));
  if (args.ensure) {
    const top = items[0];
    const topUrl = String(top?.url || "").replace(/\/+$/, "");
    check(
      "chat top result is the real saved RL bookmark",
      Boolean(xId) && Boolean(top) && top.id === xId && topUrl.toLowerCase() === X_CANONICAL.toLowerCase(),
      `results=${items.length} top.id=${top?.id} top.url=${top?.url} top.title=${JSON.stringify(top?.title)}`,
    );
  } else {
    check("chat returns only saved results", chatRes.status === 200 && items.every((i) => typeof i?.url === "string" && resultIds.has(i.id)), `results=${items.length} searchMode-ish mode=${mode}`);
  }
  check(
    "citations are a subset of results and carry real URLs",
    citations.every((c) => resultIds.has(c?.id) && typeof c?.url === "string" && /^https?:\/\//.test(c.url)),
    `citations=${citations.length} results=${items.length}`,
  );
  check("chat message is plain text and non-empty", typeof chat?.message === "string" && chat.message.length > 0, `message=${JSON.stringify((chat?.message || "").slice(0, 120))}`);

  // 7) no-match question must be honest (zero results, explicit message)
  const noneRes = await fetch(`${base}/api/chat`, { method: "POST", headers: auth(), body: JSON.stringify({ messages: [{ role: "user", content: NO_MATCH_QUESTION }] }) });
  const none = await noneRes.json().catch(() => ({}));
  check(
    "no-match question is honest",
    noneRes.status === 200 && Array.isArray(none?.results) && none.results.length === 0 && /nothing in your library matches/i.test(String(none?.message || "")),
    `HTTP ${noneRes.status} results=${(none?.results || []).length} message=${JSON.stringify((none?.message || "").slice(0, 100))}`,
  );

  // 8) existing list still works
  const listRes = await fetch(`${base}/api/bookmarks?limit=50`, { headers: { Cookie: cookie } });
  const list = await listRes.json().catch(() => ({}));
  check("existing bookmark list still works", listRes.status === 200 && Array.isArray(list?.items) && list.items.length >= 1, `HTTP ${listRes.status} items=${(list?.items || []).length}`);

  await fetch(`${base}/api/auth/logout`, { method: "POST", headers: auth() }).catch(() => {});
  return finish();
}

function finish() {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} chat checks passed${failed.length ? ` — FAILED: ${failed.map((f) => f.name).join("; ")}` : ""}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
