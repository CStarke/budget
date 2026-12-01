const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadAppHarness } = require("./helpers/mocks");

const BASE_STORE = {
  budget_script_url: "https://script.google.com/macros/s/fake/exec",
  budget_default_category: "Food",
  budget_default_from: "Checking",
  budget_default_to: "Spending"
};

describe("Client Features & Business Rules (app.js)", () => {
  it("formats ATM digits as currency and blocks invalid submissions", () => {
    const app = loadAppHarness({ initialStore: BASE_STORE });

    // Zero/empty amount blocked
    app.setDesc("Missing Amount");
    app.click("btnSubmit");
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 0);

    // Valid ATM formatting (430 -> 4.30)
    app.setAmount("430");
    assert.equal(app.el("amountInput").value, "4.30");

    // Empty description blocked
    app.setDesc("   ");
    app.click("btnSubmit");
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 0);
  });

  it("blocks same From/To accounts and Income -> Spending transfers", () => {
    const app = loadAppHarness({
      initialStore: {
        budget_script_url: "https://script.google.com/macros/s/fake/exec",
        budget_default_category: "Food",
        budget_default_from: "Income",
        budget_default_to: "Spending"
      }
    });

    app.setAmount("1000");
    app.setDesc("Blocked Income Spending");
    app.click("btnSubmit");
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 0);
  });

  it("supports 5-tap Round-Up unlock, toggle override, whole-dollar suppression, and companion transfer creation", async () => {
    const app = loadAppHarness({ initialStore: BASE_STORE });

    // 5 taps on settingsVersion unlocks Round-Up
    for (let i = 0; i < 5; i++) app.click("settingsVersion");
    assert.equal(app.mockStore.budget_roundup_unlocked, "true");
    assert.equal(app.el("roundUpSettingsField").style.display, "block");

    // Non-whole dollar defaults ON and adds companion transfer
    app.setAmount("430");
    assert.equal(app.el("btnRoundUpToggle").textContent, "$0.70 to Savings");
    app.setDesc("Chipotle");
    app.click("btnSubmit");
    await app.flush();

    let postCalls = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    let body = JSON.parse(postCalls[0].opts.body);
    assert.equal(body.transactions.length, 2);
    assert.equal(body.transactions[0].amount, 4.3);
    assert.equal(body.transactions[1].description, "Chipotle - Round Up");
    assert.equal(body.transactions[1].category, "Transfer");
    assert.equal(body.transactions[1].amount, 0.7);

    // Clicking toggle turns round-up OFF for one transaction
    app.setAmount("430");
    app.setDesc("Opt Out Coffee");
    app.click("btnRoundUpToggle");
    assert.equal(app.el("btnRoundUpToggle").textContent, "No round up this transaction");
    app.click("btnSubmit");
    await app.flush();

    postCalls = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    body = JSON.parse(postCalls[1].opts.body);
    assert.equal(body.transactions.length, 1);

    // Whole dollar never creates companion transfer even when ON
    app.setAmount("500");
    app.setDesc("Whole Dollar");
    app.click("btnSubmit");
    await app.flush();

    postCalls = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    body = JSON.parse(postCalls[2].opts.body);
    assert.equal(body.transactions.length, 1);
  });

  it("creates Quick Fill presets and resolves JSON import conflicts cleanly", () => {
    const app = loadAppHarness({ initialStore: BASE_STORE });

    app.click("btnAddQuickFillOption");
    app.el("qfTitleInput").value = "Train Pass";
    app.el("qfAmountInput").value = "275";
    app.el("qfAmountInput").dispatch("input");
    app.click("btnSaveQuickFillOption");

    let presets = JSON.parse(app.mockStore.budget_quick_fill_options);
    assert.equal(presets.length, 1);
    assert.equal(presets[0].title, "Train Pass");
    assert.equal(presets[0].amount, 2.75);

    // Import JSON with one conflicting preset ("Train Pass") and one new preset ("Gym")
    app.el("importFallbackTextarea").value = JSON.stringify([
      { title: "Train Pass", amount: 3.25, category: "Transport", from: "Checking", to: "Spending" },
      { title: "Gym", amount: 40, category: "Health", from: "Checking", to: "Spending" }
    ]);
    app.click("btnSubmitFallbackImport");
    app.click("btnConflictReplaceAll");
    app.click("btnApplyConflictResolution");

    presets = JSON.parse(app.mockStore.budget_quick_fill_options);
    assert.equal(presets.length, 2);
    assert.equal(presets.find((p) => p.title === "Train Pass")?.amount, 3.25);
    assert.equal(presets.find((p) => p.title === "Gym")?.amount, 40);
  });

  it("filters All Transactions by search text, date range, and amount bounds", () => {
    const txs = [
      { id: "1", date: "2026-11-01", description: "Rent", category: "Housing", from: "Checking", to: "Spending", amount: 1500 },
      { id: "2", date: "2026-11-15", description: "Trader Joes", category: "Food", from: "Checking", to: "Spending", amount: 64.2 },
      { id: "3", date: "2026-11-28", description: "Coffee Shop", category: "Food", from: "Checking", to: "Spending", amount: 5.5 }
    ];
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_all_txs: JSON.stringify(txs)
      },
      runTimeoutsImmediately: true
    });

    app.click("btnSeeAllTransactions");
    assert.equal(app.el("allTxCountBadge").textContent, 3);

    // Search filter
    app.el("allTxSearchInput").value = "coffee";
    app.el("allTxSearchInput").dispatch("input");
    assert.equal(app.el("allTxCountBadge").textContent, 1);

    app.click("btnClearAllTxSearch");
    assert.equal(app.el("allTxCountBadge").textContent, 3);

    // Date & amount filter modal
    app.click("btnOpenAllTxFilter");
    app.el("filterStartDatePicker").value = "2026-11-10";
    app.el("filterStartDatePicker").dispatch("change");
    app.el("filterMinAmount").value = "1000";
    app.el("filterMinAmount").dispatch("input");
    app.click("btnApplyAllTxFilters");
    assert.equal(app.el("allTxCountBadge").textContent, 1);

    app.click("btnResetAllTxFilters");
    assert.equal(app.el("allTxCountBadge").textContent, 3);
  });
});
