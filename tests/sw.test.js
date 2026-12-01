const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadSwHarness, readRepoFile } = require("./helpers/mocks");

describe("Service Worker (sw.js)", () => {
  it("does not register a background message handler so Chrome shutdown is never blocked", () => {
    const sw = loadSwHarness();
    assert.equal(sw.listeners.message, undefined);
  });

  it("bypasses Google Apps Script URLs without calling respondWith", () => {
    const sw = loadSwHarness();
    let responded = false;
    sw.listeners.fetch({
      request: { url: "https://script.google.com/macros/s/abc123/exec", mode: "cors" },
      respondWith() { responded = true; },
      waitUntil() {}
    });
    assert.equal(responded, false);
  });

  it("precaches APP_SHELL on install and prunes stale caches (including legacy sync state) on activate", async () => {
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
    assert.ok(sw.stores.has(expectedCache));
    assert.ok(sw.stores.get(expectedCache).has("./index.html"));

    const activateWaits = [];
    sw.listeners.activate({ waitUntil: (p) => activateWaits.push(p) });
    await Promise.all(activateWaits);

    assert.equal(sw.wasClaimCalled(), true);
    assert.equal(sw.stores.has("budget-app-v100"), false);
    assert.equal(sw.stores.has("budget-sync-state-v1"), false);
    assert.ok(sw.stores.has(expectedCache));
  });

  it("serves same-origin static assets cache-first while triggering background revalidation", async () => {
    const cachedResponse = { status: 200, url: "https://example.github.io/style.css", clone() { return this; } };
    const sw = loadSwHarness({
      initialCaches: {
        [`budget-app-v${readRepoFile("VERSION").trim()}`]: {
          "https://example.github.io/style.css": cachedResponse
        }
      }
    });

    let responsePromise = null;
    const waits = [];
    sw.listeners.fetch({
      request: { url: "https://example.github.io/style.css", mode: "same-origin" },
      respondWith(p) { responsePromise = p; },
      waitUntil(p) { waits.push(p); }
    });

    const served = await responsePromise;
    await Promise.all(waits);
    assert.equal(served, cachedResponse);
    assert.equal(sw.fetchCalls.length, 1);
  });
});
