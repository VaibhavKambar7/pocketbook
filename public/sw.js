/*
 * Pocketbook service worker — static offline fallback only.
 *
 * Privacy rules baked into this worker:
 *  - API responses (/api/*) are never intercepted and never cached.
 *  - Page HTML is never written to the cache (navigations are network-only;
 *    the static offline.html fallback is used only when the network fails).
 *  - The cache holds only public static files (offline page, manifest, icons).
 *  - Only GET requests are considered; mutations always go straight to the
 *    network so an offline save can never pretend to succeed.
 */

const CACHE_NAME = "pocketbook-static-v1";
const OFFLINE_URL = "/offline.html";
const PRECACHE_URLS = [
  OFFLINE_URL,
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/favicon.svg",
];

const FALLBACK_HTML =
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline · Pocketbook</title><body style="margin:0;font-family:system-ui,sans-serif;background:#faf7f0;color:#201e1a;padding:32px;line-height:1.5"><h1 style="font-family:Georgia,serif">You&rsquo;re offline</h1><p>Pocketbook couldn&rsquo;t be reached. Nothing you tried to save was saved. Reconnect and try again.</p></body></html>';

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Live API data: always straight to the network, never stored here.
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    // Network first, and the response is not cached. Only a failed navigation
    // falls back to the static offline page.
    event.respondWith(
      fetch(request).catch(async () => {
        const cached = await caches.match(OFFLINE_URL);
        if (cached) return cached;
        return new Response(FALLBACK_HTML, {
          status: 503,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }),
    );
  }
});
