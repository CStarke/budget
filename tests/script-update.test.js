const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadGasHarness, loadAppHarness, readRepoFile } = require("./helpers/mocks");

const HEADER_ROW = ["Date", "Description", "Category", "From", "To", "Amount", "Checking", "Savings", "Total Net Worth", "", "", "", "X"];
const SCRIPT_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc";
const FAKE_CODE_GS = "var BACKEND_VERSION = 2;\nfunction doGet() {}\n";

function readConst(file, name) {
  const m = readRepoFile(file).match(new RegExp(`(?:var|const) ${name} = (\\d+);`));
  assert.ok(m, `${name} not found in ${file}`);
  return Number(m[1]);
}

/** App harness whose backend reports `backend.version` (omit for a pre-versioning script). */
function appWithBackend(backend, extra = {}) {
  const calls = { codeGs: 0 };
  const reply = () => {
    const base = { success: true, sheetName: "Transactions", options: { category: ["Food"], from: ["Checking"], to: ["Spending"] }, recentTransactions: [] };
    if (backend.version) Object.assign(base, { backendVersion: backend.version, scriptId: backend.scriptId });
    return base;
  };
  const app = loadAppHarness({
    initialStore: { budget_script_url: "https://script.google.com/macros/s/fake/exec", ...(extra.initialStore || {}) },
    clipboard: extra.clipboard,
    onLine: extra.onLine,
    fetchHandler: async (url) => {
      if (String(url).includes("google-apps-script/Code.gs")) {
        calls.codeGs++;
        return { ok: true, async text() { return FAKE_CODE_GS; } };
      }
      return { ok: true, async json() { return reply(); } };
    }
  });
  return { app, calls };
}

const bannerShown = (app) => !app.el("scriptUpdateBanner").classList.contains("is-hidden");

describe("Backend version reporting (Code.gs)", () => {
  it("adds backendVersion and scriptId to every reply, including errors", () => {
    const { ctx } = loadGasHarness([HEADER_ROW], { scriptId: SCRIPT_ID });
    const replies = [
      JSON.parse(ctx.doGet({ parameter: {} })),
      JSON.parse(ctx.doGet({ parameter: { action: "balances" } })),
      JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ action: "batch", transactions: [] }) } })),
      JSON.parse(ctx.doPost({ postData: { contents: "{bad" } }))
    ];
    for (const r of replies) {
      assert.equal(r.backendVersion, readConst("google-apps-script/Code.gs", "BACKEND_VERSION"));
      assert.equal(r.scriptId, SCRIPT_ID);
    }
  });

  it("never lets the app require a newer script than Code.gs provides", () => {
    const required = readConst("app.js", "MIN_BACKEND_VERSION");
    const provided = readConst("google-apps-script/Code.gs", "BACKEND_VERSION");
    assert.ok(required <= provided, `app.js needs backend v${required} but Code.gs is v${provided}`);
  });

  it("publishes Code.gs with the site so the app can offer it for copying", () => {
    const workflow = readRepoFile(".github/workflows/deploy.yml");
    assert.ok(!workflow.includes("--exclude='./google-apps-script'"));
  });
});

describe("Script update banner & guide (app.js)", () => {
  it("shows the banner when the script predates versioning, and remembers it offline", async () => {
    const { app } = appWithBackend({});
    assert.equal(bannerShown(app), false, "unknown until the script answers");
    await app.flush();
    assert.equal(bannerShown(app), true);
    assert.equal(app.mockStore.budget_backend_version, "1");

    const offline = loadAppHarness({ onLine: false, initialStore: { budget_script_url: "https://script.google.com/macros/s/fake/exec", budget_backend_version: "1" } });
    assert.equal(bannerShown(offline), true);
  });

  it("hides the banner for an up-to-date script and when no sheet is connected", async () => {
    const { app } = appWithBackend({ version: 2, scriptId: SCRIPT_ID });
    await app.flush();
    assert.equal(bannerShown(app), false);

    const noUrl = loadAppHarness({ initialStore: { budget_backend_version: "1" } });
    assert.equal(bannerShown(noUrl), false);
  });

  it("links straight to the script editor when the script reports its ID, else explains the menu path", async () => {
    const known = appWithBackend({ version: 1, scriptId: SCRIPT_ID }).app;
    await known.flush();
    const link = known.el("linkOpenScript");
    assert.equal(link.href, `https://script.google.com/home/projects/${SCRIPT_ID}/edit`);
    assert.equal(link.classList.contains("is-hidden"), false);

    const legacy = appWithBackend({}).app;
    await legacy.flush();
    assert.equal(legacy.el("linkOpenScript").classList.contains("is-hidden"), true);
    assert.match(legacy.el("openScriptTip").textContent, /Extensions > Apps Script/);
    assert.match(legacy.el("linkViewScript").href, /github\.com\/cstarke\/budget\/blob\/main\/google-apps-script\/Code\.gs/);
  });

  it("preloads the latest Code.gs when the guide opens and copies it on tap", async () => {
    const copied = [];
    const { app, calls } = appWithBackend({}, { clipboard: { writeText: async (t) => { copied.push(t); } } });
    await app.flush();
    app.click("scriptUpdateBanner");
    assert.equal(app.el("scriptUpdateModal").classList.contains("open"), true);
    await app.flush();
    assert.equal(calls.codeGs, 1);

    app.click("btnCopyScript");
    await app.flush();
    assert.deepEqual(copied, [FAKE_CODE_GS]);
    assert.equal(calls.codeGs, 1, "copy uses the preloaded text");
    assert.match(app.el("toastMessage").textContent, /copied/i);
  });

  it("'Check again' closes the guide once the new script answers, and says so if it hasn't changed", async () => {
    const backend = {};
    const { app } = appWithBackend(backend);
    await app.flush();
    app.click("scriptUpdateBanner");

    app.click("btnCheckScriptUpdate");
    await app.flush();
    assert.match(app.el("toastMessage").textContent, /Still the old script/);
    assert.equal(app.el("scriptUpdateModal").classList.contains("open"), true);

    Object.assign(backend, { version: 2, scriptId: SCRIPT_ID });
    app.click("btnCheckScriptUpdate");
    await app.flush();
    assert.match(app.el("toastMessage").textContent, /up to date/);
    assert.equal(app.el("scriptUpdateModal").classList.contains("open"), false);
    assert.equal(bannerShown(app), false);
  });

  it("forgets the old script's version when the Web App URL changes", async () => {
    const { app } = appWithBackend({});
    await app.flush();
    assert.equal(bannerShown(app), true);

    app.el("scriptUrlInput").value = "https://script.google.com/macros/s/other/exec";
    app.click("btnSaveSettings");
    assert.equal(bannerShown(app), false);
    assert.equal(app.mockStore.budget_backend_version, undefined);
  });
});
