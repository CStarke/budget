const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadGasHarness } = require("./helpers/mocks");

const HEADER_ROW = ["Date", "Description", "Category", "From", "To", "Amount", "Checking", "Savings", "Total Net Worth", "", "", "", "X"];

describe("Google Apps Script Backend (Code.gs)", () => {
  it("parses amounts, skip flags, dates, and column letters accurately", () => {
    const { ctx } = loadGasHarness([HEADER_ROW]);

    assert.equal(ctx.parseAmount("$1,234.50"), 1234.5);
    assert.equal(ctx.parseAmount("-$42.75"), -42.75);
    assert.equal(ctx.parseAmount("abc"), 0);
    assert.equal(ctx.parseAmount(null), 0);

    assert.equal(ctx.parseBooleanSkip(true), true);
    assert.equal(ctx.parseBooleanSkip("TRUE"), true);
    assert.equal(ctx.parseBooleanSkip(1), true);
    assert.equal(ctx.parseBooleanSkip("false"), false);
    assert.equal(ctx.parseBooleanSkip(""), false);

    assert.equal(ctx.formatComparableDate("2026-3-5", "America/New_York"), "2026-03-05");
    assert.equal(ctx.formatComparableDate(new Date(2026, 0, 9), "America/New_York"), "2026-01-09");
    assert.equal(ctx.formatComparableDate("", "America/New_York"), "");

    assert.equal(ctx.colIndexToLetter(1), "A");
    assert.equal(ctx.colIndexToLetter(7), "G");
    assert.equal(ctx.colIndexToLetter(13), "M");
    assert.equal(ctx.colIndexToLetter(26), "Z");
    assert.equal(ctx.colIndexToLetter(27), "AA");
    assert.equal(ctx.colIndexToLetter(52), "AZ");
  });

  it("normalizes incoming transactions, trims strings, and parses dates safely", () => {
    const { ctx } = loadGasHarness([HEADER_ROW]);
    const norm = ctx.normalizeIncomingTx({
      date: "2026-12-01",
      description: "  Bookstore  ",
      category: "  Shopping ",
      from: " Checking ",
      to: " Spending ",
      amount: "$18.40",
      skip: "true"
    });
    assert.equal(norm.descVal, "Bookstore");
    assert.equal(norm.catVal, "Shopping");
    assert.equal(norm.fromVal, "Checking");
    assert.equal(norm.toVal, "Spending");
    assert.equal(norm.amountVal, 18.4);
    assert.equal(norm.skipVal, true);
    assert.equal(ctx.formatComparableDate(norm.dateVal, "America/New_York"), "2026-12-01");

    const emptyNorm = ctx.normalizeIncomingTx({});
    assert.equal(emptyNorm.descVal, "");
    assert.equal(emptyNorm.amountVal, 0);
    assert.equal(emptyNorm.skipVal, false);
    const badDate = ctx.parseDateInput("not-a-date");
    assert.equal(typeof badDate.getTime, "function");
    assert.equal(isNaN(badDate.getTime()), false);
  });

  it("respects allowDateFallback flag in findTransactionIndex for strict edits vs lenient undos", () => {
    const { ctx } = loadGasHarness([HEADER_ROW]);
    const rows = [
      [new Date(2026, 10, 10), "Coffee", "Food", "Checking", "Spending", 5],
      [new Date(2026, 10, 12), "Bagel", "Food", "Checking", "Spending", 4]
    ];
    assert.equal(ctx.findTransactionIndex(rows, { description: "Coffee", amount: 5, date: "2026-11-11" }, "America/New_York", false), -1);
    assert.equal(ctx.findTransactionIndex(rows, { description: "Coffee", amount: 5, date: "2026-11-11" }, "America/New_York", true), 0);
  });

  it("returns explicit error JSON when no ledger sheet exists on doGet or write endpoints", () => {
    const noLedger = loadGasHarness([], { noLedgerSheet: true, categoryRows: null });
    assert.equal(noLedger.ctx.appendTransaction({}).success, false);
    assert.equal(noLedger.ctx.editTransaction({}).success, false);
    assert.equal(noLedger.ctx.deleteLastMatchingTransaction({}).success, false);
    assert.equal(JSON.parse(noLedger.ctx.doGet({ parameter: { action: "recent" } })).success, false);
    assert.equal(JSON.parse(noLedger.ctx.doGet({ parameter: {} })).success, false);
  });

  it("discovers Skip column dynamically by header and falls back to Column 13 when absent", () => {
    const dynamicHeader = ["Date", "Description", "Category", "From", "To", "Amount", "Checking", "Savings", "x", ""];
    const h1 = loadGasHarness([dynamicHeader], { colCount: 10, skipCol: 9 });
    const sh1 = h1.ctx.getTargetSheet();
    assert.equal(h1.ctx.getSkipColumnIndex(sh1), 9);

    const noSkipHeader = ["Date", "Description", "Category", "From", "To", "Amount", "Checking"];
    const h2 = loadGasHarness([noSkipHeader]);
    assert.equal(h2.ctx.getSkipColumnIndex(h2.ctx.getTargetSheet()), 13);
  });

  it("finds next available row cleanly and expands sheet capacity when needed", () => {
    const { ctx, grid } = loadGasHarness([HEADER_ROW], { minRows: 3 });
    const sheet = ctx.getTargetSheet();
    assert.equal(ctx.findNextAvailableRow(sheet), 2);

    ctx.ensureSheetCapacity(sheet, 10);
    assert.ok(grid.length >= 50);

    const res = ctx.appendTransaction({
      date: "2026-11-30",
      description: "First Row",
      category: "Food",
      from: "Checking",
      to: "Spending",
      amount: 9.25,
      skip: true
    });
    assert.equal(res.success, true);
    assert.equal(res.row, 2);
    assert.equal(ctx.findNextAvailableRow(sheet), 3);
    assert.equal(grid[1][1], "First Row");
    assert.equal(grid[1][12], true);
  });

  it("inserts transactions chronologically (bottom append and backdated shift)", () => {
    const { ctx, grid } = loadGasHarness([
      HEADER_ROW,
      [new Date(2026, 10, 10), "Rent", "Housing", "Checking", "Spending", 1200, "", "", "", "", "", "", false],
      [new Date(2026, 10, 20), "Groceries", "Food", "Checking", "Spending", 85.5, "", "", "", "", "", "", true]
    ]);

    const mid = ctx.appendTransaction({
      date: "2026-11-15",
      description: "Coffee",
      category: "Food",
      from: "Checking",
      to: "Spending",
      amount: 4.5,
      skip: false
    });
    assert.equal(mid.row, 3);
    assert.equal(grid[2][1], "Coffee");
    assert.equal(grid[3][1], "Groceries");
    assert.equal(grid[3][12], true);

    const top = ctx.appendTransaction({
      date: "2026-11-01",
      description: "Internet",
      category: "Utilities",
      from: "Checking",
      to: "Spending",
      amount: 60
    });
    assert.equal(top.row, 2);
    assert.equal(grid[1][1], "Internet");
    assert.equal(grid[2][1], "Rent");

    const bottom = ctx.appendTransaction({
      date: "2026-11-30",
      description: "Dinner",
      category: "Food",
      from: "Checking",
      to: "Spending",
      amount: 32
    });
    assert.equal(bottom.row, 6);
    assert.equal(grid[5][1], "Dinner");
  });

  it("edits transactions in-place, preserves omitted skip flag, and moves both forward and backward by date", () => {
    const { ctx, grid } = loadGasHarness([
      HEADER_ROW,
      [new Date(2026, 10, 10), "Rent", "Housing", "Checking", "Spending", 1200, "", "", "", "", "", "", true],
      [new Date(2026, 10, 20), "Groceries", "Food", "Checking", "Spending", 85.5, "", "", "", "", "", "", false]
    ], { strictCheckboxSetValues: true });

    // Edit in-place omitting skip -> preserves true
    const inPlace = ctx.editTransaction({
      row: 2,
      original: { row: 2, date: "2026-11-10", description: "Rent", amount: 1200 },
      updated: { date: "2026-11-10", description: "Rent Nov", category: "Housing", from: "Checking", to: "Spending", amount: 1250 }
    });
    assert.equal(inPlace.success, true);
    assert.equal(inPlace.moved, false);
    assert.equal(grid[1][1], "Rent Nov");
    assert.equal(grid[1][12], true);

    // Move later -> relocates to Row 3 with strict checkbox fallback
    const moveLater = ctx.editTransaction({
      row: 2,
      original: { row: 2, date: "2026-11-10", description: "Rent Nov", amount: 1250 },
      updated: { date: "2026-11-25", description: "Rent Nov", category: "Housing", from: "Checking", to: "Spending", amount: 1250 }
    });
    assert.equal(moveLater.moved, true);
    assert.equal(moveLater.row, 3);
    assert.equal(grid[1][1], "Groceries");
    assert.equal(grid[2][1], "Rent Nov");
    assert.equal(grid[2][12], true);

    // Move earlier -> relocates back to Row 2 and toggles skip off
    const moveEarlier = ctx.editTransaction({
      row: 3,
      original: { row: 3, date: "2026-11-25", description: "Rent Nov", amount: 1250 },
      updated: { date: "2026-11-05", description: "Rent Nov", category: "Housing", from: "Checking", to: "Spending", amount: 1250, skip: false }
    });
    assert.equal(moveEarlier.moved, true);
    assert.equal(moveEarlier.row, 2);
    assert.equal(grid[1][1], "Rent Nov");
    assert.equal(grid[1][12], false);

    // Missing transaction returns clean failure
    const missing = ctx.editTransaction({
      original: { date: "2026-11-01", description: "Nonexistent", amount: 99 },
      updated: { date: "2026-11-01", description: "Nonexistent", amount: 100 }
    });
    assert.equal(missing.success, false);
  });

  it("deletes last, middle, single-row, and duplicate bottom-up rows cleanly", () => {
    // Only 1 row in sheet
    const single = loadGasHarness([
      HEADER_ROW,
      [new Date(2026, 10, 30), "Solo", "Food", "Checking", "Spending", 7, "", "", "", "", "", "", true]
    ]);
    const soloRes = single.ctx.deleteLastMatchingTransaction({ row: 2, description: "Solo", amount: 7, date: "2026-11-30" });
    assert.equal(soloRes.success, true);
    assert.equal(single.grid[1][1], "");
    assert.equal(single.grid[1][12], false);
    assert.equal(soloRes.recentTransactions.length, 0);

    // Deleting when same-day duplicate rows exist deletes bottom-most match first
    const multi = loadGasHarness([
      HEADER_ROW,
      [new Date(2026, 10, 28), "Coffee", "Food", "Checking", "Spending", 5, "", "", "", "", "", "", false],
      [new Date(2026, 10, 28), "Coffee", "Food", "Checking", "Spending", 5, "", "", "", "", "", "", true],
      [new Date(2026, 10, 30), "Gas", "Transport", "Checking", "Spending", 40, "", "", "", "", "", "", true]
    ], { strictCheckboxSetValues: true });

    const dupDel = multi.ctx.deleteLastMatchingTransaction({ description: "Coffee", amount: 5, date: "2026-11-28" });
    assert.equal(dupDel.success, true);
    assert.equal(multi.grid[1][1], "Coffee");
    assert.equal(multi.grid[1][12], false);
    assert.equal(multi.grid[2][1], "Gas");
    assert.equal(multi.grid[2][12], true);
    assert.equal(multi.grid[3][1], "");
    assert.equal(multi.grid[3][12], false);

    // Deleting last row cleanly
    const lastDel = multi.ctx.deleteLastMatchingTransaction({ row: 3, description: "Gas", amount: 40, date: "2026-11-30" });
    assert.equal(lastDel.success, true);
    assert.equal(multi.grid[2][1], "");
    assert.equal(multi.grid[2][12], false);

    // Nonexistent delete returns failure
    const missingDel = multi.ctx.deleteLastMatchingTransaction({ description: "Ghost", amount: 999, date: "2026-11-30" });
    assert.equal(missingDel.success, false);
  });

  it("expands recent transactions slice beyond trailing blanks and sorts All Transactions descending", () => {
    const rows = [HEADER_ROW];
    for (let i = 0; i < 30; i++) {
      // Sparse empty spacer rows at bottom after real entries at rows 2..3
      if (i === 0) rows.push([new Date(2026, 10, 1), "Early A", "Food", "Checking", "Spending", 10, "", "", "", "", "", "", false]);
      else if (i === 1) rows.push([new Date(2026, 10, 1), "Early B", "Food", "Checking", "Spending", 20, "", "", "", "", "", "", false]);
      else rows.push(["", "", "", "", "", "", "", "", "", "", "", "", false]);
    }
    rows[29] = [new Date(2026, 10, 29), "Late C", "Food", "Checking", "Spending", 30, "", "", "", "", "", "", false];

    const { ctx } = loadGasHarness(rows, { minRows: 35 });
    const recent = ctx.getRecentTransactionsFromSheet(ctx.getTargetSheet(), 3);
    assert.equal(recent.length, 3);
    assert.equal(recent[0].description, "Late C");
    assert.equal(recent[1].description, "Early B");
    assert.equal(recent[2].description, "Early A");

    const all = ctx.getAllTransactionsFromAllBudgetSheets();
    assert.equal(all.length, 3);
    assert.equal(all[0].description, "Late C");
    assert.equal(all[1].description, "Early B");
    assert.equal(all[2].description, "Early A");
  });

  it("computes account balances dynamically including negative values and fallback Net Worth sums", () => {
    const h1 = loadGasHarness([
      HEADER_ROW,
      [new Date(2026, 10, 29), "Paycheck", "Income", "Income", "Checking", 1000, 1000, 250, 1250, "", "", "", false],
      [new Date(2026, 10, 30), "Fee", "Fees", "Checking", "Spending", 25, -42.5, 250, 207.5, "", "", "", false]
    ]);
    const b1 = h1.ctx.getAccountBalances(h1.ctx.getTargetSheet());
    assert.equal(b1.success, true);
    assert.equal(b1.netWorth, 207.5);
    assert.equal(b1.accounts.find((a) => a.name === "Checking")?.balance, -42.5);

    // No "Total Net Worth" column -> sums account columns up to skipCol - 1
    const noNwHeader = ["Date", "Description", "Category", "From", "To", "Amount", "Checking", "Savings", "X"];
    const h2 = loadGasHarness([
      noNwHeader,
      [new Date(2026, 10, 30), "Deposit", "Income", "Income", "Checking", 100, 300.25, 150.5, false]
    ], { colCount: 9, skipCol: 9 });
    const b2 = h2.ctx.getAccountBalances(h2.ctx.getTargetSheet());
    assert.equal(b2.netWorth, 450.75);
  });

  it("extracts options via Layer 1A, Layer 1B REST fallback, and Layer 2 grid clustering", () => {
    // Layer 1A
    const l1a = loadGasHarness([HEADER_ROW], {
      tablesMetadata: {
        sheets: [{
          properties: { title: "Category" },
          tables: [{ name: "CategoryToFrom", range: { startRowIndex: 0, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: 3 } }]
        }]
      }
    });
    assert.deepEqual(JSON.parse(JSON.stringify(l1a.ctx.getFormOptions().options.category)), ["Food", "Transfer"]);

    // Layer 1B REST API
    const l1b = loadGasHarness([HEADER_ROW], {
      restTablesMetadata: {
        sheets: [{
          properties: { title: "Category" },
          tables: [{ name: "CategoryToFrom", range: { startRowIndex: 0, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: 3 } }]
        }]
      }
    });
    assert.deepEqual(JSON.parse(JSON.stringify(l1b.ctx.getFormOptions().options.to)), ["Spending", "Savings"]);

    // Layer 2 skips adjacent spending summary table ("Category | Spent | Budget") and chooses dropdown Category column
    const l2 = loadGasHarness([HEADER_ROW], {
      categoryRows: [
        ["Category", "Spent", "Budget", "", "", "Category", "From", "To"],
        ["SummaryOnly", 50, 100, "", "", "Groceries", "Checking", "Spending"],
        ["Total Spent", 50, 100, "", "", "Dining", "Credit Card", "Restaurant"]
      ]
    });
    const opts2 = JSON.parse(JSON.stringify(l2.ctx.getFormOptions().options));
    assert.deepEqual(opts2.category, ["Groceries", "Dining"]);
    assert.deepEqual(opts2.from, ["Checking", "Credit Card"]);
    assert.deepEqual(opts2.to, ["Spending", "Restaurant"]);

    // Missing Category tab -> empty arrays safely
    const noCat = loadGasHarness([HEADER_ROW], { categoryRows: null });
    assert.deepEqual(JSON.parse(JSON.stringify(noCat.ctx.getFormOptions().options.category)), []);
  });

  it("processes mixed batches sequentially, caps tracked IDs at 150, and handles malformed doPost & doGet routes", () => {
    const existingIds = Array.from({ length: 149 }, (_, i) => `old_${i}`);
    const { ctx, grid, propStore } = loadGasHarness([HEADER_ROW], {
      initialProps: { RECENT_PROCESSED_CLIENT_IDS: JSON.stringify(existingIds) }
    });

    // Mixed batch with intra-batch duplicate clientId, add, add, edit, and non-matching undo
    const batchRes = JSON.parse(ctx.doPost({
      postData: {
        contents: JSON.stringify({
          action: "batch",
          transactions: [
            { action: "add", clientId: "b_1", date: "2026-11-29", description: "Bagel", category: "Food", from: "Checking", to: "Spending", amount: 4 },
            { action: "add", clientId: "b_1", date: "2026-11-29", description: "Bagel", category: "Food", from: "Checking", to: "Spending", amount: 4 },
            { action: "add", clientId: "b_2", date: "2026-11-30", description: "Gym", category: "Health", from: "Checking", to: "Spending", amount: 40 },
            { action: "edit", clientId: "b_3", original: { date: "2026-11-30", description: "Gym", amount: 40 }, updated: { date: "2026-11-30", description: "Gym Pro", category: "Health", from: "Checking", to: "Spending", amount: 45 } },
            { action: "undo", clientId: "b_4", date: "2026-11-30", description: "MissingRow", amount: 99 }
          ]
        })
      }
    }));

    assert.equal(batchRes.success, true);
    assert.equal(batchRes.processedCount, 3);
    assert.equal(batchRes.duplicateSkippedCount, 1);
    assert.equal(batchRes.errors.length, 1);
    assert.equal(grid[1][1], "Bagel");
    assert.equal(grid[2][1], "Gym Pro");
    assert.equal(grid[2][5], 45);

    const savedIds = JSON.parse(propStore.RECENT_PROCESSED_CLIENT_IDS);
    assert.equal(savedIds.length, 150);
    assert.ok(savedIds.includes("b_3"));

    // doGet routes: recent & all
    const recentRes = JSON.parse(ctx.doGet({ parameter: { action: "recent" } }));
    assert.equal(recentRes.recentTransactions.length, 2);
    const allRes = JSON.parse(ctx.doGet({ parameter: { action: "all" } }));
    assert.equal(allRes.totalCount, 2);

    // doPost error cases: invalid JSON, empty payload, lock timeout, form parameter fallback
    assert.equal(JSON.parse(ctx.doPost({ postData: { contents: "{bad" } })).success, false);
    assert.equal(JSON.parse(ctx.doPost({})).success, false);

    const paramPost = JSON.parse(ctx.doPost({
      parameter: { action: "add", date: "2026-11-30", description: "FormParam", category: "Food", from: "Checking", to: "Spending", amount: "3.50" }
    }));
    assert.equal(paramPost.success, true);
    assert.equal(grid[3][1], "FormParam");

    const locked = loadGasHarness([HEADER_ROW], { throwOnWaitLock: true });
    assert.equal(JSON.parse(locked.ctx.doPost({ postData: { contents: JSON.stringify({ action: "add" }) } })).success, false);
  });
});
