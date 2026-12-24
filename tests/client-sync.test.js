const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadAppHarness } = require("./helpers/mocks");

const BASE_STORE = {
  budget_script_url: "https://script.google.com/macros/s/fake/exec",
  budget_default_category: "Food",
  budget_default_from: "Checking",
  budget_default_to: "Spending"
};

describe("Client Sync Engine & Offline Queue (app.js)", () => {
  it("uses CORS, redirect follow, keepalive > 0, unique clientIds, and hides pending badge while online", async () => {
    const app = loadAppHarness({ initialStore: BASE_STORE });
    app.setAmount("430");
    app.setDesc("Chipotle");
    app.click("btnSubmit");

    const postCalls = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    assert.equal(postCalls.length, 1);
    assert.equal(postCalls[0].opts.mode, "cors");
    assert.equal(postCalls[0].opts.redirect, "follow");
    assert.equal(postCalls[0].opts.keepalive, true);
    assert.equal(postCalls[0].opts.headers["Content-Type"], "text/plain;charset=utf-8");
    assert.equal(app.el("queueBadge").style.display, "none");

    const body = JSON.parse(postCalls[0].opts.body);
    assert.equal(body.transactions.length, 1);
    assert.ok(body.transactions[0].clientId.startsWith("tx_"));

    await app.flush();
    assert.deepEqual(JSON.parse(app.mockStore.budget_offline_queue || "[]"), []);
  });

  it("reveals pending badge and clears dispatchedOnline when server returns HTTP 500 or { success: false }", async () => {
    const appErrJson = loadAppHarness({
      initialStore: BASE_STORE,
      fetchHandler: async (_url, opts) => {
        if (opts?.method === "POST") return { ok: true, async json() { return { success: false, error: "Sheet locked" }; } };
        return { ok: true, async json() { return { success: true, options: {}, recentTransactions: [] }; } };
      }
    });
    appErrJson.setAmount("200");
    appErrJson.setDesc("Failing Write");
    appErrJson.click("btnSubmit");
    await appErrJson.flush();

    assert.equal(appErrJson.el("queueBadge").style.display, "inline-flex");
    const saved = JSON.parse(appErrJson.mockStore.budget_offline_queue);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].dispatchedOnline, undefined);

    const appHttp500 = loadAppHarness({
      initialStore: BASE_STORE,
      fetchHandler: async (_url, opts) => {
        if (opts?.method === "POST") return { ok: false, status: 500 };
        return { ok: true, async json() { return { success: true, options: {}, recentTransactions: [] }; } };
      }
    });
    appHttp500.setAmount("300");
    appHttp500.setDesc("Server 500");
    appHttp500.click("btnSubmit");
    await appHttp500.flush();
    assert.equal(appHttp500.el("queueBadge").style.display, "inline-flex");
  });

  it("falls back to GET recentTransactions when POST confirmation omits recentTransactions", async () => {
    const app = loadAppHarness({
      initialStore: BASE_STORE,
      fetchHandler: async (url, opts) => {
        if (opts?.method === "POST") {
          return { ok: true, async json() { return { success: true, processedCount: 1 }; } };
        }
        if (String(url).includes("action=recent")) {
          return { ok: true, async json() { return { success: true, recentTransactions: [{ id: "from_get", description: "Synced Get", amount: 5 }] }; } };
        }
        return { ok: true, async json() { return { success: true, options: {}, recentTransactions: [] }; } };
      }
    });

    app.setAmount("500");
    app.setDesc("No Recent In Post");
    app.click("btnSubmit");
    await app.flush();

    assert.ok(app.fetchCalls.some((c) => String(c.url).includes("action=recent")));
    assert.equal(JSON.parse(app.mockStore.budget_recent_txs)[0].id, "from_get");
  });

  it("executes add -> immediate undo sequentially and auto-flushes queued items added while batch 1 is in flight", async () => {
    let releaseFirstPost;
    let postNum = 0;
    const app = loadAppHarness({
      initialStore: BASE_STORE,
      fetchHandler: async (_url, opts) => {
        if (opts?.method === "POST") {
          postNum += 1;
          if (postNum === 1) await new Promise((r) => { releaseFirstPost = r; });
          return { ok: true, async json() { return { success: true, recentTransactions: [] }; } };
        }
        return { ok: true, async json() { return { success: true, options: {}, recentTransactions: [] }; } };
      }
    });

    app.setAmount("500");
    app.setDesc("Coffee");
    app.click("btnSubmit");
    app.click("btnUndoRecent");

    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 1);
    releaseFirstPost();
    await app.flush();

    const postCalls = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    assert.equal(postCalls.length, 2);
    assert.equal(JSON.parse(postCalls[1].opts.body).transactions[0].action, "undo");
    assert.deepEqual(JSON.parse(app.mockStore.budget_offline_queue), []);
  });

  it("updates an unsent offline add in-place on edit, and removes it locally on undo without network calls", () => {
    const app = loadAppHarness({
      onLine: false,
      initialStore: BASE_STORE
    });

    app.setAmount("950");
    app.setDesc("Offline Snack");
    app.click("btnSubmit");
    assert.equal(JSON.parse(app.mockStore.budget_offline_queue).length, 1);

    // Open recent modal -> click item -> edit amount/title in place offline
    app.click("btnOpenRecent");
    const rowEl = app.el("recentList").children[0];
    rowEl.dispatch("click");
    app.el("qfTitleInput").value = "Offline Meal";
    app.el("qfAmountInput").value = "1250";
    app.el("qfAmountInput").dispatch("input");
    app.click("btnSaveQuickFillOption");

    const queueAfterEdit = JSON.parse(app.mockStore.budget_offline_queue);
    assert.equal(queueAfterEdit.length, 1);
    assert.equal(queueAfterEdit[0].description, "Offline Meal");
    assert.equal(queueAfterEdit[0].amount, 12.5);
    assert.equal(app.fetchCalls.length, 0);

    // Undo removes the queued add locally
    app.click("btnUndoRecent");
    assert.equal(JSON.parse(app.mockStore.budget_offline_queue).length, 0);
    assert.equal(app.el("queueBadge").style.display, "none");
    assert.equal(app.fetchCalls.length, 0);
  });

  it("queues edits behind an in-flight add batch instead of mutating the in-flight entry locally", async () => {
    let releaseFirstPost;
    let postNum = 0;
    const app = loadAppHarness({
      initialStore: BASE_STORE,
      fetchHandler: async (_url, opts) => {
        if (opts?.method === "POST") {
          postNum += 1;
          if (postNum === 1) await new Promise((r) => { releaseFirstPost = r; });
          return { ok: true, async json() { return { success: true, recentTransactions: [] }; } };
        }
        return { ok: true, async json() { return { success: true, options: {}, recentTransactions: [] }; } };
      }
    });

    app.setAmount("400");
    app.setDesc("InFlight Item");
    app.click("btnSubmit");

    app.click("btnOpenRecent");
    app.el("recentList").children[0].dispatch("click");
    app.el("qfTitleInput").value = "Edited Item";
    app.click("btnSaveQuickFillOption");

    // Batch 1 is still in flight; edit must queue as batch 2 rather than firing concurrently
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 1);
    assert.equal(JSON.parse(app.mockStore.budget_offline_queue).length, 2);

    releaseFirstPost();
    await app.flush();

    const posts = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    assert.equal(posts.length, 2);
    assert.equal(JSON.parse(posts[1].opts.body).transactions[0].action, "edit");
    assert.equal(JSON.parse(posts[1].opts.body).transactions[0].updated.description, "Edited Item");
  });

  it("keeps pending badge hidden on boot for dispatchedOnline items and verifies queue before syncOptions", async () => {
    const callOrder = [];
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_offline_queue: JSON.stringify([{
          id: "tx_prev_1",
          dispatchedOnline: true,
          action: "add",
          date: "2026-11-30",
          description: "Lunch",
          category: "Food",
          from: "Checking",
          to: "Spending",
          amount: 12.5
        }])
      },
      fetchHandler: async (url, opts) => {
        const action = String(url).match(/action=(\w+)/)?.[1];
        callOrder.push(opts?.method === "POST" ? "POST_BATCH" : action === "getOptions" ? "GET_OPTIONS" : `GET_${action}`);
        return {
          ok: true,
          async json() {
            return { success: true, options: {}, recentTransactions: [{ id: "tx_r1", description: "Lunch", amount: 12.5 }] };
          }
        };
      }
    });

    assert.equal(app.el("queueBadge").style.display, "none");
    await app.flush();

    // Queue first, then options; balance preloads are background extras
    assert.deepEqual(callOrder.filter((c) => c !== "GET_balances"), ["POST_BATCH", "GET_OPTIONS"]);
    assert.equal(app.el("queueBadge").style.display, "none");
    assert.deepEqual(JSON.parse(app.mockStore.budget_offline_queue), []);
    assert.equal(JSON.parse(app.mockStore.budget_recent_txs).length, 1);
  });

  it("reveals pending badge and clears dispatchedOnline when boot verification fails", async () => {
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_offline_queue: JSON.stringify([{
          id: "tx_prev_fail",
          dispatchedOnline: true,
          action: "add",
          date: "2026-11-30",
          description: "Dinner",
          category: "Food",
          from: "Checking",
          to: "Spending",
          amount: 22
        }])
      },
      fetchHandler: async (_url, opts) => {
        if (opts?.method === "POST") throw new Error("Network down");
        return { ok: true, async json() { return { success: true, options: {}, recentTransactions: [] }; } };
      }
    });

    await app.flush();
    assert.equal(app.el("queueBadge").style.display, "inline-flex");
    const saved = JSON.parse(app.mockStore.budget_offline_queue);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].dispatchedOnline, undefined);
  });

  it("handles network online/offline, visibilitychange, and focus transitions cleanly", async () => {
    const app = loadAppHarness({
      onLine: false,
      initialStore: {
        ...BASE_STORE,
        budget_offline_queue: JSON.stringify([{
          id: "tx_net_1",
          action: "add",
          date: "2026-11-30",
          description: "Train",
          category: "Transport",
          from: "Checking",
          to: "Spending",
          amount: 3
        }])
      }
    });

    assert.equal(app.el("queueBadge").style.display, "inline-flex");
    assert.ok(app.el("statusText").textContent.includes("Offline (1 pending)"));

    // Hidden visibilitychange should not sync
    app.mockDoc.hidden = true;
    app.nav.onLine = true;
    app.dispatchDocument("visibilitychange");
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 0);

    // Coming online flushes queue
    app.mockDoc.hidden = false;
    app.dispatchWindow("online");
    await app.flush();
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 1);
    assert.deepEqual(JSON.parse(app.mockStore.budget_offline_queue), []);
  });

  it("handles pagehide sendBeacon, fallback no-cors keepalive, and skips when offline or empty", () => {
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_offline_queue: JSON.stringify([{
          id: "tx_unload_1",
          action: "add",
          date: "2026-11-30",
          description: "Parking",
          category: "Transport",
          from: "Checking",
          to: "Spending",
          amount: 6
        }])
      }
    });
    app.dispatchWindow("pagehide");
    assert.equal(app.beaconCalls.length, 1);
    assert.equal(JSON.parse(app.beaconCalls[0].data.parts[0]).transactions[0].clientId, "tx_unload_1");
    assert.equal(JSON.parse(app.mockStore.budget_offline_queue)[0].dispatchedOnline, true);

    // Offline pagehide sends nothing
    app.nav.onLine = false;
    app.dispatchWindow("pagehide");
    assert.equal(app.beaconCalls.length, 1);

    // Missing sendBeacon falls back to no-cors keepalive fetch
    const noBeaconApp = loadAppHarness({
      enableSendBeacon: false,
      initialStore: {
        ...BASE_STORE,
        budget_offline_queue: JSON.stringify([{
          id: "tx_unload_2",
          action: "add",
          date: "2026-11-30",
          description: "Toll",
          category: "Transport",
          from: "Checking",
          to: "Spending",
          amount: 3
        }])
      }
    });
    const beforePosts = noBeaconApp.fetchCalls.filter((c) => c.opts?.method === "POST").length;
    noBeaconApp.dispatchWindow("pagehide");
    const postCalls = noBeaconApp.fetchCalls.filter((c) => c.opts?.method === "POST");
    assert.equal(postCalls.length, beforePosts + 1);
    assert.equal(postCalls.at(-1).opts.mode, "no-cors");
    assert.equal(postCalls.at(-1).opts.keepalive, true);
  });

  it("boots cleanly without crashing when localStorage contains malformed JSON", () => {
    const app = loadAppHarness({
      initialStore: {
        budget_script_url: "https://script.google.com/macros/s/fake/exec",
        budget_offline_queue: "{corrupted",
        budget_recent_txs: "[invalid",
        budget_all_txs: "not-json",
        budget_options_cat: "{bad"
      }
    });
    assert.equal(app.el("queueBadge").style.display, "none");
  });

  it("flushes pending queue on window focus and manual queueBadge tap when online", async () => {
    const app = loadAppHarness({
      onLine: false,
      initialStore: {
        ...BASE_STORE,
        budget_offline_queue: JSON.stringify([{
          id: "tx_focus_1",
          action: "add",
          date: "2026-11-30",
          description: "Focus Sync",
          category: "Food",
          from: "Checking",
          to: "Spending",
          amount: 8
        }])
      }
    });

    // Offline tap does not dispatch POST
    app.click("queueBadge");
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 0);

    // Turning online and triggering window focus syncs queue
    app.nav.onLine = true;
    app.dispatchWindow("focus");
    await app.flush();
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 1);
    assert.deepEqual(JSON.parse(app.mockStore.budget_offline_queue), []);
  });
});
