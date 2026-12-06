const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { WEB_APP_ROOT, readRepoFile } = require("./helpers/mocks");

describe("Static, Manifest, Deploy & Version Bump Integrity", () => {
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

  it("verifies all HTML CSS classes exist in style.css and APP_SHELL files exist on disk", () => {
    const html = readRepoFile("index.html");
    const css = readRepoFile("style.css");
    const swJs = readRepoFile("sw.js");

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
  });

  it("verifies manifest.json PWA metadata and icons exist on disk", () => {
    const manifest = JSON.parse(readRepoFile("manifest.json"));
    assert.equal(manifest.display, "standalone");
    assert.ok(manifest.name && manifest.short_name);
    assert.ok(manifest.start_url && manifest.scope);
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);
    for (const purpose of ["any", "maskable"]) {
      for (const sizes of ["192x192", "512x512"]) {
        assert.ok(
          manifest.icons.some((icon) => icon.type === "image/png" && icon.sizes === sizes && icon.purpose === purpose),
          `Missing PNG manifest icon (${sizes}, purpose=${purpose})`
        );
      }
    }
    for (const icon of manifest.icons) {
      assert.ok(fs.existsSync(path.join(WEB_APP_ROOT, icon.src)), `Missing manifest icon: ${icon.src}`);
    }
  });

  it("verifies deploy.yml runs bump.js, executes tests once, and excludes bump.js and tests from _site", () => {
    const workflow = readRepoFile(".github/workflows/deploy.yml");
    assert.ok(workflow.includes("node bump.js"));
    const testRuns = workflow.match(/node --test/g) || [];
    assert.equal(testRuns.length, 1);
    assert.ok(workflow.includes("--exclude='./bump.js'"));
    assert.ok(workflow.includes("--exclude='./tests'"));
  });

  it("verifies bump.js auto-increments, accepts explicit vN tags, and rejects invalid arguments", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-bump-"));
    try {
      for (const f of ["bump.js", "VERSION", "app.js", "sw.js", "index.html"]) {
        fs.copyFileSync(path.join(WEB_APP_ROOT, f), path.join(tmpDir, f));
      }
      const startVer = parseInt(fs.readFileSync(path.join(tmpDir, "VERSION"), "utf8").trim(), 10);

      // Auto-increment
      execFileSync(process.execPath, [path.join(tmpDir, "bump.js")], { stdio: "pipe" });
      assert.equal(fs.readFileSync(path.join(tmpDir, "VERSION"), "utf8").trim(), String(startVer + 1));
      assert.ok(fs.readFileSync(path.join(tmpDir, "app.js"), "utf8").includes(`const APP_VERSION = "v${startVer + 1}";`));
      assert.ok(fs.readFileSync(path.join(tmpDir, "sw.js"), "utf8").includes(`const CACHE_NAME = "budget-app-v${startVer + 1}";`));
      assert.ok(fs.readFileSync(path.join(tmpDir, "index.html"), "utf8").includes(`>v${startVer + 1}</span>`));

      // Explicit vN argument
      execFileSync(process.execPath, [path.join(tmpDir, "bump.js"), "v250"], { stdio: "pipe" });
      assert.equal(fs.readFileSync(path.join(tmpDir, "VERSION"), "utf8").trim(), "250");
      assert.ok(fs.readFileSync(path.join(tmpDir, "index.html"), "utf8").includes("app.js?v=v250"));

      // Rejects invalid version argument
      assert.throws(() => execFileSync(process.execPath, [path.join(tmpDir, "bump.js"), "0"], { stdio: "pipe" }));
      assert.throws(() => execFileSync(process.execPath, [path.join(tmpDir, "bump.js"), "abc"], { stdio: "pipe" }));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
