const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadGasHarness } = require("./helpers/mocks");

const HEADER_ROW = ["Date", "Description", "Category", "From", "To", "Amount", "Checking", "Savings", "Total Net Worth", "", "", "", "X"];

describe("Google Apps Script Backend (Code.gs)", () => {
  it("inserts transactions chronologically and preserves skip checkboxes on shift", () => {
    const { ctx, grid } = loadGasHarness([
      HEADER_ROW,
      [new Date(2026, 10, 10), "Rent", "Housing", "Checking", "Spending", 1200, "", "", "", "", "", "", false],
      [new Date(2026, 10, 20), "Groceries", "Food", "Checking", "Spending", 85.5, "", "", "", "", "", "", true]
    ]);

    const res = ctx.appendTransaction({
      date: "2026-11-15",
      description: "Coffee",
      category: "Food",
      from: "Checking",
      to: "Spending",
      amount: 4.5,
      skip: false
    });

    assert.equal(res.success, true);
    assert.equal(res.row, 3);
    assert.equal(grid[1][1], "Rent");
    assert.equal(grid[2][1], "Coffee");
    assert.equal(grid[3][1], "Groceries");
    assert.equal(grid[3][12], true);
  });

  it("edits transactions in-place and relocates cleanly when date changes", () => {
    const { ctx, grid } = loadGasHarness([
      HEADER_ROW,
      [new Date(2026, 10, 10), "Rent", "Housing", "Checking", "Spending", 1200, "", "", "", "", "", "", false],
      [new Date(2026, 10, 20), "Groceries", "Food", "Checking", "Spending", 85.5, "", "", "", "", "", "", false]
    ]);

    const inPlace = ctx.editTransaction({
      row: 2,
      original: { row: 2, date: "2026-11-10", description: "Rent", amount: 1200 },
      updated: { date: "2026-11-10", description: "Rent Nov", category: "Housing", from: "Checking", to: "Spending", amount: 1250, skip: true }
    });
    assert.equal(inPlace.success, true);
    assert.equal(inPlace.moved, false);
    assert.equal(grid[1][1], "Rent Nov");
    assert.equal(grid[1][5], 1250);
    assert.equal(grid[1][12], true);

    const moved = ctx.editTransaction({
      row: 2,
      original: { row: 2, date: "2026-11-10", description: "Rent Nov", amount: 1250 },
      updated: { date: "2026-11-25", description: "Rent Nov", category: "Housing", from: "Checking", to: "Spending", amount: 1250 }
    });
    assert.equal(moved.success, true);
    assert.equal(moved.moved, true);
    assert.equal(moved.row, 3);
    assert.equal(grid[1][1], "Groceries");
    assert.equal(grid[2][1], "Rent Nov");
    assert.equal(grid[2][12], true);
  });

  it("deletes the last transaction cleanly without leaving stale data", () => {
    const { ctx, grid } = loadGasHarness([
      HEADER_ROW,
      [new Date(2026, 10, 28), "Coffee", "Food", "Checking", "Spending", 5, "", "", "", "", "", "", false],
      [new Date(2026, 10, 29), "Chipotle", "Food", "Checking", "Spending", 12, "", "", "", "", "", "", false],
      [new Date(2026, 10, 30), "Gas", "Transport", "Checking", "Spending", 40, "", "", "", "", "", "", true]
    ]);

    const res = ctx.deleteLastMatchingTransaction({ row: 4, description: "Gas", amount: 40, date: "2026-11-30" });
    assert.equal(res.success, true);
    assert.equal(grid[2][1], "Chipotle");
    assert.equal(grid[3][0], "");
    assert.equal(grid[3][1], "");
    assert.equal(grid[3][5], "");
    assert.equal(grid[3][12], false);
  });

  it("deletes earlier transactions without duplicating the last row even under strict checkbox validation", () => {
    const { ctx, grid } = loadGasHarness([
      HEADER_ROW,
      [new Date(2026, 10, 28), "Coffee", "Food", "Checking", "Spending", 5, "", "", "", "", "", "", false],
      [new Date(2026, 10, 29), "Chipotle", "Food", "Checking", "Spending", 12, "", "", "", "", "", "", true],
      [new Date(2026, 10, 30), "Gas", "Transport", "Checking", "Spending", 40, "", "", "", "", "", "", true]
    ], { strictCheckboxSetValues: true });

    const res = ctx.deleteLastMatchingTransaction({ row: 2, description: "Coffee", amount: 5, date: "2026-11-28" });
    assert.equal(res.success, true);
    assert.equal(grid[1][1], "Chipotle");
    assert.equal(grid[1][12], true);
    assert.equal(grid[2][1], "Gas");
    assert.equal(grid[2][12], true);
    assert.equal(grid[3][1], "");
    assert.equal(grid[3][12], false);
  });

  it("deduplicates replayed clientIds across batch and standalone doPost requests (Cache + Properties)", () => {
    const { ctx, grid, cacheStore, propStore } = loadGasHarness([HEADER_ROW]);
    const batch = {
      action: "batch",
      transactions: [{
        action: "add",
        clientId: "tx_dedup_1",
        date: "2026-11-30",
        description: "Target",
        category: "Shopping",
        from: "Checking",
        to: "Spending",
        amount: 19.99
      }]
    };

    const r1 = ctx.batchProcessTransactions(batch);
    const r2 = ctx.batchProcessTransactions(batch);
    // Simulate cache eviction while PropertiesService still retains the processed ID
    delete cacheStore.cid_tx_dedup_1;
    const r3 = ctx.batchProcessTransactions(batch);

    assert.equal(r1.processedCount, 1);
    assert.equal(r2.processedCount, 0);
    assert.equal(r2.duplicateSkippedCount, 1);
    assert.equal(r3.processedCount, 0);
    assert.equal(r3.duplicateSkippedCount, 1);
    assert.equal(grid[1][1], "Target");
    assert.equal(grid[2][1], "");
    assert.ok(JSON.parse(propStore.RECENT_PROCESSED_CLIENT_IDS).includes("tx_dedup_1"));

    // Standalone single doPost request deduplication
    const singleBody = JSON.stringify({
      action: "add",
      clientId: "tx_single_1",
      date: "2026-11-30",
      description: "Bookstore",
      category: "Shopping",
      from: "Checking",
      to: "Spending",
      amount: 14
    });
    const d1 = JSON.parse(ctx.doPost({ postData: { contents: singleBody } }));
    const d2 = JSON.parse(ctx.doPost({ postData: { contents: singleBody } }));
    assert.equal(d1.success, true);
    assert.equal(d2.duplicateSkipped, true);
    assert.equal(grid[2][1], "Bookstore");
    assert.equal(grid[3][1], "");
  });

  it("extracts options from CategoryToFrom table metadata or grid fallback and reads account balances", () => {
    const withGrid = loadGasHarness([
      HEADER_ROW,
      [new Date(2026, 10, 29), "Paycheck", "Income", "Income", "Checking", 1000, 1000, 250, 1250, "", "", "", false],
      [new Date(2026, 10, 30), "Lunch", "Food", "Checking", "Spending", 15, 985, 250, 1235, "", "", "", false]
    ]);

    const formOpts = JSON.parse(withGrid.ctx.doGet({ parameter: {} }));
    assert.equal(formOpts.success, true);
    assert.deepEqual(formOpts.options.category, ["Food", "Transfer"]);
    assert.ok(formOpts.options.from.includes("Checking"));

    const balances = JSON.parse(withGrid.ctx.doGet({ parameter: { action: "balances" } }));
    assert.equal(balances.success, true);
    assert.equal(balances.asOfRow, 3);
    assert.equal(balances.netWorth, 1235);
    assert.equal(balances.accounts.find((a) => a.name === "Checking")?.balance, 985);
    assert.equal(balances.accounts.find((a) => a.name === "Savings")?.balance, 250);

    const withTable = loadGasHarness([HEADER_ROW], {
      tablesMetadata: {
        sheets: [{
          properties: { title: "Category" },
          tables: [{ name: "CategoryToFrom", range: { startRowIndex: 0, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: 3 } }]
        }]
      }
    });
    const tableOpts = JSON.parse(JSON.stringify(withTable.ctx.getFormOptions()));
    assert.deepEqual(tableOpts.options.category, ["Food", "Transfer"]);
  });
});
