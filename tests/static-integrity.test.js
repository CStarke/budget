const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { WEB_APP_ROOT, readRepoFile } = require("./helpers/mocks");

describe("Static & Build Integrity", () => {
  it("parses all JavaScript and Apps Script files cleanly", () => {
    for (const rel of ["app.js", "sw.js", "bump.js", "google-apps-script/Code.gs"]) {
      assert.doesNotThrow(() => new vm.Script(readRepoFile(rel), { filename: rel }));
    }
  });

  it("keeps VERSION synchronized across app.js, sw.js, and index.html", () => {
    const versionNum = readRepoFile("VERSION").trim();
    assert.match(versionNum, /^[1-9]\d*$/);
    const tag = `v${versionNum}`;

    const appJs = readRepoFile("app.js");
    const swJs = readRepoFile("sw.js");
    const html = readRepoFile("index.html");

    assert.ok(appJs.includes(`const APP_VERSION = "${tag}";`), "app.js APP_VERSION mismatch");
    assert.ok(swJs.includes(`const CACHE_NAME = "budget-app-${tag}";`), "sw.js CACHE_NAME mismatch");
    assert.ok(swJs.includes(`./style.css?v=${tag}`), "sw.js style.css cache entry mismatch");
    assert.ok(swJs.includes(`./app.js?v=${tag}`), "sw.js app.js cache entry mismatch");
    assert.ok(swJs.includes(`(${tag})`), "sw.js header version mismatch");
    assert.ok(html.includes(`style.css?v=${tag}`), "index.html stylesheet version mismatch");
    assert.ok(html.includes(`app.js?v=${tag}`), "index.html script version mismatch");
    assert.ok(html.includes(`>${tag}</span>`), "index.html settingsVersion badge mismatch");
  });

  it("verifies every $() element ID in app.js exists in index.html", () => {
    const html = readRepoFile("index.html");
    const appJs = readRepoFile("app.js");
    const htmlIds = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]));
    const jsIds = [...appJs.matchAll(/\$\(["']([^"']+)["']\)/g)].map((m) => m[1]);
    const missing = jsIds.filter((id) => !htmlIds.has(id));
    assert.deepEqual(missing, [], `Missing DOM IDs in index.html: ${missing.join(", ")}`);
  });

  it("verifies CSS classes in index.html exist in style.css and shell assets exist on disk", () => {
    const html = readRepoFile("index.html");
    const css = readRepoFile("style.css");
    const swJs = readRepoFile("sw.js");
    const manifest = JSON.parse(readRepoFile("manifest.json"));

    const cssClasses = new Set([...css.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)].map((m) => m[1]));
    const htmlClasses = [...new Set(
      [...html.matchAll(/\bclass=["']([^"']+)["']/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean)
    )];
    const missingClasses = htmlClasses.filter((cls) => cls !== "entry-form" && !cssClasses.has(cls));
    assert.deepEqual(missingClasses, [], `Missing CSS classes: ${missingClasses.join(", ")}`);

    const shellMatch = swJs.match(/const APP_SHELL = \[([\s\S]*?)\];/);
    assert.ok(shellMatch, "APP_SHELL array missing in sw.js");
    const shellEntries = [...shellMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    for (const entry of shellEntries) {
      if (entry === "./") continue;
      const cleanRel = entry.replace(/^\.\//, "").split("?")[0];
      assert.ok(fs.existsSync(path.join(WEB_APP_ROOT, cleanRel)), `Missing APP_SHELL file: ${cleanRel}`);
    }
    for (const icon of manifest.icons || []) {
      assert.ok(fs.existsSync(path.join(WEB_APP_ROOT, icon.src)), `Missing manifest icon: ${icon.src}`);
    }
  });
});
