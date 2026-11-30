/**
 * Version Bump Utility
 * Usage:
 *   node bump          (auto-increments, e.g. 102 -> 103)
 *   node bump 105      (sets explicit version, e.g. 105)
 */

const fs = require("fs");
const path = require("path");

const rootDir = __dirname;
const versionFile = path.join(rootDir, "VERSION");
const appJsFile = path.join(rootDir, "app.js");
const swJsFile = path.join(rootDir, "sw.js");
const indexHtmlFile = path.join(rootDir, "index.html");

let currentVersionNum = 100;
if (fs.existsSync(versionFile)) {
  const raw = fs.readFileSync(versionFile, "utf8").trim();
  const parsed = parseInt(raw, 10);
  if (!isNaN(parsed)) currentVersionNum = parsed;
}

let nextVersionNum;
const arg = process.argv[2];
if (arg) {
  const parsedArg = parseInt(arg.replace(/^v/i, ""), 10);
  if (isNaN(parsedArg)) {
    console.error("Invalid version argument. Provide an integer like 103 or v103.");
    process.exit(1);
  }
  nextVersionNum = parsedArg;
} else {
  nextVersionNum = currentVersionNum + 1;
}

const versionTag = "v" + nextVersionNum;

// 1. Write VERSION file if changed
if (nextVersionNum !== currentVersionNum || !fs.existsSync(versionFile)) {
  try {
    fs.writeFileSync(versionFile, String(nextVersionNum) + "\n");
  } catch (e) {
    // In restricted environments where VERSION is read-only, continue to update assets
  }
}

// 2. Update app.js
if (fs.existsSync(appJsFile)) {
  let app = fs.readFileSync(appJsFile, "utf8");
  app = app.replace(/const APP_VERSION = ".*?";/, `const APP_VERSION = "${versionTag}";`);
  fs.writeFileSync(appJsFile, app);
}

// 3. Update sw.js
if (fs.existsSync(swJsFile)) {
  let sw = fs.readFileSync(swJsFile, "utf8");
  sw = sw.replace(/const CACHE_NAME = ".*?";/, `const CACHE_NAME = "budget-app-${versionTag}";`);
  sw = sw.replace(/(\.\/style\.css\?v=)[^"'\s]+/, `$1${versionTag}`);
  sw = sw.replace(/(\.\/app\.js\?v=)[^"'\s]+/, `$1${versionTag}`);
  sw = sw.replace(/Service Worker for "Budget" PWA \(v\d+\)/, `Service Worker for "Budget" PWA (${versionTag})`);
  fs.writeFileSync(swJsFile, sw);
}

// 4. Update index.html
if (fs.existsSync(indexHtmlFile)) {
  let html = fs.readFileSync(indexHtmlFile, "utf8");
  html = html.replace(/(style\.css\?v=)[^"'\s]+/, `$1${versionTag}`);
  html = html.replace(/(app\.js\?v=)[^"'\s]+/, `$1${versionTag}`);
  fs.writeFileSync(indexHtmlFile, html);
}

console.log(`Successfully bumped to version ${versionTag} (${nextVersionNum})`);
