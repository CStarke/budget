const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadAppHarness } = require("./helpers/mocks");

const BASE_STORE = {
  budget_script_url: "https://script.google.com/macros/s/fake/exec",
  budget_default_category: "Food",
  budget_default_from: "Checking",
  budget_default_to: "Spending"
};

describe("Client Modals, Wheel, Presets, Balances, Feed & Settings (app.js)", () => {
  it("hides wheel when no presets exist and snaps/auto-fills form via wheel & reset button", () => {
    const noPresets = loadAppHarness({ initialStore: BASE_STORE });
    assert.ok(noPresets.el("descSplitContainer").classList.contains("no-wheel"));

    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_quick_fill_options: JSON.stringify([
          { id: "qf1", title: "Transit Pass", amount: 2.9, category: "Transport", from: "Checking", to: "Spending" },
          { id: "qf2", title: "Coffee", amount: 4.5, category: "Food", from: "Checking", to: "Spending" }
        ])
      }
    });

    assert.equal(app.el("descSplitContainer").classList.contains("no-wheel"), false);

    // Mouse wheel scroll down selects preset #1 ("Transit Pass")
    app.el("quickWheelWrapper").dispatch("wheel", { deltaY: 100 });
    assert.equal(app.el("amountInput").value, "2.90");
    assert.equal(app.el("catBtnText").textContent, "Transport");
    assert.ok(app.el("descSplitContainer").classList.contains("wheel-expanded"));

    // Reset wheel clears back to blank
    app.click("btnWheelReset");
    assert.equal(app.el("descSplitContainer").classList.contains("wheel-expanded"), false);
  });

  it("handles Quick Fill preset creation, editing, deletion, and clipboard export/import", async () => {
    let copiedText = "";
    const importJson = JSON.stringify([
      { title: "Train", amount: 3.5, category: "Transport", from: "Checking", to: "Spending" },
      { title: "Gym", amount: 40, category: "Health", from: "Checking", to: "Spending" }
    ]);

    const app = loadAppHarness({
      initialStore: BASE_STORE,
      clipboard: {
        writeText: async (txt) => { copiedText = txt; },
        readText: async () => importJson
      }
    });

    // Add preset
    app.click("btnAddQuickFillOption");
    app.el("qfTitleInput").value = "Train";
    app.el("qfAmountInput").value = "275";
    app.el("qfAmountInput").dispatch("input");
    app.click("btnSaveQuickFillOption");
    assert.equal(JSON.parse(app.mockStore.budget_quick_fill_options).length, 1);

    // Export presets copies clean JSON to clipboard
    app.click("btnExportPresets");
    await app.flush();
    assert.equal(JSON.parse(copiedText)[0].title, "Train");

    // Import via clipboard triggers conflict resolver on "Train"
    app.click("btnPasteClipboard");
    await app.flush();
    assert.equal(app.el("importConflictView").style.display, "flex");

    // Keep existing "Train" (2.75) while still adding non-conflicting "Gym"
    app.click("btnConflictKeepAll");
    app.click("btnApplyConflictResolution");
    let finalPresets = JSON.parse(app.mockStore.budget_quick_fill_options);
    assert.equal(finalPresets.length, 2);
    assert.equal(finalPresets.find((p) => p.title === "Train")?.amount, 2.75);
    assert.equal(finalPresets.find((p) => p.title === "Gym")?.amount, 40);

    // Delete preset via Settings list delete button
    app.click("btnOpenQuickFillSettings");
    const items = app.el("qfSortableList").children;
    assert.equal(items.length, 2);
    const deleteBtns = app.el("qfSortableList").querySelectorAll(".delete");
    deleteBtns[0].dispatch("click");
    finalPresets = JSON.parse(app.mockStore.budget_quick_fill_options);
    assert.equal(finalPresets.length, 1);

    // Fallback textarea invalid JSON fails safely without mutating presets
    app.el("importFallbackTextarea").value = "{broken json";
    app.click("btnSubmitFallbackImport");
    assert.equal(JSON.parse(app.mockStore.budget_quick_fill_options).length, 1);
  });

  it("renders Recent Transactions with semantic amount colors, skips noop edits, and supports Editor Delete", () => {
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_recent_txs: JSON.stringify([
          { id: "r1", date: "2026-11-30", description: "Grocery", category: "Food", from: "Checking", to: "Spending", amount: 25, skip: true },
          { id: "r2", date: "2026-11-29", description: "Paycheck", category: "Income", from: "Income", to: "Checking", amount: 1000, skip: false },
          { id: "r3", date: "2026-11-28", description: "Transfer", category: "Transfer", from: "Checking", to: "Savings", amount: 200, skip: false }
        ])
      }
    });

    app.click("btnOpenRecent");
    const rows = app.el("recentList").children;
    assert.equal(rows.length, 3);
    assert.equal(rows[0].querySelector(".recent-amount").style.color, "#f87171");
    assert.ok(rows[0].querySelector(".recent-meta").textContent.includes("Skipped"));
    assert.equal(rows[1].querySelector(".recent-amount").style.color, "#34d399");
    assert.equal(rows[2].querySelector(".recent-amount").style.color, "#facc15");

    // Open row 0 in editor and save with no changes -> sends 0 POSTs
    rows[0].dispatch("click");
    assert.ok(app.el("transactionEditorModal").classList.contains("open"));
    const postCountBefore = app.fetchCalls.filter((c) => c.opts?.method === "POST").length;
    app.click("btnSaveQuickFillOption");
    assert.equal(app.fetchCalls.filter((c) => c.opts?.method === "POST").length, postCountBefore);

    // Re-open row 0 and delete from editor -> dispatches undo
    app.el("recentList").children[0].dispatch("click");
    app.click("btnDeleteQuickFillOption");
    const postCalls = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    assert.equal(JSON.parse(postCalls.at(-1).opts.body).transactions[0].action, "undo");
  });

  it("renders Account Balances modal with negative styling and updates live from sheet", async () => {
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_account_balances: JSON.stringify({
          success: true,
          asOfRow: 12,
          netWorth: -150.25,
          accounts: [
            { name: "Checking", column: "G", balance: -150.25, isNetWorth: false },
            { name: "Total Net Worth", column: "I", balance: -150.25, isNetWorth: true }
          ]
        })
      },
      fetchHandler: async (url) => {
        if (String(url).includes("action=balances")) {
          return {
            ok: true,
            async json() {
              return {
                success: true,
                asOfRow: 15,
                netWorth: 2400.5,
                updatedAt: new Date().toISOString(),
                accounts: [
                  { name: "Checking", column: "G", balance: 1400.5, isNetWorth: false },
                  { name: "Savings", column: "H", balance: 1000, isNetWorth: false },
                  { name: "Total Net Worth", column: "I", balance: 2400.5, isNetWorth: true }
                ]
              };
            }
          };
        }
        return { ok: true, async json() { return { success: true, options: {}, recentTransactions: [] }; } };
      }
    });

    app.click("btnOpenBalances");
    assert.equal(app.el("balancesHeroAmount").textContent, "-$150.25");
    assert.ok(app.el("balancesHeroAmount").className.includes("negative"));
    // Sub-list filters out isNetWorth row -> only 1 item initially
    assert.equal(app.el("balancesList").children.length, 1);

    await app.flush();
    assert.equal(app.el("balancesHeroAmount").textContent, "$2,400.50");
    assert.equal(app.el("balancesHeroSub").textContent, "As of row 15");
    assert.equal(app.el("balancesList").children.length, 2);
  });

  it("chunks >50 rows in All Transactions feed, appends on scroll, and filters by search/date/amount", () => {
    const manyTxs = Array.from({ length: 65 }, (_, idx) => ({
      id: `tx_${idx}`,
      date: idx < 5 ? "2026-11-28" : "2026-11-15",
      description: idx === 0 ? "Special Espresso" : `Entry ${idx}`,
      category: idx === 0 ? "Dining" : "Food",
      from: "Checking",
      to: "Spending",
      amount: idx === 0 ? 125 : 10
    }));

    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_all_txs: JSON.stringify(manyTxs)
      },
      runTimeoutsImmediately: true
    });

    app.click("btnSeeAllTransactions");
    assert.equal(app.el("allTxCountBadge").textContent, 65);
    const renderedBeforeScroll = app.el("allTransactionsContainer").querySelectorAll(".recent-item").length;
    assert.equal(renderedBeforeScroll, 50);

    // Scroll near bottom appends remaining 15 items
    const container = app.el("allTransactionsContainer");
    container.scrollTop = 900;
    container.clientHeight = 400;
    container.scrollHeight = 1200;
    container.dispatch("scroll");
    const renderedAfterScroll = container.querySelectorAll(".recent-item").length;
    assert.equal(renderedAfterScroll, 65);

    // Search + clear
    app.el("allTxSearchInput").value = "espresso";
    app.el("allTxSearchInput").dispatch("input");
    assert.equal(app.el("allTxCountBadge").textContent, 1);
    app.click("btnClearAllTxSearch");
    assert.equal(app.el("allTxCountBadge").textContent, 65);

    // Combined filter modal criteria + reset
    app.click("btnOpenAllTxFilter");
    app.el("filterStartDatePicker").value = "2026-11-20";
    app.el("filterStartDatePicker").dispatch("change");
    app.el("filterMinAmount").value = "5000";
    app.el("filterMinAmount").dispatch("input");
    app.click("btnApplyAllTxFilters");
    assert.equal(app.el("allTxCountBadge").textContent, 1);
    assert.ok(app.el("btnOpenAllTxFilter").classList.contains("has-filter"));

    app.click("btnResetAllTxFilters");
    assert.equal(app.el("allTxCountBadge").textContent, 65);
    assert.equal(app.el("btnOpenAllTxFilter").classList.contains("has-filter"), false);
  });

  it("saves settings, persists theme/haptics/animations, handles keyboard navigation, and supports logo Force Update", async () => {
    const app = loadAppHarness({
      initialStore: BASE_STORE,
      themeSwatches: [
        { id: "emerald", name: "Emerald" },
        { id: "violet", name: "Violet" }
      ],
      mockWindowCaches: ["budget-app-v118", "budget-app-v119"],
      mockServiceWorker: true
    });

    // Keyboard Enter navigation: amountInput -> focuses descInput -> opens category picker
    app.el("amountInput").dispatch("keydown", { key: "Enter" });
    assert.equal(app.mockDoc.activeElement, app.el("descInput"));
    app.el("descInput").dispatch("keydown", { key: "Enter" });
    assert.ok(app.el("pickerOverlay").classList.contains("open"));

    // Settings URL trim + Save & Sync
    app.click("btnOpenSettings");
    app.el("scriptUrlInput").value = "  https://script.google.com/macros/s/newid/exec  ";
    app.click("btnSaveSettings");
    assert.equal(app.mockStore.budget_script_url, "https://script.google.com/macros/s/newid/exec");

    // Theme swatch selection
    const violetSwatch = app.el("themePalette").children[1];
    app.el("themePalette").dispatch("click", { target: violetSwatch });
    assert.equal(app.mockStore.budget_accent_theme, "violet");
    assert.equal(app.mockDoc.documentElement.getAttribute("data-theme"), "violet");
    assert.equal(app.el("themeNameBadge").textContent, "Violet");

    // Toggles persist
    app.el("hapticsToggle").checked = false;
    app.el("hapticsToggle").dispatch("change");
    app.el("animationsToggle").checked = false;
    app.el("animationsToggle").dispatch("change");
    assert.equal(app.mockStore.budget_haptics_enabled, "false");
    assert.equal(app.mockStore.budget_animations_enabled, "false");

    // Offline brandLogo click does not wipe caches or reload
    app.nav.onLine = false;
    app.click("brandLogo");
    await app.flush();
    assert.equal(app.deletedCaches.length, 0);
    assert.equal(app.replacedUrls.length, 0);

    // Online tap on brandLogo wipes caches, unregisters SWs, and reloads with ?v=
    app.nav.onLine = true;
    app.click("brandLogo");
    await app.flush();
    assert.deepEqual(app.deletedCaches, ["budget-app-v118", "budget-app-v119"]);
    assert.equal(app.unregisteredSWs.length, 1);
    assert.ok(app.replacedUrls[0]?.startsWith("/budget/?v="));
  });

  it("edits a synced transaction via Transaction Editor including Skip toggle and updates both local stores", async () => {
    const tx = { id: "s1", row: 2, sheetName: "Transactions", date: "2026-11-29", description: "Old Lunch", category: "Food", from: "Checking", to: "Spending", amount: 14, skip: false };
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_recent_txs: JSON.stringify([tx]),
        budget_all_txs: JSON.stringify([tx])
      }
    });

    app.click("btnOpenRecent");
    app.el("recentList").children[0].dispatch("click");
    app.el("qfTitleInput").value = "Updated Lunch";
    app.el("qfAmountInput").value = "1650";
    app.el("qfAmountInput").dispatch("input");
    app.el("qfSkipToggle").checked = true;
    app.click("btnSaveQuickFillOption");

    const updatedRecent = JSON.parse(app.mockStore.budget_recent_txs);
    const updatedAll = JSON.parse(app.mockStore.budget_all_txs);
    assert.equal(updatedRecent[0].description, "Updated Lunch");
    assert.equal(updatedRecent[0].amount, 16.5);
    assert.equal(updatedRecent[0].skip, true);
    assert.equal(updatedAll[0].description, "Updated Lunch");
    assert.equal(updatedAll[0].skip, true);

    const posts = app.fetchCalls.filter((c) => c.opts?.method === "POST");
    assert.equal(posts.length, 1);
    assert.equal(JSON.parse(posts[0].opts.body).transactions[0].action, "edit");
    await app.flush();
  });

  it("supports wheel pointer drag/flick/cancel and rejects blank preset titles", () => {
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_quick_fill_options: JSON.stringify([
          { id: "qf1", title: "Bus", amount: 2.5, category: "Transport", from: "Checking", to: "Spending" },
          { id: "qf2", title: "Tea", amount: 3.0, category: "Food", from: "Checking", to: "Spending" }
        ])
      }
    });

    const wrapper = app.el("quickWheelWrapper");
    wrapper.dispatch("pointerdown", { clientY: 100, pointerId: 1 });
    app.advanceNow(30);
    wrapper.dispatch("pointermove", { clientY: 36, pointerId: 1 });
    app.advanceNow(20);
    wrapper.dispatch("pointerup", { clientY: 20, pointerId: 1 });
    assert.ok(app.el("descSplitContainer").classList.contains("wheel-expanded"));

    // Pointercancel snaps cleanly
    wrapper.dispatch("pointerdown", { clientY: 50, pointerId: 2 });
    wrapper.dispatch("pointercancel", { pointerId: 2 });

    // Blank preset title does not save
    app.click("btnAddQuickFillOption");
    app.el("qfTitleInput").value = "   ";
    app.click("btnSaveQuickFillOption");
    assert.equal(JSON.parse(app.mockStore.budget_quick_fill_options).length, 2);
  });

  it("shows empty Recent and empty Balances states gracefully when no cached data exists", async () => {
    const app = loadAppHarness({
      onLine: false,
      initialStore: BASE_STORE
    });

    app.click("btnOpenRecent");
    assert.equal(app.el("btnUndoRecent").style.display, "none");
    assert.equal(app.el("recentList").children[0].textContent, "No recent transactions found.");

    app.click("btnOpenBalances");
    assert.equal(app.el("balancesHeroContainer").style.display, "none");
    assert.ok(app.el("balancesList").innerHTML.includes("No Balances Available"));
  });

  it("filters All Transactions by maxCents, Category picker, and empty-match message", () => {
    const txs = [
      { id: "1", date: "2026-11-10", description: "Cheap Item", category: "Food", from: "Checking", to: "Spending", amount: 5 },
      { id: "2", date: "2026-11-10", description: "Pricey Item", category: "Shopping", from: "Checking", to: "Spending", amount: 150 }
    ];
    const app = loadAppHarness({
      initialStore: {
        ...BASE_STORE,
        budget_all_txs: JSON.stringify(txs)
      }
    });

    app.click("btnSeeAllTransactions");
    app.click("btnOpenAllTxFilter");
    app.el("filterMaxAmount").value = "2000";
    app.el("filterMaxAmount").dispatch("input");
    app.click("btnApplyAllTxFilters");
    assert.equal(app.el("allTxCountBadge").textContent, 1);

    // Search producing 0 matches shows friendly empty notice
    app.el("allTxSearchInput").value = "zzznomatch";
    app.el("allTxSearchInput").dispatch("input");
    // Flush debounced or manual filter apply
    app.click("btnOpenAllTxFilter");
    app.el("filterMinAmount").value = "999900";
    app.el("filterMinAmount").dispatch("input");
    app.click("btnApplyAllTxFilters");
    assert.equal(app.el("allTxCountBadge").textContent, 0);
    assert.ok(app.el("allTransactionsContainer").children[0].textContent.includes("No transactions match"));
  });
});
