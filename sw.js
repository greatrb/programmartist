// ProgrammArtist's offline shell.
//
// The page is a set of plain files with no server: this worker keeps the
// editor's own HTML, CSS, modules and icons so a prepared studio opens again
// without a network. Remote images, API calls, non-GET requests, promo files and
// downloads are never intercepted. Bump CACHE_VERSION when any listed file
// changes; a new worker waits for open studio tabs to close instead of
// reloading them.

const CACHE_VERSION = "programmartist-shell-2026-12-17-comment-pins";
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./favicon.png",
  "./apple-touch-icon.png",
  "./icon.svg",
  "./css/styles.css",
  "./css/builder.css",
  "./css/start.css",
  "./css/presentation.css",
  "./js/agent.js",
  "./js/ai.js",
  "./js/boot.js",
  "./js/comments.js",
  "./js/curve.js",
  "./js/demo.js",
  "./js/document.js",
  "./js/export.js",
  "./js/live.js",
  "./js/main.js",
  "./js/ops.js",
  "./js/page.js",
  "./js/presentation.js",
  "./js/qr.js",
  "./js/recents.js",
  "./js/renderer.js",
  "./js/room.js",
  "./js/shapes.js",
  "./js/snap.js",
  "./js/snapshots.js",
  "./js/start-screen.js",
  "./js/storage.js",
  "./js/sync.js",
  "./js/templates.js",
  "./js/tools.js",
  "./js/ui-agent.js",
  "./js/ui-compose.js",
  "./js/ui-export.js",
  "./js/ui-focus.js",
  "./js/ui-main.js",
  "./js/ui-model.js",
  "./js/ui-paint-source.js",
  "./js/ui-preview.js",
  "./js/ui-underlay.js",
  "./js/ui.js",
  "./js/zip.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL.map((url) => new Request(new URL(url, self.location.href), { cache: "reload" })))),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("programmartist-shell-") && key !== CACHE_VERSION)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (!event.data || event.data.type !== "SKIP_WAITING") return;
  // Only the page asks for this after the person accepts an update, never on
  // its own while another studio tab is open.
  self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/promo/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match("./index.html").then((hit) => hit || new Response("ProgrammArtist is offline and not prepared yet.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        })),
      ),
    );
    return;
  }

  const path = `./${url.pathname.replace(/^\/+/, "")}`;
  if (!APP_SHELL.includes(path)) return;
  event.respondWith(
    caches.match(path).then((hit) => {
      if (hit) return hit;
      return fetch(request).then((response) => {
        if (!response || !response.ok || response.type !== "basic") return response;
        const copy = response.clone();
        caches.open(CACHE_VERSION).then((cache) => cache.put(path, copy));
        return response;
      });
    }),
  );
});
