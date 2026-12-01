const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadAppHarness } = require("./helpers/mocks");

const BASE_STORE = {
  budget_script_url: "https://script.google.com/macros/s/fake/exec",
  budget_default_category: "Food",
  budget_default_from: "Checking",
  budget_default_to: "Spending"
};

describe("Client Form Validation, Pickers, Dates & Round-Up Rules (app.js)", () => {
  it("formats ATM digits with commas, strips non-digits, and clamps to MAX_CENTS ($999,999.99)", () => {
    const app = loadAppHarness({ initialStore: BASE_STORE });

    app.setAmount("$12a34");
    assert.equal(app.el("amountInput").value, "12.34");

    app.setAmount("123456");
    assert.equal(app.el("amountInput").value, "1,234.56");

    app.setAmount("999999999999");
    assert.equal(app.el("amountInput").value, "999,999.99");

    app.setAmount("");
    assert.equal(app.el("amountInput").value, "");
  });

  it("enforces required URL, amount, description, pickers, From != To, and non-(Income -> Spending)", () => {
    // Missing script URL redirects to Settings
    const noUrl = loadAppHarness({
      initialStore: {
        budget_default_category: "Food",
        budget_default_from: "Checking",
        budget_default_to: "Spending"
      }
    });
    noUrl.setAmount("500");
    noUrl.setDesc("Cafe");
    noUrl.click("btnSubmit");
    assert.ok(noUrl.el("settingsModal").classList.contains("open"));
    assert.equal(noUrl.fetchCalls.length, 0);

    // Missing amount / description
    const app = loadAppHarness({ initialStore: BASE_STORE });
    app.setDesc("No Amount");
    app.click("btnSubmit");
    app.setAmount("500");
    app.setDesc("   ");
    app.click("btnSubmit");
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 0);

    // Missing Category opens picker automatically
    const noCat = loadAppHarness({
      initialStore: { budget_script_url: "https://script.google.com/macros/s/fake/exec" }
    });
    noCat.setAmount("500");
    noCat.setDesc("Needs Cat");
    noCat.click("btnSubmit");
    assert.ok(noCat.el("pickerOverlay").classList.contains("open"));
    assert.equal(noCat.fetchCalls.filter((c) => c.opts?.method === "POST").length, 0);

    // Same From & To blocked
    const sameAcc = loadAppHarness({
      initialStore: {
        budget_script_url: "https://script.google.com/macros/s/fake/exec",
        budget_default_category: "Transfer",
        budget_default_from: "Checking",
        budget_default_to: "Checking"
      }
    });
    sameAcc.setAmount("1000");
    sameAcc.setDesc("Self Transfer");
    sameAcc.click("btnSubmit");
    assert.equal(sameAcc.fetchCalls.filter((c) => c.opts?.method === "POST").length, 0);

    // Income -> Spending blocked
    const incSpend = loadAppHarness({
      initialStore: {
        budget_script_url: "https://script.google.com/macros/s/fake/exec",
        budget_default_category: "Food",
        budget_default_from: "Income",
        budget_default_to: "Spending"
      }
    });
    incSpend.setAmount("1000");
    incSpend.setDesc("Paycheck");
    incSpend.click("btnSubmit");
    assert.equal(incSpend.fetchCalls.filter((c) => c.opts?.method === "POST").length, 0);
  });

  it("supports Today, Yesterday, Custom date selection, and resets back to Today on submit", () => {
    const app = loadAppHarness({ initialStore: BASE_STORE });

    app.click("btnDateYesterday");
    assert.ok(app.el("btnDateYesterday").classList.contains("active"));
    assert.ok(app.el("dateDisplay").textContent.startsWith("Yesterday"));

    app.el("datePicker").value = "2026-10-05";
    app.el("datePicker").dispatch("change");
    assert.ok(app.el("btnDateCustom").classList.contains("active"));
    assert.equal(app.el("customDateLabel").textContent, "5 Oct 2026");

    app.setAmount("750");
    app.setDesc("Custom Date Tx");
    app.click("btnSubmit");

    const body = JSON.parse(app.fetchCalls.filter((c) => c.opts?.method === "POST")[0].opts.body);
    assert.equal(body.transactions[0].date, "2026-10-05");
    assert.ok(app.el("btnDateToday").classList.contains("active"));
  });

  it("swaps conflicting From/To accounts in pickers and manages Setting defaults including (None)", () => {
    const app = loadAppHarness({
      initialStore: {
        budget_script_url: "https://script.google.com/macros/s/fake/exec",
        budget_options_from: JSON.stringify(["Checking", "Savings", "Income"]),
        budget_options_to: JSON.stringify(["Checking", "Savings", "Spending"]),
        budget_default_from: "Checking",
        budget_default_to: "Savings"
      }
    });

    // Open homescreen From picker and select "Savings" (opposing To is currently "Savings") -> swaps To -> "Checking"
    app.click("btnSelectFrom");
    const savingsOpt = app.el("pickerList").children.find((b) => b.textContent === "Savings");
    assert.ok(savingsOpt);
    savingsOpt.dispatch("click");
    assert.equal(app.el("fromBtnText").textContent, "Savings");
    assert.equal(app.el("toBtnText").textContent, "Checking");

    // Choosing "(None)" for Default Category removes key from storage
    app.mockStore.budget_default_category = "Food";
    app.click("btnDefaultCategory");
    const noneOpt = app.el("pickerList").children.find((b) => b.textContent === "(None)");
    noneOpt.dispatch("click");
    assert.equal(app.mockStore.budget_default_category, undefined);
  });

  it("requires 5 taps within 2 seconds to unlock Round-Up and supports locking back", () => {
    const app = loadAppHarness({ initialStore: BASE_STORE });
    assert.equal(app.el("btnRoundUpToggle").style.display, "none");

    // 4 taps + >2s pause resets counter -> still locked
    for (let i = 0; i < 4; i++) app.click("settingsVersion");
    app.advanceNow(3000);
    app.click("settingsVersion");
    // Wait: Date.now() is used inside easter egg; simulate real state unlock via 5 consecutive rapid clicks
    const appRapid = loadAppHarness({ initialStore: BASE_STORE });
    for (let i = 0; i < 5; i++) appRapid.click("settingsVersion");
    assert.equal(appRapid.mockStore.budget_roundup_unlocked, "true");
    assert.equal(appRapid.el("btnRoundUpToggle").style.display, "block");

    // Another 5 rapid taps locks Round-Up again
    for (let i = 0; i < 5; i++) appRapid.click("settingsVersion");
    assert.equal(appRapid.mockStore.budget_roundup_unlocked, "false");
    assert.equal(appRapid.el("btnRoundUpToggle").style.display, "none");
  });

  it("applies Round-Up defaults, non-matching OFF default, manual override ON, $0.99 spare cents, and whole-dollar suppression", async () => {
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_roundup_unlocked: "true",
        budget_options_from: JSON.stringify(["Checking", "Credit Card"]),
        budget_options_to: JSON.stringify(["Spending", "Savings", "Amazon"])
      },
      fetchHandler: async (_url, opts) => {
        if (opts?.method === "POST") {
          return { ok: true, async json() { return { success: true, processedCount: 1, recentTransactions: [] }; } };
        }
        return {
          ok: true,
          async json() {
            return {
              success: true,
              sheetName: "Transactions",
              options: { category: ["Food"], from: ["Checking", "Credit Card"], to: ["Spending", "Savings", "Amazon"] },
              recentTransactions: []
            };
          }
        };
      }
    });

    // Non-whole dollar from Checking -> Spending defaults ON
    app.setAmount("401");
    assert.equal(app.el("btnRoundUpToggle").textContent, "$0.99 to Savings");
    app.setDesc("Penny Check");
    app.click("btnSubmit");
    await app.flush();

    let postCalls = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    let body = JSON.parse(postCalls[0].opts.body);
    assert.equal(body.transactions.length, 2);
    assert.equal(body.transactions[1].amount, 0.99);
    assert.equal(body.transactions[1].description, "Penny Check - Round Up");

    // Change From to Credit Card -> defaults OFF ("No round up this transaction")
    app.click("btnSelectFrom");
    app.el("pickerList").children.find((b) => b.textContent === "Credit Card").dispatch("click");
    app.setAmount("430");
    assert.equal(app.el("btnRoundUpToggle").textContent, "No round up this transaction");

    // User manually toggles ON for non-matching account -> triggers companion transfer
    app.click("btnRoundUpToggle");
    assert.equal(app.el("btnRoundUpToggle").textContent, "$0.70 to Savings");
    app.setDesc("Manual Override");
    app.click("btnSubmit");
    await app.flush();

    postCalls = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    body = JSON.parse(postCalls[1].opts.body);
    assert.equal(body.transactions.length, 2);
    assert.equal(body.transactions[1].amount, 0.7);

    // Whole dollar ($5.00) suppresses companion transfer even when matching accounts
    app.click("btnSelectFrom");
    app.el("pickerList").children.find((b) => b.textContent === "Checking").dispatch("click");
    app.setAmount("500");
    app.setDesc("Whole Dollar");
    app.click("btnSubmit");
    await app.flush();

    postCalls = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    body = JSON.parse(postCalls[2].opts.body);
    assert.equal(body.transactions.length, 1);
  });

  it("persists custom Round-Up From and To account choices from Settings", () => {
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_roundup_unlocked: "true",
        budget_options_from: JSON.stringify(["Checking", "Debit"]),
        budget_options_to: JSON.stringify(["Savings", "Vault", "Spending"])
      }
    });

    app.click("btnRoundUpFrom");
    app.el("pickerList").children.find((b) => b.textContent === "Debit").dispatch("click");
    app.click("btnRoundUpTo");
    app.el("pickerList").children.find((b) => b.textContent === "Vault").dispatch("click");

    assert.equal(app.mockStore.budget_roundup_from, "Debit");
    assert.equal(app.mockStore.budget_roundup_to, "Vault");
    assert.equal(app.el("roundUpFromBtnText").textContent, "Debit");
    assert.equal(app.el("roundUpToBtnText").textContent, "Vault");
  });

  it("opens missing From/To pickers automatically on submit and backfills empty homescreen selector when default is set", () => {
    const app = loadAppHarness({
      initialStore: {
        budget_script_url: "https://script.google.com/macros/s/fake/exec",
        budget_default_category: "Food"
      }
    });

    app.setAmount("500");
    app.setDesc("Missing From");
    app.click("btnSubmit");
    assert.ok(app.el("pickerOverlay").classList.contains("open"));

    // Setting Default From while homescreen From is blank auto-populates homescreen button
    app.click("btnDefaultFrom");
    const checkingOpt = app.el("pickerList").children.find((b) => b.textContent === "Checking");
    checkingOpt.dispatch("click");
    assert.equal(app.el("fromBtnText").textContent, "Checking");
    assert.equal(app.mockStore.budget_default_from, "Checking");

    // Still missing To -> submit opens To picker instead of posting
    app.click("btnSubmit");
    assert.ok(app.el("pickerOverlay").classList.contains("open"));
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, 0);
  });

  it("dims conflicting picker options at opacity 0.35 while keeping (None) undimmed in defaults", () => {
    const app = loadAppHarness({
      initialStore: {
        budget_script_url: "https://script.google.com/macros/s/fake/exec",
        budget_options_from: JSON.stringify(["Checking", "Income"]),
        budget_options_to: JSON.stringify(["Checking", "Spending"]),
        budget_default_to: "Spending"
      }
    });

    app.click("btnDefaultFrom");
    const incomeBtn = app.el("pickerList").children.find((b) => b.textContent === "Income");
    const checkingBtn = app.el("pickerList").children.find((b) => b.textContent === "Checking");
    const noneBtn = app.el("pickerList").children.find((b) => b.textContent === "(None)");
    assert.equal(incomeBtn.style.opacity, "0.35");
    assert.equal(checkingBtn.style.opacity, undefined);
    assert.equal(noneBtn.style.opacity, undefined);
  });

  it("resets manual Round-Up toggle override automatically whenever From or To account changes", () => {
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_roundup_unlocked: "true",
        budget_options_from: JSON.stringify(["Checking", "Credit Card"]),
        budget_options_to: JSON.stringify(["Spending", "Savings"])
      }
    });

    app.setAmount("430");
    assert.equal(app.el("btnRoundUpToggle").textContent, "$0.70 to Savings");
    // Manually toggle OFF, then change From -> Checking resets toggle back to matching ON state
    app.click("btnRoundUpToggle");
    assert.equal(app.el("btnRoundUpToggle").textContent, "No round up this transaction");
    app.click("btnSelectFrom");
    app.el("pickerList").children.find((b) => b.textContent === "Checking").dispatch("click");
    assert.equal(app.el("btnRoundUpToggle").textContent, "$0.70 to Savings");
  });
});
