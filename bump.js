/**
 * Version Bump Utility
 * Usage:
 *   node bump          (auto-increments VERSION, e.g. 113 -> 114)
 *   node bump 114      (sets explicit version, e.g. 114 or v114)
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
  if (/^[1-9]\d*$/.test(raw)) {
    currentVersionNum = parseInt(raw, 10);
  } else if (raw) {
    console.warn(`Warning: unexpected VERSION contents "${raw}", defaulting to ${currentVersionNum}`);
  }
}

let nextVersionNum;
const arg = process.argv[2];
if (arg !== undefined) {
  const trimmed = String(arg).trim();
  if (!/^v?[1-9]\d*$/i.test(trimmed)) {
    console.error(`Invalid version argument "${arg}". Provide a positive integer like 114 or v114.`);
    process.exit(1);
  }
  nextVersionNum = parseInt(trimmed.replace(/^v/i, ""), 10);
} else {
  nextVersionNum = currentVersionNum + 1;
}

const versionTag = "v" + nextVersionNum;

function replaceVerified(filePath, replacements) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Required file not found: ${filePath}`);
  }
  let content = fs.readFileSync(filePath, "utf8");
  for (const { pattern, replaceWith, label } of replacements) {
    if (!pattern.test(content)) {
      throw new Error(`Pattern for ${label} not found in ${path.basename(filePath)}`);
    }
    // Reset lastIndex when using global regexes after .test()
    pattern.lastIndex = 0;
    content = content.replace(pattern, replaceWith);
  }
  fs.writeFileSync(filePath, content, "utf8");
}

try {
  if (nextVersionNum !== currentVersionNum || !fs.existsSync(versionFile)) {
    try {
      fs.writeFileSync(versionFile, String(nextVersionNum) + "\n", "utf8");
    } catch (e) {
      console.warn(`Warning: could not update VERSION file (${e.message})`);
    }
  }

  replaceVerified(appJsFile, [
    {
      label: "APP_VERSION",
      pattern: /const APP_VERSION = ".*?";/,
      replaceWith: `const APP_VERSION = "${versionTag}";`
    }
  ]);

  replaceVerified(swJsFile, [
    {
      label: "CACHE_NAME",
      pattern: /const CACHE_NAME = ".*?";/,
      replaceWith: `const CACHE_NAME = "budget-app-${versionTag}";`
    },
    {
      label: "style.css query param",
      pattern: /(\.\/style\.css\?v=)[^"'\s]+/g,
      replaceWith: `$1${versionTag}`
    },
    {
      label: "app.js query param",
      pattern: /(\.\/app\.js\?v=)[^"'\s]+/g,
      replaceWith: `$1${versionTag}`
    },
    {
      label: "sw.js header comment",
      pattern: /Service Worker for "Budget" PWA \(v\d+\)/g,
      replaceWith: `Service Worker for "Budget" PWA (${versionTag})`
    }
  ]);

  replaceVerified(indexHtmlFile, [
    {
      label: "style.css link version",
      pattern: /(style\.css\?v=)[^"'\s]+/g,
      replaceWith: `$1${versionTag}`
    },
    {
      label: "app.js script version",
      pattern: /(app\.js\?v=)[^"'\s]+/g,
      replaceWith: `$1${versionTag}`
    },
    {
      label: "settingsVersion tag",
      pattern: /(<span[^>]*id="settingsVersion"[^>]*>)v\d+(<\/span>)/,
      replaceWith: `$1${versionTag}$2`
    }
  ]);

  console.log(`Successfully bumped to version ${versionTag} (${nextVersionNum})`);
} catch (err) {
  console.error(`Version bump failed: ${err.message}`);
  process.exit(1);
}
