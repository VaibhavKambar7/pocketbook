#!/usr/bin/env node
// Saves the URLs from a Pocketbook Linkding migration export through the
// normal Pocketbook API (login + POST /api/bookmarks). It never talks to
// SQLite directly and never prints the password, cookies or CSRF tokens.
//
// Usage (run on the laptop while the SSH tunnel to localhost:8090 is open):
//   POCKETBOOK_PASSWORD='…' node deploy/scripts/migrate-linkding.mjs --apply
//   node deploy/scripts/migrate-linkding.mjs --password-file ~/Desktop/pocketbook-aws-access/credentials.txt --apply
//
// Without --apply it only prints what would be saved (dry run).
// Re-running is safe: already-saved URLs are deduplicated by Pocketbook (200).
//
// Note: only URLs are migrated. Pocketbook fetches and enriches its own title,
// summary and content. The original Linkding title/description stay in the
// Linkding backup and in the export JSON; placeholder titles such as "X" are
// intentionally not copied.

import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

function parseArgs(argv) {
  const out = {
    baseUrl: process.env.POCKETBOOK_URL || "http://localhost:8090",
    file: null,
    apply: false,
    passwordFile: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") out.apply = true;
    else if (a === "--base-url") out.baseUrl = argv[++i];
    else if (a === "--file") out.file = argv[++i];
    else if (a === "--password-file") out.passwordFile = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.log("usage: migrate-linkding.mjs [--apply] [--base-url URL] [--file EXPORT.json] [--password-file FILE]");
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  out.baseUrl = out.baseUrl.replace(/\/+$/, "");
  if (!out.file) out.file = path.resolve("deploy/migration/linkding-export-20261228.json");
  return out;
}

async function readPassword(passwordFile) {
  if (process.env.POCKETBOOK_PASSWORD) return process.env.POCKETBOOK_PASSWORD;
  if (passwordFile) {
    const raw = (await readFile(passwordFile, "utf8")).trim();
    if (raw) return raw.split(/\r?\n/).find((l) => l.trim()) ?? "";
  }
  throw new Error("password not provided: set POCKETBOOK_PASSWORD or pass --password-file");
}

function headerValue(res, name) {
  if (typeof res.headers.getSetCookie === "function") {
    const all = res.headers.getSetCookie();
    return all.find((h) => h.toLowerCase().startsWith(name.toLowerCase() + "=")) ?? null;
  }
  return res.headers.get("set-cookie");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const raw = JSON.parse(await readFile(args.file, "utf8"));
  const bookmarks = Array.isArray(raw) ? raw : raw.bookmarks;
  if (!Array.isArray(bookmarks) || bookmarks.length === 0) throw new Error("export file has no bookmarks");
  const urls = bookmarks.map((b) => ({ url: String(b.url), hint: b.linkdingTitle || "" }));

  console.log(`Migration input: ${args.file} (${urls.length} bookmark${urls.length === 1 ? "" : "s"})`);
  for (const [i, b] of urls.entries()) {
    console.log(`  ${i + 1}. ${b.url}${b.hint ? `  [linkding title: ${JSON.stringify(b.hint)}]` : ""}`);
  }
  if (!args.apply) {
    console.log("Dry run only. Re-run with --apply to log in and save these URLs into Pocketbook.");
    return;
  }

  const password = await readPassword(args.passwordFile);

  const loginRes = await fetch(`${args.baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: args.baseUrl },
    body: JSON.stringify({ password }),
  });
  if (loginRes.status !== 200) {
    const body = await loginRes.text().catch(() => "");
    throw new Error(`login failed: HTTP ${loginRes.status} ${body.slice(0, 200)}`);
  }
  const cookie = headerValue(loginRes, "pb_session");
  if (!cookie) throw new Error("login succeeded but no pb_session cookie was returned");
  const session = await loginRes.json();
  const csrf = session.csrfToken;
  if (!csrf) throw new Error("login succeeded but no csrfToken was returned");
  const cookiePair = cookie.split(";")[0];

  let created = 0;
  let existing = 0;
  let failed = 0;
  for (const b of urls) {
    const res = await fetch(`${args.baseUrl}/api/bookmarks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: args.baseUrl,
        Cookie: cookiePair,
        "X-CSRF-Token": csrf,
      },
      body: JSON.stringify({ url: b.url }),
    });
    if (res.status === 201) {
      created++;
      const j = await res.json();
      console.log(`saved    ${b.url} -> ${j.id} (status ${j.status}, title ${JSON.stringify(j.title)})`);
    } else if (res.status === 200) {
      existing++;
      const j = await res.json();
      console.log(`exists   ${b.url} -> ${j.id} (status ${j.status}, title ${JSON.stringify(j.title)})`);
    } else {
      failed++;
      const body = await res.text().catch(() => "");
      console.log(`FAILED   ${b.url} -> HTTP ${res.status} ${body.slice(0, 200)}`);
    }
  }

  // Best-effort logout; the server-side session is deleted either way.
  try {
    await fetch(`${args.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Origin: args.baseUrl, Cookie: cookiePair, "X-CSRF-Token": csrf },
    });
  } catch {
    /* ignore */
  }

  console.log(`Done: ${created} created, ${existing} already saved, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
