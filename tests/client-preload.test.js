const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadAppHarness } = require("./helpers/mocks");

const BASE_STORE = {
  budget_script_url: "https://script.google.com/macros/s/fake/exec",
  budget_default_category: "Food",
  budget_default_from: "Checking",
  budget_default_to: "Spending"
};

/** Backend stub that logs each request as "POST" or its GET action, with an optional hook to hold a request. */
function preloadHarness({ store = {}, hold = null, balancesOk = true } = {}) {
  const calls = [];
  let balance = 100;
  const app = loadAppHarness({
    initialStore: { ...BASE_STORE, ...store },
    fetchHandler: async (url, opts) => {
      const action = opts?.method === "POST" ? "POST" : String(url).match(/action=(\w+)/)?.[1];
      calls.push(action);
      if (hold) await hold(action, calls);
      if (action === "POST") {
        balance -= 5;
        return { ok: true, async json() { return { success: true, processedCount: 1, recentTransactions: [{ id: "s1", description: "Coffee", amount: 5 }] }; } };
      }
      if (action === "balances") {
        if (!balancesOk) return { ok: false, status: 500 };
        const snapshot = balance;
        return { ok: true, async json() { return { success: true, netWorth: snapshot, accounts: [{ name: "Checking", column: "G", balance: snapshot }] }; } };
      }
      return { ok: true, async json() { return { success: true, sheetName: "Transactions", options: { category: ["Food"] }, recentTransactions: [{ id: "s0", description: "Rent", amount: 900 }] }; } };
    }
  });
  const count = (action) => calls.filter((c) => c === action).length;
  const savedNetWorth = () => JSON.parse(app.mockStore.budget_account_balances || "null")?.netWorth;
  return { app, calls, count, savedNetWorth };
}

describe("Preloading balances & recent transactions (app.js)", () => {
  it("loads balances in the background at startup, after the sheet answers", async () => {
    const { app, calls, count, savedNetWorth } = preloadHarness();
    await app.flush();
    assert.deepEqual(calls, ["getOptions", "balances"]);
    assert.equal(count("recent"), 0, "the startup sync already brought the recent list");
    assert.equal(savedNetWorth(), 100);
  });

  it("opens the wallet and recent list instantly from preloaded data, without refetching", async () => {
    const { app, count } = preloadHarness();
    await app.flush();

    app.click("btnOpenBalances");
    app.click("btnOpenRecent");
    await app.flush();
    assert.equal(count("balances"), 1);
    assert.equal(count("recent"), 0);
    assert.equal(app.el("btnRefreshBalances").classList.contains("spinning"), false);
    assert.equal(app.el("balancesHeroAmount").textContent.includes("100"), true);
    assert.equal(app.el("recentList").children.length, 1);
  });

  it("reloads balances right after a new transaction syncs, so the wallet is already current", async () => {
    const { app, count, savedNetWorth } = preloadHarness();
    await app.flush();

    app.setAmount("500");
    app.setDesc("Coffee");
    app.click("btnSubmit");
    await app.flush();
    assert.equal(count("POST"), 1);
    assert.equal(count("balances"), 2);
    assert.equal(savedNetWorth(), 95);

    app.click("btnOpenBalances");
    await app.flush();
    assert.equal(count("balances"), 2, "fresh, so opening doesn't fetch again");
  });

  it("re-runs a balances request made while an older one was still loading", async () => {
    let releaseFirst;
    const { app, count, savedNetWorth } = preloadHarness({
      hold: (action, calls) => {
        if (action === "balances" && calls.filter((c) => c === "balances").length === 1) {
          return new Promise((r) => { releaseFirst = r; });
        }
        return null;
      }
    });
    await app.flush(); // startup balances request is now stuck in flight (reads balance 100)

    app.setAmount("500");
    app.setDesc("Coffee");
    app.click("btnSubmit");
    await app.flush(); // write lands (balance 95) and asks for balances while the old read is pending

    releaseFirst();
    await app.flush();
    assert.equal(count("balances"), 2, "the queued request ran after the stale one");
    assert.equal(savedNetWorth(), 95);
  });

  it("still fetches when the wallet opens if the preload failed", async () => {
    const { app, count } = preloadHarness({ balancesOk: false });
    await app.flush();
    assert.equal(count("balances"), 1);

    app.click("btnOpenBalances");
    await app.flush();
    assert.equal(count("balances"), 2);
  });

  it("doesn't preload while offline", async () => {
    const app = loadAppHarness({ onLine: false, initialStore: BASE_STORE });
    await app.flush();
    assert.equal(app.fetchCalls.length, 0);
  });
});
