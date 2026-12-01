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
    assert.equal(app.el("queueBadge").style.display, "none");

    const body = JSON.parse(postCalls[0].opts.body);
    assert.equal(body.transactions.length, 1);
    assert.ok(body.transactions[0].clientId.startsWith("tx_"));

    await app.flush();
    assert.deepEqual(JSON.parse(app.mockStore.budget_offline_queue || "[]"), []);
  });

  it("executes add -> immediate undo sequentially so undo never overtakes in-flight add", async () => {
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
    const secondPayload = JSON.parse(postCalls[1].opts.body);
    assert.equal(secondPayload.transactions[0].action, "undo");
  });

  it("cancels an unsent offline transaction locally without hitting the network", () => {
    const app = loadAppHarness({
      onLine: false,
      initialStore: BASE_STORE
    });

    app.setAmount("950");
    app.setDesc("Offline Snack");
    app.click("btnSubmit");

    assert.equal(app.el("queueBadge").style.display, "inline-flex");
    assert.equal(JSON.parse(app.mockStore.budget_offline_queue).length, 1);

    app.click("btnUndoRecent");
    assert.equal(app.fetchCalls.length, 0);
    assert.equal(JSON.parse(app.mockStore.budget_offline_queue).length, 0);
    assert.equal(app.el("queueBadge").style.display, "none");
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
      fetchHandler: async (_url, opts) => {
        callOrder.push(opts?.method === "POST" ? "POST_BATCH" : "GET_OPTIONS");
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

    assert.deepEqual(callOrder, ["POST_BATCH", "GET_OPTIONS"]);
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

  it("shows pending badge immediately on boot when queued offline", () => {
    const app = loadAppHarness({
      onLine: false,
      initialStore: {
        ...BASE_STORE,
        budget_offline_queue: JSON.stringify([{
          id: "tx_offline_1",
          action: "add",
          date: "2026-11-30",
          description: "Subway",
          category: "Food",
          from: "Checking",
          to: "Spending",
          amount: 2.9
        }])
      }
    });
    assert.equal(app.el("queueBadge").style.display, "inline-flex");
  });

  it("flushes queued items via sendBeacon (or no-cors keepalive fallback) on pagehide and marks dispatchedOnline", () => {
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
    const beaconPayload = JSON.parse(app.beaconCalls[0].data.parts[0]);
    assert.equal(beaconPayload.transactions[0].clientId, "tx_unload_1");
    assert.equal(JSON.parse(app.mockStore.budget_offline_queue)[0].dispatchedOnline, true);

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
});
