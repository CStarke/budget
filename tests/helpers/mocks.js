const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const WEB_APP_ROOT = path.resolve(__dirname, "..", "..");

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(WEB_APP_ROOT, relPath), "utf8");
}

/** Creates an isolated Google Apps Script runtime with mock Sheets, Cache, Lock, Properties, and REST services. */
function loadGasHarness(initialRows = [], opts = {}) {
  const colCount = opts.colCount || 13;
  const grid = initialRows.map((row) => {
    const copy = [...row];
    while (copy.length < colCount) copy.push("");
    return copy;
  });
  while (grid.length < (opts.minRows || 12)) {
    grid.push(new Array(colCount).fill(""));
  }

  const categoryGrid = opts.categoryRows === null
    ? null
    : (opts.categoryRows || [
        ["Category", "From", "To"],
        ["Food", "Checking", "Spending"],
        ["Transfer", "Savings", "Savings"],
        ["Total Spent", "Credit Card", "Restaurant"]
      ]).map((r) => [...r]);

  const cacheStore = { ...(opts.initialCache || {}) };
  const propStore = { ...(opts.initialProps || {}) };
  const flushCalls = [];
  let uuidSeq = 0;
  const skipColIndex = opts.skipCol || 13;

  function makeSheet(backingGrid, sheetName) {
    return {
      getName: () => sheetName,
      getLastRow() {
        for (let r = backingGrid.length - 1; r >= 0; r--) {
          if (backingGrid[r].some((v) => v !== "" && v !== null && v !== undefined)) {
            return r + 1;
          }
        }
        return 1;
      },
      getLastColumn: () => backingGrid[0]?.length || colCount,
      getMaxRows: () => backingGrid.length,
      insertRowsAfter(_pos, count) {
        for (let i = 0; i < count; i++) backingGrid.push(new Array(colCount).fill(""));
      },
      getRange(row1, col1, numRows = 1, numCols = 1) {
        return {
          getValues() {
            const out = [];
            for (let r = 0; r < numRows; r++) {
              const row = backingGrid[row1 - 1 + r] || [];
              const slice = [];
              for (let c = 0; c < numCols; c++) slice.push(row[col1 - 1 + c] ?? "");
              out.push(slice);
            }
            return out;
          },
          setValues(vals) {
            if (opts.strictCheckboxSetValues && col1 === skipColIndex && numCols === 1) {
              throw new Error("Typed column checkbox validation error");
            }
            for (let r = 0; r < numRows; r++) {
              while (backingGrid.length < row1 + r) backingGrid.push(new Array(colCount).fill(""));
              for (let c = 0; c < numCols; c++) {
                backingGrid[row1 - 1 + r][col1 - 1 + c] = vals[r][c];
              }
            }
          },
          clearContent() {
            for (let r = 0; r < numRows; r++) {
              const row = backingGrid[row1 - 1 + r];
              if (!row) continue;
              for (let c = 0; c < numCols; c++) row[col1 - 1 + c] = "";
            }
          },
          uncheck() {
            for (let r = 0; r < numRows; r++) {
              const row = backingGrid[row1 - 1 + r];
              if (!row) continue;
              for (let c = 0; c < numCols; c++) row[col1 - 1 + c] = false;
            }
          },
          check() {
            for (let r = 0; r < numRows; r++) {
              while (backingGrid.length < row1 + r) backingGrid.push(new Array(colCount).fill(""));
              for (let c = 0; c < numCols; c++) backingGrid[row1 - 1 + r][col1 - 1 + c] = true;
            }
          },
          isChecked: () => backingGrid[row1 - 1]?.[col1 - 1] === true,
          setValue(v) {
            while (backingGrid.length < row1) backingGrid.push(new Array(colCount).fill(""));
            backingGrid[row1 - 1][col1 - 1] = v;
          },
          setNumberFormat() {},
          setBorder() {}
        };
      }
    };
  }

  const ledgerSheet = opts.noLedgerSheet ? null : makeSheet(grid, opts.sheetName || "Transactions");
  const categorySheet = categoryGrid ? makeSheet(categoryGrid, "Category") : null;
  const allSheets = [ledgerSheet, categorySheet].filter(Boolean);

  const context = {
    console,
    Logger: { log() {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getId: () => "mock_ss_id",
        getSheetByName: (name) => allSheets.find((s) => s.getName() === name) || null,
        getSheets: () => allSheets,
        getSpreadsheetTimeZone: () => "America/New_York"
      }),
      flush: () => flushCalls.push(Date.now())
    },
    Session: { getScriptTimeZone: () => "America/New_York" },
    ScriptApp: { getScriptId: () => opts.scriptId || "mock_script_id_0123456789abcdefghij" },
    Utilities: {
      getUuid: () => `uuid-${++uuidSeq}`,
      formatDate(dt) {
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, "0");
        const d = String(dt.getDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
      }
    },
    LockService: {
      getScriptLock: () => ({
        waitLock() {
          if (opts.throwOnWaitLock) throw new Error("Lock timeout");
        },
        tryLock() {
          return !opts.throwOnWaitLock;
        },
        releaseLock() {}
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (Object.prototype.hasOwnProperty.call(cacheStore, k) ? cacheStore[k] : null),
        putAll: (pairs) => Object.assign(cacheStore, pairs)
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(propStore, k) ? propStore[k] : null),
        setProperty: (k, v) => { propStore[k] = String(v); }
      })
    },
    ContentService: {
      MimeType: { JSON: "JSON" },
      createTextOutput: (txt) => ({ setMimeType: () => txt })
    }
  };

  if (opts.tablesMetadata) {
    context.Sheets = { Spreadsheets: { get: () => opts.tablesMetadata } };
  }
  if (opts.restTablesMetadata) {
    context.ScriptApp.getOAuthToken = () => "mock_token";
    context.UrlFetchApp = {
      fetch: () => ({
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify(opts.restTablesMetadata)
      })
    };
  }

  vm.runInNewContext(readRepoFile("google-apps-script/Code.gs"), context);
  return { ctx: context, grid, categoryGrid, cacheStore, propStore, flushCalls };
}

/** Creates an isolated Service Worker runtime with mock CacheStorage and fetch. */
function loadSwHarness(options = {}) {
  const stores = new Map();
  if (options.initialCaches) {
    for (const [cacheName, entries] of Object.entries(options.initialCaches)) {
      stores.set(cacheName, new Map(Object.entries(entries)));
    }
  }

  const cacheOps = {
    stores,
    keys: async () => [...stores.keys()],
    delete: async (k) => stores.delete(k),
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const bucket = stores.get(name);
      return {
        match: async (req, matchOpts) => {
          const key = typeof req === "string" ? req : req.url;
          if (bucket.has(key)) return bucket.get(key);
          if (matchOpts?.ignoreSearch) {
            const base = key.split("?")[0];
            for (const [k, v] of bucket.entries()) {
              if (k.split("?")[0] === base) return v;
            }
          }
          return undefined;
        },
        put: async (req, res) => { bucket.set(typeof req === "string" ? req : req.url, res); },
        addAll: async (list) => {
          for (const item of list) bucket.set(item, { status: 200, url: item, clone() { return this; } });
        }
      };
    },
    match: async (req, matchOpts) => {
      const key = typeof req === "string" ? req : req.url;
      for (const bucket of stores.values()) {
        if (bucket.has(key)) return bucket.get(key);
        if (matchOpts?.ignoreSearch) {
          const base = key.split("?")[0];
          for (const [k, v] of bucket.entries()) {
            if (k.split("?")[0] === base) return v;
          }
        }
      }
      return undefined;
    }
  };

  const listeners = {};
  const fetchCalls = [];
  let skipWaitingCalled = false;
  let claimCalled = false;

  const swCtx = {
    URL,
    Response: function MockResponse(body, init = {}) {
      return { body: String(body), status: init.status || 200, headers: init.headers || {}, clone() { return this; } };
    },
    caches: cacheOps,
    console,
    self: {
      location: { origin: "https://example.github.io" },
      skipWaiting() { skipWaitingCalled = true; },
      clients: { async claim() { claimCalled = true; } },
      addEventListener(type, fn) { listeners[type] = fn; }
    },
    fetch: async (req, init) => {
      fetchCalls.push({ req, init });
      if (options.fetchHandler) return options.fetchHandler(req, init);
      return { status: 200, ok: true, clone() { return this; } };
    }
  };
  swCtx.Response.error = () => ({ status: 0, type: "error" });

  vm.runInNewContext(readRepoFile("sw.js"), swCtx);
  return {
    listeners,
    stores,
    fetchCalls,
    wasSkipWaitingCalled: () => skipWaitingCalled,
    wasClaimCalled: () => claimCalled
  };
}

/** Creates an isolated browser/DOM runtime for testing app.js UI, storage, and lifecycle sync. */
function loadAppHarness(options = {}) {
  function makeElement(tagOrId) {
    const listeners = {};
    const classes = new Set();
    const children = [];
    const attrs = {};
    const el = {
      tagName: String(tagOrId || "div").toUpperCase(),
      id: tagOrId || "",
      value: "",
      textContent: "",
      checked: false,
      scrollTop: 0,
      clientHeight: 500,
      scrollHeight: 500,
      style: { setProperty() {} },
      dataset: {},
      className: "",
      parentNode: null,
      listeners,
      children,
      _innerHTML: "",
      get innerHTML() { return this._innerHTML; },
      set innerHTML(val) {
        this._innerHTML = String(val);
        if (val === "") children.length = 0;
      },
      classList: {
        add(...cs) { cs.forEach((c) => classes.add(c)); },
        remove(...cs) { cs.forEach((c) => classes.delete(c)); },
        toggle(c, force) {
          if (force === undefined) return classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true);
          if (force) classes.add(c);
          else classes.delete(c);
          return Boolean(force);
        },
        contains(c) { return classes.has(c) || String(el.className).split(/\s+/).includes(c); }
      },
      addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      removeEventListener(ev, fn) {
        if (!listeners[ev]) return;
        listeners[ev] = listeners[ev].filter((f) => f !== fn);
      },
      dispatch(ev, evtObj = {}) {
        const list = [...(listeners[ev] || [])];
        const event = { target: el, preventDefault() {}, stopPropagation() {}, ...evtObj };
        list.forEach((fn) => fn(event));
      },
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
      setSelectionRange() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 120, height: 44 }),
      appendChild(node) {
        if (node && node._isFragment) node.children.forEach((c) => { c.parentNode = el; children.push(c); });
        else if (node) { node.parentNode = el; children.push(node); }
        return node;
      },
      append(...nodes) { nodes.forEach((n) => el.appendChild(n)); },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const clsMatch = sel.match(/^\.([a-zA-Z0-9_-]+)/);
        const cls = clsMatch ? clsMatch[1] : null;
        const choiceVal = sel.match(/\[data-choice="([^"]+)"\]/)?.[1];
        const themeVal = sel.match(/\[data-theme-id="([^"]+)"\]/)?.[1];
        const found = [];
        const walk = (node) => {
          for (const child of node.children || []) {
            if (cls && (child.classList.contains(cls) || String(child.className).split(/\s+/).includes(cls))) {
              if ((!choiceVal || child.dataset?.choice === choiceVal) && (!themeVal || child.dataset?.themeId === themeVal)) {
                found.push(child);
              }
            }
            walk(child);
          }
        };
        walk(el);
        return found;
      },
      closest(sel) {
        let cur = el;
        const cls = sel.startsWith(".") ? sel.slice(1) : null;
        const id = sel.startsWith("#") ? sel.slice(1) : null;
        while (cur) {
          if (cls && (cur.classList?.contains(cls) || String(cur.className).split(/\s+/).includes(cls))) return cur;
          if (id && cur.id === id) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      focus() { mockDoc.activeElement = el; },
      blur() { if (mockDoc.activeElement === el) mockDoc.activeElement = null; },
      click() { el.dispatch("click"); },
      remove() {}
    };
    return el;
  }

  const elCache = new Map();
  const docListeners = {};
  const winListeners = {};
  const selectorCache = new Map();
  const mockBody = makeElement("body");
  const mockDoc = {
    readyState: "complete",
    hidden: false,
    activeElement: null,
    documentElement: {
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; }
    },
    body: mockBody,
    getElementById(id) {
      if (!elCache.has(id)) elCache.set(id, makeElement(id));
      return elCache.get(id);
    },
    querySelector(sel) {
      if (!selectorCache.has(sel)) selectorCache.set(sel, makeElement(sel));
      return selectorCache.get(sel);
    },
    createElement: (tag) => makeElement(tag),
    createDocumentFragment: () => ({
      _isFragment: true,
      children: [],
      appendChild(n) { this.children.push(n); return n; },
      append(...ns) { this.children.push(...ns); }
    }),
    addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); },
    execCommand: () => true
  };

  if (Array.isArray(options.themeSwatches)) {
    const palette = mockDoc.getElementById("themePalette");
    options.themeSwatches.forEach(({ id, name }) => {
      const swatch = makeElement("button");
      swatch.className = "theme-swatch";
      swatch.dataset = { themeId: id, themeName: name };
      palette.appendChild(swatch);
    });
  }

  const mockStore = { ...(options.initialStore || {}) };
  const fetchCalls = [];
  const beaconCalls = [];
  const replacedUrls = [];
  const deletedCaches = [];
  const unregisteredSWs = [];
  let nowMs = options.initialNowMs || 100000;

  const nav = {
    onLine: options.onLine !== undefined ? options.onLine : true,
    vibrate() {}
  };
  if (options.enableSendBeacon !== false) {
    nav.sendBeacon = (url, data) => {
      beaconCalls.push({ url, data });
      return options.sendBeaconReturn !== undefined ? options.sendBeaconReturn : true;
    };
  }
  if (options.clipboard) {
    nav.clipboard = options.clipboard;
  }
  if (options.mockServiceWorker) {
    nav.serviceWorker = {
      register: async () => ({ update() {} }),
      getRegistrations: async () => [{ unregister: async () => { unregisteredSWs.push(true); return true; } }]
    };
  }

  const winObj = {
    location: {
      pathname: "/budget/",
      search: "",
      replace(url) { replacedUrls.push(url); }
    },
    document: mockDoc,
    addEventListener(ev, fn) { (winListeners[ev] = winListeners[ev] || []).push(fn); },
    removeEventListener(ev, fn) {
      if (!winListeners[ev]) return;
      winListeners[ev] = winListeners[ev].filter((f) => f !== fn);
    }
  };
  if (options.mockWindowCaches) {
    winObj.caches = {
      keys: async () => [...options.mockWindowCaches],
      delete: async (k) => { deletedCaches.push(k); return true; }
    };
  }

  const ctx = {
    URL,
    Blob: function MockBlob(parts, opts) { return { parts, type: opts?.type || "" }; },
    window: winObj,
    document: mockDoc,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(mockStore, k) ? mockStore[k] : null),
      setItem: (k, v) => { mockStore[k] = String(v); },
      removeItem: (k) => { delete mockStore[k]; }
    },
    navigator: nav,
    caches: winObj.caches,
    fetch: async (url, opts) => {
      fetchCalls.push({ url, opts });
      if (options.fetchHandler) return options.fetchHandler(url, opts, fetchCalls);
      if (opts && opts.method === "POST") {
        return {
          ok: true,
          async json() {
            return { success: true, processedCount: 1, duplicateSkippedCount: 0, recentTransactions: [] };
          }
        };
      }
      return {
        ok: true,
        async json() {
          return { success: true, sheetName: "Transactions", options: { category: ["Food"], from: ["Checking"], to: ["Spending"] }, recentTransactions: [] };
        }
      };
    },
    requestAnimationFrame: (fn) => fn(),
    cancelAnimationFrame() {},
    IntersectionObserver: function MockIO() { return { observe() {}, disconnect() {} }; },
    setTimeout: (fn, ms) => (options.runTimeoutsImmediately && ms <= 200 ? (fn(), 1) : 1),
    clearTimeout() {},
    performance: { now: () => nowMs },
    console
  };

  vm.runInNewContext(readRepoFile("app.js"), ctx);

  return {
    mockDoc,
    mockStore,
    nav,
    fetchCalls,
    beaconCalls,
    replacedUrls,
    deletedCaches,
    unregisteredSWs,
    advanceNow: (ms) => { nowMs += ms; },
    el: (id) => mockDoc.getElementById(id),
    click: (id) => mockDoc.getElementById(id).dispatch("click"),
    setAmount: (digits) => {
      const amt = mockDoc.getElementById("amountInput");
      amt.value = String(digits);
      amt.dispatch("input");
    },
    setDesc: (text) => {
      const desc = mockDoc.getElementById("descInput");
      desc.value = text;
      desc.dispatch("input");
    },
    dispatchWindow: (ev, obj = {}) => (winListeners[ev] || []).forEach((fn) => fn(obj)),
    dispatchDocument: (ev, obj = {}) => (docListeners[ev] || []).forEach((fn) => fn(obj)),
    flush: () => new Promise((r) => setTimeout(r, 20))
  };
}

module.exports = {
  WEB_APP_ROOT,
  readRepoFile,
  loadGasHarness,
  loadSwHarness,
  loadAppHarness
};
