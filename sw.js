/**
 * Service Worker for "Budget" PWA (v122)
 *
 * Strategy: Cache-First App Shell + Stale-While-Revalidate
 */

const CACHE_NAME = "budget-app-v122";
const APP_SHELL = [
  "./",
  "./index.html",
  "./style.css?v=v122",
  "./app.js?v=v122",
  "./manifest.json",
  "./icons/icon.svg",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-192.png",
  "./icons/icon-maskable-512.png"
];

/** Synchronously clones a 200 OK response before writing each key to cache. */
function cacheResponseKeys(keys, response) {
  if (!response || response.status !== 200) return Promise.resolve();
  const pairs = keys.map((key) => [key, response.clone()]);
  return caches.open(CACHE_NAME).then((cache) =>
    Promise.all(pairs.map(([key, clone]) => cache.put(key, clone)))
  );
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // A. Google Apps Script: bypass SW proxy so native keepalive & sendBeacon pass straight through
  if (url.hostname.includes("script.google.com")) {
    return;
  }

  // B. Navigation requests: instant offline-first shell with background revalidation
  if (event.request.mode === "navigate") {
    if (url.searchParams.has("v")) {
      event.respondWith(
        fetch(event.request)
          .then((res) => {
            event.waitUntil(cacheResponseKeys(["./index.html", "./"], res));
            return res;
          })
          .catch(() => caches.match("./index.html", { ignoreSearch: true }))
      );
      return;
    }

    event.respondWith(
      caches.match(event.request, { ignoreSearch: true })
        .then((res) => res || caches.match("./index.html", { ignoreSearch: true }))
        .then((res) => res || caches.match("./", { ignoreSearch: true }))
        .then((cached) => {
          const networkPromise = fetch(event.request)
            .then((res) => {
              return cacheResponseKeys([event.request, "./index.html", "./"], res).then(() => res);
            })
            .catch(() => null);

          if (cached) {
            event.waitUntil(networkPromise);
            return cached;
          }
          return networkPromise.then((res) => res || Response.error());
        })
        .catch(() =>
          caches.match("./index.html", { ignoreSearch: true })
            .then((res) => res || caches.match("./", { ignoreSearch: true }))
        )
    );
    return;
  }

  // C. Apps Script source offered by the in-app update guide: always the deployed copy, never a cached older one
  if (url.origin === self.location.origin && url.pathname.includes("/google-apps-script/")) {
    event.respondWith(fetch(event.request));
    return;
  }

  // D. Same-origin static assets: Stale-While-Revalidate
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(event.request)
        .then((exact) => exact || caches.match(event.request, { ignoreSearch: true }))
        .then((cached) => {
          const networkPromise = fetch(event.request)
            .then((res) => cacheResponseKeys([event.request], res).then(() => res))
            .catch(() => null);

          if (cached) {
            event.waitUntil(networkPromise);
            return cached;
          }
          return networkPromise.then((res) => res || Response.error());
        })
    );
    return;
  }

  // E. External resources (fonts): cache-first with empty CSS offline fallback
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request)
        .then((res) => {
          event.waitUntil(cacheResponseKeys([event.request], res));
          return res;
        })
        .catch(() => new Response("", { status: 200, headers: { "Content-Type": "text/css" } }));
    })
  );
});
