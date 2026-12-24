const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadSwHarness, readRepoFile } = require("./helpers/mocks");

describe("Service Worker (sw.js)", () => {
  it("does not register a message handler so Chrome shutdown is never delayed", () => {
    const sw = loadSwHarness();
    assert.equal(sw.listeners.message, undefined);
  });

  it("bypasses Google Apps Script GET and POST requests without calling respondWith", () => {
    const sw = loadSwHarness();
    for (const method of ["GET", "POST"]) {
      let responded = false;
      sw.listeners.fetch({
        request: { url: "https://script.google.com/macros/s/abc123/exec", method },
        respondWith() { responded = true; },
        waitUntil() {}
      });
      assert.equal(responded, false);
    }
  });

  it("precaches APP_SHELL on install and prunes stale caches (including budget-sync-state-v1) on activate", async () => {
    const sw = loadSwHarness({
      initialCaches: {
        "budget-app-v100": { "./index.html": { status: 200 } },
        "budget-sync-state-v1": { "./__synced_ids__.json": { status: 200 } }
      }
    });

    const expectedCache = `budget-app-v${readRepoFile("VERSION").trim()}`;
    const installWaits = [];
    sw.listeners.install({ waitUntil: (p) => installWaits.push(p) });
    await Promise.all(installWaits);

    assert.equal(sw.wasSkipWaitingCalled(), true);
    assert.ok(sw.stores.get(expectedCache).has("./index.html"));

    const activateWaits = [];
    sw.listeners.activate({ waitUntil: (p) => activateWaits.push(p) });
    await Promise.all(activateWaits);

    assert.equal(sw.wasClaimCalled(), true);
    assert.equal(sw.stores.has("budget-app-v100"), false);
    assert.equal(sw.stores.has("budget-sync-state-v1"), false);
    assert.ok(sw.stores.has(expectedCache));
  });

  it("handles ?v= force-refresh navigation network-first with offline cache fallback", async () => {
    const versionCache = `budget-app-v${readRepoFile("VERSION").trim()}`;
    const netHtml = { status: 200, body: "fresh", clone() { return this; } };
    const swOnline = loadSwHarness({ fetchHandler: async () => netHtml });

    let resPromise = null;
    swOnline.listeners.fetch({
      request: { url: "https://example.github.io/budget/?v=12345", mode: "navigate" },
      respondWith(p) { resPromise = p; },
      waitUntil() {}
    });
    assert.equal(await resPromise, netHtml);
    assert.equal(swOnline.stores.get(versionCache).get("./index.html"), netHtml);

    const cachedHtml = { status: 200, body: "cached", clone() { return this; } };
    const swOffline = loadSwHarness({
      initialCaches: { [versionCache]: { "./index.html": cachedHtml } },
      fetchHandler: async () => { throw new Error("Offline"); }
    });
    swOffline.listeners.fetch({
      request: { url: "https://example.github.io/budget/?v=999", mode: "navigate" },
      respondWith(p) { resPromise = p; },
      waitUntil() {}
    });
    assert.equal(await resPromise, cachedHtml);
  });

  it("serves normal navigation cached immediately while revalidating in background, and returns Response.error when offline & uncached", async () => {
    const versionCache = `budget-app-v${readRepoFile("VERSION").trim()}`;
    const cachedShell = { status: 200, body: "shell", clone() { return this; } };
    const swCached = loadSwHarness({
      initialCaches: { [versionCache]: { "./index.html": cachedShell } }
    });

    let resPromise = null;
    const waits = [];
    swCached.listeners.fetch({
      request: { url: "https://example.github.io/budget/", mode: "navigate" },
      respondWith(p) { resPromise = p; },
      waitUntil(p) { waits.push(p); }
    });
    assert.equal(await resPromise, cachedShell);
    await Promise.all(waits);
    assert.equal(swCached.fetchCalls.length, 1);

    const swUncachedOffline = loadSwHarness({
      fetchHandler: async () => { throw new Error("Offline"); }
    });
    swUncachedOffline.listeners.fetch({
      request: { url: "https://example.github.io/budget/", mode: "navigate" },
      respondWith(p) { resPromise = p; },
      waitUntil() {}
    });
    const fallbackRes = await resPromise;
    assert.equal(fallbackRes.type, "error");
  });

  it("serves same-origin assets via exact match or ignoreSearch fallback, and skips caching non-200 responses", async () => {
    const versionCache = `budget-app-v${readRepoFile("VERSION").trim()}`;
    const cachedCss = { status: 200, url: "https://example.github.io/style.css?v=v118", clone() { return this; } };
    const sw = loadSwHarness({
      initialCaches: { [versionCache]: { "https://example.github.io/style.css?v=v118": cachedCss } },
      fetchHandler: async () => ({ status: 404, clone() { return this; } })
    });

    let resPromise = null;
    const waits = [];
    sw.listeners.fetch({
      request: { url: "https://example.github.io/style.css?v=v119", mode: "same-origin" },
      respondWith(p) { resPromise = p; },
      waitUntil(p) { waits.push(p); }
    });
    assert.equal(await resPromise, cachedCss);
    await Promise.all(waits);
    // 404 response must not overwrite cached 200 asset
    assert.equal(sw.stores.get(versionCache).get("https://example.github.io/style.css?v=v119"), undefined);
  });

  it("always fetches the Apps Script source from the network so the update guide never copies an older script", async () => {
    const versionCache = `budget-app-v${readRepoFile("VERSION").trim()}`;
    const oldUrl = "https://example.github.io/google-apps-script/Code.gs?v=v120";
    const stale = { status: 200, url: oldUrl, clone() { return this; } };
    const fresh = { status: 200, fresh: true, clone() { return this; } };
    const sw = loadSwHarness({
      initialCaches: { [versionCache]: { [oldUrl]: stale } },
      fetchHandler: async () => fresh
    });

    let resPromise = null;
    sw.listeners.fetch({
      request: { url: "https://example.github.io/google-apps-script/Code.gs?v=v121", mode: "cors" },
      respondWith(p) { resPromise = p; },
      waitUntil() {}
    });
    assert.equal(await resPromise, fresh);
    assert.equal(sw.stores.get(versionCache).has("https://example.github.io/google-apps-script/Code.gs?v=v121"), false);
  });

  it("caches external font CSS on miss and falls back to empty 200 CSS when offline", async () => {
    const netCss = { status: 200, body: "@font-face {}", clone() { return this; } };
    const swOnline = loadSwHarness({ fetchHandler: async () => netCss });
    let resPromise = null;
    const waits = [];
    swOnline.listeners.fetch({
      request: { url: "https://fonts.googleapis.com/css2?family=Roboto+Mono", mode: "cors" },
      respondWith(p) { resPromise = p; },
      waitUntil(p) { waits.push(p); }
    });
    assert.equal(await resPromise, netCss);
    await Promise.all(waits);

    const swOffline = loadSwHarness({ fetchHandler: async () => { throw new Error("Offline"); } });
    swOffline.listeners.fetch({
      request: { url: "https://fonts.googleapis.com/css2?family=Roboto+Mono", mode: "cors" },
      respondWith(p) { resPromise = p; },
      waitUntil() {}
    });
    const fallbackCss = await resPromise;
    assert.equal(fallbackCss.status, 200);
    assert.equal(fallbackCss.headers["Content-Type"], "text/css");
  });
});
