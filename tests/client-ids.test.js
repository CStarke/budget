const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadAppHarness } = require("./helpers/mocks");

const BASE_STORE = {
  budget_script_url: "https://script.google.com/macros/s/fake/exec",
  budget_default_category: "Food",
  budget_default_from: "Checking",
  budget_default_to: "Spending"
};

const okPost = { ok: true, async json() { return { success: true, processedCount: 1, recentTransactions: [] }; } };
const okGet = { ok: true, async json() { return { success: true, sheetName: "Transactions", options: {}, recentTransactions: [] }; } };

function postBodies(app) {
  return app.fetchCalls.filter((c) => c.opts?.method === "POST").map((c) => JSON.parse(c.opts.body));
}

describe("Client transaction IDs (app.js)", () => {
  it("gives each new transaction (and its round-up) one txId shared by the queue item and local lists", () => {
    const app = loadAppHarness({ onLine: false, initialStore: BASE_STORE });
    app.setAmount("950");
    app.setDesc("Snack");
    app.click("btnSubmit");

    const queued = JSON.parse(app.mockStore.budget_offline_queue)[0];
    const recent = JSON.parse(app.mockStore.budget_recent_txs)[0];
    const all = JSON.parse(app.mockStore.budget_all_txs)[0];
    assert.ok(queued.txId);
    assert.equal(recent.txId, queued.txId);
    assert.equal(all.txId, queued.txId);
  });

  it("sends txId with adds, edits and undos", async () => {
    const app = loadAppHarness({
      initialStore: BASE_STORE,
      fetchHandler: async (_u, opts) => (opts?.method === "POST" ? okPost : okGet)
    });
    await app.flush();
    app.setAmount("500");
    app.setDesc("Coffee");
    app.click("btnSubmit");
    await app.flush();
    const addTx = postBodies(app)[0].transactions[0];
    assert.ok(addTx.txId);

    // The server's recent list echoes the same txId; edit then undo it
    const fromSheet = [{ id: "sheet_2_Coffee", txId: addTx.txId, row: 2, sheetName: "Transactions", date: addTx.date, description: "Coffee", category: "Food", from: "Checking", to: "Spending", amount: 5 }];
    app.mockStore.budget_recent_txs = JSON.stringify(fromSheet);
    app.click("btnOpenRecent");
    app.el("recentList").children[0].dispatch("click");
    app.el("qfTitleInput").value = "Latte";
    app.click("btnSaveQuickFillOption");
    await app.flush();
    const edit = postBodies(app).at(-1).transactions[0];
    assert.equal(edit.action, "edit");
    assert.equal(edit.txId, addTx.txId);

    app.mockStore.budget_recent_txs = JSON.stringify(fromSheet); // mocked sync reply emptied the list
    app.click("btnUndoRecent");
    await app.flush();
    const undo = postBodies(app).at(-1).transactions[0];
    assert.equal(undo.action, "undo");
    assert.equal(undo.txId, addTx.txId);
  });

  it("still sends the undo when only an edit (not the add) is waiting in the queue", () => {
    const synced = { id: "sheet_2_Tea", txId: "t_synced", row: 2, sheetName: "Transactions", date: "2026-12-01", description: "Tea", category: "Food", from: "Checking", to: "Spending", amount: 3 };
    const app = loadAppHarness({
      onLine: false,
      initialStore: {
        ...BASE_STORE,
        budget_recent_txs: JSON.stringify([synced]),
        budget_offline_queue: JSON.stringify([{ id: "edit_1", action: "edit", txId: "t_synced", original: synced, updated: { ...synced, amount: 4 } }])
      }
    });

    app.click("btnUndoRecent");
    const queue = JSON.parse(app.mockStore.budget_offline_queue);
    assert.equal(queue.length, 1, "stale edit dropped, undo queued");
    assert.equal(queue[0].action, "undo");
    assert.equal(queue[0].txId, "t_synced");
  });

  it("treats txIds as decisive: a look-alike with a different txId is a different transaction", () => {
    const keep = { id: "a", txId: "t_keep", date: "2026-12-01", description: "Coffee", amount: 4.5 };
    const gone = { id: "b", txId: "t_gone", date: "2026-12-01", description: "Coffee", amount: 4.5 };
    const app = loadAppHarness({
      onLine: false,
      initialStore: {
        ...BASE_STORE,
        budget_recent_txs: JSON.stringify([gone, keep]),
        budget_all_txs: JSON.stringify([gone, keep])
      }
    });
    app.click("btnUndoRecent");
    assert.deepEqual(JSON.parse(app.mockStore.budget_all_txs).map((t) => t.txId), ["t_keep"]);
  });

  it("drops items the sheet reported as failed and tells the user", async () => {
    const withErrors = { ok: true, async json() { return { success: true, processedCount: 0, errors: [{ index: 0, action: "edit", error: "Original transaction could not be located in sheet." }], recentTransactions: [] }; } };
    const app = loadAppHarness({
      initialStore: BASE_STORE,
      fetchHandler: async (_u, opts) => (opts?.method === "POST" ? withErrors : okGet)
    });
    await app.flush();
    app.setAmount("200");
    app.setDesc("Whatever");
    app.click("btnSubmit");
    await app.flush();

    assert.deepEqual(JSON.parse(app.mockStore.budget_offline_queue), []);
    assert.match(app.el("toastMessage").textContent, /couldn't be applied: Original transaction could not be located/);
  });
});
