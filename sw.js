/**
 * Service Worker for "Budget" PWA (v117)
 *
 * Strategy: Cache-First App Shell + Stale-While-Revalidate
 */

const CACHE_NAME = "budget-app-v117";
const SYNC_STATE_CACHE = "budget-sync-state-v1";
const SYNC_STATE_KEY = "./__sync_state__.json";
const MAX_CONFIRMED_SYNC_IDS = 80;
const APP_SHELL = [
  "./",
  "./index.html",
  "./style.css?v=v117",
  "./app.js?v=v117",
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

/** Persists completed background sync IDs and sheet snapshots so closed/reopened windows skip pending badges. */
async function recordSWConfirmedSync(batchIds, data) {
  try {
    const cache = await caches.open(SYNC_STATE_CACHE);
    let existing = { confirmedIds: [] };
    try {
      const prevRes = await cache.match(SYNC_STATE_KEY);
      if (prevRes) {
        const parsed = await prevRes.json();
        if (parsed && typeof parsed === "object") existing = parsed;
      }
    } catch (_) {}

    const now = Date.now();
    const idMap = new Map();
    if (Array.isArray(existing.confirmedIds)) {
      existing.confirmedIds.forEach((entry) => {
        if (entry && entry.id) idMap.set(entry.id, entry.at || now);
      });
    }
    (batchIds || []).forEach((id) => {
      if (id) idMap.set(id, now);
    });

    const confirmedIds = Array.from(idMap.entries())
      .map(([id, at]) => ({ id, at }))
      .slice(-MAX_CONFIRMED_SYNC_IDS);

    const payload = {
      confirmedIds,
      recentTransactions: Array.isArray(data?.recentTransactions) ? data.recentTransactions : (existing.recentTransactions || null),
      balances: (data?.balances && data.balances.success) ? data.balances : (existing.balances || null),
      sheetName: data?.sheetName || existing.sheetName || null,
      message: data?.message || null,
      confirmedAt: now
    };

    await cache.put(
      SYNC_STATE_KEY,
      new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } })
    );
  } catch (err) {
    console.warn("SW failed to persist sync confirmation:", err);
  }
}

async function notifyWindowClients(message, sourceClient = null) {
  const notifiedIds = new Set();
  try {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    clients.forEach((client) => {
      if (client.id) notifiedIds.add(client.id);
      client.postMessage(message);
    });
  } catch (_) {}
  if (sourceClient && (!sourceClient.id || !notifiedIds.has(sourceClient.id))) {
    try { sourceClient.postMessage(message); } catch (_) {}
  }
}

async function executeSyncBatchInSW(msg, sourceClient) {
  const { requestId, scriptUrl, payload, batchIds = [] } = msg || {};
  try {
    const response = await fetch(scriptUrl, {
      method: "POST",
      mode: "cors",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data || data.success === false) {
      throw new Error((data && data.error) || "Script write failed");
    }

    await recordSWConfirmedSync(batchIds, data);
    await notifyWindowClients({ type: "SYNC_BATCH_RESULT", requestId, ok: true, batchIds, data }, sourceClient);
  } catch (err) {
    await notifyWindowClients({
      type: "SYNC_BATCH_RESULT",
      requestId,
      ok: false,
      batchIds,
      error: err && err.message ? err.message : String(err)
    }, sourceClient);
  }
}

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "SYNC_BATCH" || !data.scriptUrl || !data.payload) return;
  if (event.source) {
    try { event.source.postMessage({ type: "SYNC_BATCH_ACK", requestId: data.requestId }); } catch (_) {}
  }
  event.waitUntil(executeSyncBatchInSW(data, event.source || null));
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
