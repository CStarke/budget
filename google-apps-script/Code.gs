/**
 * Budget Helper - Google Apps Script Backend
 *
 * Ledger ("Transactions" tab, Row 1 = Headers, Rows 2+ = Transactions):
 *   Col 1 (A): Date
 *   Col 2 (B): Description
 *   Col 3 (C): Category
 *   Col 4 (D): From
 *   Col 5 (E): To
 *   Col 6 (F): Amount
 *   Cols G..(Skip-1): Account Balances & Net Worth
 *   Skip Col (titled "X" in Row 1, fallback Col 13/M): Exclude from balance calculations
 *
 * Options ("Category" tab):
 *   Dynamically resolved from native table "CategoryToFrom" (fallback: grid header clustering).
 */

var CONFIG = {
  LEDGER_TAB_NAME: "Transactions",
  CATEGORY_TAB_NAME: "Category",
  TARGET_TABLE_NAME: "CategoryToFrom",
  START_ROW: 2,
  MAX_COL: 6,
  RECENT_LIMIT: 6,
  ROW_INSERT_CHUNK: 50,
  FLOAT_TOLERANCE: 0.01,
  FORMATS: {
    DATE_DISPLAY: "dd mmm yyyy",
    DATE_ENTRY: "dd MMM yyyy",
    DATE_ISO: "yyyy-MM-dd",
    CURRENCY: "$#,##0.00"
  },
  COL: {
    DATE: 1,
    DESCRIPTION: 2,
    CATEGORY: 3,
    FROM: 4,
    TO: 5,
    AMOUNT: 6,
    SKIP: 13,
    SKIP_HEADER: "X"
  }
};

function getTargetSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(CONFIG.LEDGER_TAB_NAME) || ss.getSheets()[0];
}

function getCategorySheet() {
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.CATEGORY_TAB_NAME);
}

function getSheetTimezone(sheet) {
  try {
    if (sheet && sheet.getParent && sheet.getParent()) {
      return sheet.getParent().getSpreadsheetTimeZone() || Session.getScriptTimeZone() || "GMT";
    }
  } catch (e) {}
  return Session.getScriptTimeZone() || "GMT";
}

function createJsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function parseBooleanSkip(val) {
  return val === true || String(val).trim().toLowerCase() === "true" || val === 1;
}

function parseAmount(val) {
  var clean = String(val !== null && val !== undefined ? val : "").replace(/[^0-9.-]/g, "");
  var amt = parseFloat(clean);
  return isNaN(amt) ? 0.00 : amt;
}

function parseDateInput(inputStr) {
  if (!inputStr) return new Date();
  if (typeof inputStr === "object" && inputStr instanceof Date) {
    return isNaN(inputStr.getTime()) ? new Date() : inputStr;
  }
  var parts = String(inputStr).trim().split("-");
  if (parts.length === 3 && /^\d{4}$/.test(parts[0]) && /^\d{1,2}$/.test(parts[1]) && /^\d{1,2}$/.test(parts[2])) {
    var d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    if (!isNaN(d.getTime())) return d;
  }
  var parsed = new Date(inputStr);
  return isNaN(parsed.getTime()) ? new Date() : parsed;
}

function formatComparableDate(val, tz) {
  if (!val) return "";
  if (typeof val === "string") {
    var m = val.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) {
      var mon = m[2].length === 1 ? "0" + m[2] : m[2];
      var dy = m[3].length === 1 ? "0" + m[3] : m[3];
      return m[1] + "-" + mon + "-" + dy;
    }
  }
  var dt = (val instanceof Date) ? val : parseDateInput(val);
  if (isNaN(dt.getTime())) return "";
  if (tz && typeof Utilities !== "undefined" && Utilities.formatDate) {
    return Utilities.formatDate(dt, tz, CONFIG.FORMATS.DATE_ISO);
  }
  var m2 = String(dt.getMonth() + 1);
  var d2 = String(dt.getDate());
  return dt.getFullYear() + "-" + (m2.length === 1 ? "0" + m2 : m2) + "-" + (d2.length === 1 ? "0" + d2 : d2);
}

/** Normalizes any Date or date string to sheet-local midnight timestamp for date-only sorting. */
function normalizeDateOnly(dateVal, tz) {
  var str = formatComparableDate(dateVal, tz);
  if (!str) return 0;
  var p = str.split("-");
  return new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10)).getTime();
}

function colIndexToLetter(colIndex) {
  var letter = "";
  while (colIndex > 0) {
    var temp = (colIndex - 1) % 26;
    letter = String.fromCharCode(temp + 65) + letter;
    colIndex = Math.floor((colIndex - temp - 1) / 26);
  }
  return letter;
}

// =========================================================================
// Category / Account Dropdown Options Extraction
// =========================================================================

function getOptionsFromCategoryTab(categorySheet) {
  if (!categorySheet) return { category: [], from: [], to: [] };
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var targetTableName = CONFIG.TARGET_TABLE_NAME || "CategoryToFrom";

  function extractUniqueCol(rows2D, startRowIdx, colIdx, isCategory) {
    if (colIdx < 0) return [];
    var list = [];
    var seen = {};
    for (var r = startRowIdx; r < rows2D.length; r++) {
      var val = rows2D[r][colIdx];
      if (val === null || val === undefined) continue;
      var str = String(val).trim();
      if (!str) continue;
      if (isCategory && str.toLowerCase().indexOf("total spent") === 0) continue;
      if (!seen[str]) {
        seen[str] = true;
        list.push(str);
      }
    }
    return list;
  }

  function findHeaderIndices(headerRow) {
    var catIdx = -1, fromIdx = -1, toIdx = -1;
    for (var c = 0; c < headerRow.length; c++) {
      var h = String(headerRow[c] || "").trim().toLowerCase();
      if (!h) continue;
      if (h === "category" || h === "categories") catIdx = c;
      else if (h === "from" || h.indexOf("source") !== -1 || h.indexOf("account") !== -1) fromIdx = c;
      else if (h === "to" || h.indexOf("dest") !== -1 || h.indexOf("payee") !== -1) toIdx = c;
    }
    return { catIdx: catIdx, fromIdx: fromIdx, toIdx: toIdx };
  }

  function resolveFromMetadata(metadata) {
    if (!metadata || !metadata.sheets) return null;
    for (var s = 0; s < metadata.sheets.length; s++) {
      var sObj = metadata.sheets[s];
      if (!sObj.tables) continue;
      for (var t = 0; t < sObj.tables.length; t++) {
        var tbl = sObj.tables[t];
        if (String(tbl.name).trim().toLowerCase() !== targetTableName.toLowerCase()) continue;
        var sh = ss.getSheetByName(sObj.properties.title) || categorySheet;
        var gr = tbl.range;
        var vals = sh.getRange(
          gr.startRowIndex + 1,
          gr.startColumnIndex + 1,
          gr.endRowIndex - gr.startRowIndex,
          gr.endColumnIndex - gr.startColumnIndex
        ).getValues();
        if (vals.length > 1) {
          var idx = findHeaderIndices(vals[0]);
          return {
            category: extractUniqueCol(vals, 1, idx.catIdx, true),
            from: extractUniqueCol(vals, 1, idx.fromIdx, false),
            to: extractUniqueCol(vals, 1, idx.toIdx, false)
          };
        }
      }
    }
    return null;
  }

  // Layer 1A: Sheets Advanced Service
  if (typeof Sheets !== "undefined" && Sheets.Spreadsheets) {
    try {
      var meta = Sheets.Spreadsheets.get(ss.getId(), {
        fields: "sheets.properties.title,sheets.tables.name,sheets.tables.range"
      });
      var res1A = resolveFromMetadata(meta);
      if (res1A) return res1A;
    } catch (eApi) {
      Logger.log("Layer 1A (Sheets API) error: " + eApi);
    }
  }

  // Layer 1B: Sheets REST API fallback
  try {
    var token = ScriptApp.getOAuthToken();
    if (token) {
      var restUrl = "https://sheets.googleapis.com/v4/spreadsheets/" + ss.getId() + "?fields=sheets.properties.title,sheets.tables.name,sheets.tables.range";
      var res = UrlFetchApp.fetch(restUrl, {
        method: "GET",
        headers: { "Authorization": "Bearer " + token },
        muteHttpExceptions: true
      });
      if (res.getResponseCode() === 200) {
        var res1B = resolveFromMetadata(JSON.parse(res.getContentText()));
        if (res1B) return res1B;
      }
    }
  } catch (eRest) {
    Logger.log("Layer 1B (REST) error: " + eRest);
  }

  // Layer 2: Grid Header Clustering fallback (batch reads)
  var lastRow = categorySheet.getLastRow();
  var lastCol = categorySheet.getLastColumn();
  if (lastCol >= 1 && lastRow >= 2) {
    var headerRowsCount = Math.min(5, lastRow - 1);
    var topGrid = categorySheet.getRange(1, 1, headerRowsCount, lastCol).getValues();

    for (var rIdx = 0; rIdx < topGrid.length; rIdx++) {
      var rowHeaders = topGrid[rIdx];
      var catCandidates = [];
      var fromColIdx = -1;
      var toColIdx = -1;

      for (var col = 0; col < rowHeaders.length; col++) {
        var txt = String(rowHeaders[col] || "").trim().toLowerCase();
        if (!txt) continue;
        if (txt === "category" || txt === "categories") {
          var isSpendingTable = false;
          for (var n = Math.max(0, col - 2); n <= Math.min(rowHeaders.length - 1, col + 3); n++) {
            var nTxt = String(rowHeaders[n] || "").trim().toLowerCase();
            if (nTxt.indexOf("spent") !== -1 || nTxt.indexOf("budget") !== -1 || nTxt.indexOf("remaining") !== -1 || nTxt.indexOf("actual") !== -1) {
              isSpendingTable = true;
              break;
            }
          }
          if (!isSpendingTable) catCandidates.push(col);
        } else if (txt === "from" || txt.indexOf("source") !== -1) {
          fromColIdx = col;
        } else if (txt === "to" || txt.indexOf("dest") !== -1) {
          toColIdx = col;
        }
      }

      if (catCandidates.length > 0) {
        var chosenCatIdx = catCandidates[0];
        if (catCandidates.length > 1 && (fromColIdx !== -1 || toColIdx !== -1)) {
          var refCol = fromColIdx !== -1 ? fromColIdx : toColIdx;
          var bestDist = 999;
          for (var i = 0; i < catCandidates.length; i++) {
            var dist = Math.abs(catCandidates[i] - refCol);
            if (dist < bestDist) {
              bestDist = dist;
              chosenCatIdx = catCandidates[i];
            }
          }
        }
        var headerRowNum = rIdx + 1;
        var numDataRows = lastRow - headerRowNum;
        if (numDataRows > 0) {
          var bodyGrid = categorySheet.getRange(headerRowNum + 1, 1, numDataRows, lastCol).getValues();
          return {
            category: extractUniqueCol(bodyGrid, 0, chosenCatIdx, true),
            from: extractUniqueCol(bodyGrid, 0, fromColIdx, false),
            to: extractUniqueCol(bodyGrid, 0, toColIdx, false)
          };
        }
      }
    }
  }

  return { category: [], from: [], to: [] };
}

// =========================================================================
// Sheet Ledger Helpers (Row Location, Formatting & Atomic Writes)
// =========================================================================

function getSkipColumnIndex(sheet) {
  if (!sheet) return CONFIG.COL.SKIP;
  try {
    var lastCol = sheet.getLastColumn();
    if (lastCol >= 1) {
      var headerRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
      var targetHeader = (CONFIG.COL.SKIP_HEADER || "X").toUpperCase();
      for (var c = 0; c < headerRow.length; c++) {
        if (String(headerRow[c] || "").trim().toUpperCase() === targetHeader) return c + 1;
      }
    }
  } catch (e) {
    console.warn("getSkipColumnIndex fallback:", e);
  }
  return CONFIG.COL.SKIP;
}

function findNextAvailableRow(sheet) {
  var lastRow = sheet.getLastRow();
  var startRow = CONFIG.START_ROW;
  if (lastRow < startRow) return startRow;

  var colA = sheet.getRange(startRow, CONFIG.COL.DATE, lastRow - startRow + 1, 1).getValues();
  for (var r = colA.length - 1; r >= 0; r--) {
    var cell = colA[r][0];
    if (cell !== null && cell !== undefined && String(cell).trim() !== "") {
      return startRow + r + 1;
    }
  }
  return startRow;
}

function ensureSheetCapacity(sheet, requiredEndRow) {
  var maxRows = sheet.getMaxRows();
  if (requiredEndRow > maxRows) {
    sheet.insertRowsAfter(maxRows, Math.max(CONFIG.ROW_INSERT_CHUNK, requiredEndRow - maxRows));
  }
}

function formatTransactionBlock(sheet, startRow, numRows) {
  if (numRows <= 0) return;
  sheet.getRange(startRow, CONFIG.COL.DATE, numRows, 1).setNumberFormat(CONFIG.FORMATS.DATE_DISPLAY);
  sheet.getRange(startRow, CONFIG.COL.AMOUNT, numRows, 1).setNumberFormat(CONFIG.FORMATS.CURRENCY);
}

function clearTransactionBorders(sheet, rowCountHint) {
  try {
    var startRow = CONFIG.START_ROW;
    var lastRelevant = Math.max(sheet.getLastRow() || startRow, rowCountHint || startRow) + 50;
    var endRow = Math.min(sheet.getMaxRows() || lastRelevant, lastRelevant);
    var numRows = endRow - startRow + 1;
    if (numRows > 0) {
      sheet.getRange(startRow, 1, numRows, CONFIG.MAX_COL).setBorder(false, false, false, false, false, false);
    }
  } catch (e) {
    console.warn("clearTransactionBorders warning:", e);
  }
}

function setCellSkipState(cell, shouldSkip) {
  if (!cell) return;
  var isBoolSkip = parseBooleanSkip(shouldSkip);
  try {
    if (isBoolSkip) {
      try { cell.check(); } catch (e1) {}
      if (cell.isChecked() !== true) cell.setValue(true);
    } else {
      try { cell.uncheck(); } catch (e2) {}
      if (cell.isChecked() !== false) cell.setValue(false);
    }
  } catch (eFallback) {
    try {
      if (isBoolSkip) cell.setValue("TRUE");
      else cell.clearContent();
    } catch (eFinal) {
      console.warn("setCellSkipState failed:", eFinal);
    }
  }
}

function compactAndWriteRows(sheet, allRows, colMValues, originalCount, skipCol, dirtyStartIndex) {
  var startRow = CONFIG.START_ROW;
  var maxCol = CONFIG.MAX_COL;
  skipCol = skipCol || getSkipColumnIndex(sheet);
  dirtyStartIndex = Math.max(0, dirtyStartIndex || 0);

  var rowsToClear = Math.max(0, originalCount - allRows.length);
  var sliceCount = Math.max(0, originalCount - dirtyStartIndex);

  if (sliceCount > 0) {
    // Shift surviving rows up AND overwrite vacated trailing rows with blanks in one atomic write
    var paddedSlice = allRows.slice(dirtyStartIndex);
    var paddedSliceM = colMValues.slice(dirtyStartIndex);
    while (paddedSlice.length < sliceCount) {
      paddedSlice.push(["", "", "", "", "", ""]);
      paddedSliceM.push([false]);
    }

    var writeRow = startRow + dirtyStartIndex;
    ensureSheetCapacity(sheet, writeRow + sliceCount - 1);
    sheet.getRange(writeRow, 1, sliceCount, maxCol).setValues(paddedSlice);

    var survivedInSlice = Math.max(0, allRows.length - dirtyStartIndex);
    if (survivedInSlice > 0) {
      formatTransactionBlock(sheet, writeRow, survivedInSlice);
    }

    try {
      sheet.getRange(writeRow, skipCol, sliceCount, 1).setValues(paddedSliceM);
    } catch (eSkipBatch) {
      for (var m = 0; m < sliceCount; m++) {
        setCellSkipState(sheet.getRange(writeRow + m, skipCol), paddedSliceM[m][0]);
      }
    }
  }

  if (rowsToClear > 0) {
    var trailingRow = startRow + allRows.length;
    try {
      sheet.getRange(trailingRow, 1, rowsToClear, maxCol).clearContent();
    } catch (eClear) {
      console.warn("clearContent warning:", eClear);
    }
    var clearRangeM = sheet.getRange(trailingRow, skipCol, rowsToClear, 1);
    try { clearRangeM.clearContent(); } catch (eClearM) {}
    try { clearRangeM.uncheck(); } catch (eUncheck) {}
  }

  clearTransactionBorders(sheet, startRow + Math.max(allRows.length, originalCount));
  SpreadsheetApp.flush();
}

function normalizeIncomingTx(raw) {
  raw = raw || {};
  return {
    dateVal: parseDateInput(raw.date),
    descVal: raw.description ? String(raw.description).trim() : "",
    catVal: raw.category ? String(raw.category).trim() : "",
    fromVal: raw.from ? String(raw.from).trim() : "",
    toVal: raw.to ? String(raw.to).trim() : "",
    amountVal: parseAmount(raw.amount),
    skipVal: raw.skip !== undefined ? parseBooleanSkip(raw.skip) : false
  };
}

function buildTxRecord(rowValues, skipVal, rowNumber, sheetName, tz, idPrefix, includeTimestamp) {
  var rawDate = rowValues[CONFIG.COL.DATE - 1];
  var desc = String(rowValues[CONFIG.COL.DESCRIPTION - 1] || "").trim();
  var dateStr = (rawDate instanceof Date && !isNaN(rawDate.getTime()))
    ? Utilities.formatDate(rawDate, tz, CONFIG.FORMATS.DATE_ISO)
    : (rawDate ? formatComparableDate(rawDate, tz) : "");

  var obj = {
    id: idPrefix + "_" + rowNumber + "_" + (desc || "tx").replace(/[^a-zA-Z0-9]/g, ""),
    sheetName: sheetName,
    row: rowNumber,
    date: dateStr,
    description: desc || "Untitled",
    category: String(rowValues[CONFIG.COL.CATEGORY - 1] || "").trim(),
    from: String(rowValues[CONFIG.COL.FROM - 1] || "").trim(),
    to: String(rowValues[CONFIG.COL.TO - 1] || "").trim(),
    amount: parseAmount(rowValues[CONFIG.COL.AMOUNT - 1]),
    skip: parseBooleanSkip(skipVal)
  };

  if (includeTimestamp) {
    var dateObj = (rawDate instanceof Date && !isNaN(rawDate.getTime())) ? rawDate : parseDateInput(dateStr);
    obj.timestamp = (dateObj && !isNaN(dateObj.getTime())) ? dateObj.getTime() : 0;
  }
  return obj;
}

function buildRecentFromMemory(allRows, colMValues, sheetName, tz, limit) {
  limit = limit || CONFIG.RECENT_LIMIT;
  var startRow = CONFIG.START_ROW;
  var dateCol = CONFIG.COL.DATE - 1;
  var list = [];
  for (var i = allRows.length - 1; i >= 0; i--) {
    var rawDate = allRows[i][dateCol];
    if (rawDate === null || rawDate === undefined || String(rawDate).trim() === "") continue;
    var skipVal = colMValues[i] ? colMValues[i][0] : false;
    list.push(buildTxRecord(allRows[i], skipVal, startRow + i, sheetName, tz, "sheet", false));
    if (list.length >= limit) break;
  }
  return list;
}

function findChronologicalInsertIndex(allRows, targetTime, tz) {
  if (targetTime <= 0) return allRows.length;
  var dateCol = CONFIG.COL.DATE - 1;
  for (var i = 0; i < allRows.length; i++) {
    var cellDate = allRows[i][dateCol];
    if (cellDate && normalizeDateOnly(cellDate, tz) > targetTime) {
      return i;
    }
  }
  return allRows.length;
}

function rowMatchesCriteria(rowValues, targetDesc, targetAmt, targetDateComp, tz, checkDate) {
  var rawDate = rowValues[CONFIG.COL.DATE - 1];
  if (rawDate === null || rawDate === undefined || String(rawDate).trim() === "") return false;
  var rDesc = String(rowValues[CONFIG.COL.DESCRIPTION - 1] || "").trim().toLowerCase();
  var rAmt = parseAmount(rowValues[CONFIG.COL.AMOUNT - 1]);
  var descMatch = (!targetDesc || rDesc === targetDesc || (targetDesc === "untitled" && !rDesc));
  var amtMatch = (isNaN(targetAmt) || Math.abs(rAmt - targetAmt) < CONFIG.FLOAT_TOLERANCE);
  if (!descMatch || !amtMatch) return false;
  if (!checkDate || !targetDateComp) return true;
  return formatComparableDate(rawDate, tz) === targetDateComp;
}

function findTransactionIndex(allRows, criteria, tz, allowDateFallback) {
  var startRow = CONFIG.START_ROW;
  var targetDesc = criteria.description ? String(criteria.description).trim().toLowerCase() : "";
  var cleanAmt = String(criteria.amount !== null && criteria.amount !== undefined ? criteria.amount : "").replace(/[^0-9.-]/g, "");
  var targetAmt = cleanAmt ? parseFloat(cleanAmt) : NaN;
  var targetDateComp = formatComparableDate(criteria.date, tz);
  var hintRow = criteria.row;

  // 1. Verify hintRow with date, then hintRow ignoring date if allowed
  if (hintRow && hintRow >= startRow && hintRow < startRow + allRows.length) {
    var hIdx = hintRow - startRow;
    if (rowMatchesCriteria(allRows[hIdx], targetDesc, targetAmt, targetDateComp, tz, true)) return hIdx;
    if (allowDateFallback && rowMatchesCriteria(allRows[hIdx], targetDesc, targetAmt, targetDateComp, tz, false)) return hIdx;
  }

  // 2. Scan bottom-up matching desc + amt + date
  for (var i = allRows.length - 1; i >= 0; i--) {
    if (rowMatchesCriteria(allRows[i], targetDesc, targetAmt, targetDateComp, tz, true)) return i;
  }

  // 3. Optional bottom-up fallback matching desc + amt (ignoring minor timezone/date drift)
  if (allowDateFallback && (!isNaN(targetAmt) || targetDesc)) {
    for (var j = allRows.length - 1; j >= 0; j--) {
      if (rowMatchesCriteria(allRows[j], targetDesc, targetAmt, targetDateComp, tz, false)) return j;
    }
  }

  return -1;
}

// =========================================================================
// Read Endpoints (Recent, All Transactions, Options, Balances)
// =========================================================================

function getRecentTransactionsFromSheet(sheet, limit) {
  if (!sheet) return [];
  limit = limit || CONFIG.RECENT_LIMIT || 6;
  var startRow = CONFIG.START_ROW;
  if (sheet.getLastRow() < startRow) return [];

  var lastPopRow = findNextAvailableRow(sheet) - 1;
  if (lastPopRow < startRow) return [];

  var skipCol = getSkipColumnIndex(sheet);
  var tz = getSheetTimezone(sheet);
  var shName = sheet.getName();

  // Read a bounded trailing slice first; expand to full sheet only if sparse rows yield fewer than limit
  var sliceSize = Math.max(limit * 3, 24);
  var sliceStart = Math.max(startRow, lastPopRow - sliceSize + 1);
  var count = lastPopRow - sliceStart + 1;
  var values = sheet.getRange(sliceStart, 1, count, CONFIG.MAX_COL).getValues();
  var colM = sheet.getRange(sliceStart, skipCol, count, 1).getValues();
  var dateCol = CONFIG.COL.DATE - 1;

  var list = [];
  for (var i = values.length - 1; i >= 0; i--) {
    var rawDate = values[i][dateCol];
    if (rawDate === null || rawDate === undefined || String(rawDate).trim() === "") continue;
    list.push(buildTxRecord(values[i], colM[i] ? colM[i][0] : false, sliceStart + i, shName, tz, "sheet", false));
    if (list.length >= limit) return list;
  }

  if (sliceStart > startRow) {
    var fullCount = lastPopRow - startRow + 1;
    var fullVals = sheet.getRange(startRow, 1, fullCount, CONFIG.MAX_COL).getValues();
    var fullM = sheet.getRange(startRow, skipCol, fullCount, 1).getValues();
    return buildRecentFromMemory(fullVals, fullM, shName, tz, limit);
  }
  return list;
}

function getAllTransactionsFromAllBudgetSheets() {
  var sh = getTargetSheet();
  if (!sh) return [];
  var startRow = CONFIG.START_ROW;
  if (sh.getLastRow() < startRow) return [];

  var lastPopRow = findNextAvailableRow(sh) - 1;
  if (lastPopRow < startRow) return [];

  var numRows = lastPopRow - startRow + 1;
  var values = sh.getRange(startRow, 1, numRows, CONFIG.MAX_COL).getValues();
  var skipCol = getSkipColumnIndex(sh);
  var colMValues = sh.getRange(startRow, skipCol, numRows, 1).getValues();
  var tz = getSheetTimezone(sh);
  var shName = sh.getName();
  var idPrefix = shName.replace(/[^a-zA-Z0-9]/g, "") || "tx";
  var dateCol = CONFIG.COL.DATE - 1;
  var allList = [];

  for (var i = 0; i < values.length; i++) {
    var rawDate = values[i][dateCol];
    if (rawDate === null || rawDate === undefined || String(rawDate).trim() === "") continue;
    allList.push(buildTxRecord(values[i], colMValues[i] ? colMValues[i][0] : false, startRow + i, shName, tz, idPrefix, true));
  }

  allList.sort(function(a, b) {
    return b.timestamp !== a.timestamp ? b.timestamp - a.timestamp : b.row - a.row;
  });
  return allList;
}

function getFormOptions() {
  var targetSheet = getTargetSheet();
  if (!targetSheet) return { success: false, error: "Ledger sheet not found." };
  var options = getOptionsFromCategoryTab(getCategorySheet());
  return {
    success: true,
    sheetName: targetSheet.getName(),
    timestamp: new Date().toISOString(),
    options: options,
    recentTransactions: getRecentTransactionsFromSheet(targetSheet, CONFIG.RECENT_LIMIT)
  };
}

function getAccountBalances(sheet) {
  sheet = sheet || getTargetSheet();
  if (!sheet) return { success: false, error: "Sheet not found." };

  var skipCol = getSkipColumnIndex(sheet);
  var startCol = CONFIG.MAX_COL + 1;
  var endCol = Math.max(startCol, skipCol - 1);
  var numCols = endCol - startCol + 1;

  var lastTxRow = Math.max(CONFIG.START_ROW, findNextAvailableRow(sheet) - 1);
  // Single batch read covering Row 1 headers through lastTxRow balances
  var grid = sheet.getRange(1, startCol, lastTxRow, numCols).getValues();
  var headerValues = grid[0];

  var accounts = [];
  var netWorth = null;

  for (var i = 0; i < numCols; i++) {
    var colIdx = startCol + i;
    var colLetter = colIndexToLetter(colIdx);
    var name = String(headerValues[i] || "").trim() || ("Column " + colLetter);

    var rawVal = "";
    for (var r = grid.length - 1; r >= CONFIG.START_ROW - 1; r--) {
      var checkVal = grid[r][i];
      if (checkVal !== "" && checkVal !== null && checkVal !== undefined && !isNaN(Number(checkVal))) {
        rawVal = checkVal;
        break;
      }
    }

    var numVal = (rawVal !== "" && rawVal !== null && rawVal !== undefined && !isNaN(Number(rawVal)))
      ? Math.round(Number(rawVal) * 100) / 100
      : 0;
    var lowerName = name.toLowerCase();
    var isNetWorth = lowerName === "total net worth" || lowerName === "net worth" || lowerName === "total";

    accounts.push({
      name: name,
      column: colLetter,
      columnIndex: colIdx,
      balance: numVal,
      isNetWorth: isNetWorth
    });
    if (isNetWorth && netWorth === null) netWorth = numVal;
  }

  if (netWorth === null) {
    var sum = 0;
    for (var a = 0; a < accounts.length; a++) {
      if (!accounts[a].isNetWorth) sum += accounts[a].balance;
    }
    netWorth = Math.round(sum * 100) / 100;
  }

  return {
    success: true,
    sheetName: sheet.getName(),
    asOfRow: lastTxRow,
    updatedAt: new Date().toISOString(),
    netWorth: netWorth,
    accounts: accounts
  };
}

// =========================================================================
// Write Handlers (Append, Edit, Delete, Batch)
// =========================================================================

function appendTransaction(data) {
  var sheet = getTargetSheet();
  if (!sheet) return { success: false, error: "Ledger sheet not found." };

  var norm = normalizeIncomingTx(data);
  var tz = getSheetTimezone(sheet);
  var startRow = CONFIG.START_ROW;
  var maxCol = CONFIG.MAX_COL;
  var skipCol = getSkipColumnIndex(sheet);
  var nextRow = findNextAvailableRow(sheet);
  var lastPopRow = nextRow - 1;
  var newRow = [norm.dateVal, norm.descVal, norm.catVal, norm.fromVal, norm.toVal, norm.amountVal];
  var targetRow = nextRow;
  var recent;

  if (lastPopRow < startRow) {
    ensureSheetCapacity(sheet, startRow);
    sheet.getRange(startRow, 1, 1, maxCol).setValues([newRow]);
    formatTransactionBlock(sheet, startRow, 1);
    setCellSkipState(sheet.getRange(startRow, skipCol), norm.skipVal);
    targetRow = startRow;
    recent = buildRecentFromMemory([newRow], [[norm.skipVal]], sheet.getName(), tz, CONFIG.RECENT_LIMIT);
  } else {
    var count = lastPopRow - startRow + 1;
    var allRows = sheet.getRange(startRow, 1, count, maxCol).getValues();
    var colMValues = sheet.getRange(startRow, skipCol, count, 1).getValues();
    var targetTime = normalizeDateOnly(norm.dateVal, tz);
    var insertIndex = findChronologicalInsertIndex(allRows, targetTime, tz);

    if (insertIndex === allRows.length) {
      ensureSheetCapacity(sheet, nextRow);
      sheet.getRange(nextRow, 1, 1, maxCol).setValues([newRow]);
      formatTransactionBlock(sheet, nextRow, 1);
      setCellSkipState(sheet.getRange(nextRow, skipCol), norm.skipVal);
      allRows.push(newRow);
      colMValues.push([norm.skipVal]);
      targetRow = nextRow;
    } else {
      allRows.splice(insertIndex, 0, newRow);
      colMValues.splice(insertIndex, 0, [norm.skipVal]);
      ensureSheetCapacity(sheet, startRow + allRows.length - 1);
      var rowsFromInsert = allRows.slice(insertIndex);
      var mFromInsert = colMValues.slice(insertIndex);
      var writeStart = startRow + insertIndex;
      sheet.getRange(writeStart, 1, rowsFromInsert.length, maxCol).setValues(rowsFromInsert);
      sheet.getRange(writeStart, skipCol, mFromInsert.length, 1).setValues(mFromInsert);
      formatTransactionBlock(sheet, writeStart, rowsFromInsert.length);
      setCellSkipState(sheet.getRange(writeStart, skipCol), norm.skipVal);
      targetRow = writeStart;
    }
    recent = buildRecentFromMemory(allRows, colMValues, sheet.getName(), tz, CONFIG.RECENT_LIMIT);
  }

  clearTransactionBorders(sheet, Math.max(targetRow, lastPopRow + 1));
  SpreadsheetApp.flush();

  return {
    success: true,
    message: "Transaction added successfully",
    sheetName: sheet.getName(),
    row: targetRow,
    recentTransactions: recent,
    balances: getAccountBalances(sheet),
    entry: {
      date: Utilities.formatDate(norm.dateVal, tz, CONFIG.FORMATS.DATE_ENTRY),
      description: norm.descVal,
      category: norm.catVal,
      from: norm.fromVal,
      to: norm.toVal,
      amount: norm.amountVal,
      skip: norm.skipVal
    }
  };
}

function editTransaction(data) {
  var orig = (data && data.original) || data;
  var updated = (data && data.updated) || data;
  var explicitSheetName = (data && data.sheetName) || (orig && orig.sheetName) || null;
  var sheet = (explicitSheetName && SpreadsheetApp.getActiveSpreadsheet().getSheetByName(explicitSheetName)) || getTargetSheet();
  if (!sheet) return { success: false, error: "Ledger sheet not found." };

  var startRow = CONFIG.START_ROW;
  var maxCol = CONFIG.MAX_COL;
  if (sheet.getLastRow() < startRow) return { success: false, error: "No transactions found in sheet." };

  var lastPopRow = findNextAvailableRow(sheet) - 1;
  if (lastPopRow < startRow) return { success: false, error: "No populated transactions found in sheet." };

  var count = lastPopRow - startRow + 1;
  var allRows = sheet.getRange(startRow, 1, count, maxCol).getValues();
  var skipCol = getSkipColumnIndex(sheet);
  var colMValues = sheet.getRange(startRow, skipCol, count, 1).getValues();
  var tz = getSheetTimezone(sheet);

  var targetIndex = findTransactionIndex(allRows, {
    row: (data && data.row) || (orig && orig.row),
    description: orig && orig.description,
    amount: orig && orig.amount,
    date: orig && orig.date
  }, tz, false);

  if (targetIndex === -1) {
    return { success: false, error: "Original transaction could not be located in sheet." };
  }

  var norm = normalizeIncomingTx(updated);
  var targetSkip = (updated && updated.skip !== undefined)
    ? norm.skipVal
    : parseBooleanSkip(colMValues[targetIndex] ? colMValues[targetIndex][0] : false);
  var newRowValues = [norm.dateVal, norm.descVal, norm.catVal, norm.fromVal, norm.toVal, norm.amountVal];
  var targetRow = startRow + targetIndex;

  // Case 1: Date unchanged -> update single row in place
  if (formatComparableDate(norm.dateVal, tz) === formatComparableDate(allRows[targetIndex][CONFIG.COL.DATE - 1], tz)) {
    sheet.getRange(targetRow, 1, 1, maxCol).setValues([newRowValues]);
    formatTransactionBlock(sheet, targetRow, 1);
    if (updated && updated.skip !== undefined) {
      setCellSkipState(sheet.getRange(targetRow, skipCol), targetSkip);
    }
    allRows[targetIndex] = newRowValues;
    colMValues[targetIndex] = [targetSkip];
    clearTransactionBorders(sheet, lastPopRow);
    SpreadsheetApp.flush();
    return {
      success: true,
      message: "Transaction updated in-place.",
      sheetName: sheet.getName(),
      row: targetRow,
      moved: false,
      recentTransactions: buildRecentFromMemory(allRows, colMValues, sheet.getName(), tz, CONFIG.RECENT_LIMIT),
      balances: getAccountBalances(sheet)
    };
  }

  // Case 2: Date changed -> relocate chronologically and rewrite only affected slice
  allRows.splice(targetIndex, 1);
  colMValues.splice(targetIndex, 1);
  var insertIndex = findChronologicalInsertIndex(allRows, normalizeDateOnly(norm.dateVal, tz), tz);
  allRows.splice(insertIndex, 0, newRowValues);
  colMValues.splice(insertIndex, 0, [targetSkip]);

  var dirtyStart = Math.min(targetIndex, insertIndex);
  var writeStartRow = startRow + dirtyStart;
  var sliceRows = allRows.slice(dirtyStart);
  var sliceM = colMValues.slice(dirtyStart);
  sheet.getRange(writeStartRow, 1, sliceRows.length, maxCol).setValues(sliceRows);
  formatTransactionBlock(sheet, writeStartRow, sliceRows.length);
  try {
    sheet.getRange(writeStartRow, skipCol, sliceM.length, 1).setValues(sliceM);
  } catch (eMoveM) {
    for (var mm = 0; mm < sliceM.length; mm++) {
      setCellSkipState(sheet.getRange(writeStartRow + mm, skipCol), sliceM[mm][0]);
    }
  }
  setCellSkipState(sheet.getRange(startRow + insertIndex, skipCol), targetSkip);
  clearTransactionBorders(sheet, lastPopRow);
  SpreadsheetApp.flush();

  var destRow = startRow + insertIndex;
  return {
    success: true,
    message: "Transaction date changed and moved to row " + destRow,
    sheetName: sheet.getName(),
    row: destRow,
    moved: true,
    recentTransactions: buildRecentFromMemory(allRows, colMValues, sheet.getName(), tz, CONFIG.RECENT_LIMIT),
    balances: getAccountBalances(sheet)
  };
}

function deleteLastMatchingTransaction(data) {
  var explicitSheetName = data ? (data.sheetName || (data.original && data.original.sheetName)) : null;
  var sheet = (explicitSheetName && SpreadsheetApp.getActiveSpreadsheet().getSheetByName(explicitSheetName)) || getTargetSheet();
  if (!sheet) return { success: false, error: "Ledger sheet not found." };

  var startRow = CONFIG.START_ROW;
  if (sheet.getLastRow() < startRow) return { success: false, error: "No transactions found in sheet to undo." };

  var lastPopRow = findNextAvailableRow(sheet) - 1;
  if (lastPopRow < startRow) return { success: false, error: "No populated transactions found in sheet." };

  var count = lastPopRow - startRow + 1;
  var allRows = sheet.getRange(startRow, 1, count, CONFIG.MAX_COL).getValues();
  var skipCol = getSkipColumnIndex(sheet);
  var colMValues = sheet.getRange(startRow, skipCol, count, 1).getValues();
  var tz = getSheetTimezone(sheet);

  var deleteIndex = findTransactionIndex(allRows, data || {}, tz, true);
  if (deleteIndex === -1) {
    return { success: false, error: "Matching transaction not found in sheet." };
  }

  var clearedRow = startRow + deleteIndex;
  allRows.splice(deleteIndex, 1);
  colMValues.splice(deleteIndex, 1);
  compactAndWriteRows(sheet, allRows, colMValues, count, skipCol, deleteIndex);
  SpreadsheetApp.flush();

  return {
    success: true,
    message: "Transaction deleted and rows compacted.",
    sheetName: sheet.getName(),
    clearedRow: clearedRow,
    recentTransactions: buildRecentFromMemory(allRows, colMValues, sheet.getName(), tz, CONFIG.RECENT_LIMIT),
    balances: getAccountBalances(sheet)
  };
}

// =========================================================================
// Client Request Idempotency (Prevents Reopen/Retry Duplicates)
// =========================================================================

var PROCESSED_IDS_PROP_KEY = "RECENT_PROCESSED_CLIENT_IDS";
var MAX_TRACKED_CLIENT_IDS = 150;

function getTrackedClientIdSet() {
  var set = {};
  try {
    if (typeof PropertiesService !== "undefined") {
      var raw = PropertiesService.getScriptProperties().getProperty(PROCESSED_IDS_PROP_KEY);
      if (raw) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          for (var i = 0; i < arr.length; i++) set[arr[i]] = true;
        }
      }
    }
  } catch (e) {}
  return set;
}

function isDuplicateClientId(clientId, trackedSet) {
  if (!clientId) return false;
  if (trackedSet && trackedSet[clientId]) return true;
  try {
    if (typeof CacheService !== "undefined" && CacheService.getScriptCache().get("cid_" + clientId)) {
      return true;
    }
  } catch (e) {}
  if (!trackedSet) {
    var persisted = getTrackedClientIdSet();
    if (persisted[clientId]) return true;
  }
  return false;
}

function recordProcessedClientIds(newIds) {
  if (!newIds || newIds.length === 0) return;
  try {
    if (typeof CacheService !== "undefined") {
      var cachePairs = {};
      for (var i = 0; i < newIds.length; i++) cachePairs["cid_" + newIds[i]] = "1";
      CacheService.getScriptCache().putAll(cachePairs, 21600);
    }
  } catch (eCache) {}
  try {
    if (typeof PropertiesService !== "undefined") {
      var props = PropertiesService.getScriptProperties();
      var existing = [];
      var raw = props.getProperty(PROCESSED_IDS_PROP_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) existing = parsed;
      }
      var seen = {};
      for (var j = 0; j < existing.length; j++) seen[existing[j]] = true;
      for (var k = 0; k < newIds.length; k++) {
        if (!seen[newIds[k]]) {
          seen[newIds[k]] = true;
          existing.push(newIds[k]);
        }
      }
      if (existing.length > MAX_TRACKED_CLIENT_IDS) {
        existing = existing.slice(existing.length - MAX_TRACKED_CLIENT_IDS);
      }
      props.setProperty(PROCESSED_IDS_PROP_KEY, JSON.stringify(existing));
    }
  } catch (eProp) {}
}

function batchProcessTransactions(data) {
  var sheet = getTargetSheet();
  if (!sheet) return { success: false, error: "Ledger sheet not found." };

  var items = Array.isArray(data)
    ? data
    : (data && Array.isArray(data.transactions) ? data.transactions : (data && Array.isArray(data.items) ? data.items : (data && typeof data === "object" ? [data] : [])));

  var trackedIds = getTrackedClientIdSet();
  var newlyProcessedIds = [];
  var duplicateSkippedCount = 0;
  var processedCount = 0;
  var errors = [];
  var pendingAdds = [];
  var pendingAddIds = [];
  var tz = getSheetTimezone(sheet);
  var startRow = CONFIG.START_ROW;
  var maxCol = CONFIG.MAX_COL;

  function flushPendingAdds() {
    if (pendingAdds.length === 0) return;

    var skipCol = getSkipColumnIndex(sheet);
    var nextRow = findNextAvailableRow(sheet);
    var lastPopRow = nextRow - 1;
    var count = lastPopRow >= startRow ? (lastPopRow - startRow + 1) : 0;
    var allRows = count > 0 ? sheet.getRange(startRow, 1, count, maxCol).getValues() : [];
    var colMValues = count > 0 ? sheet.getRange(startRow, skipCol, count, 1).getValues() : [];

    var earliestDirty = allRows.length;
    for (var r = 0; r < pendingAdds.length; r++) {
      var n = pendingAdds[r];
      var rowArr = [n.dateVal, n.descVal, n.catVal, n.fromVal, n.toVal, n.amountVal];
      var insertIdx = findChronologicalInsertIndex(allRows, normalizeDateOnly(n.dateVal, tz), tz);
      allRows.splice(insertIdx, 0, rowArr);
      colMValues.splice(insertIdx, 0, [n.skipVal ? true : ""]);
      if (insertIdx < earliestDirty) earliestDirty = insertIdx;
    }

    ensureSheetCapacity(sheet, startRow + allRows.length - 1);
    var writeStart = startRow + earliestDirty;
    var dirtyRows = allRows.slice(earliestDirty);
    var dirtyM = colMValues.slice(earliestDirty);
    sheet.getRange(writeStart, 1, dirtyRows.length, maxCol).setValues(dirtyRows);
    formatTransactionBlock(sheet, writeStart, dirtyRows.length);
    try {
      sheet.getRange(writeStart, skipCol, dirtyM.length, 1).setValues(dirtyM);
    } catch (eBatchM) {}
    for (var mr = 0; mr < dirtyM.length; mr++) {
      if (parseBooleanSkip(dirtyM[mr][0])) {
        setCellSkipState(sheet.getRange(writeStart + mr, skipCol), true);
      }
    }
    clearTransactionBorders(sheet, startRow + allRows.length);
    for (var p = 0; p < pendingAddIds.length; p++) {
      newlyProcessedIds.push(pendingAddIds[p]);
    }
    pendingAdds = [];
    pendingAddIds = [];
  }

  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (!it || typeof it !== "object") continue;

    var clientId = it.clientId ? String(it.clientId).trim() : (it.id ? String(it.id).trim() : "");
    if (clientId && (trackedIds[clientId] || isDuplicateClientId(clientId, trackedIds))) {
      duplicateSkippedCount++;
      continue;
    }

    var action = it.action ? String(it.action).trim().toLowerCase() : "add";

    if (action === "undo" || action === "delete") {
      flushPendingAdds();
      var delRes = deleteLastMatchingTransaction(it);
      if (delRes && delRes.success) {
        processedCount++;
        if (clientId) {
          trackedIds[clientId] = true;
          newlyProcessedIds.push(clientId);
        }
      } else {
        errors.push({ index: i, action: action, error: (delRes && delRes.error) || "Undo failed" });
      }
    } else if (action === "edit" || action === "update") {
      flushPendingAdds();
      var editRes = editTransaction(it);
      if (editRes && editRes.success) {
        processedCount++;
        if (clientId) {
          trackedIds[clientId] = true;
          newlyProcessedIds.push(clientId);
        }
      } else {
        errors.push({ index: i, action: action, error: (editRes && editRes.error) || "Edit failed" });
      }
    } else {
      pendingAdds.push(normalizeIncomingTx(it));
      if (clientId) {
        trackedIds[clientId] = true;
        pendingAddIds.push(clientId);
      }
      processedCount++;
    }
  }

  flushPendingAdds();
  recordProcessedClientIds(newlyProcessedIds);
  SpreadsheetApp.flush();

  var result = {
    success: errors.length === 0 || processedCount > 0 || duplicateSkippedCount > 0,
    sheetName: sheet.getName(),
    processedCount: processedCount,
    duplicateSkippedCount: duplicateSkippedCount,
    message: "Processed " + processedCount + " transactions in batch.",
    recentTransactions: getRecentTransactionsFromSheet(sheet, CONFIG.RECENT_LIMIT),
    balances: getAccountBalances(sheet)
  };
  if (errors.length > 0) result.errors = errors;
  return result;
}

// =========================================================================
// HTTP Web App Entrypoints (GET & POST)
// =========================================================================

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action).toLowerCase() : "";
    if (action === "balances" || action === "getbalances") {
      return createJsonResponse(getAccountBalances(getTargetSheet()));
    }
    if (action === "recent" || action === "getrecent") {
      var targetSheet = getTargetSheet();
      if (!targetSheet) return createJsonResponse({ success: false, error: "Ledger sheet not found." });
      return createJsonResponse({
        success: true,
        sheetName: targetSheet.getName(),
        recentTransactions: getRecentTransactionsFromSheet(targetSheet, CONFIG.RECENT_LIMIT)
      });
    }
    if (action === "all" || action === "alltransactions") {
      var all = getAllTransactionsFromAllBudgetSheets();
      return createJsonResponse({
        success: true,
        transactions: all,
        totalCount: all.length
      });
    }
    return createJsonResponse(getFormOptions());
  } catch (err) {
    return createJsonResponse({ success: false, error: err.toString() });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var data = null;
    if (e && e.postData && e.postData.contents) {
      try {
        data = JSON.parse(e.postData.contents);
      } catch (jsonErr) {
        if (e.parameter && Object.keys(e.parameter).length > 0) {
          data = e.parameter;
        } else {
          return createJsonResponse({ success: false, error: "Invalid JSON payload." });
        }
      }
    } else if (e && e.parameter && Object.keys(e.parameter).length > 0) {
      data = e.parameter;
    }

    if (!data) throw new Error("No data received in request.");

    lock.waitLock(15000);
    var action = data.action ? String(data.action).trim().toLowerCase() : "";

    if (action === "batch" || Array.isArray(data.transactions) || Array.isArray(data.items)) {
      return createJsonResponse(batchProcessTransactions(data));
    }
    var clientId = data.clientId ? String(data.clientId).trim() : "";
    if (clientId && isDuplicateClientId(clientId)) {
      var dupSheet = getTargetSheet();
      return createJsonResponse({
        success: true,
        duplicateSkipped: true,
        sheetName: dupSheet ? dupSheet.getName() : null,
        message: "Duplicate request skipped.",
        recentTransactions: dupSheet ? getRecentTransactionsFromSheet(dupSheet, CONFIG.RECENT_LIMIT) : null,
        balances: dupSheet ? getAccountBalances(dupSheet) : null
      });
    }

    var resObj;
    if (action === "undo" || action === "delete") {
      resObj = deleteLastMatchingTransaction(data);
    } else if (action === "edit" || action === "update") {
      resObj = editTransaction(data);
    } else {
      resObj = appendTransaction(data);
    }
    if (clientId && resObj && resObj.success) {
      recordProcessedClientIds([clientId]);
    }
    return createJsonResponse(resObj);
  } catch (err) {
    return createJsonResponse({ success: false, error: err.toString() });
  } finally {
    try { lock.releaseLock(); } catch (eLock) {}
  }
}

/** Manual debug helper for verifying CategoryToFrom table parsing in Apps Script editor. */
function testCategoryOptions() {
  var options = getOptionsFromCategoryTab(getCategorySheet());
  Logger.log("=== Options Loaded from CategoryToFrom ===");
  Logger.log("Categories (" + options.category.length + "): " + JSON.stringify(options.category));
  Logger.log("From Accounts (" + options.from.length + "): " + JSON.stringify(options.from));
  Logger.log("To Accounts (" + options.to.length + "): " + JSON.stringify(options.to));
}
