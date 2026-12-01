/**
 * Service Worker for "Budget" PWA (v118)
 *
 * Strategy: Cache-First App Shell + Stale-While-Revalidate
 */

const CACHE_NAME = "budget-app-v118";
const SYNC_STATE_CACHE = "budget-sync-state-v1";
const SYNC_STATE_KEY = "./__synced_ids__.json";
const APP_SHELL = [
  "./",
  "./index.html",
  "./style.css?v=v118",
  "./app.js?v=v118",
  "./manifest.json",
  "./icons/icon.svg",
  "./icons/apple-touch-icon.png"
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
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== SYNC_STATE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  const { type, scriptUrl, payload, batchIds = [] } = event.data || {};
  if (type !== "SYNC_BATCH" || !scriptUrl || !payload) return;
  const port = event.ports?.[0];
  if (port) port.postMessage({ ack: true });

  event.waitUntil((async () => {
    try {
      const res = await fetch(scriptUrl, {
        method: "POST",
        mode: "cors",
        redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || data.success === false) throw new Error(data?.error || "Script write failed");

      if (batchIds.length > 0) {
        const cache = await caches.open(SYNC_STATE_CACHE);
        const prev = await cache.match(SYNC_STATE_KEY).then((r) => (r ? r.json() : [])).catch(() => []);
        const merged = [...new Set([...(Array.isArray(prev) ? prev : []), ...batchIds])].slice(-80);
        await cache.put(SYNC_STATE_KEY, new Response(JSON.stringify(merged), { headers: { "Content-Type": "application/json" } }));
      }
      if (port) port.postMessage({ ok: true, data });
    } catch (err) {
      if (port) port.postMessage({ ok: false, error: err?.message || String(err) });
    }
  })());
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

  // C. Same-origin static assets: Stale-While-Revalidate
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

  // D. External resources (fonts): cache-first with empty CSS offline fallback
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
