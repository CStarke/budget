const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadGasHarness } = require("./helpers/mocks");

const HEADER_ROW = ["Date", "Description", "Category", "From", "To", "Amount", "Checking", "Savings", "Total Net Worth", "", "", "", "X"];
const ID_COL = 14; // created right after the "X" column (13)

function txRow(day, desc, amount, skip = false) {
  return [new Date(2026, 10, day), desc, "Food", "Checking", "Spending", amount, "", "", "", "", "", "", skip];
}

function post(ctx, body) {
  return JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }));
}

describe("Permanent transaction IDs", () => {
  it("creates the hidden TxID column and backfills legacy rows on read, without touching other columns", () => {
    const { ctx, grid } = loadGasHarness([HEADER_ROW, txRow(1, "Rent", 1200), txRow(2, "Coffee", 4.5, true)]);
    const res = JSON.parse(ctx.doGet({ parameter: { action: "all" } }));

    assert.equal(grid[0][ID_COL - 1], "TxID");
    assert.ok(grid[1][ID_COL - 1] && grid[2][ID_COL - 1]);
    assert.notEqual(grid[1][ID_COL - 1], grid[2][ID_COL - 1]);
    assert.equal(grid[2][12], true, "skip flag untouched");
    assert.deepEqual(res.transactions.map((t) => t.txId).sort(), [grid[1][ID_COL - 1], grid[2][ID_COL - 1]].sort());
  });

  it("stores the client's txId on add and keeps every ID with its row through backdated inserts", () => {
    const { ctx, grid } = loadGasHarness([HEADER_ROW, txRow(10, "Rent", 1200), txRow(20, "Groceries", 85.5, true)]);
    post(ctx, { action: "add", txId: "client_a", date: "2026-11-25", description: "Late", amount: 9 });
    const ids = grid.slice(1, 4).map((r) => [r[1], r[ID_COL - 1]]);

    post(ctx, { action: "add", txId: "client_b", date: "2026-11-05", description: "Early", amount: 3 });
    assert.deepEqual(grid.slice(1, 5).map((r) => r[1]), ["Early", "Rent", "Groceries", "Late"]);
    assert.equal(grid[1][ID_COL - 1], "client_b");
    for (const [desc, id] of ids) {
      const row = grid.find((r) => r[1] === desc);
      assert.equal(row[ID_COL - 1], id, `${desc} kept its ID`);
    }
    assert.equal(grid.find((r) => r[1] === "Groceries")[12], true, "skip flag moved with its row");
  });

  it("edits the exact row by ID even when an identical-looking row exists", () => {
    const { ctx, grid } = loadGasHarness([HEADER_ROW]);
    post(ctx, { action: "add", txId: "coffee_old", date: "2026-11-03", description: "Coffee", amount: 4.5 });
    post(ctx, { action: "add", txId: "coffee_new", date: "2026-11-03", description: "Coffee", amount: 4.5 });

    // Old matching would pick the bottom-most "Coffee"; the ID must win
    const res = post(ctx, {
      action: "edit", txId: "coffee_old",
      original: { txId: "coffee_old", date: "2026-11-03", description: "Coffee", amount: 4.5 },
      updated: { date: "2026-11-03", description: "Coffee (old)", category: "Food", from: "Checking", to: "Spending", amount: 5 }
    });
    assert.equal(res.success, true);
    assert.equal(grid.find((r) => r[ID_COL - 1] === "coffee_old")[1], "Coffee (old)");
    assert.equal(grid.find((r) => r[ID_COL - 1] === "coffee_new")[1], "Coffee");
  });

  it("moves the ID with the row when an edit changes the date", () => {
    const { ctx, grid } = loadGasHarness([HEADER_ROW]);
    post(ctx, { action: "add", txId: "a", date: "2026-11-01", description: "A", amount: 1 });
    post(ctx, { action: "add", txId: "b", date: "2026-11-02", description: "B", amount: 2 });
    post(ctx, { action: "add", txId: "c", date: "2026-11-03", description: "C", amount: 3 });

    const res = post(ctx, { action: "edit", original: { txId: "a" }, updated: { date: "2026-11-09", description: "A", amount: 1 } });
    assert.equal(res.moved, true);
    assert.deepEqual(grid.slice(1, 4).map((r) => [r[1], r[ID_COL - 1]]), [["B", "b"], ["C", "c"], ["A", "a"]]);
  });

  it("deletes the exact row by ID, compacts IDs, and treats an already-removed ID as done", () => {
    const { ctx, grid } = loadGasHarness([HEADER_ROW]);
    post(ctx, { action: "add", txId: "x1", date: "2026-11-03", description: "Coffee", amount: 4.5 });
    post(ctx, { action: "add", txId: "x2", date: "2026-11-03", description: "Coffee", amount: 4.5 });
    post(ctx, { action: "add", txId: "x3", date: "2026-11-04", description: "Tea", amount: 3 });

    assert.equal(post(ctx, { action: "undo", txId: "x1", date: "2026-11-03", description: "Coffee", amount: 4.5 }).success, true);
    assert.deepEqual(grid.slice(1, 4).map((r) => r[ID_COL - 1]), ["x2", "x3", ""]);

    const again = post(ctx, { action: "undo", txId: "x1", date: "2026-11-01", description: "Gone", amount: 1 });
    assert.equal(again.success, true);
    assert.equal(again.alreadyDeleted, true);
    assert.deepEqual(grid.slice(1, 3).map((r) => r[1]), ["Coffee", "Tea"], "nothing else removed");
  });

  it("does not fall back to a different-day look-alike when the ID is unknown", () => {
    const { ctx, grid } = loadGasHarness([HEADER_ROW, txRow(3, "Coffee", 4.5)]);
    const res = post(ctx, { action: "undo", txId: "never_seen", date: "2026-11-20", description: "Coffee", amount: 4.5 });
    assert.equal(res.alreadyDeleted, true);
    assert.equal(grid[1][1], "Coffee");

    // Same-day content match still works for rows added before the app sent IDs
    const legacy = post(ctx, { action: "undo", txId: "never_seen", date: "2026-11-03", description: "Coffee", amount: 4.5 });
    assert.equal(legacy.alreadyDeleted, undefined);
    assert.equal(grid[1][1], "");
  });

  it("skips a re-sent add whose txId is already in the sheet, even after the clientId log forgot it", () => {
    const { ctx, grid, propStore } = loadGasHarness([HEADER_ROW]);
    const tx = { action: "add", txId: "dup_1", clientId: "q_1", date: "2026-11-03", description: "Coffee", amount: 4.5 };
    post(ctx, { action: "batch", transactions: [tx] });
    delete propStore.RECENT_PROCESSED_CLIENT_IDS;

    const res = post(ctx, { action: "batch", transactions: [tx] });
    assert.equal(res.duplicateSkippedCount, 1);
    assert.equal(res.processedCount, 0);
    assert.equal(grid[2][1], "");
  });

  it("gives a fresh ID to a row duplicated by copy/paste in the sheet", () => {
    const { ctx, grid } = loadGasHarness([HEADER_ROW]);
    post(ctx, { action: "add", txId: "orig", date: "2026-11-03", description: "Coffee", amount: 4.5 });
    grid[2] = [...grid[1]]; // user copies the whole row
    JSON.parse(ctx.doGet({ parameter: { action: "recent" } }));
    assert.equal(grid[1][ID_COL - 1], "orig");
    assert.ok(grid[2][ID_COL - 1] && grid[2][ID_COL - 1] !== "orig");
  });

  it("reports a failed item without failing the batch, so the app stops retrying it", () => {
    const { ctx } = loadGasHarness([HEADER_ROW]);
    const res = post(ctx, {
      action: "batch",
      transactions: [{ action: "edit", clientId: "e1", original: { txId: "missing", date: "2026-11-01", description: "Nope", amount: 1 }, updated: { description: "Y", amount: 2 } }]
    });
    assert.equal(res.success, true);
    assert.equal(res.processedCount, 0);
    assert.equal(res.errors.length, 1);
  });
});
